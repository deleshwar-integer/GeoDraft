"""Extraction jobs: one ``main.py`` subprocess per run, with a sanitised status view."""
import json
import re
import subprocess
import sys
from tempfile import gettempdir

from app import config

LOCAL_PATH_MARKERS = (str(config.ROOT), config.ROOT.as_posix(), gettempdir(),
                      gettempdir().replace("\\", "/"))
DRIVE_PATH = re.compile(r"(?i)[a-z]:[\\/]")


def public_report(report: dict) -> dict:
    report["warnings"] = [
        "See the local progress log for technical diagnostics."
        if any(path.lower() in warning.lower() for path in LOCAL_PATH_MARKERS)
        or DRIVE_PATH.search(warning) else warning
        for warning in report.get("warnings", [])
    ]
    if report.get("error") and not report.get("error_code"):
        report["error"] = "Extraction failed. Check the local progress log for details."
    return report


class Job:
    def __init__(self, job_id, network_type, boundary_text, engineering=None, review_from=None, cad=None, *, source="legacy"):
        self.folder = config.RUNS / job_id
        self.folder.mkdir(parents=True)
        boundary = None
        if boundary_text is not None:
            boundary = self.folder / "input.geojson"
            boundary.write_text(boundary_text, encoding="utf-8")
        engineering_args = []
        if engineering is not None:
            options = self.folder / "engineering_options.json"
            options.write_text(json.dumps(engineering), encoding="utf-8")
            engineering_args = ["--engineering-options", str(options)]
        cad_args = []
        if cad is not None:
            cad_file = self.folder / "cad_options.json"
            cad_file.write_text(json.dumps(cad), encoding="utf-8")
            cad_args = ["--cad-options", str(cad_file)]
        input_args = (["--review-from", str(review_from)] if review_from
                      else ["--boundary", str(boundary)])
        self.log = self.folder / "progress.log"
        with self.log.open("wb") as stream:
            self.process = subprocess.Popen(
                [sys.executable, "-B", "-u", "main.py", *input_args,
                 "--output", str(self.folder), "--network-type", network_type, "--source", source,
                 *engineering_args, *cad_args],
                cwd=config.ROOT, stdout=stream, stderr=subprocess.STDOUT,
            )

    def status(self):
        code = self.process.poll()
        with self.log.open("rb") as stream:
            stream.seek(max(0, self.log.stat().st_size - 16384))
            log = stream.read(16384).decode("utf-8", errors="replace")
        parcel_events = []
        for line in log.splitlines():
            if line.startswith("Parcel event: "):
                try:
                    parcel_events.append(json.loads(line[len("Parcel event: "):]))
                except ValueError:
                    pass
        # The saved log retains diagnostics. Serve only user-facing progress.
        log = "\n".join(line for line in log.splitlines() if line.startswith((
            "[1/5]", "[2/5]", "[3/5]", "[4/5]", "[5/5]",
            "Parcels:", "Fetching directed street network", "Fetching disconnected area",
            "Warning: No ", "Warning: The street network", "Warning: Street network unavailable",
        )))
        report_path = self.folder / "report.json"
        report = None
        if code is not None and report_path.is_file():
            report = public_report(json.loads(report_path.read_text(encoding="utf-8")))
        if report and report.get("parcels", {}).get("events"):
            parcel_events = report["parcels"]["events"]
        return {
            "parcel_events": parcel_events[-200:],
            "status": "running" if code is None else ("success" if code == 0 else "failure"),
            "log": log,
            "report": report,
            "artifacts": sorted(name for name in config.ARTIFACTS if (self.folder / name).is_file())
            if code is not None else [],
        }
