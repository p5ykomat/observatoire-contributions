"""Durable aggregate-only queue shared between the web and a dedicated Toolforge job.

Atomic JSON replacement + flock; no SQLite WAL on shared NFS. One worker only.
"""
import hashlib
import json
import os
import re
import secrets
import threading
import time
from contextlib import contextmanager
from pathlib import Path

from backend.observatory.config import data_home
from backend.observatory.engine import METHOD, Replica, Study, run_study

try:
    import fcntl
except ImportError:  # web app still works on Windows; Toolforge worker is Linux-only
    fcntl = None

DAY = 86400
ID = re.compile(r"[0-9a-f]{32}\Z")


class Busy(Exception):
    pass


class Offline(Exception):
    pass


class Queue:
    def __init__(self, path=None):
        self.path = Path(path or os.environ.get("OBSERVATORY_DIR", str(data_home() / "retention-observatory")))

    def init(self):
        self.path.mkdir(mode=0o700, parents=True, exist_ok=True)

    @contextmanager
    def lock(self, name="queue", blocking=True):
        if fcntl is None:
            raise Offline("Le moteur nécessite Linux/Toolforge.")
        self.init()
        with (self.path / (name + ".lock")).open("a") as f:
            fcntl.flock(f, fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))
            yield

    def read(self, path):
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None

    def write(self, path, data):
        # Same directory guarantees atomic replacement on the shared filesystem.
        tmp = self.path / ("." + secrets.token_hex(16) + ".tmp")
        try:
            with os.fdopen(os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, allow_nan=False)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)

    def file(self, job_id):
        if not ID.fullmatch(job_id):
            raise ValueError("Invalid job ID")
        return self.path / (job_id + ".json")

    def get(self, job_id):
        return self.read(self.file(job_id))

    def jobs(self):
        for path in self.path.glob("*.json"):
            if ID.fullmatch(path.stem):
                j = self.read(path)
                if j:
                    yield j

    def online(self):
        h = self.read(self.path / "heartbeat.json")
        return bool(h and time.time() - h["time"] < 120 and h.get("method") == METHOD)

    def heartbeat(self):
        self.init()
        self.write(self.path / "heartbeat.json", {"time": time.time(), "method": METHOD})

    def submit(self, study):
        if not self.online():
            raise Offline("Le moteur SQL n'est pas actif sur Toolforge.")
        request = study.model_dump(mode="json")
        key = hashlib.sha256(json.dumps([METHOD, request], sort_keys=True).encode()).hexdigest()
        now = time.time()
        with self.lock():
            for old in self.jobs():
                if old["status"] not in {"queued", "running"} and now - old["updated"] > 30 * DAY:
                    self.file(old["id"]).unlink(missing_ok=True)
            jobs = list(self.jobs())
            for j in jobs:
                if j["key"] == key and (j["status"] in {"queued", "running"} or
                    (j["status"] == "done" and now - j["updated"] < DAY and all(c["complete"] for c in j["result"]["cohorts"]))):
                    return j
            if any(j["status"] in {"queued", "running"} for j in jobs):
                raise Busy("Une étude est déjà en cours. Réessayez plus tard.")
            if sum(now - j["created"] < DAY for j in jobs) >= 12:
                raise Busy("Limite de 12 nouvelles études par période de 24 h atteinte.")
            j = {"id": secrets.token_hex(16), "key": key, "status": "queued", "study": request,
                 "created": now, "updated": now, "progress": {"phase": "En attente du moteur SQL"}}
            self.write(self.file(j["id"]), j)
            return j

    def save(self, j):
        j["updated"] = time.time()
        self.write(self.file(j["id"]), j)

    def recover(self):
        with self.lock():
            for j in self.jobs():
                if j["status"] == "running":
                    j["status"] = "interrupted"
                    j["error"] = "Le moteur a redémarré. Relancez cette étude."
                    self.save(j)
                elif time.time() - j["updated"] > 30 * DAY and j["status"] != "queued":
                    self.file(j["id"]).unlink(missing_ok=True)

    def next(self):
        with self.lock():
            for j in sorted(self.jobs(), key=lambda j:j["created"]):
                if j["status"] == "queued":
                    j["status"] = "running"
                    self.save(j)
                    return j
        return None


def public_job(j):
    return {k:v for k,v in j.items() if k != "key"}


def execute(queue, j, factory=Replica):
    db = factory()
    started = time.monotonic()
    last = 0.0

    def progress(phase, cohort, cohorts, done, total):
        nonlocal last
        now = time.monotonic()
        if now-started > 7200:
            raise TimeoutError("Study exceeds two hours")
        if now-last >= 1 or j.get("progress", {}).get("phase") != phase:
            j["progress"] = {"phase": phase, "cohort": cohort, "cohorts": cohorts,
                             "done": done, "total": total, "elapsed": round(now-started)}
            queue.save(j)
            last = now
    try:
        j["result"] = run_study(Study.model_validate(j["study"]), db, progress)
        j["status"] = "done"
        j["progress"] = {"phase": "Terminé", "elapsed": round(time.monotonic()-started)}
    except TimeoutError:
        j["status"] = "error"
        j["error"] = "Étude trop longue (2 h). Réduisez le périmètre."
    except ValueError:
        j["status"] = "error"
        j["error"] = "Paramètres invalides ou cohorte trop grande. Réduisez le périmètre."
    except Exception:
        # No SQL text, usernames, credentials or tracebacks in public results.
        j["status"] = "error"
        j["error"] = "Réplique SQL indisponible ou schéma incompatible. Vérifiez le diagnostic serveur."
    finally:
        db.close()
        queue.save(j)


def worker():
    q = Queue()
    with q.lock("worker", blocking=False):
        q.recover()
        stop = threading.Event()
        def pulse():
            while not stop.is_set():
                q.heartbeat()
                stop.wait(15)
        thread = threading.Thread(target=pulse, daemon=True)
        thread.start()
        try:
            while True:
                job = q.next()
                if job:
                    execute(q, job)
                else:
                    time.sleep(2)
        finally:
            stop.set()
            thread.join(timeout=3)
            (q.path / "heartbeat.json").unlink(missing_ok=True)


if __name__ == "__main__":
    worker()
