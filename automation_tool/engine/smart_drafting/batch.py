"""Analyse whole runs in the background. A batch only reports. It never changes a run or a draft."""
import csv
from datetime import datetime, timezone
import io
import logging
from threading import Lock, Thread
from uuid import uuid4

from engine.boundary.core import BoundaryError
from engine.smart_drafting.analysis import analyse, build_scene
from engine.smart_drafting.context import saved_lines

LOG = logging.getLogger(__name__)
MAX_RUNS = 100
KEPT_BATCHES = 10
COLUMNS = ("run", "severity", "condition", "road_or_line", "longitude", "latitude", "message", "suggested_strategy", "displacement_m", "width_change_m", "evidence", "reason")


class Batches:
    """One batch at a time. Finished ones stay readable until newer ones replace them."""

    def __init__(self):
        self._lock, self._items = Lock(), {}

    def start(self, runs: list[str], settings, load, only=None) -> dict:
        """``load`` returns the context of a run."""
        if not isinstance(runs, list) or not 0 < len(runs) <= MAX_RUNS or len(set(runs)) != len(runs):
            raise BoundaryError("invalid_batch", f"Choose 1 to {MAX_RUNS} different runs.", 400)
        with self._lock:
            if any(item["status"] == "running" for item in self._items.values()):
                raise BoundaryError("batch_running", "A batch analysis is already running.", 409)
            batch = {"id": uuid4().hex, "status": "running", "started": datetime.now(timezone.utc).isoformat(timespec="seconds"), "finished": None,
                     "total": len(runs), "done": 0, "runs": [], "cancelled": False}
            self._items[batch["id"]] = batch
            for old in list(self._items)[:-KEPT_BATCHES]:
                del self._items[old]
        Thread(target=self._work, args=(batch, list(runs), settings, load, only), name="smart-drafting-batch", daemon=True).start()
        return self.status(batch["id"])

    def _work(self, batch: dict, runs: list[str], settings, load, only) -> None:
        for run in runs:
            if batch["cancelled"]:
                break
            try:
                context = load(run)
                result = {"run": run, "error": None, **analyse(build_scene(context, saved_lines(context), settings), only=only)}
            except BoundaryError as error:
                result = {"run": run, "error": str(error)}
            except Exception:  # noqa: BLE001 - one bad run must not stop the others
                LOG.exception("Batch analysis failed for run %s", run)
                result = {"run": run, "error": "This run could not be analysed. Check the server log."}
            with self._lock:
                batch["runs"].append(result)
                batch["done"] += 1
        with self._lock:
            batch["status"] = "cancelled" if batch["cancelled"] else "finished"
            batch["finished"] = datetime.now(timezone.utc).isoformat(timespec="seconds")

    def _find(self, batch_id: str) -> dict:
        if batch_id not in self._items:
            raise BoundaryError("batch_not_found", "This batch analysis no longer exists.", 404)
        return self._items[batch_id]

    def cancel(self, batch_id: str) -> dict:
        with self._lock:
            self._find(batch_id)["cancelled"] = True
        return self.status(batch_id)

    def status(self, batch_id: str) -> dict:
        with self._lock:
            batch = self._find(batch_id)
            return {**{key: value for key, value in batch.items() if key not in ("runs", "cancelled")},
                    "runs": [{"run": item["run"], "error": item["error"], "summary": item.get("summary")} for item in batch["runs"]]}

    def report(self, batch_id: str) -> bytes:
        """Every finding as one CSV row. Excel reads the byte order mark as UTF-8."""
        with self._lock:
            runs = list(self._find(batch_id)["runs"])
        text = io.StringIO(newline="")
        rows = csv.writer(text)
        rows.writerow(COLUMNS)
        for run in runs:
            for item in run.get("conditions", ()):
                explained, at = item["explanation"], item["at"] or ("", "")
                rows.writerow((run["run"], item["severity"], item["title"], " ".join(item["line_ids"]), *at, item["message"], explained["strategy"],
                               explained["displacement_m"], explained["width_change_m"], item["evidence"], explained["reason"]))
        return b"\xef\xbb\xbf" + text.getvalue().encode("utf-8")
