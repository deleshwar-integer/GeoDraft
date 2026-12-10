"""Extract several edge candidates and track paired BOC evidence along each strip."""
from dataclasses import asdict, dataclass

import cv2
import numpy as np
from scipy.signal import find_peaks


@dataclass(frozen=True)
class Edge:
    offset_m: float
    score: float
    strength: float
    contrast: float
    texture_change: float
    interpretation: str


#: Largest gap between the visible corridor and the supplied BOC width for which two credible edges still
#: give a balanced midpoint placement. The supplied width stays authoritative; larger gaps are retained
#: as a conflict. This is an engineering decision, so every caller can override it.
MAX_WIDTH_MISMATCH_M = 2.0
#: Extra pair-score cost per metre of departure from the expected width beyond the exact-width tolerance.
MISMATCH_PENALTY = .05
WIDTH_MATCH, WIDTH_MISMATCH = "width_match", "width_mismatch"


@dataclass(frozen=True)
class Pair:
    right: Edge
    left: Edge
    shift_m: float
    width_error_m: float
    score: float
    kind: str = WIDTH_MATCH


def features(strip):
    gray = cv2.cvtColor(strip.image, cv2.COLOR_RGB2GRAY)
    if min(gray.shape) < 8:
        raise ValueError("The road-aligned raster is too small.")
    normalized = cv2.createCLAHE(clipLimit=1.6, tileGridSize=(8, 8)).apply(gray)
    smooth = cv2.GaussianBlur(normalized, (3, 3), .6)
    gx = np.abs(cv2.Scharr(smooth, cv2.CV_32F, 1, 0))
    gy = np.abs(cv2.Scharr(smooth, cv2.CV_32F, 0, 1))
    canny = cv2.Canny(smooth, 35, 85) != 0
    values = gray.astype(np.float32)
    mean = cv2.blur(values, (5, 5))
    variance = np.sqrt(np.maximum(cv2.blur(values**2, (5, 5)) - mean**2, 0))
    valid = cv2.erode(strip.valid.astype("uint8"), np.ones((3, 3), "uint8"),
                      borderType=cv2.BORDER_CONSTANT, borderValue=0).astype(bool)
    lab = cv2.cvtColor(strip.image, cv2.COLOR_RGB2LAB).astype(np.float32)
    return gx, gy, canny, variance, valid, lab


def extract_candidates(strip, images, column, expected, side, band=3.5):
    gx, gy, canny, variance, valid, lab = images
    spacing = strip.offsets[1] - strip.offsets[0]
    flank = max(2, round(max(.3, strip.gsd) / spacing))
    side_sign = 1 if side else -1
    # Coherent curb edges need support across nearby longitudinal samples.
    span = max(1, round(.45 / (strip.stations[1]-strip.stations[0])))
    cols = slice(max(0, column-span), min(len(strip.stations), column+span+1))
    rows = np.arange(flank, len(strip.offsets)-flank)
    inner, outer = rows-side_sign*flank, rows+side_sign*flank
    contrast = np.linalg.norm(lab[outer, cols]-lab[inner, cols], axis=2)
    texture = np.abs(variance[outer, cols]-variance[inner, cols])
    edge = gy[rows, cols]
    orientation = edge / np.maximum(np.hypot(edge, gx[rows, cols]), 1)
    paired = valid[rows, cols] & valid[inner, cols] & valid[outer, cols]
    usable = paired & (orientation > .72) & (contrast >= 9) & (edge >= 80)
    strength = edge/(edge+400)
    color = contrast/(contrast+32)
    score = np.median(np.where(usable, .53*strength + .26*color +
                              .14*canny[rows, cols] + .07*np.minimum(texture/18, 1), 0), axis=1)
    score[np.abs(strip.offsets[rows]-expected) > band] = 0
    candidates = []
    for peak in find_peaks(score, height=.27, distance=max(1, round(.2/spacing)))[0]:
        row = rows[peak]
        fractional = 0.0
        a, b, c = score[peak-1:peak+2]
        if a - 2*b + c < -1e-7:
            fractional = float(np.clip(.5*(a-c)/(a-2*b+c), -.5, .5))
        offset = float(strip.offsets[row]+fractional*spacing)
        outer_texture = float(np.median(variance[outer[peak], cols]))
        inner_texture = float(np.median(variance[inner[peak], cols]))
        label = "curb_or_verge_transition" if outer_texture > inner_texture + 2 else "visible_surface_edge"
        candidates.append(Edge(offset, float(b), float(np.median(edge[peak])),
                               float(np.median(contrast[peak])), float(np.median(texture[peak])), label))
    return sorted(candidates, key=lambda item: item.score, reverse=True)[:6]


