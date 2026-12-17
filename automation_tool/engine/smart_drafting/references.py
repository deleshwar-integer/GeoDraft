"""Reference geometry from several sources, each with its own quality. Sources are kept apart and never merged."""
import base64
import binascii
from dataclasses import dataclass, field
from datetime import datetime, timezone
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

import geopandas as gpd
import numpy as np
from pyproj import CRS
from pyproj.exceptions import CRSError
from shapely import force_2d
from shapely.geometry import LineString, Point, box, shape
from shapely.ops import unary_union

from engine.boundary.core import BoundaryError, finite_number, is_lonlat
from engine.smart_drafting.frame import WorkFrame
from engine.smart_drafting.quality import grade_imagery, grade_supplied, surface_conditions

KINDS = {"survey": "Survey", "reference": "Reference data", "derived": "Derived from imagery"}
MAX_FEATURES = 5_000
MAX_VERTICES = 100_000
MAX_SOURCES = 20
CORRIDOR_M = 12.0


@dataclass(eq=False)
class Source:
    id: str
    name: str
    kind: str
    quality: dict
    lines: list[dict] = field(default_factory=list)
    points: list[dict] = field(default_factory=list)

    @property
    def grade(self) -> str:
        return self.quality["grade"]

    def describe(self) -> dict:
        return {"id": self.id, "name": self.name, "kind": self.kind, "quality": self.quality,
                "lines": self.lines, "points": self.points}


def _features(path: Path) -> list[dict]:
    return json.loads(path.read_text(encoding="utf-8"))["features"] if path.is_file() else []


def _parts(geometry) -> list[LineString]:
    if geometry.geom_type == "LineString":
        return [geometry]
    if geometry.geom_type == "Polygon":
        return [LineString(ring.coords) for ring in (geometry.exterior, *geometry.interiors)]
    return [part for item in getattr(geometry, "geoms", ()) for part in _parts(item)]


def latest_stage_two(stage2_runs: Path, run_id: str) -> Path | None:
    """Newest finished Stage 2 result of this run."""
    reports = list((stage2_runs / run_id).glob("*/result/stage2_report.json"))
    return max(reports, key=lambda path: path.stat().st_mtime).parent if reports else None


def stage_two_source(result: Path, frame: WorkFrame, roads) -> Source | None:
    """Road edges that Stage 2 found in imagery, graded by the image they came from."""
    report = json.loads((result / "stage2_report.json").read_text(encoding="utf-8"))
    review, datasets = report.get("road_review") or {}, report.get("datasets") or []
    dataset = next((item for item in datasets if item.get("file") == review.get("source_file")), datasets[0] if datasets else None)
    if dataset is None:
        return None
    pairing = review.get("imagery_pairing") or {}
    checked = pairing.get("baseline_length_m")
    edges = {"edge_visibility": round(pairing.get("paired_length_m", 0) / checked, 3) if checked else None,
             "unsupported_length_m": pairing.get("unresolved_length_m")}
    surface = None
    if dataset.get("road_analysis_allowed") and roads:
        corridor = unary_union([road.buffer(CORRIDOR_M) for road in roads]).simplify(1)
        outline = [frame.to_lonlat(np.array(part.exterior.coords)) for part in getattr(corridor, "geoms", [corridor])]
        surface = surface_conditions(result / dataset["file"], unary_union([shape({"type": "Polygon", "coordinates": [ring.tolist()]}) for ring in outline]))
    lines = []
    if dataset.get("road_analysis_allowed"):
        for name in ("imagery_road_edge_candidates", "refined_road_edges"):
            for feature in _features(result / "roads" / f"{name}.geojson")[:MAX_FEATURES]:
                properties = feature["properties"]
                for part in _parts(shape(feature["geometry"])):
                    lines.append({"points": [list(point[:2]) for point in part.coords], "road_id": properties.get("road_id"),
                                  "side": properties.get("side"), "shift_m": properties.get("median_shift_m"), "samples": properties.get("samples")})
    name = f"Stage 2: {dataset.get('provider', 'imagery')}"
    return Source("stage2", name, "imagery", {**grade_imagery(dataset, edges, surface), "attribution": dataset.get("attribution") or None}, lines)


def field_points(folder: Path) -> list[dict]:
    """Survey points and review checkpoints of the run, for snapping."""
    points = []
    for feature in _features(folder / "plat_field_points.geojson"):
        properties = feature["properties"]
        points.append({"id": f"field:{properties.get('fid')}:{len(points)}", "label": f"Survey point {properties.get('fid')}, {properties.get('road')}",
                       "at": feature["geometry"]["coordinates"][:2], "kind": "survey"})
    for feature in _features(folder / "review_points.geojson"):
        properties = feature["properties"]
        points.append({"id": f"check:{properties.get('checkpoint_id')}", "label": f"{properties.get('kind', 'Checkpoint')}, {properties.get('road_name') or properties.get('road_id')}",
                       "at": feature["geometry"]["coordinates"][:2], "kind": "checkpoint"})
    return points


