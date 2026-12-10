"""Contextual checks on original pixels for experimental BOC evidence."""
from collections import Counter

import cv2
import numpy as np


def context_flags(strip, rows, maps):
    """Flag confounders using pixels on both sides of the detected curb."""
    lab = cv2.cvtColor(strip.image, cv2.COLOR_RGB2LAB).astype(np.float32)
    surface = maps["surface"]
    ndvi = strip.ndvi
    diagnostics = {}
    counts = Counter()
    for row in rows:
        j = row["column"]
        expected = strip.expected[j]
        if not np.isfinite(expected).all():
            continue
        selected = row["pair"]
        right, left = (
            (selected.right, selected.left) if selected else
            tuple(edges[0] if edges and edges[0].score >= .55 else None for edges in row["sides"])
        )
        flags = set()
        evidence = []
        for side, edge in ((-1, right), (1, left)):
            if edge is None:
                continue
            relative = side * (strip.offsets-edge.offset_m)
            inside = (relative >= -1.15) & (relative <= -.35) & strip.valid[:, j]
            outside = (relative >= .35) & (relative <= 1.15) & strip.valid[:, j]
            if not inside.any() or not outside.any():
                continue
            color_in, color_out = np.median(lab[inside, j], axis=0), np.median(lab[outside, j], axis=0)
            pixels = np.flatnonzero(inside)
            rgb = strip.image[pixels, j].astype(np.int16)
            vegetation = float(np.mean(2*rgb[:, 1]-rgb[:, 0]-rgb[:, 2] > 24))
            if ndvi is not None:
                spectral = ndvi[inside, j]
                known = np.isfinite(spectral)
                if known.any():
                    vegetation = float(np.mean(spectral[known] > .25))
            surface_values = surface[inside, j] if surface is not None else np.empty(0)
            surface_values = surface_values[np.isfinite(surface_values)]
            interior_similarity = float(np.median(surface_values)) if len(surface_values) else None
            boundary_index = np.argmin(abs(strip.offsets-edge.offset_m))
            strength = maps["boundary"][boundary_index, j]
            gsd_limit = strip.gsd <= .40
            if vegetation > .65 and (interior_similarity is None or interior_similarity < .40):
                flags.add("vegetation_on_interior")
            if (gsd_limit and surface is not None and interior_similarity is not None
                    and interior_similarity < .10 and np.isfinite(strength) and strength < .10):
                flags.add("surface_boundary_conflict")
            chroma = float(np.linalg.norm(color_in[1:]-color_out[1:]))
            brightness = float(color_in[0]-color_out[0])
            if abs(brightness) > 23 and chroma < 7:
                mid = (np.abs(relative) <= .25) & strip.valid[:, j]
                if mid.any() and np.median(lab[mid, j, 0]) > max(color_in[0], color_out[0]) + 12:
                    flags.add("bright_marking_candidate")
                elif min(color_in[0], color_out[0]) < 85:
                    flags.add("shadow_candidate")
            evidence.append({"side": "right" if side < 0 else "left", "offset_m": edge.offset_m,
                             "surface_interior_similarity": interior_similarity,
                             "native_vegetation_fraction": vegetation,
                             "across_luminance_delta": brightness, "across_chroma_delta": chroma,
                             "structural_strength": float(strength) if np.isfinite(strength) else None})
        if right is not None and left is not None:
            error = left.offset_m - right.offset_m - (expected[1]-expected[0])
            if error > max(.8, 2 * strip.gsd):
                flags.add("widened_corridor_candidate")
        diagnostics[j] = {"flags": sorted(flags), "candidate_context": evidence}
        counts.update(flags)
    # Widening bracketed by normal width suggests a driveway/opening rather than a width revision.
    ordered = list(diagnostics)
    for index, j in enumerate(ordered):
        if "widened_corridor_candidate" not in diagnostics[j]["flags"]:
            continue
        before = [k for k in ordered[max(0, index-6):index]
                  if diagnostics[k]["candidate_context"] and "widened_corridor_candidate" not in diagnostics[k]["flags"]]
        after = [k for k in ordered[index+1:index+7]
                 if diagnostics[k]["candidate_context"] and "widened_corridor_candidate" not in diagnostics[k]["flags"]]
        if before and after:
            diagnostics[j]["flags"].append("possible_driveway_opening")
            counts["possible_driveway_opening"] += 1
    return diagnostics, dict(counts)


BLOCKERS = {"vegetation_on_interior", "surface_boundary_conflict", "bright_marking_candidate",
            "shadow_candidate", "possible_driveway_opening"}


def context_allows_review(context):
    """Suppress supplemental geometry when original-image context conflicts with the local edge."""
    return not (BLOCKERS & set(context.get("flags", ())))
