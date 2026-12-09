web: uvicorn backend.main:app --host 0.0.0.0 --port ${PORT:-8000} --no-access-log
observatory-worker: python -m backend.observatory.jobs
observatory-diagnostic: python -m backend.observatory.diagnostic