def _supplied_geometry(data: dict, projection) -> gpd.GeoSeries:
    """Read supplied points, GeoJSON or a GeoPackage into WGS84."""
    kind, content = data.get("format"), data.get("data")
    if kind == "points":
        if not isinstance(content, list) or not content or len(content) > MAX_FEATURES:
            raise BoundaryError("invalid_reference", "Send at least one reference coordinate.", 400)
        places = []
        for item in content:
            if not isinstance(item, dict):
                raise BoundaryError("invalid_reference", "Each reference coordinate needs a latitude and longitude, or a drawing X and Y.", 400)
            if is_lonlat([item.get("lng"), item.get("lat")]):
                places.append(Point(item["lng"], item["lat"]))
            elif finite_number(item.get("x")) and finite_number(item.get("y")):
                scale, (dx, dy) = projection.grid_to_drawing_scale, projection.offset
                lon, lat = projection.candidate.transformer.transform((item["x"] - dx) / scale, (item["y"] - dy) / scale, direction="INVERSE", errcheck=True)
                places.append(Point(lon, lat))
            else:
                raise BoundaryError("invalid_reference", "Each reference coordinate needs a latitude and longitude, or a drawing X and Y.", 400)
        return gpd.GeoSeries(places, crs=4326)
    if kind == "geojson":
        features = content.get("features") if isinstance(content, dict) else None
        if not isinstance(features, list) or not features:
            raise BoundaryError("invalid_reference", "Send a GeoJSON FeatureCollection with at least one feature.", 400)
        try:
            # GeoJSON is WGS84 by definition. A different CRS must be declared, not guessed.
            crs = CRS.from_user_input(data.get("crs") or 4326)
            return gpd.GeoSeries([shape(item["geometry"]) for item in features if item.get("geometry")], crs=crs).to_crs(4326)
        except (CRSError, KeyError, TypeError, ValueError, AttributeError) as error:
            raise BoundaryError("invalid_reference", "This GeoJSON or its coordinate system could not be read.", 400) from error
    if kind == "gpkg":
        try:
            raw = base64.b64decode(content, validate=True)
        except (binascii.Error, TypeError, ValueError) as error:
            raise BoundaryError("invalid_reference", "The GeoPackage did not arrive intact.", 400) from error
        with TemporaryDirectory() as scratch:
            path = Path(scratch) / "reference.gpkg"
            path.write_bytes(raw)
            try:
                frame = gpd.read_file(path, layer=data.get("layer") or None)
            except Exception as error:  # noqa: BLE001 - the GDAL driver raises several unrelated types for a bad file
                raise BoundaryError("invalid_reference", "This GeoPackage or layer could not be read.", 400) from error
        if frame.crs is None:
            raise BoundaryError("invalid_reference", "This GeoPackage layer has no coordinate system. Assign one before using it.", 400)
        return frame.geometry.dropna().to_crs(4326)
    raise BoundaryError("invalid_reference", "Choose coordinates, GeoJSON or GeoPackage.", 400)


def add_reference(folder: Path, data: dict, projection, area) -> dict:
    """Keep a reference the engineer supplied. ``area`` is the DA in WGS84, used to catch a wrong coordinate system."""
    name, kind, accuracy = data.get("name"), data.get("kind"), data.get("accuracy_m")
    if not isinstance(name, str) or not name.strip() or len(name) > 120:
        raise BoundaryError("invalid_reference", "Give the reference a name.", 400)
    if kind not in KINDS:
        raise BoundaryError("invalid_reference", "Say whether this is a survey, other reference data, or derived from imagery.", 400)
    if accuracy is not None and (not finite_number(accuracy) or not 0 < accuracy <= 1000):
        raise BoundaryError("invalid_reference", "The accuracy must be a distance in metres above zero.", 400)
    if data.get("approved") is not True:
        raise BoundaryError("reference_not_approved", "Confirm that you may use this data for drafting before you add it.", 400)
    if len(list(folder.glob("*.json"))) >= MAX_SOURCES:
        raise BoundaryError("too_many_references", "Remove a reference before adding another.", 400)
    shapes = [force_2d(item) for item in _supplied_geometry(data, projection) if item is not None and not item.is_empty]
    near = box(*area.bounds).buffer(0.02)
    if not shapes or not any(item.intersects(near) for item in shapes):
        raise BoundaryError("reference_outside_area", "None of this data is near the project area. Check its coordinate system.", 400)
    lines, points, vertices = [], [], 0
    for index, item in enumerate(shapes):
        if not item.intersects(near):
            continue
        if item.geom_type in ("Point", "MultiPoint"):
            for part in getattr(item, "geoms", [item]):
                label = data["data"][index].get("label") if data["format"] == "points" else None
                points.append({"id": f"{len(points)}", "label": str(label or f"{name.strip()} {len(points) + 1}")[:120], "at": [part.x, part.y], "kind": kind})
        for part in _parts(item):
            vertices += len(part.coords)
            lines.append({"points": [list(point) for point in part.coords], "road_id": None, "side": None, "shift_m": None, "samples": None})
    if len(lines) + len(points) > MAX_FEATURES or vertices > MAX_VERTICES:
        raise BoundaryError("reference_too_large", "Clip this reference to the project area before adding it.", 413)
    record = {"id": uuid4().hex, "name": name.strip(), "kind": kind, "added": datetime.now(timezone.utc).isoformat(timespec="microseconds"),
              "licence": str(data.get("licence") or "")[:500] or None, "quality": grade_supplied(kind, accuracy), "lines": lines, "points": points}
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{record['id']}.json").write_text(json.dumps(record), encoding="utf-8")
    return record


def supplied_sources(folder: Path) -> list[Source]:
    records = [json.loads(path.read_text(encoding="utf-8")) for path in folder.glob("*.json")] if folder.is_dir() else []
    return [Source(item["id"], item["name"], item["kind"], {**item["quality"], "licence": item["licence"], "added": item["added"]}, item["lines"],
                   [{**point, "id": f"{item['id']}:{point['id']}"} for point in item["points"]]) for item in sorted(records, key=lambda item: item["added"])]


