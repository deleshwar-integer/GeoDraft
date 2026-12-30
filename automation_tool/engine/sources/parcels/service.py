"""Resolve project geography and combine public parcel sources with explicit fallback."""
from datetime import datetime, timezone
import json
from pathlib import Path

import geopandas as gpd
from shapely.geometry import Point, shape, mapping
from shapely.errors import ShapelyError

from engine.boundary.core import is_lonlat, validate_polygon
from engine.common.exporter import export_geojson
from engine.sources.parcels.arcgis import ParcelError, counties_for, fetch_source
from engine.sources.parcels.address import property_address
from engine.sources.regrid import fetch_parcels, RegridError, settings

REGISTRY = Path(__file__).with_name("registry.json")


def empty_frame():
    return gpd.GeoDataFrame(geometry=[], crs=4326)


def query_boundary(document=None, base_point=None, radius_m=500):
    from engine.boundary.core import boundary_frame, parse_geojson
    if document is not None:
        return boundary_frame(parse_geojson(json.dumps(document).encode()))
    if not is_lonlat(base_point) or abs(base_point[1]) >= 85:
        raise ParcelError("Supply a project boundary or a valid base point.")
    if type(radius_m) not in (int, float) or not 50 <= radius_m <= 5000:
        raise ParcelError("Parcel radius must be between 50 and 5000 metres.")
    point = gpd.GeoDataFrame(geometry=[Point(base_point)], crs=4326)
    return gpd.GeoDataFrame(geometry=point.to_crs(point.estimate_utm_crs()).buffer(radius_m), crs=point.estimate_utm_crs()).to_crs(4326)


def validate_options(options):
    if not isinstance(options, dict):
        raise ParcelError("Parcel options must be an object.")
    for key in ("enabled", "allow_regrid"):
        if key in options and type(options[key]) is not bool:
            raise ParcelError("Parcel selections must be true or false.")
    if options.get("mode", "auto") not in {"auto", "public", "upload", "regrid"}:
        raise ParcelError("Choose Automatic, Public GIS, Uploaded GeoJSON or Regrid.")
    limit = options.get("record_limit", 2000)
    if type(limit) is not int or not 1 <= limit <= 10000:
        raise ParcelError("Parcel record limit must be an integer from 1 to 10000.")
    return options


def uploaded_features(document, area, limit):
    if not isinstance(document, dict) or document.get("type") != "FeatureCollection" or not isinstance(document.get("features"), list):
        raise ParcelError("Upload a WGS84 GeoJSON FeatureCollection of parcel polygons.")
    rows = []
    try:
        for index, feature in enumerate(document["features"]):
            polygon = shape(feature["geometry"])
            if polygon.geom_type not in {"Polygon", "MultiPolygon"}:
                raise ValueError()
            validate_polygon(polygon)
            if not polygon.intersects(area):
                continue
            props = feature.get("properties") or {}
            rows.append({"type": "Feature", "geometry": mapping(polygon), "properties": {
                "parcel_id": "upload:" + str(index), "parcel_number": str(props.get("parcel_number", props.get("parcel_id", feature.get("id", index)))),
                 **property_address(props.get("address"), props.get("house_number", props.get("saddno"))),
                "source": "Uploaded parcel GeoJSON", "attribution": str(props.get("attribution", "User supplied")),
                "boundary_status": "Original uploaded polygon; not a property survey"}})
            if len(rows) > limit:
                return rows[:limit], True
    except (KeyError, ValueError, TypeError, ShapelyError):
        raise ParcelError("Uploaded parcel file contains invalid WGS84 polygons.") from None
    return rows, False


