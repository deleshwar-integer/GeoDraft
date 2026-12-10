"""Fixed-width trial placements preserve which curb evidence was observed."""
from types import SimpleNamespace

import numpy as np
import pytest

pytest.importorskip("scipy")

from pyproj import Transformer
from shapely.geometry import box

from engine.imagery_reference.review_trials import review_proposals
from engine.imagery_reference.tracking import Edge, Pair


def edge(offset):
    return Edge(offset, .85, 900, 70, 10, "visible_surface_edge")


def trial(sides):
    stations = np.arange(32, dtype=float) * .75
    plan = SimpleNamespace(id="window", road="Fixture", start=0, end=stations[-1],
                           part=0, boundary=box(-10, -10, 40, 10))
    strip = SimpleNamespace(window=plan, stations=stations, gsd=.12,
                            centers=np.column_stack((stations, np.zeros(len(stations)))),
                            normals=np.tile([0., 1.], (len(stations), 1)),
                            expected=np.tile([-4., 4.], (len(stations), 1)))
    strip.ground = lambda column, offset: strip.centers[column] + offset * strip.normals[column]
    rows = []
    for i in range(len(stations)):
        r, l = sides(i)
        pair = Pair(r[0], l[0], .5, 0., .85) if r and l and l[0].offset_m-r[0].offset_m == 8 else None
        rows.append({"column": i, "sides": (r, l), "pair": pair, "pairs": [pair] if pair else []})
    return review_proposals(strip, rows, Transformer.from_crs(32616, 4326, always_xy=True))


@pytest.mark.parametrize("right,left,strategy", [
    ([edge(-3.0)], [edge(4.0)], "balanced_width_mismatch"),
    ([edge(-3.5)], [], "right_edge_only"),
    ([], [edge(4.5)], "left_edge_only"),
])
def test_trial_preserves_width_and_evidence(right, left, strategy):
    proposals = trial(lambda i: (right, left))
    assert len(proposals) == 1
    proposal = proposals[0]
    assert proposal["strategy"] == strategy
    assert proposal["qc_state"] == "review_required"
    assert proposal["maximum_width_error_m"] < .001
    assert all((s["right_evidence"] is not None) == bool(right) for s in proposal["stations"])
    assert all((s["left_evidence"] is not None) == bool(left) for s in proposal["stations"])


def test_short_gap_requires_observations_on_both_sides():
    def sides(i):
        return ([], []) if 12 <= i <= 18 else ([edge(-3.5)], [edge(4.5)])

    proposals = trial(sides)
    assert len(proposals) == 1
    assert proposals[0]["strategy"] == "short_gap_inference"
    inferred = [s for s in proposals[0]["stations"] if s["evidence_type"] == "short_gap_inference"]
    assert len(inferred) == 7
    assert all(s["right_evidence"] is None and s["left_evidence"] is None for s in inferred)
    assert not trial(lambda i: ([], []) if i > 12 else ([edge(-3.5)], [edge(4.5)]))


def test_reject_excess_width_mismatch_and_ambiguous_single_edge():
    assert not trial(lambda i: ([edge(-2.5)], [edge(4.)]))
    assert not trial(lambda i: ([edge(-3.5), edge(-3.2)], []))
