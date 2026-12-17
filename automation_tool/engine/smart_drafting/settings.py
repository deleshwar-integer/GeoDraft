"""Limits used by the analysis, with the range an engineer may set each one to."""
from dataclasses import dataclass, fields

from engine.boundary.core import BoundaryError, finite_number

LIMITS = {
    "endpoint_gap_m": (0.001, 5.0), "overshoot_m": (0.001, 10.0), "duplicate_m": (0.0001, 0.1),
    "outlier_m": (0.01, 5.0), "redundant_tolerance_m": (0.0005, 0.5), "curve_gap_m": (0.005, 2.0),
    "width_tolerance_m": (0.005, 1.0), "placement_tolerance_m": (0.01, 5.0), "max_displacement_m": (0.01, 10.0),
    "corner_angle_deg": (5.0, 90.0), "tangent_break_deg": (0.1, 20.0), "influence_m": (1.0, 200.0),
}


@dataclass(frozen=True)
class Settings:
    endpoint_gap_m: float = 0.9
    overshoot_m: float = 3.0
    duplicate_m: float = 0.005
    outlier_m: float = 0.15
    redundant_tolerance_m: float = 0.01
    curve_gap_m: float = 0.1
    width_tolerance_m: float = 0.06
    placement_tolerance_m: float = 0.15
    max_displacement_m: float = 1.524
    corner_angle_deg: float = 25.0
    tangent_break_deg: float = 2.0
    influence_m: float = 15.24


def read_settings(values) -> Settings:
    if values is None:
        return Settings()
    known = {field.name for field in fields(Settings)}
    if not isinstance(values, dict) or set(values) - known:
        raise BoundaryError("invalid_drafting_settings", "Send only supported analysis settings.", 400)
    for name, value in values.items():
        low, high = LIMITS[name]
        if not finite_number(value) or not low <= value <= high:
            raise BoundaryError("invalid_drafting_settings", f"{name} must be between {low:g} and {high:g}.", 400)
    return Settings(**{name: float(value) for name, value in values.items()})
