"""Read-only cohort research using public Toolforge replicas (no OAuth needed)."""
import os
import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field, model_validator

from backend.observatory.config import data_home

METHOD = "sql-cohort-1.1"
WIKI = re.compile(r"[a-z0-9_]{1,60}\Z")
BATCH = 250
MAX_ACCOUNTS = 150_000
BOT_GROUPS = {"bot", "global-bot", "local-bot"}


def text(x):
    return x.decode("utf-8", errors="strict") if isinstance(x, bytes) else str(x)


def stamp(x):
    return datetime.strptime(text(x), "%Y%m%d%H%M%S").replace(tzinfo=UTC)


def sqltime(x):
    return x.astimezone(UTC).strftime("%Y%m%d%H%M%S")


def midnight(d, zone):
    return datetime.combine(d, time.min, ZoneInfo(zone)).astimezone(UTC)


def chunks(items, size=BATCH):
    items = list(items)
    for i in range(0, len(items), size):
        yield items[i:i+size]


def marks(n):
    return ",".join(["%s"] * n)


class Study(BaseModel):
    origin: str = Field(default="frwiki", pattern=r"^[a-z0-9_]{1,60}$")
    start: date | None = None
    end: date | None = None
    split: Literal["single", "month", "selected_months"] = "single"
    months: list[date] = Field(default_factory=list, max_length=12)
    timezone: Literal["Europe/Paris", "UTC"] = "Europe/Paris"
    day_start: int = Field(default=30, ge=0, le=730)
    day_end: int = Field(default=180, ge=0, le=730)
    scope: Literal["origin", "selected", "all"] = "origin"
    projects: list[str] = Field(default_factory=list, max_length=30)
    deleted: bool = False
    include_created_by_others: bool = True
    exclude_bots: bool = True

    @model_validator(mode="after")
    def validate_study(self):
        if self.split == "selected_months":
            if not self.months or any(month.day != 1 for month in self.months):
                raise ValueError("Sélectionnez des mois d’inscription valides.")
            self.months = sorted(set(self.months))
            self.start = self.months[0]
            if self.months[-1].year >= 9999:
                raise ValueError("Dates invalides (depuis 2007).")
            self.end = month_end(self.months[-1])
        else:
            self.months = []
        now = datetime.now(UTC)
        if (self.start is None or self.end is None or self.start < date(2007, 1, 1)
                or self.end < self.start or self.end >= now.astimezone(ZoneInfo(self.timezone)).date()):
            raise ValueError("Dates invalides (depuis 2007).")
        if self.split != "selected_months" and self.end - self.start > timedelta(days=365):
            raise ValueError("Maximum 366 jours de créations par étude.")
        if self.day_end < self.day_start:
            raise ValueError("Fenêtre d'observation inversée.")
        if midnight(self.end + timedelta(days=self.day_end + 1), self.timezone) > now:
            raise ValueError("La fenêtre doit être terminée pour toute la cohorte.")
        if any(not WIKI.fullmatch(p) for p in self.projects):
            raise ValueError("Projet invalide.")
        self.projects = sorted(set(self.projects)) if self.scope == "selected" else []
        if self.scope == "selected" and not self.projects:
            raise ValueError("Sélectionnez des projets.")
        return self


def month_end(start):
    next_month = (start.replace(day=28) + timedelta(days=4)).replace(day=1)
    return next_month - timedelta(days=1)


def periods(study):
    if study.split == "selected_months":
        for month in study.months:
            yield month, month_end(month)
        return
    start = study.start
    while start <= study.end:
        if study.split == "single":
            end = study.end
        else:
            end = min(study.end, month_end(start))
        yield start, end
        start = end + timedelta(days=1)


@dataclass(frozen=True)
class Account:
    id: int
    name: str
    created: datetime
    bot: bool = False

    def window(self, study):
        signup = self.created.astimezone(ZoneInfo(study.timezone)).date()
        first = midnight(signup + timedelta(days=study.day_start), study.timezone)
        end = midnight(signup + timedelta(days=study.day_end + 1), study.timezone)
        return sqltime(first), sqltime(end - timedelta(seconds=1))


