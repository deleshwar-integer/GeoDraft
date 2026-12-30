"""Read public ArcGIS polygon layers using spatial ID queries and bounded batches."""
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import time
from uuid import uuid4

import requests
from shapely.geometry import shape, MultiPolygon
from shapely.geometry.polygon import orient
from shapely.errors import ShapelyError

from engine.common.paths import PROJECT_ROOT
from engine.sources.parcels.address import property_address, text


class ParcelError(RuntimeError):
    pass


def request_json(url, params, *, post=False):
    try:
        reply = (requests.post(url, data=params, timeout=(8, 25), allow_redirects=False) if post
                 else requests.get(url, params=params, timeout=(8, 25), allow_redirects=False))
        if reply.status_code != 200:
            raise ParcelError(f"Parcel service returned HTTP {reply.status_code}.")
        body = reply.json()
    except (requests.RequestException, ValueError):
        raise ParcelError("Parcel service is unreachable or returned invalid JSON.") from None
    if not isinstance(body, dict):
        raise ParcelError("Parcel service returned an invalid response.")
    if body.get("error"):
        code = body["error"].get("code", "unknown") if isinstance(body["error"], dict) else "unknown"
        raise ParcelError(f"Parcel service rejected the query (code {code}).")
    return body


def esri_polygon(area):
    parts = area.geoms if area.geom_type == "MultiPolygon" else [area]
    rings = []
    for part in parts:
        polygon = orient(part, sign=-1)
        rings.append(list(polygon.exterior.coords))
        rings.extend(list(ring.coords) for ring in polygon.interiors)
    return json.dumps({"rings": rings, "spatialReference": {"wkid": 4326}})


def counties_for(area):
    body = request_json(
        "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/1/query",
        {"f": "geojson", "where": "1=1", "geometry": ",".join(map(str, area.bounds)),
         "geometryType": "esriGeometryEnvelope", "inSR": 4326, "outSR": 4326,
         "spatialRel": "esriSpatialRelIntersects", "outFields": "GEOID,STATE,NAME", "returnGeometry": "true"})
    if body.get("type") != "FeatureCollection" or not isinstance(body.get("features"), list) or body.get("exceededTransferLimit"):
        raise ParcelError("County lookup returned incomplete or invalid geography.")
    result = []
    try:
        for feature in body["features"]:
            polygon = shape(feature["geometry"])
            overlap = polygon.intersection(area)
            if overlap.is_empty or overlap.area == 0:
                continue
            if overlap.geom_type == "GeometryCollection":
                polygons = [part for part in overlap.geoms if part.geom_type in {"Polygon", "MultiPolygon"}]
                from shapely.ops import unary_union
                overlap = unary_union(polygons)
            props = feature["properties"]
            geoid = str(props["GEOID"]).zfill(5)
            result.append({"geoid": geoid, "state": str(props["STATE"]).zfill(2),
                           "name": props.get("NAME", geoid), "area": overlap})
    except (KeyError, ValueError, TypeError, ShapelyError):
        raise ParcelError("County lookup returned invalid geometry.") from None
    return result