def collect_parcels(boundary, options, *, cache_dir=None, progress=None):
    options = validate_options(options)
    report = {"status": "disabled", "parcel_count": 0, "sources": [], "counties": [], "issues": []}
    report["events"] = []
    event_sequence = 0
    def emit(message, status="running", *, source="", source_url="", county="", detail=()):
        nonlocal event_sequence
        event_sequence += 1
        event = {"sequence": event_sequence, "timestamp": datetime.now(timezone.utc).isoformat(),
                 "message": message, "status": status, "source": source, "source_url": source_url, "county": county}
        if detail:
            event["detail"] = list(detail)
        report["events"].append(event)
        report["events"] = report["events"][-200:]
        if progress:
            progress(event)
    if options.get("enabled") is not True:
        emit("Parcel retrieval is disabled; no sources will be queried.", "info")
        return empty_frame(), report
    emit("Preparing parcel search area.")
    boundary = boundary.to_crs(4326)
    area = boundary.union_all()
    if area.geom_type not in {"Polygon", "MultiPolygon"}:
        raise ParcelError("Parcel extraction needs a polygon search area.")
    validate_polygon(area)
    if boundary.to_crs(6933).area.sum() > 80 * 2589988.110336:
        raise ParcelError("Choose a parcel search area smaller than 80 square miles.")
    mode, limit = options.get("mode", "auto"), options.get("record_limit", 2000)
    features, seen = [], set()
    def add(items):
        for feature in items:
            polygon = shape(feature["geometry"])
            identity = (feature["properties"].get("source"), feature["properties"].get("parcel_id"), polygon.normalize().wkb_hex)
            if identity not in seen:
                seen.add(identity)
                features.append(feature)
    regrid_used = 0
    def regrid_for(part):
        nonlocal regrid_used
        try:
            config = settings()
            cap = min(int(config.get("REGRID_PARCEL_LIMIT", "100")) - regrid_used, limit - len(features), 1000)
            if cap <= 0:
                emit("Regrid fallback budget reached; remaining areas will not be queried.", "warning", source="Regrid")
                report["issues"].append("Regrid fallback record budget reached; remaining areas were not queried.")
                return False
            emit("Requesting parcel outlines from Regrid (uses account quota).", source="Regrid", source_url="https://regrid.com/api")
            frame, result = fetch_parcels(gpd.GeoDataFrame(geometry=[part], crs=4326), config.get("REGRID_API_KEY", ""), cap)
            regrid_used += result.get("returned_count", len(frame))
            result["status"] = "partial" if result["status"] == "possibly_truncated" else result["status"]
            report["sources"].append(result)
            emit(f"Regrid returned {len(frame)} parcel outlines; status: {result['status']}.",
                 "success" if result["status"] == "success" else "warning", source="Regrid", source_url="https://regrid.com/api")
            add(json.loads(frame.to_json(drop_id=True, na="null"))["features"])
            return result["status"] == "success"
        except (RegridError, ValueError) as error:
            message = str(error) if isinstance(error, RegridError) else "Invalid Regrid fallback limit configuration."
            emit("Regrid is unavailable for this search. " + message, "error", source="Regrid", source_url="https://regrid.com/api")
            report["sources"].append({"source": "Regrid", "status": "unavailable", "error": message})
            return False
    if mode == "upload":
        emit("Reading uploaded parcel GeoJSON.", source="Uploaded parcel GeoJSON")
        rows, capped = uploaded_features(options.get("upload"), area, limit)
        add(rows)
        report["sources"].append({"source": "Uploaded parcel GeoJSON", "status": "partial" if capped else ("success" if rows else "empty"), "parcel_count": len(rows)})
        report["status"] = "partial" if capped else ("success" if rows else "empty")
        emit(f"Uploaded file contains {len(rows)} matching parcel outlines.", "success" if rows else "warning", source="Uploaded parcel GeoJSON")
    elif mode == "regrid":
        complete = regrid_for(area)
        report["status"] = "success" if complete else ("partial" if features else "unavailable")
    else:
        if mode == "auto" and options.get("allow_regrid") is True:
            emit("Trying Regrid first; public GIS will be used if it cannot resolve the search.", "info", source="Regrid")
            if regrid_for(area):
                report.update(status="success", parcel_count=len(features), record_limit=limit,
                              address_count=sum(bool(f["properties"].get("address")) for f in features),
                              house_number_count=sum(bool(f["properties"].get("house_number")) for f in features))
                emit(f"Parcel search finished: {len(features)} outlines loaded from Regrid.", "success", source="Regrid")
                return gpd.GeoDataFrame.from_features(features,crs=4326), report
            # Avoid stacking incomplete Regrid polygons over a public provider's polygons.
            features.clear(); seen.clear()
            emit("Regrid did not provide complete results; switching to public GIS.", "warning")
            options = {**options, "allow_regrid": False}
        registry = json.loads(REGISTRY.read_text(encoding="utf-8"))
        emit("Identifying states and counties intersecting the search area.", source="US Census TIGERweb", source_url="https://tigerweb.geo.census.gov/")
        county_lookup_failed = False
        try:
            counties = counties_for(area, notify=lambda message, status="running", detail=(): emit(
                message, status, source="US Census TIGERweb", detail=detail))
            emit(f"Found {len(counties)} intersecting counties.", "info", source="US Census TIGERweb")
        except ParcelError as error:
            county_lookup_failed = True
            counties = []
            report["issues"].append(str(error))
            emit("County lookup is unavailable. " + str(error), "error", source="US Census TIGERweb", detail=error.detail)
        completed = 0
        for county in counties:
            county_report = {key: county[key] for key in ("geoid", "state", "name")}
            county_report["status"] = "unsupported"
            report["counties"].append(county_report)
            candidates = [source for source in registry if source.get("state") == county["state"]]
            candidates += [source for source in registry if source.get("county") == county["geoid"]]
            if not candidates:
                emit("No registered public parcel source is available for " + county["name"] + ".", "warning", county=county["name"])
            for source in candidates:
                if len(features) >= limit:
                    county_report["status"] = "partial"
                    emit("Parcel record limit reached before all areas could be queried.", "warning", county=county["name"])
                    break
                try:
                    emit("Checking " + source["name"] + " for " + county["name"] + ".", source=source["name"], source_url=source["url"], county=county["name"])
                    rows, result = fetch_source(source, county["area"], limit - len(features), cache_dir=cache_dir,
                        progress=lambda message, status="running", detail=(): emit(message, status, source=source["name"],
                                                                                  source_url=source["url"], county=county["name"], detail=detail))
                    report["sources"].append({**result, "county_geoid": county["geoid"]})
                    emit(source["name"] + ": " + str(len(rows)) + " outlines " + ("loaded from cache." if result.get("cached") else "downloaded.") + (" Coverage is incomplete." if result["status"] == "partial" else ""),
                         "success" if result["status"] == "success" else "warning", source=source["name"], source_url=source["url"], county=county["name"])
                    if not rows:
                        emit("This source returned no matching parcels; checking alternatives.", "warning", source=source["name"], county=county["name"])
                    if rows:
                        add(rows)
                        county_report.update(status=result["status"], source=source["name"])
                        break  # Use one provider per county; do not double draw overlapping providers.
                    county_report["status"] = "empty"
                except ParcelError as error:
                    emit(source["name"] + " is unavailable. " + str(error) + " Checking alternatives.", "error", source=source["name"], source_url=source["url"], county=county["name"], detail=error.detail)
                    county_report["status"] = "unavailable"
                    report["sources"].append({"source": source["name"], "county_geoid": county["geoid"], "status": "unavailable", "error": str(error), "detail": error.detail})
            if county_report["status"] == "success":
                completed += 1
            elif mode == "auto" and options.get("allow_regrid") is True and county_report["status"] != "partial":
                emit("Public data did not resolve this area; trying the allowed Regrid fallback.", "info", source="Regrid", county=county["name"])
                previous_count = len(features)
                if regrid_for(county["area"]):
                    completed += 1
                    county_report.update(status="success", source="Regrid")
                elif len(features) > previous_count:
                    county_report.update(status="partial", source="Regrid")
        if mode == "auto" and options.get("allow_regrid") is not True:
            emit("Regrid fallback is disabled; no paid API request will be made.", "info")
        if not counties and mode == "auto" and options.get("allow_regrid") is True:
            complete = regrid_for(area)
            report["status"] = "success" if complete else ("partial" if features else "unavailable")
        else:
            report["status"] = ("unavailable" if county_lookup_failed else "success" if counties and completed == len(counties) else
                                "partial" if features else "unsupported" if not counties or all(c["status"] == "unsupported" for c in report["counties"]) else "unavailable")
    report.update(parcel_count=len(features), record_limit=limit, retrieved_at=datetime.now(timezone.utc).isoformat())
    if report["status"] in {"unsupported", "unavailable", "empty"}:
        report["issues"].extend(source["source"] + ": " + source["error"] for source in report["sources"] if source.get("error"))
        report["issues"].append("No parcel outlines loaded. Review source coverage or upload a parcel GeoJSON file.")
    elif report["status"] == "partial":
        report["issues"].append("Parcel coverage is incomplete; a source limit or an unsupported/unavailable county remains.")
    report["address_count"] = sum(bool(feature["properties"].get("address")) for feature in features)
    report["house_number_count"] = sum(bool(feature["properties"].get("house_number")) for feature in features)
    emit(f"Property addresses available for {report['address_count']} of {len(features)} parcels; house numbers available for {report['house_number_count']}.", "info")
    emit("Parcel search finished: " + str(len(features)) + " outlines loaded; " + report["status"] + ".",
         "success" if report["status"] == "success" else "warning")
    frame = gpd.GeoDataFrame.from_features(features, crs=4326) if features else empty_frame()
    return frame, report


