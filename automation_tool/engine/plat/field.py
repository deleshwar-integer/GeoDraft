"""Normalize survey observations from a GeoPackage point layer."""
from pathlib import Path

import geopandas as gpd
import pandas as pd

from engine.plat.geometry import UNIT_METRES, number

DEFAULT_COLUMNS = {
    "road": "street_name", "direction": "direction", "plat": "plat",
    "row_width": "row_width", "boc_width": "boc_width", "boc_offset": "boc_to_rl",
    "eoc_width": "eoc_width",
}
MEASUREMENTS = ("row_width", "boc_width", "boc_offset", "eoc_width")
ALIASES = {"n": "north", "s": "south", "e": "east", "w": "west",
           "rd": "road", "ln": "lane", "dr": "drive", "st": "street", "ave": "avenue"}


def road_key(name):
    words = str(name).lower().replace(".", "").split()
    return " ".join(ALIASES.get(word, word) for word in words)


def read_field(path, layer, unit, columns):
    path = Path(path)
    if path.suffix.lower() != ".gpkg":
        raise ValueError("field input must be a GeoPackage")
    layers = gpd.list_layers(path)
    if layer is None:
        if len(layers) != 1:
            raise ValueError("select --layer from: " + ", ".join(layers["name"]))
        layer = layers.iloc[0]["name"]
    frame = gpd.read_file(path, layer=layer, engine="pyogrio", fid_as_index=True)
    if frame.crs is None:
        raise ValueError(f"field layer {layer!r} has no declared CRS")
    mapped = {**DEFAULT_COLUMNS, **columns}
    if (unknown := set(columns) - DEFAULT_COLUMNS.keys()):
        raise ValueError(f"unknown field mappings: {', '.join(sorted(unknown))}")
    if mapped["road"] not in frame.columns:
        raise ValueError(f"field layer {layer!r} is missing road column {mapped['road']!r}")

    observations, issues = [], []
    original_crs = frame.crs.to_string()
    for (fid, row), (_, geographic) in zip(frame.iterrows(), frame.to_crs(4326).iterrows()):
        point = geographic.geometry
        record = {"fid": int(fid), "source": path.name, "layer": layer, "crs": original_crs,
                  "coordinate_role": "unknown", "unit": unit}
        if point is not None and not point.is_empty and point.geom_type == "Point":
            record.update(lon_lat=[number(point.x), number(point.y)],
                          source_xy=[number(row.geometry.x), number(row.geometry.y)])
        else:
            issues.append({"code": "field_point_missing", "fid": int(fid)})
        for key, column in mapped.items():
            value = row.get(column)
            if pd.isna(value) or (isinstance(value, str) and not value.strip()):
                record[key] = None
            elif key in MEASUREMENTS:
                try:
                    record[key] = number(value)
                    if record[key] < 0 or (key.endswith("_width") and record[key] == 0):
                        raise ValueError("invalid distance")
                except (ValueError, TypeError):
                    record[key] = None
                    issues.append({"code": "invalid_field_measurement", "fid": int(fid), "field": column,
                                   "raw_value": str(value)})
            else:
                record[key] = str(value).strip()
        if record["road"] is None:
            issues.append({"code": "field_road_missing", "fid": int(fid)})
        observations.append(record)
    return {"source": path.name, "layer": layer, "crs": original_crs, "unit": unit,
            "mapped_columns": {key: col for key, col in mapped.items() if col in frame.columns},
            "observations": observations, "issues": issues}


def compare(sections, field, unit, tolerance):
    """Compare only field IDs explicitly associated with reviewed sections."""
    scale = UNIT_METRES[field["unit"]] / UNIT_METRES[unit]
    observations = {record["fid"]: record for record in field["observations"]}
    known_roads = {road_key(name) for section in sections
                   for name in [section["road"], *section.get("aliases", [])]}
    used = set()
    checks = []
    for section in sections:
        aliases = {road_key(name) for name in [section["road"], *section.get("aliases", [])]}
        for fid in section.get("field_fids", []):
            if fid in used:
                raise ValueError(f"field record {fid} is assigned to multiple or duplicate section entries")
            used.add(fid)
            item = {"section": section["id"], "road": section["road"], "fid": fid}
            observation = observations.get(fid)
            width = section.get("row_width")
            if observation is None:
                item["status"] = "field_record_missing"
            elif road_key(observation["road"]) not in aliases:
                item["status"] = "road_conflict"
            elif width is None or observation["row_width"] is None:
                item["status"] = "width_missing"
            else:
                recorded = width["value"]
                measured = observation["row_width"] * scale
                delta = measured - recorded
                item.update(status="match" if abs(delta) <= tolerance else "conflict",
                            plat_width=recorded, field_width=measured, difference=delta,
                            percent_difference=100 * delta / recorded, evidence=width["evidence"])
            checks.append(item)
    unassigned = [{"fid": fid, "road": obs["road"],
                   "status": "station_assignment_missing" if road_key(obs["road"]) in known_roads else "plat_road_missing"}
                  for fid, obs in observations.items() if fid not in used]
    comparable = sum(item["status"] in {"match", "conflict"} for item in checks)
    matches = sum(item["status"] == "match" for item in checks)
    return {"unit": unit, "width_tolerance": tolerance, "records": len(observations),
            "comparable": comparable, "matches": matches,
            "width_match_percent": 100 * matches / comparable if comparable else None,
            "checks": checks, "unassigned": unassigned}
