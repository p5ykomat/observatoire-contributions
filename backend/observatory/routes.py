import csv
import io

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response

from backend.observatory.engine import METHOD, Study
from backend.observatory.jobs import Busy, Offline, Queue, public_job

router = APIRouter(prefix="/api/observatory", tags=["observatory"])


@router.get("/status")
def status():
    return {"online": Queue().online(), "method": METHOD}


@router.post("/studies", status_code=202)
def submit(study: Study):
    try:
        return public_job(Queue().submit(study))
    except Busy as e:
        raise HTTPException(429, str(e), headers={"Retry-After": "60"}) from e
    except Offline as e:
        raise HTTPException(503, str(e)) from e


def get_job(job_id):
    try:
        j = Queue().get(job_id)
    except ValueError:
        j = None
    if not j:
        raise HTTPException(404, "Étude introuvable ou expirée.")
    return j


@router.get("/studies/{job_id}")
def study(job_id: str):
    return public_job(get_job(job_id))


@router.get("/studies/{job_id}/csv")
def export(job_id: str):
    j = get_job(job_id)
    if j["status"] != "done":
        raise HTTPException(409, "Étude non terminée.")
    result = j["result"]
    output = io.StringIO()
    fields = ["method", "computed_at", "origin", "timezone", "day_start", "day_end", "split", "scope", "projects", "deleted", "exclude_bots", "include_created_by_others", "start", "end", "total", "retained", "visible", "archive_only", "inactive", "unknown", "excluded", "rate", "lower", "upper", "coverage", "complete", "failed_sources"]
    writer = csv.DictWriter(output, fieldnames=fields, extrasaction="ignore")
    writer.writeheader()
    for c in result["cohorts"]:
        writer.writerow({**result["study"], **c, "method": result["method"], "computed_at": result["computed_at"],
                         "projects": "|".join(result["study"]["projects"]), "failed_sources": "|".join(c["failed_sources"])})
    return Response("\ufeff" + output.getvalue(), media_type="text/csv; charset=utf-8", headers={"Content-Disposition": 'attachment; filename="wikimedia-retention-observatoire.csv"'})