def save_run_parcels(staging, boundary, report, options=None):
    options = options or {}
    if "parcels" not in options:
        # Existing explicit Regrid-only CLI integrations remain compatible.
        from engine.sources.regrid import save_run_parcels as legacy
        legacy(staging, boundary, report, options)
        return
    try:
        frame, result = collect_parcels(boundary, options["parcels"], progress=lambda event: print("Parcel event: " + json.dumps(event), flush=True))
    except (ParcelError, ValueError, OSError, ShapelyError) as error:
        frame, result = empty_frame(), {"status": "unavailable", "parcel_count": 0, "issues": [str(error)], "sources": [], "counties": []}
    if frame.empty and options["parcels"].get("enabled") is True:
        message = "Parcels unavailable. Continuing the normal ROW, BOC, EOC and measurement layout; parcel alignment will be skipped."
        event = {"sequence": len(result.get("events", [])) + 1, "timestamp": datetime.now(timezone.utc).isoformat(),
                 "status": "warning", "source": "Normal drawing fallback", "message": message}
        result.setdefault("events", []).append(event)
        result.setdefault("issues", []).append(message)
        result["normal_drawing_fallback"] = True
        print("Parcel event: " + json.dumps(event), flush=True)
    report["parcels"] = result
    report.setdefault("source_coverage", {})["parcels"] = result["status"]
    report["warnings"].extend(result.get("issues", []))
    print("Parcels: " + result["status"] + "; " + str(len(frame)) + " outlines.", flush=True)
    export_geojson(staging / "parcels.geojson", frame)