def candidate_pairs(sides, expected, gsd, max_mismatch=MAX_WIDTH_MISMATCH_M, prior=0.0):
    """Pair one edge per side. Exact-width pairs rank first; a bounded mismatch gives a balanced midpoint.

    The midpoint shift moves both modeled BOCs together, so the supplied width is preserved even when the
    visible corridor is narrower or wider than it. Pairs beyond ``max_mismatch`` stay conflicts. ``prior`` is
    the corridor-minus-supplied gap that dominates the strip: a pair is penalized for departing from it, so a
    shadow edge that happens to sit at exactly the supplied width cannot outrank the real, wider corridor.
    """
    pairs = []
    width = expected[1]-expected[0]
    tolerance = max(.24, 1.15*gsd)
    limit = max(tolerance, max_mismatch)
    for right in sides[0]:
        for left in sides[1]:
            error = left.offset_m-right.offset_m-width
            shift = ((left.offset_m-expected[1]) + (right.offset_m-expected[0]))/2
            if left.offset_m <= right.offset_m or abs(error) > limit or abs(shift) > 3.5:
                continue
            deviation = abs(error-prior)
            score = (.60*min(right.score, left.score) + .40*(right.score+left.score)*.5
                     - .17*min(deviation, tolerance)/tolerance
                     - MISMATCH_PENALTY*max(deviation-tolerance, 0) - .035*abs(shift))
            if score >= .20:
                pairs.append(Pair(right, left, float(shift), float(error), float(score),
                                  WIDTH_MISMATCH if abs(error) > tolerance else WIDTH_MATCH))
    return sorted(pairs, key=lambda item: item.score, reverse=True)[:10]


def width_prior(results, gsd, max_mismatch=MAX_WIDTH_MISMATCH_M):
    """The corridor-minus-supplied width gap that dominates a strip, or 0 when the supplied width holds.

    A road keeps one paved width along a window, so a clear mode away from zero is the real corridor and the
    stations near zero are more likely shadow or vegetation edges that happen to match the supplied width.
    """
    tolerance = max(.24, 1.15*gsd)
    errors = np.asarray([pair.width_error_m for row in results for pair in row["pairs"][:3]])
    weights = np.asarray([pair.score**2 for row in results for pair in row["pairs"][:3]])
    if len(errors) < 12:
        return 0.0
    limit = max(tolerance, max_mismatch)
    grid = np.arange(-limit, limit+1e-9, .1)
    density = np.exp(-.5*((errors[None, :]-grid[:, None])/(tolerance/2))**2) @ weights
    peak = grid[density.argmax()]
    exact = density[np.abs(grid).argmin()]
    if abs(peak) <= tolerance or density.max() < 1.5*exact:
        return 0.0
    near = np.abs(errors-peak) <= tolerance
    return float(np.average(errors[near], weights=weights[near]))


def link_cost(previous, current, span, gsd):
    if previous is None or current is None:
        return .13 if previous is not current else .03
    change = abs(previous.shift_m-current.shift_m)
    if change > max(.50, 1.5*gsd) + span*.20:
        return 1.1 + change
    individual = abs(current.right.offset_m-previous.right.offset_m) + abs(
        current.left.offset_m-previous.left.offset_m)
    return .30*change + .065*individual + .10*abs(previous.width_error_m-current.width_error_m)


def track(strip, method="paired", *, refine_candidates=None, max_width_mismatch_m=MAX_WIDTH_MISMATCH_M):
    images = features(strip)
    results = []

    def pairing(row, prior=0.0):
        sides = row["sides"]
        if method == "local":
            # Independent cross-sections for the ordinary-edge baseline.
            sides = [values[:1] for values in sides]
        return candidate_pairs(sides, strip.expected[row["column"]], strip.gsd, max_width_mismatch_m, prior)

    for column in strip.evidence_columns:
        offsets = strip.expected[column]
        if not np.isfinite(offsets).all():
            results.append({"column": int(column), "sides": ([], []), "pairs": [], "pair": None,
                            "reason": "Outside the valid straight-approach mask."})
            continue
        sides = [extract_candidates(strip, images, column, offset, index, strip.window.search_m)
                 for index, offset in enumerate(offsets)]
        diagnostics = None
        if refine_candidates is not None:
            sides, diagnostics = refine_candidates(column, sides)
        results.append({"column": int(column), "sides": sides, "pair": None})
        results[-1]["pairs"] = pairing(results[-1])
        if diagnostics is not None:
            results[-1]["native_candidates"] = diagnostics
    prior = width_prior(results, strip.gsd, max_width_mismatch_m)
    for row in results:
        if "reason" in row:
            continue
        if prior:
            row["pairs"] = pairing(row, prior)
        row["width_prior_m"] = prior
        row["width_limit_m"] = max(max(.24, 1.15*strip.gsd), max_width_mismatch_m)
        row["reason"] = ("No two credible edges fit the recorded BOC width within the allowed mismatch."
                         if not row["pairs"] else None)
    if method in {"local", "unwrapped"}:
        for row in results:
            if row["pairs"]:
                row["pair"] = row["pairs"][0]
        return results
    back, history = [], []
    costs = None
    prior = None
    for row in results:
        states = [*row["pairs"], None]
        emission = np.asarray([-item.score if item else -.16 for item in states])
        if prior is not None:
            span = strip.stations[row["column"]]-strip.stations[prior[0]]
            transitions = np.asarray([[link_cost(old, new, span, strip.gsd) for new in states]
                                      for old in prior[1]])
            table = costs[:, None] + transitions
            solution = table.argmin(axis=0)
            back.append(solution)
            costs = emission + table[solution, np.arange(len(states))]
        else:
            costs = emission
            back.append(None)
        history.append(states)
        prior = row["column"], states
    index = int(costs.argmin())
    for station in reversed(range(len(results))):
        row = results[station]
        row["pair"] = history[station][index]
        if row["pair"] is None and row["reason"] is None:
            row["reason"] = "Paired boundary path is weak or discontinuous."
        if back[station] is not None:
            index = int(back[station][index])
    return results


def describe_candidates(values):
    return [asdict(value) for value in values]
