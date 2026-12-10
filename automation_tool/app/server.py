"""Serve the GIS test page on loopback and run the existing extraction CLI."""
import argparse
from collections import OrderedDict
from http.server import ThreadingHTTPServer
import json
from threading import Lock
from time import monotonic
from uuid import uuid4

from app import config
from app.handler import Handler
from app.jobs import Job
from engine.boundary.upload import Conversion
from engine.road_detail.webjob import StageTwoJob
from engine.sources.google_satellite import GoogleSatellite


class Server(ThreadingHTTPServer):
    def __init__(self, address):
        super().__init__(address, Handler)
        self.jobs = {}
        self.stage_two_jobs = {}
        self.google_satellite = GoogleSatellite(config.ROOT / '.env')
        self.conversions: OrderedDict[str, Conversion] = OrderedDict()
        self.lock = Lock()
        self.plat_lock = Lock()
        self.plat_progress = OrderedDict()
        self.imagery_reference_lock = Lock()
        self.imagery_reference_batches = OrderedDict()
        self.stage_compare_lock = Lock()
        self.stage_comparisons = {}

    def update_plat_progress(self, key, stage, **details):
        with self.lock:
            previous = self.plat_progress.get(key, {})
            now = monotonic()
            state = {name: previous[name] for name in ("completed", "total") if name in previous}
            self.plat_progress[key] = {**state, **details, "stage": stage,
                                       "started": previous.get("started", now), "changed": now}
            self.plat_progress.move_to_end(key)
            if len(self.plat_progress) > 16:
                self.plat_progress.popitem(last=False)

    def get_plat_progress(self, key):
        with self.lock:
            state = self.plat_progress.get(key)
            if state is None:
                return None
            copy = state.copy()
        now = monotonic()
        copy["elapsed"] = int(now - copy.pop("started"))
        copy["stage_elapsed"] = int(now - copy.pop("changed"))
        return copy

    def remember_conversion(self, conversion: Conversion) -> str:
        with self.lock:
            conversion_id = uuid4().hex
            self.conversions[conversion_id] = conversion
            if len(self.conversions) > config.MAX_CONVERSIONS:
                self.conversions.popitem(last=False)
            return conversion_id

    def start_job(self, network_type, boundary_text, engineering=None, review_from=None, cad=None, *, source="legacy"):
        with self.lock:
            if any(job.process.poll() is None for job in self.jobs.values()):
                return None
            job_id = uuid4().hex
            if review_from is not None:
                previous = self.jobs.get(review_from)
                if previous is None or previous.process.poll() != 0:
                    raise ValueError("Choose a completed run from this server session.")
                self.jobs[job_id] = Job(job_id, network_type, None, engineering, previous.folder, cad)
            else:
                if boundary_text is None:
                    raise ValueError("Draw or upload the project DA.")
                self.jobs[job_id] = Job(job_id, network_type, boundary_text, engineering, cad=cad, source=source)
            return job_id

    def start_boc_alignment(self, run_id, controls=None, *, shifts=None, detection=None, profiles=None, reference=None):
        previous = config.RUNS / run_id
        options = json.loads((previous / "engineering_options.json").read_bytes())
        if not options.get("plat_inputs") or not (previous / "da_drafting.dxf").is_file():
            raise ValueError("Choose a completed plat-assisted base draft.")
        with self.lock:
            if any(job.process.poll() is None for job in self.jobs.values()):
                raise ValueError("Wait for the current drafting run to finish.")
            job_id = uuid4().hex
            engineering = {"boc_alignment_controls": controls, "boc_fixed_shifts": shifts,
                           "boc_auto_detection": detection, "boc_parent_run": run_id,
                           "boc_reference_profiles": profiles, "imagery_reference_review": reference}
            self.jobs[job_id] = Job(job_id, "all", None, engineering, previous)
            return job_id

    def start_stage_two(self, run_id, imported=None):
        with self.lock:
            phase_one = self.jobs.get(run_id)
            if phase_one is None or phase_one.process.poll() != 0:
                raise ValueError("Complete Stage 1 before running Stage 2.")
            previous = self.stage_two_jobs.get(run_id)
            if previous and previous.process.poll() is None:
                if imported is not None:
                    raise ValueError("Stage 2 is already running for this DA.")
                return
            if any(job.process.poll() is None for job in self.stage_two_jobs.values()):
                raise ValueError("Another Stage 2 job is running.")
            destination = config.RUNS.parent / "stage2_runs" / run_id / uuid4().hex
            if imported is None:
                self.stage_two_jobs[run_id] = StageTwoJob(config.ROOT, phase_one.folder, destination)
            else:
                self.stage_two_jobs[run_id] = StageTwoJob(config.ROOT, phase_one.folder, destination, imported=imported)

    def server_close(self):
        super().server_close()
        with self.lock:
            for job in (*self.jobs.values(), *self.stage_two_jobs.values()):
                if job.process.poll() is None:
                    job.process.terminate()
                    job.process.wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    with Server(("127.0.0.1", args.port)) as server:
        print(f"GIS test page: http://127.0.0.1:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass



if __name__ == "__main__":
    main()