def fetch_source(source, area, limit, *, cache_dir=None, progress=None):
    """Cache exact queries for 24 hours. IDs avoid offset-pagination gaps and service caps."""
    cache_dir = Path(cache_dir) if cache_dir is not None else PROJECT_ROOT / "cache" / "parcels"
    key = sha256(("v2" + json.dumps(source, sort_keys=True) + area.wkb_hex + str(limit)).encode()).hexdigest()
    cache = cache_dir / (key + ".json")
    try:
        if time.time() - cache.stat().st_mtime < 86400:
            saved = json.loads(cache.read_text(encoding="utf-8"))
            if saved.get("version") == 2 and isinstance(saved.get("features"), list) and isinstance(saved.get("report"), dict):
                if progress:
                    progress("Using cached public parcel data.")
                return saved["features"], {**saved["report"], "cached": True}
    except (OSError, ValueError):
        pass
    if progress:
        progress("Connecting to the public parcel service.")
    metadata = request_json(source["url"], {"f": "json"})
    if metadata.get("geometryType") != "esriGeometryPolygon":
        raise ParcelError("Registered parcel source is not a polygon layer.")
    if "geojson" not in metadata.get("supportedQueryFormats", "").lower():
        raise ParcelError("Registered parcel source does not support GeoJSON queries.")
    fields = [field["name"] for field in metadata.get("fields", [])]
    oid = next((field["name"] for field in metadata.get("fields", []) if field.get("type") == "esriFieldTypeOID"), None)
    if not oid:
        raise ParcelError("Parcel source has no stable object ID field.")
    if progress:
        progress("Finding matching parcel IDs within the search area.")
    ids_reply = request_json(source["url"] + "/query", {
        "f": "json", "where": "1=1", "geometry": esri_polygon(area), "geometryType": "esriGeometryPolygon",
        "inSR": 4326, "spatialRel": "esriSpatialRelIntersects", "returnIdsOnly": "true"}, post=True)
    ids = ids_reply.get("objectIds")
    if ids is None:
        if "objectIds" in ids_reply:
            ids = []
        else:
            raise ParcelError("Parcel ID query returned no object ID list.")
    if not isinstance(ids, list) or any(type(value) is not int for value in ids):
        raise ParcelError("Parcel service returned invalid object IDs.")
    ids = sorted(set(ids))
    capped = len(ids) > limit or ids_reply.get("exceededTransferLimit") is True
    wanted = ids[:limit]
    selected_fields = [name for name in [oid, *source.get("id_fields", []), *source.get("address_fields", []), *source.get("number_fields", []), *source.get("address_components", [])] if name in fields]
    batch_size = min(200, int(metadata.get("maxRecordCount", 200)))
    if batch_size < 1:
        raise ParcelError("Parcel service has an invalid query limit.")
    features, returned_ids = [], set()
    try:
        for start in range(0, len(wanted), batch_size):
            batch = wanted[start:start + batch_size]
            if progress:
                progress(f"Downloading parcel outlines {start + 1}-{start + len(batch)} of {len(wanted)}.")
            body = request_json(source["url"] + "/query", {
                "f": "geojson", "objectIds": ",".join(map(str, batch)), "outFields": ",".join(dict.fromkeys(selected_fields)),
                "outSR": 4326, "returnGeometry": "true"}, post=True)
            if body.get("type") != "FeatureCollection" or not isinstance(body.get("features"), list):
                raise ParcelError("Parcel geometry query returned invalid GeoJSON.")
            capped = capped or body.get("exceededTransferLimit") is True
            for feature in body["features"]:
                polygon = shape(feature["geometry"])
                if polygon.is_empty or not polygon.is_valid or polygon.geom_type not in {"Polygon", "MultiPolygon"}:
                    raise ParcelError("Parcel source returned an invalid polygon.")
                props = feature.get("properties") or {}
                object_id = props.get(oid, feature.get("id"))
                if object_id not in batch:
                    raise ParcelError("Parcel source returned an unexpected object ID.")
                returned_ids.add(object_id)
                if not polygon.intersects(area):
                    continue
                parcel_id = next((str(props[name]) for name in source.get("id_fields", []) if props.get(name)), str(object_id))
                address = next((text(props.get(name)) for name in source.get("address_fields", []) if text(props.get(name))), "")
                if not address and source.get("address_components"):
                    address = " ".join(text(props.get(name)) for name in source["address_components"] if text(props.get(name)))
                number = next((text(props.get(name)) for name in source.get("number_fields", []) if text(props.get(name))), "")
                address_data = property_address(address, number)
                features.append({"type": "Feature", "geometry": feature["geometry"], "properties": {
                    "parcel_id": source["id"] + ":" + str(object_id), "parcel_number": parcel_id, **address_data,
                    "source": source["name"], "source_id": source["id"], "source_url": source["url"],
                    "attribution": source["publisher"], "retrieved_at": datetime.now(timezone.utc).isoformat(),
                    "boundary_status": "Original source polygon; not a property survey"}})
    except (KeyError, ValueError, TypeError, ShapelyError):
        raise ParcelError("Parcel source returned invalid geometry or attributes.") from None
    capped = capped or returned_ids != set(wanted)
    report = {"source": source["name"], "source_url": source["url"], "attribution": source["publisher"],
              "matched_count": len(ids), "parcel_count": len(features), "cached": False,
              "status": "partial" if capped else ("success" if features else "empty"),
              "service_edit_date": metadata.get("editingInfo", {}).get("lastEditDate"),
              "coverage_note": source.get("coverage_note", "Coverage depends on publisher data availability.")}
    if features and not capped:
        try:
            cache_dir.mkdir(parents=True, exist_ok=True)
            temporary = cache.with_suffix("." + uuid4().hex + ".tmp")
            temporary.write_text(json.dumps({"version": 2, "features": features, "report": report}), encoding="utf-8")
            temporary.replace(cache)
        except OSError:
            pass  # Caching is optional; failure must not discard acquired geometry.
    return features, report
