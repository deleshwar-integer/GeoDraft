"""Optional, bounded Regrid parcel acquisition. Credentials stay on the server."""
import os

import geopandas as gpd
from dotenv import dotenv_values
import requests
from shapely.geometry import mapping, shape
from shapely.errors import ShapelyError
from engine.sources.parcels.address import property_address

from engine.common.paths import PROJECT_ROOT


class RegridError(RuntimeError):
    pass


def settings():
    config = {**dotenv_values(PROJECT_ROOT / ".env", encoding="utf-8-sig"), **os.environ}
    return config


def fetch_parcels(boundary, token, limit=100):
    """Return original parcel polygons intersecting the DA, plus coverage metadata.

    One request only: hitting the cap is explicitly incomplete, never silently paginated.
    """
    if not token:
        raise RegridError("Regrid API key is missing.")
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 1000:
        raise RegridError("Regrid parcel limit must be an integer from 1 to 1000.")
    area = boundary.to_crs(4326).union_all()
    if area.is_empty or not area.is_valid or area.geom_type not in {"Polygon", "MultiPolygon"}:
        raise RegridError("Regrid requires a valid polygon boundary.")
    if boundary.to_crs(6933).area.sum() > 80 * 2589988.110336:
        raise RegridError("Regrid area search is limited to 80 square miles; use a smaller DA.")
    params = {"limit": limit, "return_geometry": "true", "return_parcels": "true",
              "return_matched_buildings": "false", "return_matched_addresses": "false",
              "return_enhanced_ownership": "false", "return_zoning": "false"}
    try:
        response = requests.post(
            "https://app.regrid.com/api/v2/parcels/area", params=params,
            headers={"x-regrid-token": token, "Accept": "application/json"},
            json={"geojson": mapping(area)}, timeout=(10, 60), allow_redirects=False,
        )
    except requests.RequestException:
        raise RegridError("Regrid request failed or timed out.") from None
    if response.status_code != 200:
        raise RegridError(f"Regrid returned HTTP {response.status_code}; check key, plan, coverage and quota.")
    try:
        body = response.json()
        collection = body.get("parcels", body)
        if collection.get("type") != "FeatureCollection" or not isinstance(collection.get("features"), list):
            raise ValueError()
        features = collection["features"]
        rows, seen = [], set()
        for feature in features:
            geometry = shape(feature["geometry"])
            if geometry.geom_type not in {"Polygon", "MultiPolygon"} or not geometry.is_valid or geometry.is_empty:
                raise ValueError()
            props = feature.get("properties") or {}
            fields = props.get("fields") or {}
            parcel_id = props.get("ll_uuid") or fields.get("ll_uuid") or props.get("path") or str(feature.get("id", ""))
            identity = parcel_id or geometry.wkb_hex
            if identity in seen or not geometry.intersects(area):
                continue
            seen.add(identity)
            rows.append({"geometry": geometry, "parcel_id": parcel_id,
                         "parcel_number": fields.get("parcelnumb"), **property_address(fields.get("address"), fields.get("saddno")),
                         "source": "Regrid", "boundary_status": "source parcel outline; not a survey"})
    except (ValueError, TypeError, KeyError, AttributeError, ShapelyError):
        raise RegridError("Regrid returned an invalid parcel response.") from None
    frame = gpd.GeoDataFrame(rows, crs=4326) if rows else gpd.GeoDataFrame(geometry=[], crs=4326)
    return frame, {"status": "possibly_truncated" if len(features) >= limit else ("success" if rows else "empty"),
                   "returned_count": len(features), "parcel_count": len(frame), "record_limit": limit,
                   "source": "Regrid", "driveways": "No documented Regrid driveway geometry endpoint."}


def save_run_parcels(staging, boundary, report, options=None):
    from engine.common.exporter import export_geojson

    config = settings()
    enabled = (options or {}).get("regrid_parcels") is True
    frame = gpd.GeoDataFrame(geometry=[], crs=4326)
    report["regrid"] = {"status": "disabled"}
    if enabled:
        try:
            limit = int(config.get("REGRID_PARCEL_LIMIT", "100"))
            frame, report["regrid"] = fetch_parcels(boundary, config.get("REGRID_API_KEY", ""), limit)
            if report["regrid"]["status"] == "possibly_truncated":
                report["warnings"].append("Regrid parcel cap reached; parcel coverage may be incomplete.")
            elif frame.empty:
                report["warnings"].append("Regrid returned no parcels; check project coverage and account access.")
        except (RegridError, ValueError) as error:
            message = str(error) if isinstance(error, RegridError) else "Invalid REGRID_PARCEL_LIMIT configuration."
            report["regrid"] = {"status": "unavailable", "error": message}
            report["warnings"].append(message)
    export_geojson(staging / "parcels.geojson", frame)
