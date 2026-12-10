"""Starting an extraction job: its files and the subprocess it launches."""
import json
import sys

from app import config, jobs

BOUNDARY = '{"type": "FeatureCollection", "features": []}'


def start(monkeypatch, tmp_path, **options):
    """Build a Job with the subprocess replaced, and return it with the command it would have run."""
    monkeypatch.setattr(config, "RUNS", tmp_path)
    launched = {}

    def popen(command, **keywords):
        launched.update(command=command, **keywords)
        return object()

    monkeypatch.setattr(jobs.subprocess, "Popen", popen)
    return jobs.Job("a" * 32, "all", BOUNDARY, **options), launched


def test_job_without_options_starts_the_extraction_in_its_run_folder(monkeypatch, tmp_path):
    job, launched = start(monkeypatch, tmp_path)
    folder = tmp_path / ("a" * 32)
    assert job.folder == folder
    assert (folder / "input.geojson").read_text(encoding="utf-8") == BOUNDARY
    command = launched["command"]
    assert command[:5] == [sys.executable, "-B", "-u", "main.py", "--boundary"]
    assert command[command.index("--output") + 1] == str(folder)
    assert "--cad-options" not in command
    assert launched["cwd"] == config.ROOT


def test_cad_options_reach_the_subprocess_as_a_file(monkeypatch, tmp_path):
    # Regression: a local named "config" once shadowed the config module, so every job failed before it started.
    cad = {"target_crs": "auto", "drawing_unit": "US survey foot"}
    job, launched = start(monkeypatch, tmp_path, cad=cad, source="osm")
    command = launched["command"]
    options = tmp_path / ("a" * 32) / "cad_options.json"
    assert json.loads(options.read_text(encoding="utf-8")) == cad
    assert command[command.index("--cad-options") + 1] == str(options)
    assert command[command.index("--source") + 1] == "osm"
    assert launched["cwd"] == config.ROOT


def test_engineering_options_and_cad_options_can_travel_together(monkeypatch, tmp_path):
    engineering = {"plat_inputs": {"run_id": "b" * 32}}
    _, launched = start(monkeypatch, tmp_path, engineering=engineering, cad={"target_crs": "auto"})
    command = launched["command"]
    folder = tmp_path / ("a" * 32)
    assert json.loads((folder / "engineering_options.json").read_text(encoding="utf-8")) == engineering
    assert command[command.index("--engineering-options") + 1] == str(folder / "engineering_options.json")
    assert command[command.index("--cad-options") + 1] == str(folder / "cad_options.json")
