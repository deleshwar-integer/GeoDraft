"""Clip original parcel edges to the DA without inventing property edges at the cut."""
import json

import geopandas as gpd
from shapely.geometry import MultiLineString, Point
from engine.sources.parcels.address import property_address


def saved_parcel_lines(folder, boundary):
    """The parcel lines of a saved run inside ``boundary``, from the original outlines when the run kept them."""
    source = folder / "parcel_source.geojson"
    if not source.is_file():
        source = folder / "parcels.geojson"
    features = json.loads(source.read_text(encoding="utf-8"))["features"]
    return parcel_lines(gpd.GeoDataFrame.from_features(features, crs=4326) if features
                        else gpd.GeoDataFrame(geometry=[], crs=4326), boundary)


def parcel_lines(frame, boundary):
    if frame.empty:
        return gpd.GeoDataFrame(geometry=[], crs=4326)
    area = boundary.to_crs(4326).union_all()
    rows = []
    def lines(geometry):
        if geometry.is_empty:
            return []
        if geometry.geom_type in {"LineString", "LinearRing"}:
            return [geometry] if geometry.length > 0 else []
        if geometry.geom_type in {"MultiLineString", "GeometryCollection"}:
            return [line for part in geometry.geoms for line in lines(part)]
        return []
    for _, row in frame.to_crs(4326).iterrows():
        original = row.geometry
        edges = original.boundary if original.geom_type in {"Polygon", "MultiPolygon"} else original
        parts = lines(edges.intersection(area))
        if not parts:
            continue
        item = row.to_dict()
        address_data = property_address(item.get("address"), item.get("house_number"))
        if item.get("house_number_source") in {"source_field", "parsed_site_address"}:
            address_data["house_number_source"] = item["house_number_source"]
        item.update(address_data)
        if original.geom_type in {"Polygon", "MultiPolygon"}:
            interior = original.intersection(area)
            if interior.geom_type in {"MultiPolygon", "GeometryCollection"}:
                polygons = [part for part in interior.geoms if part.geom_type in {"Polygon", "MultiPolygon"} and part.area > 0]
                interior = max(polygons, key=lambda part: part.area) if polygons else interior
            if interior.area > 0:
                anchor = interior.representative_point()
                item["label_lon"], item["label_lat"] = anchor.x, anchor.y
            else:
                item["label_lon"], item["label_lat"] = None, None
        else:
            try:
                anchor = Point(float(item.get("label_lon")), float(item.get("label_lat")))
                if anchor.is_empty or not area.covers(anchor):
                    item["label_lon"], item["label_lat"] = None, None
            except (ValueError, TypeError):
                item["label_lon"], item["label_lat"] = None, None
        item["geometry"] = parts[0] if len(parts) == 1 else MultiLineString(parts)
        item["display_geometry"] = "Original parcel edges clipped to the DA; DA cuts are not property edges"
        rows.append(item)
    return gpd.GeoDataFrame(rows, crs=4326) if rows else gpd.GeoDataFrame(geometry=[], crs=4326)
