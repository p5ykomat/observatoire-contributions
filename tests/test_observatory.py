from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from backend.main import app
from backend.observatory.engine import Account, Replica, Study, periods, run_study
from backend.observatory.jobs import Busy, Queue, execute


def study(**changes):
    return Study.model_validate({"start": "2024-03-01", "end": "2024-03-31", "deleted": True, **changes})


class FakeReplica:
    def __init__(self, fail_archive=False, fail_central=False):
        self.fail_archive = fail_archive
        self.fail_central = fail_central
        self.calls = []

    def catalog(self):
        return {"frwiki", "enwiki", "commonswiki"}

    def registration(self, config, start, end):
        d = datetime(2024, 3, 1, 23, 45, 59, tzinfo=UTC)
        return [Account(1,"A",d), Account(2,"B",d), Account(3,"C",d), Account(4,"D",d,True), Account(5,"E",d), Account(6,"F",d)], 1, 1

    def mappings(self, origin, accounts, progress=None):
        if self.fail_central:
            raise RuntimeError("source unavailable")
        return {1,2,3,5,6}, {1:{"enwiki":101},2:{"enwiki":102},3:{"commonswiki":203},5:{"enwiki":105},6:{"commonswiki":206}}, {5}

    def activity(self, wiki, windows, deleted=False):
        self.calls.append((wiki, windows, deleted))
        if deleted and self.fail_archive and wiki=="commonswiki":
            raise RuntimeError("source unavailable")
        ids={row[0] for row in windows}
        return ids & ({"frwiki":{1},"enwiki":{102},"commonswiki":set()}[wiki] if not deleted else {"frwiki":set(),"enwiki":set(),"commonswiki":{203}}[wiki])

    def close(self):
        pass


def test_calendar_window_across_dst():
    account = Account(1, "A", datetime(2024, 3, 1, 14, tzinfo=UTC))
    assert account.window(study(day_start=30, day_end=60)) == ("20240330230000", "20240430215959")
    assert account.window(study(day_start=30, day_end=60, timezone="UTC")) == (
        "20240331000000", "20240430235959",
    )
    late = Account(2, "B", datetime(2024, 3, 30, 23, 30, tzinfo=UTC))
    assert late.window(study(day_start=0, day_end=0)) == ("20240330230000", "20240331215959")


def test_monthly_periods_and_range():
    s=study(start="2023-12-01",end="2024-02-02",split="month")
    assert [(str(a),str(b)) for a,b in periods(s)] == [("2023-12-01","2023-12-31"),("2024-01-01","2024-01-31"),("2024-02-01","2024-02-02")]
    assert len(list(periods(study(start="2023-12-01",end="2024-01-02"))))==1


def test_selected_months_run_only_chosen_cohorts():
    selected = Study(split="selected_months", months=["2025-09-01", "2023-09-01", "2024-02-01", "2025-09-01"])
    result = run_study(selected, FakeReplica(), lambda *args: None)
    assert [(row["start"], row["end"]) for row in result["cohorts"]] == [
        ("2023-09-01", "2023-09-30"), ("2024-02-01", "2024-02-29"), ("2025-09-01", "2025-09-30"),
    ]
    assert selected.include_created_by_others and not selected.deleted
    with pytest.raises(ValidationError):
        Study(split="selected_months", months=["2024-02-15"])


def test_invalid_parameters():
    for kw in [{"day_start":90,"day_end":30},{"origin":"x;drop"},{"end":"2099-01-01"},{"scope":"selected"}]:
        with pytest.raises(ValidationError):
            study(**kw)


def test_grouped_global_study_and_archives():
    db=FakeReplica()
    r=run_study(study(scope="all"),db,lambda *a:None)["cohorts"][0]
    assert (r["total"],r["retained"],r["visible"],r["archive_only"],r["inactive"],r["unknown"],r["excluded"]) == (5,3,2,1,1,1,3)
    assert r["rate"]==75 and r["lower"]==60 and r["upper"]==80
    assert not r["complete"]
    assert any(w=="enwiki" and any(row[0]==102 for row in rows) for w,rows,_ in db.calls)
    assert all(1 not in [row[0] for row in rows] for _,rows,d in db.calls if d)