class Replica:
    """One connection at a time; parameterized SQL, read-only public schemas."""
    def __init__(self):
        self.cnf = Path(os.environ.get("OBSERVATORY_REPLICA_CNF", str(data_home() / "replica.my.cnf"))).expanduser()
        self.conn = None
        self.wiki = None

    def close(self):
        if self.conn is not None:
            self.conn.close()
        self.conn = None
        self.wiki = None

    def query(self, wiki, sql, args=()):
        import pymysql
        if not self.cnf.is_file():
            raise RuntimeError("Toolforge replica credential file missing")
        if not WIKI.fullmatch(wiki):
            raise ValueError("Invalid replica")
        try:
            if self.wiki != wiki or self.conn is None:
                self.close()
                self.conn = pymysql.connect(
                    host=f"{wiki}.analytics.db.svc.wikimedia.cloud", database=f"{wiki}_p",
                    read_default_file=str(self.cnf), read_default_group="client",
                    charset="utf8mb4", connect_timeout=10, read_timeout=60,
                    write_timeout=15, autocommit=True,
                )
                self.wiki = wiki
                with self.conn.cursor() as c:
                    c.execute("SET SESSION max_statement_time=45")
            with self.conn.cursor() as c:
                c.execute(sql, args)
                return c.fetchall()
        except Exception:
            self.close()
            raise

    def catalog(self):
        return {text(row[0]) for row in self.query("meta", "SELECT dbname FROM wiki") if WIKI.fullmatch(text(row[0]))}

    def registration(self, study, start, end):
        lo = midnight(start, study.timezone)
        hi = midnight(end + timedelta(days=1), study.timezone)
        actions = ("create", "create2", "byemail") if study.include_created_by_others else ("create",)
        rows = self.query(study.origin, f"""SELECT log_id, log_timestamp, log_action, log_params, log_actor, log_deleted
             FROM logging WHERE log_type='newusers' AND log_action IN ({marks(len(actions))})
             AND log_timestamp >= %s AND log_timestamp < %s ORDER BY log_timestamp, log_id LIMIT %s""",
            (*actions, sqltime(lo-timedelta(seconds=60)), sqltime(hi+timedelta(seconds=60)), MAX_ACCOUNTS+1))
        if len(rows) > MAX_ACCOUNTS:
            raise ValueError("Cohorte trop grande ; réduisez la période.")
        # Public log only. Never reconstruct redacted actors or use log titles to guess IDs.
        actor_ids = set()
        candidates = []
        unknown = 0
        for log_id, ts, action, params, actor, deleted in rows:
            when = stamp(ts)
            if deleted is None or int(deleted) != 0:
                unknown += int(lo <= when < hi)
                continue
            # MediaWiki PHP-serialized parameter 4::userid (or legacy numeric key).
            raw = params if isinstance(params, bytes) else str(params or "").encode()
            m = re.search(rb's:9:"4::userid";(?:i:(\d+);|s:\d+:"(\d+)";)', raw)
            uid = int(m.group(1) or m.group(2)) if m else None
            if not uid and text(action) == "create" and actor:
                actor_ids.add(int(actor))
            candidates.append((uid, int(actor or 0), text(action), when))
        actor_users = {}
        for batch in chunks(actor_ids):
            for aid, uid in self.query(study.origin, f"SELECT actor_id, actor_user FROM actor WHERE actor_id IN ({marks(len(batch))})", batch):
                if uid:
                    actor_users[int(aid)] = int(uid)
        resolved = {}
        for uid, aid, action, when in candidates:
            uid = uid or (actor_users.get(aid) if action == "create" else None)
            if not uid:
                unknown += int(lo <= when < hi)
                continue
            resolved[uid] = min(resolved.get(uid, when), when)
        accounts = []
        excluded_temp = 0
        for batch in chunks(resolved):
            users = {int(uid): (text(name), reg) for uid, name, reg in self.query(study.origin,
                f"SELECT user_id,user_name,user_registration FROM user WHERE user_id IN ({marks(len(batch))})", batch)}
            bots = set()
            if study.exclude_bots:
                bots = {int(row[0]) for row in self.query(study.origin,
                    f"SELECT ug_user FROM user_groups WHERE ug_user IN ({marks(len(batch))}) AND ug_group IN ('bot','local-bot') AND (ug_expiry IS NULL OR ug_expiry > %s)", (*batch, sqltime(datetime.now(UTC))))}
            for uid in batch:
                when = resolved[uid]
                if uid not in users:
                    unknown += int(lo <= when < hi)
                    continue
                name, reg = users[uid]
                # A matching local registration timestamp is preferable to the log write.
                if reg:
                    registered = stamp(reg)
                    if abs((registered - when).total_seconds()) <= 60:
                        when = registered
                if not lo <= when < hi:
                    continue
                if name.startswith("~"):
                    excluded_temp += 1
                    continue
                accounts.append(Account(uid, name, when, uid in bots))
        return accounts, unknown, excluded_temp

    def mappings(self, origin, accounts, progress=None):
        """Join public global identities; never use detached/hidden names as evidence."""
        global_ids = {}
        global_names = {}
        links = defaultdict(dict)
        global_bots = set()
        by_name = {a.name: a.id for a in accounts}
        for batch in chunks(by_name):
            for name, local, gid in self.query("centralauth", f"""SELECT g.gu_name,l.lu_local_id,g.gu_id
                FROM globaluser g JOIN localuser l ON l.lu_name=g.gu_name AND l.lu_global_id=g.gu_id
                WHERE g.gu_name IN ({marks(len(batch))}) AND l.lu_wiki=%s""", (*batch, origin)):
                if local and by_name.get(text(name)) == int(local):
                    global_ids[int(gid)] = int(local)
                    global_names[text(name)] = int(gid)
            if progress:
                progress()
        for batch in chunks(global_names):
            for gid, wiki, local in self.query("centralauth", f"""SELECT l.lu_global_id,l.lu_wiki,l.lu_local_id
                  FROM localuser l JOIN globaluser g ON g.gu_name=l.lu_name AND g.gu_id=l.lu_global_id
                  WHERE l.lu_name IN ({marks(len(batch))})""", batch):
                if int(gid) in global_ids:
                    links[global_ids[int(gid)]][text(wiki)] = int(local or 0)
            ids = [global_names[name] for name in batch]
            for gid, group in self.query("centralauth", f"SELECT gug_user,gug_group FROM global_user_groups WHERE gug_user IN ({marks(len(ids))}) AND (gug_expiry IS NULL OR gug_expiry > %s)", (*ids, sqltime(datetime.now(UTC)))):
                if text(group) in BOT_GROUPS:
                    global_bots.add(global_ids[int(gid)])
            if progress:
                progress()
        return set(global_ids.values()), links, global_bots

    def activity(self, wiki, windows, deleted=False):
        """Binary existence, individual UTC bounds. No revision IDs leave SQL."""
        if not windows:
            return set()
        # A small derived table permits index lookups per actor/window, rather than a full scan.
        table, prefix = ("archive_userindex", "ar") if deleted else ("revision_userindex", "rev")
        derived = " UNION ALL ".join(["SELECT %s AS uid,%s AS lo,%s AS hi"] * len(windows))
        args = tuple(v for row in windows for v in row)
        rows = self.query(wiki, f"""SELECT DISTINCT w.uid FROM ({derived}) w
              JOIN actor a ON a.actor_user=w.uid
              WHERE EXISTS (SELECT 1 FROM {table} r WHERE r.{prefix}_actor=a.actor_id
              AND r.{prefix}_timestamp >= w.lo AND r.{prefix}_timestamp <= w.hi
              AND (r.{prefix}_deleted & 12)=0)""", args)
        return {int(row[0]) for row in rows}


