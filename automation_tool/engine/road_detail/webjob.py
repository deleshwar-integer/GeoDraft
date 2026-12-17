"""Start the isolated Stage 2 worker and publish only known artifacts."""
import json
from pathlib import Path
import subprocess
import sys

MAX_IMPORT_BYTES = 64 * 1024 * 1024
ARTIFACT_TYPES = {
    "stage2_report.json": "application/json",
    "comparison.html": "text/html; charset=utf-8",
    "source_1.tif": "image/tiff",
    "source_2.tif": "image/tiff",
    "source_1.png": "image/png",
    "source_2.png": "image/png",
}
ROAD_ARTIFACT_TYPES = {
    "review.html": "text/html; charset=utf-8",
    "road_detail_report.json": "application/json",
    "road_refinement_report.json": "application/json",
    "imagery_metadata.json": "application/json",
    "road_surface_mask.tif": "image/tiff",
    "refined_road_edges.geojson": "application/geo+json",
    "refinement_coverage.geojson": "application/geo+json",
    "review_imagery.tif": "image/tiff",
    "imagery_road_edge_candidates.geojson": "application/geo+json",
    "modeled_road_edges.geojson": "application/geo+json",
    "qc_required.geojson": "application/geo+json",
}


class StageTwoJob:
    def __init__(self, root: Path, phase_one: Path, destination: Path, *, imported=None):
        destination.mkdir(parents=True)
        self.destination = destination / "result"
        self.log = destination / "progress.log"
        options = []
        if imported is not None:
            source = destination / "input.tif"
            image, analysis_allowed = imported
            source.write_bytes(image)
            options = ["--imported", str(source)]
            if analysis_allowed:
                options.append("--allow-import-analysis")
        with self.log.open("wb") as stream:
            self.process = subprocess.Popen(
                [sys.executable, "-B", "-u", "-m", "engine.road_detail.stage_two", "--run", str(phase_one),
                 "--out", str(self.destination), *options],
                cwd=root, stdout=stream, stderr=subprocess.STDOUT,
            )

    def artifact(self, name):
        if self.process.poll() != 0:
            return None
        if name in ARTIFACT_TYPES:
            path, content_type = self.destination / name, ARTIFACT_TYPES[name]
        elif name in ROAD_ARTIFACT_TYPES:
            path, content_type = self.destination / "roads" / name, ROAD_ARTIFACT_TYPES[name]
        else:
            return None
        return (path, content_type) if path.is_file() else None

    def status(self):
        code = self.process.poll()
        if code != 0:
            with self.log.open("rb") as stream:
                stream.seek(max(0, self.log.stat().st_size - 8192))
                log = stream.read().decode("utf-8", errors="replace")
            progress = [line.removeprefix("[Stage 2] ") for line in log.splitlines()
                        if line.startswith("[Stage 2] ")]
            if code is None:
                return {"status": "running", "progress": progress[-1] if progress else "Starting Stage 2."}
            error = ("Run `uv sync` in automation_tool for Stage 2." if "No module named 'rasterio'" in log
                     else "Stage 2 failed. See its local progress.log.")
            return {"status": "failure", "error": error}
        return {
            "status": "success",
            "report": json.loads((self.destination / "stage2_report.json").read_text(encoding="utf-8")),
            "artifacts": [name for name in (*ARTIFACT_TYPES, *ROAD_ARTIFACT_TYPES) if self.artifact(name)],
        }
