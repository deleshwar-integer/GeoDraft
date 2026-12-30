"""What engineers decided about suggested corrections. The records feed reports and nothing else.

No limit or rule changes by itself. The geometry before and after every edit is in the draft journal of the workbench.
The ``operation`` of a record is the operation id of that edit in the journal.
"""
from collections import defaultdict
from datetime import datetime, timezone
import json
from pathlib import Path
from threading import Lock

from engine.boundary.core import BoundaryError
from engine.smart_drafting.conditions import CONDITIONS
from engine.smart_drafting.strategies import STRATEGIES

DECISIONS = ("accepted", "rejected", "adjusted")
MAX_RECORD = 64 * 1024
# Fewer decisions than this say nothing about a limit.
ENOUGH_DECISIONS = 20
_lock = Lock()


def add_feedback(folder: Path, data: dict) -> dict:
    """Store one decision with the numbers the engineer saw when making it."""
    if data.get("decision") not in DECISIONS or data.get("condition") not in CONDITIONS or data.get("strategy") not in STRATEGIES:
        raise BoundaryError("invalid_feedback", "Send a known condition, strategy and decision.", 400)
    texts = {name: data.get(name) for name in ("condition_id", "operation", "note", "evidence")}
    if any(value is not None and (not isinstance(value, str) or len(value) > 2000) for value in texts.values()):
        raise BoundaryError("invalid_feedback", "Feedback text is too long.", 400)
    groups = {name: data.get(name) or {} for name in ("parameters", "metrics", "measurements", "validation", "source_quality")}
    if not all(isinstance(value, dict) for value in groups.values()):
        raise BoundaryError("invalid_feedback", "Feedback values must be objects.", 400)
    lines = data.get("line_ids") or []
    if not isinstance(lines, list) or not all(isinstance(item, str) for item in lines):
        raise BoundaryError("invalid_feedback", "Feedback line ids must be a list of names.", 400)
    record = {"time": datetime.now(timezone.utc).isoformat(timespec="seconds"), "decision": data["decision"], "condition": data["condition"],
              "strategy": data["strategy"], **texts, "line_ids": lines, **groups}
    text = json.dumps(record)
    if len(text) > MAX_RECORD:
        raise BoundaryError("invalid_feedback", "Feedback is too large.", 413)
    folder.mkdir(parents=True, exist_ok=True)
    with _lock, (folder / "feedback.jsonl").open("a", encoding="utf-8") as file:
        file.write(text + "\n")
    return record


def read_feedback(folder: Path) -> list[dict]:
    path = folder / "feedback.jsonl"
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line] if path.is_file() else []


def summarise(records: list[dict]) -> list[dict]:
    """How often each kind of correction was accepted. An engineer may use this to review a limit by hand."""
    groups = defaultdict(list)
    for record in records:
        groups[record["condition"], record["strategy"]].append(record)
    result = []
    for (condition, strategy), items in sorted(groups.items()):
        counts = {decision: sum(item["decision"] == decision for item in items) for decision in DECISIONS}
        moved = [item["metrics"]["max_displacement_m"] for item in items if item["decision"] == "accepted" and isinstance(item["metrics"].get("max_displacement_m"), (int, float))]
        result.append({"condition": condition, "strategy": strategy, **counts, "total": len(items), "acceptance": round(counts["accepted"] / len(items), 3),
                       "largest_accepted_m": max(moved, default=None), "enough_to_review": len(items) >= ENOUGH_DECISIONS})
    return result
