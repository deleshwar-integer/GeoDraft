"""Validate polygonal inputs and normalize them to WGS84 GeoJSON."""
from dataclasses import dataclass
import json
from math import isfinite
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

import geopandas as gpd
from pyproj import CRS, Transformer
from pyproj.exceptions import ProjError
from shapely import transform
from shapely.errors import ShapelyError
from shapely.geometry import Polygon, mapping, shape
from shapely.geometry.polygon import orient


class BoundaryError(ValueError):
    def __init__(self, code: str, message: str, http_status: int = 422):
        super().__init__(message)
        self.code = code
        self.http_status = http_status


@dataclass(frozen=True)
class BoundaryZone:
    polygon: Polygon
    properties: dict
    source_crs: str | tuple[str, ...] = "EPSG:4326"


def finite_number(value: object) -> bool:
    return type(value) in (int, float) and abs(value) <= 1e308 and isfinite(value)


def is_lonlat(pair: object) -> bool:
    return (isinstance(pair, (list, tuple)) and len(pair) == 2
            and all(finite_number(value) for value in pair)
            and abs(pair[0]) <= 180 and abs(pair[1]) <= 90)


def validate_polygon(geometry) -> None:
    if geometry.is_empty or not geometry.is_valid or geometry.area <= 0:
        raise BoundaryError("invalid_geometry", "Boundary geometry is empty or invalid.")
    for polygon in getattr(geometry, "geoms", (geometry,)):
        for ring in (polygon.exterior, *polygon.interiors):
            if any(not is_lonlat(point[:2]) for point in ring.coords):
                raise BoundaryError("invalid_geometry", "Use valid WGS84 longitude/latitude coordinates.")
            coordinates = list(ring.coords)
            if any(abs(a[0] - b[0]) > 180 for a, b in zip(coordinates, coordinates[1:])):
                raise BoundaryError("invalid_geometry", "Split rings at the antimeridian before uploading.")


def parse_geojson(content: bytes) -> list[BoundaryZone]:
    try:
        def reject_constant(value):
            raise ValueError(value)

        document = json.loads(content.decode("utf-8-sig"), parse_constant=reject_constant)
        if not isinstance(document, dict):
            raise ValueError
        crs = CRS.from_epsg(4326)
        if "crs" in document:
            definition = document["crs"]
            if definition["type"] != "name":
                raise ValueError
            crs = CRS.from_user_input(definition["properties"]["name"])
        if not (crs.is_projected or crs.is_geographic):
            raise BoundaryError("invalid_source_crs", "The boundary CRS must describe geographic or projected horizontal coordinates.")
        project = Transformer.from_crs(crs, 4326, always_xy=True, allow_ballpark=False)
        kind = document.get("type")
        if kind == "FeatureCollection":
            features = document["features"]
            if not isinstance(features, list):
                raise ValueError
        elif kind == "Feature":
            features = [document]
        else:
            features = [{"type": "Feature", "geometry": document}]
        if not features:
            raise BoundaryError("invalid_geojson", "Boundary has no geometries.")
        zones = []
        for feature in features:
            if feature["type"] != "Feature":
                raise ValueError
            item = feature["geometry"]
            if (not isinstance(item, dict) or not isinstance(item.get("type"), str)
                    or item["type"] not in ("Polygon", "MultiPolygon")):
                if isinstance(item, dict) and item.get("type") in (
                    "Point", "MultiPoint", "LineString", "MultiLineString"
                ):
                    continue
                raise BoundaryError("invalid_geometry", "Boundary must contain Polygon or MultiPolygon geometries.")
            coordinates = item["coordinates"]
            polygons = [coordinates] if item["type"] == "Polygon" else coordinates
            if not polygons or any(not polygon for polygon in polygons):
                raise BoundaryError("invalid_geometry", "Boundary geometry is empty or invalid.")
            for polygon in polygons:
                for ring in polygon:
                    if len(ring) < 4 or ring[0] != ring[-1]:
                        raise BoundaryError("invalid_geometry", "Boundary polygon rings must be closed with at least four positions.")
                    if any(not isinstance(point, list) or len(point) not in (2, 3)
                           or not all(finite_number(value) for value in point) for point in ring):
                        raise BoundaryError("invalid_geometry", "Boundary positions must contain finite numeric coordinates.")
            geometry = shape(item)
            if geometry.is_empty or not geometry.is_valid:
                raise BoundaryError("invalid_geometry", "Boundary geometry is empty or invalid.")
            if crs.equals(CRS.from_epsg(4326), ignore_axis_order=True):
                if any(not is_lonlat(point[:2]) for polygon in getattr(geometry, "geoms", (geometry,))
                       for ring in (polygon.exterior, *polygon.interiors) for point in ring.coords):
                    raise BoundaryError("invalid_geometry",
                                        "GeoJSON defaults to WGS84 longitude/latitude. Declare the source CRS for projected coordinates.")
                validate_polygon(geometry)
            geometry = transform(geometry, lambda *xy: project.transform(*xy, errcheck=True),
                                 include_z=geometry.has_z, interleaved=False)
            validate_polygon(geometry)
            properties = feature.get("properties")
            if properties is None:
                properties = {}
            if not isinstance(properties, dict):
                raise ValueError
            # Reject property numbers that overflowed during JSON decoding.
            json.dumps(properties, allow_nan=False)
            source = crs.to_string()
            if "crs" not in document and (provenance := properties.get("boundary_input_crs")):
                if isinstance(provenance, str):
                    source = CRS.from_user_input(provenance).to_string()
                elif isinstance(provenance, list) and all(isinstance(item, str) for item in provenance):
                    source = tuple(CRS.from_user_input(item).to_string() for item in provenance)
            zones.extend(BoundaryZone(polygon, properties, source)
                         for polygon in getattr(geometry, "geoms", (geometry,)))
        if not zones:
            raise BoundaryError("invalid_geometry", "Upload a closed area as a Polygon or MultiPolygon.")
        return zones
    except BoundaryError:
        raise
    except (KeyError, ValueError, TypeError, IndexError, AttributeError,
            OverflowError, RecursionError, ProjError, ShapelyError) as exc:
        raise BoundaryError("invalid_geojson", "Invalid boundary GeoJSON or unsupported CRS declaration.") from exc


