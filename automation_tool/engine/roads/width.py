"""Resolve documented and explicitly assumed road widths."""
from dataclasses import dataclass, replace
import re

FEET_TO_METRES = 0.3048


@dataclass(frozen=True)
class RoadWidth:
    width_m: float | None
    width_source: str
    width_status: str
    geometry_source: str = "osm_centerline"
    method: str = "width_attribute"
    confidence: str = "unverified"
    limitations: str = "Verify physical edges independently."
    requires_verification: bool = True


def parse_width(value):
    text = str(value).strip().lower()
    imperial = re.fullmatch(r"""(\d+)\s*'\s*(\d+(?:\.\d+)?)\s*"?""", text)
    if imperial:
        feet, inches = map(float, imperial.groups())
        if inches >= 12:
            raise ValueError("Inches must be below 12")
        width = (feet + inches / 12) * FEET_TO_METRES
    else:
        match = re.fullmatch(r"(\d+(?:\.\d+)?|\.\d+)\s*(m|metres?|meters?|ft|feet|foot|')?", text)
        if not match:
            raise ValueError("Use a positive width in metres or feet")
        number, unit = match.groups()
        width = float(number) * (FEET_TO_METRES if unit in {"ft", "feet", "foot", "'"} else 1)
    if not 0 < width < float("inf"):
        raise ValueError("Width must be positive and finite")
    return width


def resolve_width(tags, *, survey=None, manual=None, estimate=None):
    for source, status, value in (
        ("survey", "survey_width", survey), ("manual", "assumed", manual)
    ):
        if value is not None:
            return RoadWidth(parse_width(value), source, status)
    for tag, source, status in (
        ("width", "osm_width", "mapped"), ("overture_width", "overture_width", "mapped"),
        ("est_width", "osm_est_width", "estimated")
    ):
        value = tags.get(tag)
        if value is None or str(value).lower() in {"nan", "<na>", "none"}:
            continue
        try:
            widths = {parse_width(part) for part in str(value).split(";")}
        except ValueError:
            return RoadWidth(None, source, "invalid")
        if len(widths) != 1:
            return RoadWidth(None, source, "conflicting")
        return RoadWidth(widths.pop(), source, status)
    if estimate is not None:
        return RoadWidth(parse_width(estimate), "visualization_default", "estimated")
    return RoadWidth(None, "none", "missing")


class RoadWidthEstimator:
    """Prefer source attributes, then apply preliminary POC assumptions."""

    DEFAULTS = {
        "motorway": 7.2, "trunk": 7.0, "primary": 7.0, "secondary": 6.5,
        "tertiary": 6.0, "residential": 5.5, "unclassified": 5.0,
        "service": 3.5, "living_street": 4.5, "track": 3.0,
        "pedestrian": 3.0, "cycleway": 2.0, "footway": 1.5,
        "path": 1.5, "steps": 1.5,
    }

    def resolve(self, tags, *, planning_defaults=True, **overrides):
        evidence = resolve_width(tags, **overrides)
        source = ("overture_centerline" if tags.get("source") == "Overture Maps"
                  else "osm_centerline")
        status = evidence.width_status
        if status in {"invalid", "conflicting"} and evidence.width_source == "osm_width":
            mapped = resolve_width({"overture_width": tags.get("overture_width")})
            if mapped.width_status == "mapped" and 0.5 <= mapped.width_m <= 60:
                return replace(mapped, geometry_source=source, method="overture_width",
                               confidence="moderate",
                               limitations=f"OSM width was {status}. Verify physical edges independently.")
        if evidence.width_m is not None:
            if 0.5 <= evidence.width_m <= 60:
                return replace(evidence, geometry_source=source, method=evidence.width_source,
                               confidence="moderate" if status == "mapped" else "low")
            status = "implausible"
        if not planning_defaults:
            if evidence.width_m is not None:
                return RoadWidth(None, evidence.width_source, status, geometry_source=source,
                                 limitations="The supplied width is outside the supported range.")
            return replace(evidence, geometry_source=source)
        highway = str(tags.get("highway")).removesuffix("_link")
        width = self.DEFAULTS.get(highway)
        method = "road_class_default"
        lanes = str(tags.get("lanes"))
        if width is not None and width >= 3.5 and re.fullmatch(r"[1-9]|1[0-6]", lanes):
            width = int(lanes) * 3.2
            method = "lane_count_times_3.2_m"
        return RoadWidth(width, "planning_assumptions" if width is not None else "none",
                         "estimated" if width is not None else status, source,
                         method if width is not None else "unresolved",
                         "low" if width is not None else "unavailable",
                         f"Source width status: {status}. Verify local road dimensions.")
