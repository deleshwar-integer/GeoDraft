"""Smart Drafting: coordinates and references of a run, geometry analysis, batch reports, feedback and DXF checks.

Nothing here writes into a saved run. References and feedback have their own folder.
"""
from dataclasses import asdict
import os
import re
from urllib.parse import urlsplit

from app import config
from app.payload import read_json_object, send_failure
from engine.boundary.core import BoundaryError
from engine.smart_drafting.analysis import AUTOMATIC_CONDITIONS, analyse, build_scene, read_types
from engine.smart_drafting.batch import Batches
from engine.smart_drafting.conditions import CONDITIONS
from engine.smart_drafting.context import ContextCache
from engine.smart_drafting.dxf_check import verify_export
from engine.smart_drafting.model import read_lines
from engine.smart_drafting.records import add_feedback, read_feedback, summarise
from engine.smart_drafting.references import add_reference
from engine.smart_drafting.settings import LIMITS, Settings, read_settings
from engine.smart_drafting.strategies import STRATEGIES, USUAL_STRATEGY

RUN = "([0-9a-f]{32})"
contexts, batches = ContextCache(), Batches()


def enabled() -> bool:
    return os.environ.get("GEODRAFT_SMART_DRAFTING", "on").strip().lower() not in ("off", "0", "false", "no")


def _folder(run: str):
    return config.RUNS.parent / "smart_drafting" / run


def _context(run: str):
    return contexts.get(config.RUNS / run, config.RUNS.parent / "stage2_runs", _folder(run) / "references")


def _box(context, values):
    """A map window in longitude and latitude as a box in the work frame."""
    if values is None:
        return None
    if not isinstance(values, list) or len(values) != 4 or not all(isinstance(value, (int, float)) for value in values):
        raise BoundaryError("invalid_area", "The area must be [west, south, east, north].", 400)
    west, south, east, north = values
    corners = context.frame.to_local([(west, south), (east, south), (east, north), (west, north)])
    return (*corners.min(axis=0), *corners.max(axis=0))


def _describe(run: str, data: dict) -> dict:
    return {**_context(run).describe(), "conditions": CONDITIONS, "strategies": STRATEGIES, "usual_strategies": USUAL_STRATEGY,
            "automatic_conditions": list(AUTOMATIC_CONDITIONS), "settings": asdict(Settings()), "limits": {name: list(limit) for name, limit in LIMITS.items()}}


def _analyse(run: str, data: dict) -> dict:
    context, settings = _context(run), read_settings(data.get("settings"))
    scene = build_scene(context, read_lines(context.frame, data.get("lines")), settings)
    return {"revision": data.get("revision"), **analyse(scene, only=read_types(data.get("types")), inside=_box(context, data.get("area")))}


def _add_reference(run: str, data: dict) -> dict:
    context = _context(run)
    record = add_reference(_folder(run) / "references", data, context.projection, context.boundary)
    return {key: record[key] for key in ("id", "name", "kind", "quality", "lines", "points")}


def _remove_reference(run: str, data: dict) -> dict:
    name = data.get("id")
    path = _folder(run) / "references" / f"{name}.json" if isinstance(name, str) and re.fullmatch("[0-9a-f]{32}", name) else None
    if path is None or not path.is_file():
        raise BoundaryError("reference_not_found", "This reference no longer exists.", 404)
    path.unlink()
    return {"removed": name}


def _feedback(run: str, data: dict) -> dict:
    _context(run)
    return add_feedback(_folder(run), data)


def _read_feedback(run: str, data: dict) -> dict:
    records = read_feedback(_folder(run))
    return {"total": len(records), "summary": summarise(records), "recent": records[-50:][::-1]}


def _verify(run: str, data: dict) -> dict:
    return verify_export(config.RUNS / run, data.get("layers"), data.get("drafting"), all_layers=data.get("all_layers") is True)


def _start_batch(data: dict) -> dict:
    runs = data.get("runs")
    if not isinstance(runs, list) or not all(isinstance(run, str) and re.fullmatch("[0-9a-f]{32}", run) for run in runs):
        raise BoundaryError("invalid_batch", "Send a list of run ids.", 400)
    return batches.start(runs, read_settings(data.get("settings")), _context, read_types(data.get("types")))


POST = {"analyze": _analyse, "references": _add_reference, "references/remove": _remove_reference, "feedback": _feedback, "verify-dxf": _verify}
GET = {"context": _describe, "feedback": _read_feedback}


def _answer(handler, work, status: int = 200) -> bool:
    try:
        if not enabled():
            raise BoundaryError("smart_drafting_off", "Smart Drafting is switched off on this server.", 404)
        handler.send_json(status, work())
    except Exception as error:  # noqa: BLE001 - send_failure tells known problems from unexpected ones
        send_failure(handler, error, log="Smart Drafting request failed", message="Smart Drafting could not finish this. Check the server log.")
    return True


def handle_post(handler) -> bool:
    path = urlsplit(handler.path).path
    run = re.fullmatch(rf"/api/runs/{RUN}/drafting/([a-z/-]+)", path)
    if run and run[2] in POST:
        return _answer(handler, lambda: POST[run[2]](run[1], read_json_object(handler)))
    if path == "/api/drafting/batch":
        return _answer(handler, lambda: _start_batch(read_json_object(handler)), 202)
    batch = re.fullmatch(rf"/api/drafting/batch/{RUN}/cancel", path)
    return bool(batch) and _answer(handler, lambda: batches.cancel(batch[1]))


def handle_get(handler) -> bool:
    path = urlsplit(handler.path).path
    run = re.fullmatch(rf"/api/runs/{RUN}/drafting/([a-z/-]+)", path)
    if run and run[2] in GET:
        return _answer(handler, lambda: GET[run[2]](run[1], {}))
    report = re.fullmatch(rf"/api/drafting/batch/{RUN}/report\.csv", path)
    if report:
        try:
            handler.send_data(200, batches.report(report[1]), "text/csv; charset=utf-8", f"drafting_report_{report[1][:8]}.csv")
        except BoundaryError as error:
            send_failure(handler, error, log="", message="")
        return True
    batch = re.fullmatch(rf"/api/drafting/batch/{RUN}", path)
    return bool(batch) and _answer(handler, lambda: batches.status(batch[1]))
