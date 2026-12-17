"""Run every check on a drawing and describe what was found, what could fix it, and why."""
from collections import Counter
from dataclasses import asdict
from hashlib import sha1

import numpy as np

from engine.boundary.core import BoundaryError
from engine.smart_drafting.conditions import CONDITIONS, Finding, Scene, find_crossing_edges, find_duplicates, find_ends, find_shape
from engine.smart_drafting.model import Drawing, Line
from engine.smart_drafting.road_conditions import find_references, find_widths
from engine.smart_drafting.roads import group_roads
from engine.smart_drafting.rules import Candidate, check, choose
from engine.smart_drafting.settings import Settings
from engine.smart_drafting.strategies import MANUAL_REASONS, STRATEGIES, USUAL_STRATEGY, propose

DETECTORS = (find_ends, find_duplicates, find_shape, find_crossing_edges, find_widths, find_references)
# Corrections that only follow from the drawing itself. Controlled Automatic mode can apply these and no others.
AUTOMATIC_CONDITIONS = ("duplicate_vertex", "duplicate_segment", "redundant_vertices", "disconnected_endpoint")
SEVERITIES = ("high", "medium", "low")


def _plain(value):
    """Numbers as JSON can hold them, rounded below drafting precision."""
    if isinstance(value, dict):
        return {key: _plain(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_plain(item) for item in value]
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (int, np.integer)):
        return int(value)
    return round(float(value), 5) if isinstance(value, (float, np.floating)) else value


def finding_id(finding: Finding) -> str:
    """The same problem keeps its id when the drawing is analysed again."""
    place = "" if finding.at is None else f"{finding.at[0]:.1f},{finding.at[1]:.1f}"
    return sha1("|".join((finding.type, *sorted(line.id for line in finding.lines), place, "" if finding.at is not None else finding.message)).encode()).hexdigest()[:16]


def _changes(candidate: Candidate) -> list[dict]:
    changes = []
    for line_id, after in candidate.changed.items():
        if after is None:
            changes.append({"line_id": line_id, "remove": True})
        else:
            changes.append({"line_id": line_id, "points": [list(point) for point in after.lonlat], "arcs": after.properties.get("corner_fit_arcs")})
    return changes


def _describe_candidate(candidate: Candidate, chosen: bool) -> dict:
    return {
        "strategy": candidate.strategy, "title": STRATEGIES[candidate.strategy], "reason": candidate.reason, "evidence": candidate.evidence,
        "valid": candidate.valid, "chosen": chosen, "violations": candidate.violations, "parameters": _plain(candidate.parameters),
        "metrics": _plain(candidate.metrics), "changes": _changes(candidate) if candidate.valid else [],
    }


def _explain(finding: Finding, chosen: Candidate | None, candidates: list[Candidate]) -> dict:
    """The correction in the order an engineer reads it. Distances stay in metres for the browser to convert."""
    measured = finding.measurements
    verified = measured.get("verified_width_m") or (measured.get("expected_width_m") if measured.get("verified") else None)
    result = {"condition": CONDITIONS[finding.type], "verified_width_m": verified}
    if chosen:
        others = len(candidates) - 1
        return {**result, "strategy": STRATEGIES[chosen.strategy], "displacement_m": chosen.metrics["max_displacement_m"], "end_move_m": chosen.metrics["end_move_m"],
                "width_change_m": chosen.metrics["width_change_m"], "fixed_anchors": chosen.parameters.get("fixed_anchors", chosen.metrics["anchors_kept"]),
                "reason": chosen.reason + (f" It is the smallest valid change of {others + 1} options." if others else ""), "action": "review"}
    if candidates:
        reason = f"Every correction breaks a rule, so the line stays as it is. {candidates[0].violations[0]}"
    else:
        reason = MANUAL_REASONS.get(finding.type, "No safe correction follows from the data.")
    return {**result, "strategy": STRATEGIES["manual_qc"], "displacement_m": None, "end_move_m": None, "width_change_m": None, "fixed_anchors": None, "reason": reason, "action": "manual"}


def analyse(scene: Scene, *, only=None, inside=None) -> dict:
    """Findings with their candidate corrections, worst first. ``inside`` limits the result to a box in the work frame."""
    frame = scene.drawing.frame
    conditions = []
    for detector in DETECTORS:
        for finding in detector(scene):
            if only and finding.type not in only:
                continue
            if inside is not None and (finding.at is None or not (inside[0] <= finding.at[0] <= inside[2] and inside[1] <= finding.at[1] <= inside[3])):
                continue
            candidates = [check(candidate, scene.drawing, scene.roads, scene.settings, scene.boundary) for candidate in propose(scene, finding)]
            chosen = choose(candidates, scene.settings)
            conditions.append({
                "id": finding_id(finding), "type": finding.type, "title": CONDITIONS[finding.type], "severity": finding.severity, "message": finding.message,
                "line_ids": [line.id for line in finding.lines], "vertices": finding.vertices,
                "at": None if finding.at is None else frame.to_lonlat([finding.at])[0].tolist(),
                "measurements": _plain(finding.measurements), "evidence": finding.evidence,
                "usual_strategy": USUAL_STRATEGY[finding.type], "strategy": chosen.strategy if chosen else "manual_qc",
                "automatic": bool(chosen and finding.type in AUTOMATIC_CONDITIONS and chosen.evidence == "geometry"),
                "candidates": [_describe_candidate(candidate, candidate is chosen) for candidate in candidates],
                "explanation": _plain(_explain(finding, chosen, candidates)),
            })
    conditions.sort(key=lambda item: (SEVERITIES.index(item["severity"]), item["type"], item["id"]))
    return {
        "settings": asdict(scene.settings), "conditions": conditions,
        "summary": {"lines": len(scene.drawing.lines), "roads": len(scene.roads), "conditions": len(conditions),
                    "by_type": dict(Counter(item["type"] for item in conditions)), "by_severity": dict(Counter(item["severity"] for item in conditions)),
                    "correctable": sum(item["strategy"] != "manual_qc" for item in conditions), "manual": sum(item["strategy"] == "manual_qc" for item in conditions)},
    }


def read_types(values) -> set[str] | None:
    if values is None:
        return None
    if not isinstance(values, list) or not values or not all(isinstance(value, str) for value in values) or set(values) - set(CONDITIONS):
        raise BoundaryError("invalid_conditions", "Choose conditions from the supported list.", 400)
    return set(values)


def build_scene(context, lines: list[Line], settings: Settings) -> Scene:
    """Lines of a drawing together with what the saved run knows about it."""
    drawing = Drawing(context.frame, [*lines, *context.arcs])
    return Scene(drawing, group_roads(drawing, context.widths_for(lines)), settings, context.boundary_xy, context.sources, context.meets)
