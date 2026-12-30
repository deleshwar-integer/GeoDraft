"""Bounded, in-memory background parcel previews and live progress snapshots."""
from datetime import datetime, timezone
import json
from threading import Lock, Thread
from time import monotonic
from uuid import uuid4

from engine.sources.parcels.service import collect_parcels, query_boundary, ParcelError

_REGISTRY_LOCK = Lock()


def registry(server):
    with _REGISTRY_LOCK:
        if not hasattr(server, "parcel_previews"):
            server.parcel_previews = PreviewJobs()
        return server.parcel_previews


class PreviewJobs:
    def __init__(self):
        self.lock = Lock()
        self.jobs = {}

    def start(self, data):
        with self.lock:
            now = monotonic()
            self.jobs = {key: job for key, job in self.jobs.items() if job["status"] == "running" or now - job["created"] < 1800}
            if sum(job["status"] == "running" for job in self.jobs.values()) >= 2:
                raise ParcelError("Two parcel previews are running. Wait for one to finish.")
            completed = [key for key, job in self.jobs.items() if job["status"] != "running"]
            while len(self.jobs) >= 12 and completed:
                del self.jobs[completed.pop(0)]
            key = uuid4().hex
            self.jobs[key] = {"status": "running", "created": now, "events": [], "result": None, "error": None}
        Thread(target=self._run, args=(key, data), daemon=True).start()
        return key

    def _event(self, key, event):
        with self.lock:
            self.jobs[key]["events"].append(dict(event))
            self.jobs[key]["events"] = self.jobs[key]["events"][-200:]

    def _run(self, key, data):
        try:
            self._event(key, {"sequence": 0, "timestamp": datetime.now(timezone.utc).isoformat(),
                              "message": "Preparing parcel preview.", "status": "running", "source": ""})
            boundary = query_boundary(data.get("boundary"), data.get("base_point"), data.get("radius_m", 500))
            frame, report = collect_parcels(boundary, data.get("parcels", {"enabled": True, "mode": "public"}),
                                           progress=lambda event: self._event(key, event))
            from engine.sources.parcels.display import preview_parcel_lines
            frame, alignment = preview_parcel_lines(frame, boundary, data)
            report["row_frontage_cleanup"] = alignment
            report["displayed_boundary_count"] = len(frame)
            result = {"geojson": json.loads(frame.to_json(drop_id=True, na="null")), "report": report}
            with self.lock:
                self.jobs[key].update(status="success", result=result)
        except Exception as error:
            message = str(error) if isinstance(error, (ParcelError, ValueError)) else "Parcel preview failed unexpectedly. Retry the search."
            self._event(key, {"sequence": -1, "timestamp": datetime.now(timezone.utc).isoformat(), "message": message, "status": "error", "source": ""})
            with self.lock:
                self.jobs[key].update(status="failure", error=message)

    def status(self, key):
        with self.lock:
            job = self.jobs.get(key)
            if job is None:
                return None
            return {"status": job["status"], "events": list(job["events"]), "result": job["result"], "error": job["error"]}
