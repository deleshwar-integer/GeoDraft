"""Find candidate datasets and clip reviewed road edges to their mapped coverage."""
import re

import geopandas as gpd
import requests
from shapely import get_coordinates
from shapely.errors import ShapelyError
from shapely.geometry import shape
from shapely.ops import unary_union

from engine.boundary.core import BoundaryError, is_lonlat
from engine.roads.processor import _parts

CATALOG = "https://www.arcgis.com/sharing/rest/search"
CATALOG_TERMS = {
    "road_edge": ('"edge of pavement"', '"pavement edge"', '"road edge"', '"curb line"', 'planimetric'),
    "imagery": ('orthoimagery', 'orthophoto', 'orthophotography'),
}


def find_sources(boundary):
    """Return public catalog leads whose published extents intersect the DA bbox."""
    bbox = ",".join(map(str, boundary.to_crs(4326).total_bounds))
    result = {}
    for category, terms in CATALOG_TERMS.items():
        query = "title:(" + " OR ".join(terms) + ")"
        try:
            response = requests.get(CATALOG, params={"q": query, "bbox": bbox, "f": "json",
                                                      "num": 50}, timeout=8)
            response.raise_for_status()
            items = response.json()["results"]
        except (requests.RequestException, ValueError, KeyError):
            result[category] = {"status": "unavailable", "candidates": []}
            continue
        candidates = []
        for item in items:
            item_id = item.get("id", "")
            extent = item.get("extent")
            title = item.get("title", "")
            if not re.fullmatch(r"[0-9a-f]{32}", item_id) or not extent:
                continue
            words = re.sub(r"[^\w]+", " ", title.lower())
            if not any(term.strip('"') in words for term in terms):
                continue
            if len(extent) != 2 or not all(is_lonlat(corner) for corner in extent):
                continue
            (west, south), (east, north) = extent
            if east - west >= 359 or north - south >= 179:
                continue
            if category == "imagery" and set(words.split()) & {"ndvi", "infrared", "cir"}:
                continue
            years = re.findall(r"\b(?:19|20)\d{2}\b", words)
            recency = 9999 if "latest" in words.split() else max(map(int, years), default=0)
            candidates.append({
                "title": title, "publisher": item.get("owner"), "type": item.get("type"),
                "recency": recency,
                "url": f"https://www.arcgis.com/home/item.html?id={item_id}",
                "extent_size": abs(east - west) * abs(north - south),
            })
        candidates.sort(key=lambda item: (-item["recency"] if category == "imagery" else 0,
                                          item["extent_size"]))
        for candidate in candidates:
            del candidate["recency"]
            del candidate["extent_size"]
        result[category] = {"status": "candidates_found" if candidates else "no_candidates",
                            "candidates": candidates[:5]}
    result["imagery"]["reference"] = {
        "title": "Esri World Imagery (reference coverage)",
        "url": "https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9",
    }
    return result


def load_evidence(document, crs, mask):
    """Load WGS84 coverage polygons and surveyed or digitized edge lines."""
    def error(message):
        return BoundaryError("invalid_road_edge_evidence", message)

    if not isinstance(document, dict) or document.get("type") != "FeatureCollection":
        raise error("Road edge evidence must be a WGS84 GeoJSON FeatureCollection.")
    if "crs" in document or not isinstance(document.get("features"), list):
        raise error("Export road edge evidence as RFC 7946 GeoJSON (WGS84 longitude, latitude).")

    coverage, edges = [], []
    for index, feature in enumerate(document["features"], 1):
        try:
            if feature["type"] != "Feature" or feature["geometry"]["type"] not in {
                "Polygon", "MultiPolygon", "LineString", "MultiLineString",
            }:
                raise ValueError
            geom = shape(feature["geometry"])
            if (geom.is_empty or not geom.is_valid
                    or not all(is_lonlat((float(x), float(y))) for x, y in get_coordinates(geom))):
                raise ValueError
        except (AttributeError, KeyError, TypeError, ValueError, ShapelyError) as exc:
            raise error(f"Feature {index} must be a valid WGS84 coverage polygon or edge line.") from exc
        if geom.geom_type in {"Polygon", "MultiPolygon"}:
            coverage.append(geom)
            continue
        properties = feature.get("properties")
        if not isinstance(properties, dict):
            raise error(f"Edge feature {index} requires source and source_type properties.")
        source = properties.get("source")
        source_type = properties.get("source_type")
        if not isinstance(source, str) or not source.strip() or source_type not in ("survey", "agency", "imagery"):
            raise error(f"Edge feature {index} requires a source name and source_type of survey, agency or imagery.")
        edges.append({"geometry": geom, "edge_id": f"observed_edge_{index}", "source": source.strip(),
                      "source_type": source_type})

    if not coverage or not edges:
        raise error("Include coverage polygons and pavement-edge lines in the same GeoJSON.")
    covered = unary_union(_parts(gpd.GeoSeries(coverage, crs=4326).to_crs(crs).union_all()
                                 .intersection(mask), 2))
    projected = gpd.GeoDataFrame(edges, crs=4326).to_crs(crs)
    clipped = []
    for row in projected.to_dict("records"):
        geometry = unary_union(_parts(row["geometry"].intersection(covered), 1))
        if not geometry.is_empty:
            clipped.append(dict(row, geometry=geometry))
    parts = getattr(covered, "geoms", (covered,))
    edge_union = unary_union([row["geometry"] for row in clipped])
    if not clipped or any(part.intersection(edge_union).length == 0 for part in parts):
        raise error("Each coverage area inside the DA must contain part of a supplied edge line.")
    return covered, clipped