def normalize(zones: list[BoundaryZone], source_type: str) -> dict:
    return {"type": "FeatureCollection", "features": [
        {"type": "Feature",
         "properties": {**zone.properties, "source_type": source_type, "zone_id": f"zone_{index}",
                        "boundary_input_crs": zone.source_crs},
         "geometry": mapping(orient(zone.polygon, sign=1.0))}
        for index, zone in enumerate(zones, 1)
    ]}


def load_boundary(file_path):
    path = Path(file_path)
    if not path.is_file():
        raise ValueError(f"Boundary file does not exist: {path}")
    return boundary_frame(parse_geojson(path.read_bytes()))


def boundary_frame(zones, supplied_base=None):
    frame = gpd.GeoDataFrame(geometry=[zone.polygon for zone in zones], crs=4326)
    result = gpd.GeoDataFrame(geometry=[frame.union_all()], crs=4326)
    anchors = [supplied_base] if supplied_base is not None else [
        zone.properties["cad_base_point"] for zone in zones if "cad_base_point" in zone.properties
    ]
    base_source = "provided"
    if not anchors:
        point = result.geometry.iloc[0].representative_point()
        anchors = [[point.x, point.y]]
        base_source = "boundary_reference"
    elif supplied_base is None and all(zone.properties.get("base_point_source") == "boundary_reference"
                                       for zone in zones):
        base_source = "boundary_reference"
    first = anchors[0]
    if (not is_lonlat(first) or abs(first[1]) >= 90
            or any(anchor != first for anchor in anchors)):
        raise BoundaryError("invalid_base_point", "Supply one consistent WGS84 CAD base point.")
    result["cad_base_point"] = [[float(value) or 0.0 for value in first]]
    result["base_point_source"] = [base_source]
    sources = sorted({crs for zone in zones for crs in (
        (zone.source_crs,) if isinstance(zone.source_crs, str) else zone.source_crs
    )})
    result["boundary_input_crs"] = [sources[0] if len(sources) == 1 else sources]
    result["geo_base_point"] = [geographic_base_point(first, base_source)]
    return result


def geographic_base_point(coordinates, origin="provided"):
    lon, lat = (float(value) or 0.0 for value in coordinates)
    return {
        "id": str(uuid5(NAMESPACE_URL, f"telecom-gis:base-point:{lon!r},{lat!r}")),
        "label": "BP-001",
        "longitude": lon,
        "latitude": lat,
        "source_crs": "EPSG:4326",
        "origin": origin,
    }
