"""Clip features and measure their ellipsoidal ground distances."""
import geopandas as gpd
from shapely.geometry.polygon import orient
from shapely.ops import unary_union

from engine.cad.crs import GEOD, WGS84, metric_crs


def _parts(geometry, dimension):
    if geometry.geom_type == "GeometryCollection":
        return [part for child in geometry.geoms for part in _parts(child, dimension)]
    types = {
        0: {"Point", "MultiPoint"},
        1: {"LineString", "MultiLineString"},
        2: {"Polygon", "MultiPolygon"},
    }
    return [geometry] if geometry.geom_type in types[dimension] else []


def clip_features(features, boundary):
    if features.crs is None or boundary.crs is None:
        raise ValueError("Both inputs must have a defined CRS")
    features = features.to_crs(4326)
    if {"osm_type", "osm_id"}.issubset(features.columns):
        identified = features[["osm_type", "osm_id"]].notna().all(axis=1)
        duplicates = features.duplicated(["osm_type", "osm_id"])
        features = features.loc[~(identified & duplicates)]
    layers = []
    mask = boundary.to_crs(4326)
    for dimension, types in (
        (0, {"Point", "MultiPoint"}),
        (1, {"LineString", "MultiLineString"}),
        (2, {"Polygon", "MultiPolygon"}),
    ):
        subset = features.loc[features.geom_type.isin(types) & features.is_valid]
        if subset.empty:
            continue
        clipped = gpd.clip(subset, mask)
        clipped.geometry = clipped.geometry.map(
            lambda geom: unary_union(_parts(geom, dimension))
        )
        layers.append(clipped.loc[~clipped.is_empty & clipped.is_valid])
    if not layers:
        return features.iloc[:0].copy()
    if len(layers) == 1:
        return layers[0]
    from pandas import concat

    return gpd.GeoDataFrame(concat(layers), geometry=features.geometry.name, crs=4326)


def geodesic_line_length(roads):
    return sum(GEOD.geometry_length(line) for geom in roads.to_crs(WGS84).geometry
               for line in _parts(geom, 1) if not line.is_empty)


def measure(boundary, roads, projected_crs=None):
    polygons = [part for geom in boundary.to_crs(WGS84).geometry
                for part in getattr(geom, "geoms", (geom,))]
    return {
        "metric_crs": (projected_crs or metric_crs(boundary)).to_string(),
        "measurement_method": "WGS84 ellipsoidal area and length",
        "boundary_area_km2": sum(abs(GEOD.geometry_area_perimeter(orient(polygon))[0])
                                 for polygon in polygons) / 1e6,
        "boundary_perimeter_m": sum(GEOD.geometry_length(polygon.boundary) for polygon in polygons),
        "mapped_road_line_length_km": geodesic_line_length(roads) / 1e3,
    }