def summarize(start, end, accounts, unknown_logs, excluded, found, visible, archived, uncertain, failures):
    n = len(accounts) + unknown_logs
    unknown = len(uncertain - found) + unknown_logs
    active = len(found)
    inactive = n - active - unknown
    known = active + inactive
    return {"start": str(start), "end": str(end), "total": n, "retained": active,
            "visible": len(visible), "archive_only": len(archived - visible),
            "inactive": inactive, "unknown": unknown, "excluded": excluded,
            "rate": 100 * active / known if known else None,
            "lower": 100 * active / n if n else None,
            "upper": 100 * (active + unknown) / n if n else None,
            "coverage": 100 * known / n if n else None,
            "complete": unknown == 0 and not failures,
            "failed_sources": sorted(failures)}


def run_study(study, db, progress):
    catalog = db.catalog()
    if study.origin not in catalog or any(w not in catalog for w in study.projects):
        raise ValueError("Projet absent du catalogue des répliques publiques.")
    results = []
    consumed = 0
    parts = list(periods(study))
    for ix, (start, end) in enumerate(parts, 1):
        progress("Inscriptions", ix, len(parts), 0, 0)
        accounts, unknown_logs, temps = db.registration(study, start, end)
        consumed += len(accounts) + unknown_logs + temps
        if consumed > MAX_ACCOUNTS:
            raise ValueError("Plus de 150 000 comptes : fractionnez l'étude.")
        failures = set()
        uncertain = set()
        local_excluded = sum(a.bot for a in accounts) if study.exclude_bots else 0
        accounts = [a for a in accounts if not (study.exclude_bots and a.bot)]
        # Global bot status and attachments are current, not historical.
        progress("Rattachements / bots globaux", ix, len(parts), 0, len(accounts))
        try:
            if study.scope == "origin" and not study.exclude_bots:
                mapped, links, global_bots = set(), {}, set()
            else:
                mapped, links, global_bots = db.mappings(study.origin, accounts,
                    lambda: progress("Rattachements / bots globaux", ix, len(parts), 0, len(accounts)))
        except TimeoutError:
            raise
        except Exception:
            mapped, links, global_bots = set(), {}, set()
            failures.add("centralauth")
            if study.scope != "origin" or study.exclude_bots:
                uncertain.update(a.id for a in accounts)
        if study.exclude_bots:
            accounts = [a for a in accounts if a.id not in global_bots]
        eligibility_unknown = {a.id for a in accounts if a.id not in mapped} if study.exclude_bots else set()
        uncertain.update(eligibility_unknown)
        if study.scope != "origin":
            uncertain.update(a.id for a in accounts if a.id not in mapped)
        by_wiki = defaultdict(dict)
        for a in accounts:
            if a.id in eligibility_unknown:
                continue
            if study.scope == "origin":
                targets = {study.origin: a.id}
            else:
                targets = dict(links.get(a.id, {}))
                targets[study.origin] = a.id
                if study.scope == "selected":
                    targets = {w: local for w, local in targets.items() if w in study.projects}
            window = a.window(study)
            for wiki, local in targets.items():
                if wiki not in catalog or not local:
                    uncertain.add(a.id)
                    failures.add(wiki if WIKI.fullmatch(wiki) else "projet non disponible")
                    continue
                by_wiki[wiki][a.id] = (local, *window)
        visible, archived = set(), set()
        for deleted in ([False, True] if study.deleted else [False]):
            order = sorted(by_wiki, key=lambda w: (w != study.origin, -len(by_wiki[w]), w))
            phase = "Archives publiques" if deleted else "Révisions visibles"
            total_pairs = sum(len(by_wiki[wiki]) for wiki in order)
            done_pairs = 0
            for wiki in order:
                progress(phase, ix, len(parts), done_pairs, total_pairs)
                remaining = [(uid, row) for uid, row in by_wiki[wiki].items() if uid not in visible and uid not in archived]
                # Local IDs must map uniquely within a project. Ambiguous identities are not queried.
                reverse = defaultdict(list)
                for uid, row in remaining:
                    reverse[row[0]].append(uid)
                for local, uids in reverse.items():
                    if len(uids) > 1:
                        uncertain.update(uids)
                remaining = [(uid,row) for uid,row in remaining if len(reverse[row[0]]) == 1]
                done_pairs += len(by_wiki[wiki]) - len(remaining)
                for batch in chunks(remaining):
                    progress(phase, ix, len(parts), done_pairs, total_pairs)
                    try:
                        hits = db.activity(wiki, [row for _, row in batch], deleted)
                    except Exception:
                        uncertain.update(uid for uid, _ in batch)
                        failures.add(wiki + (":archives" if deleted else ":révisions"))
                    else:
                        dest = archived if deleted else visible
                        dest.update(uid for uid, row in batch if row[0] in hits)
                    done_pairs += len(batch)
            progress(phase, ix, len(parts), total_pairs, total_pairs)
        found = visible | archived
        # Positive evidence cannot establish eligibility when global bot status is unknown.
        found -= eligibility_unknown
        visible -= eligibility_unknown
        archived -= eligibility_unknown
        results.append(summarize(start,end,accounts,unknown_logs,temps + local_excluded + len(global_bots) if study.exclude_bots else temps,found,visible,archived,uncertain,failures))
    return {"method": METHOD, "study": study.model_dump(mode="json"), "computed_at": datetime.now(UTC).isoformat(), "cohorts": results}