def test_partial_archive_is_not_inactivity():
    r=run_study(study(scope="all"),FakeReplica(fail_archive=True),lambda *a:None)["cohorts"][0]
    assert r["retained"]==2 and r["unknown"]==3 and r["inactive"]==0
    assert "commonswiki:archives" in r["failed_sources"]


def test_central_failure_marks_eligibility_unknown():
    r=run_study(study(),FakeReplica(fail_central=True),lambda *a:None)["cohorts"][0]
    assert r["retained"]==0 and r["unknown"]==r["total"]
    assert r["rate"] is None


def test_selected_scope_does_not_count_origin_if_not_selected():
    r=run_study(study(scope="selected",projects=["enwiki"],deleted=False),FakeReplica(),lambda *a:None)["cohorts"][0]
    assert r["retained"]==1


def test_sql_is_parameterized_and_has_both_exact_bounds():
    db=Replica()
    recorded=[]
    def query(wiki,sql,args):
        recorded.append((wiki,sql,args))
        return [(2,)]
    db.query=query
    assert db.activity("frwiki",[(2,"20240331113456","20240430113456")],True)=={2}
    _,sql,args=recorded[0]
    assert "archive_userindex" in sql and "ar_deleted & 12" in sql
    assert "r.ar_timestamp >= w.lo" in sql and "r.ar_timestamp <= w.hi" in sql
    assert args==(2,"20240331113456","20240430113456")


def test_log_resolves_target_and_uses_registration_not_actor_for_create2():
    db=Replica()
    def query(wiki,sql,args):
        if "FROM logging" in sql:
            return [(1,b"20240301010000",b"create2",b'a:1:{s:9:"4::userid";i:42;}',99,0),
                    (2,b"20240301020000",b"create",b"",88,0),
                    (3,b"20240301030000",b"create",None,0,4)]
        if "FROM actor" in sql:
            assert args==[88]
            return [(88,43)]
        if "FROM user WHERE" in sql:
            return [(42,b"Test",b"20240301005959"),(43,b"~2024-123",b"20240301020000")]
        if "FROM user_groups" in sql:
            return []
        raise AssertionError(sql)
    db.query=query
    accounts,unknown,temps=db.registration(study(include_created_by_others=True),datetime(2024,3,1).date(),datetime(2024,3,1).date())
    assert [a.id for a in accounts]==[42] and accounts[0].created.second==59
    assert unknown==1 and temps==1


def test_queue_single_active_and_aggregate_only(tmp_path):
    q=Queue(tmp_path)
    q.heartbeat()
    j=q.submit(study(scope="all"))
    assert q.submit(study(scope="all"))["id"]==j["id"]
    with pytest.raises(Busy):
        q.submit(study())
    claimed=q.next()
    assert claimed["status"]=="running"
    execute(q,claimed,FakeReplica)
    done=q.get(j["id"])
    assert done["status"]=="done" and done["result"]["cohorts"][0]["retained"]==3
    assert "username" not in str(done) and "local_id" not in str(done)


def test_recovery_marks_interrupted(tmp_path):
    q=Queue(tmp_path)
    q.heartbeat()
    j=q.submit(study())
    q.next()
    q.recover()
    assert q.get(j["id"])["status"]=="interrupted"


def test_api_and_csv_and_page(tmp_path,monkeypatch):
    monkeypatch.setenv("OBSERVATORY_DIR",str(tmp_path))
    q=Queue(tmp_path)
    with TestClient(app) as c:
        assert c.get("/observatoire").status_code==200
        assert c.get("/observatory-assets/app.js").status_code==200
        assert not c.get("/api/observatory/status").json()["online"]
        assert c.post("/api/observatory/studies",json=study().model_dump(mode="json")).status_code==503
        q.heartbeat()
        j=c.post("/api/observatory/studies",json=study(scope="all").model_dump(mode="json"))
        assert j.status_code==202 and "key" not in j.json()
        jid=j.json()["id"]
        assert c.get(f"/api/observatory/studies/{jid}/csv").status_code==409
        execute(q,q.next(),FakeReplica)
        out=c.get(f"/api/observatory/studies/{jid}/csv")
        assert out.status_code==200 and "archive_only" in out.text and "unknown" in out.text
        assert c.get("/api/observatory/studies/badid").status_code==404
