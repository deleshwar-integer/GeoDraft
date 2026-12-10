"""Supply native curve evidence to the existing validated tangent fitter."""
import numpy as np

from engine.imagery_reference.native import NativePatch
from engine.imagery_reference.subpixel import PointRefiner


def refine_points(crs, settings, candidate, patch, points):
    native = NativePatch(candidate.id, np.moveaxis(patch.rgb, 0, -1), patch.valid, patch.affine,
                         patch.metadata["raster_crs"], patch.gsd, patch.metadata)
    refiner = PointRefiner(native, crs, settings)
    refined, evidence = [], []
    for point in points:
        normal = point - candidate.original.center
        length = np.linalg.norm(normal)
        if length <= 1e-6:
            continue
        ground, detail = refiner.refine(point, normal/length, patch.gsd, allow_curve=True)
        if settings.diagnostics:
            evidence.append(detail)
        if ground is not None:
            refined.append(ground)
    reason = None
    if len(refined) > 1:
        # A missing run should not become a fabricated continuous corner.
        gaps = np.linalg.norm(np.diff(refined, axis=0), axis=1)
        if gaps.max() > max(1.2, 4*patch.gsd):
            reason = "Refined curb-return evidence contains an unsupported gap."
    record = {"examined": len(points), "accepted": len(refined), "reason": reason}
    if settings.diagnostics:
        record["estimates"] = evidence
    return np.asarray(refined).reshape(-1, 2), record
