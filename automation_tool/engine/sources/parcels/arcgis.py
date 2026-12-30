"""Read public ArcGIS polygon layers using spatial ID queries and bounded batches."""
from datetime import datetime, timezone
from hashlib import sha256
import json
import socket
from pathlib import Path
import time
from urllib.parse import urlsplit
from uuid import uuid4

import requests
from shapely.geometry import shape, MultiPolygon
from shapely.geometry.polygon import orient
from shapely.errors import ShapelyError

from engine.common.paths import PROJECT_ROOT
from engine.sources.parcels.address import property_address, text


CONNECT_TIMEOUT = 8
READ_TIMEOUT = 25
# Hosts whose default route failed but answered over IPv4; later requests start there instead of waiting again.
_ipv4_hosts = set()


class ParcelError(RuntimeError):
    """A user-facing failure. ``detail`` holds one technical line per connection attempt."""

    def __init__(self, message, detail=()):
        super().__init__(message)
        self.detail = list(detail)


def has_ipv6(host):
    try:
        return bool(socket.getaddrinfo(host, 443, socket.AF_INET6, socket.SOCK_STREAM))
    except OSError:
        return False


def send(url, params, *, post=False, ipv4=False):
    options = {"data" if post else "params": params, "timeout": (CONNECT_TIMEOUT, READ_TIMEOUT), "allow_redirects": False}
    if not ipv4:
        return requests.post(url, **options) if post else requests.get(url, **options)
    with requests.Session() as session:
        adapter = requests.adapters.HTTPAdapter()
        # An IPv4 source address cannot be bound to an IPv6 socket, so only IPv4 addresses are used.
        # This affects just this session, unlike changing urllib3's process-wide address family.
        adapter.init_poolmanager(1, 1, source_address=("0.0.0.0", 0))
        session.mount("https://", adapter)
        return session.request("POST" if post else "GET", url, **options)


def describe_failure(error, seconds):
    """Return (short reason, technical cause) without echoing raw exception text."""
    if isinstance(error, requests.exceptions.SSLError):
        return "secure connection failed", "TLS error"
    if isinstance(error, requests.exceptions.ConnectTimeout):
        return "timed out", "no answer while connecting"
    if isinstance(error, requests.exceptions.Timeout):
        # The handshake is bounded by the connect timeout, so an early read timeout means it never finished.
        return "timed out", ("connected, but the secure handshake stalled" if seconds < READ_TIMEOUT
                             else "connected, but the server sent no reply")
    if "NameResolutionError" in repr(error) or "getaddrinfo" in repr(error):
        return "server name could not be found", "DNS lookup failed"
    return "could not connect", "connection refused, reset or unreachable"


def request_json(url, params, *, post=False, step="request", notify=None):
    """Query a service, retrying once over IPv4 when the default route cannot connect or stalls."""
    host = urlsplit(url).hostname or ""
    if host in _ipv4_hosts:
        routes = [True, False]
    else:
        routes = [False, True] if has_ipv6(host) else [False]
    detail = [f"Step: {step}", f"Request: {'POST' if post else 'GET'} {url}"]
    reply = reason = None
    for position, ipv4 in enumerate(routes):
        label = "IPv4 only" if ipv4 else "default route (IPv6 or IPv4)" if len(routes) > 1 else "IPv4 (server has no IPv6 address)"
        started = time.monotonic()
        try:
            reply = send(url, params, post=post, ipv4=ipv4)
        except requests.RequestException as error:
            seconds = time.monotonic() - started
            reason, cause = describe_failure(error, seconds)
            detail.append(f"Attempt {position + 1}, {label}: {cause} after {seconds:.1f} s ({type(error).__name__})")
            if notify and position + 1 < len(routes):
                notify(f"Connection to {host}: {reason}. Retrying {'by the default route' if ipv4 else 'over IPv4'}.",
                       "warning", list(detail))
            continue
        detail.append(f"Attempt {position + 1}, {label}: HTTP {reply.status_code} after {time.monotonic() - started:.1f} s")
        if position:
            _ipv4_hosts.add(host) if ipv4 else _ipv4_hosts.discard(host)
            if notify:
                notify(f"Connected to {host} {'over IPv4' if ipv4 else 'by the default route'}.", "info", list(detail))
        break
    if reply is None:
        tried = " Tried the default route and IPv4." if len(routes) > 1 else ""
        raise ParcelError(f"Connection to {host}: {reason} during {step}.{tried}", detail)
    if reply.status_code != 200:
        raise ParcelError(f"Parcel service returned HTTP {reply.status_code} during {step}.", detail)
    try:
        body = reply.json()
    except ValueError:
        detail.append(f"Reply: {reply.headers.get('Content-Type', 'unknown type')}, {len(reply.content)} bytes, not valid JSON")
        raise ParcelError(f"{host} replied during {step}, but not with valid JSON.", detail) from None
    if not isinstance(body, dict):
        raise ParcelError("Parcel service returned an invalid response.", detail)
    if body.get("error"):
        code = body["error"].get("code", "unknown") if isinstance(body["error"], dict) else "unknown"
        raise ParcelError(f"Parcel service rejected the query (code {code}) during {step}.", detail)
    return body


def esri_polygon(area):
    parts = area.geoms if area.geom_type == "MultiPolygon" else [area]
    rings = []
    for part in parts:
        polygon = orient(part, sign=-1)
        rings.append(list(polygon.exterior.coords))
        rings.extend(list(ring.coords) for ring in polygon.interiors)
    return json.dumps({"rings": rings, "spatialReference": {"wkid": 4326}})


def counties_for(area, *, notify=None):
    body = request_json(
        "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/1/query",
        {"f": "geojson", "where": "1=1", "geometry": ",".join(map(str, area.bounds)),
         "geometryType": "esriGeometryEnvelope", "inSR": 4326, "outSR": 4326,
         "spatialRel": "esriSpatialRelIntersects", "outFields": "GEOID,STATE,NAME", "returnGeometry": "true"},
        step="county lookup", notify=notify)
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
    metadata = request_json(source["url"], {"f": "json"}, step="reading service information", notify=progress)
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
        "inSR": 4326, "spatialRel": "esriSpatialRelIntersects", "returnIdsOnly": "true"}, post=True,
        step="parcel ID search", notify=progress)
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
                "outSR": 4326, "returnGeometry": "true"}, post=True,
                step=f"outline download {start + 1}-{start + len(batch)}", notify=progress)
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
