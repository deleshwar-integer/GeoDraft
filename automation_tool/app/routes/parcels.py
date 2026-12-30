"""Public parcel preview around a DA boundary or base point."""
import json
from engine.sources.parcels.service import collect_parcels, query_boundary, ParcelError


def preview(handler, data):
    try:
        boundary = query_boundary(data.get("boundary"), data.get("base_point"), data.get("radius_m", 500))
        frame, report = collect_parcels(boundary, data.get("parcels", {"enabled": True, "mode": "public"}))
        from engine.sources.parcels.display import preview_parcel_lines
        frame, alignment = preview_parcel_lines(frame, boundary, data)
        report["row_frontage_cleanup"] = alignment
        report["displayed_boundary_count"] = len(frame)
        handler.send_json(200, {"geojson": json.loads(frame.to_json(drop_id=True, na="null")), "report": report})
    except (ParcelError, ValueError) as error:
        handler.send_json(422, {"error": str(error)})


def start_preview(handler, data):
    from app.parcel_previews import registry
    try:
        key = registry(handler.server).start(data)
        handler.send_json(202, {"id": key, "status": "running"})
    except ParcelError as error:
        handler.send_json(429, {"error": str(error)})


def handle_get(handler):
    import re
    from urllib.parse import urlsplit
    from app.parcel_previews import registry
    path = urlsplit(handler.path).path
    display = re.fullmatch(r"/api/runs/([0-9a-f]{32})/parcel-(display|original)\.geojson", path)
    if display:
        from app import config
        from engine.sources.parcels.display import cached_parcel_display
        try:
            folder = config.RUNS / display[1]
            if display[2] == "display":
                # Trimmed once per run inputs and cleanup code, then served from disk.
                handler.send_data(200, cached_parcel_display(folder), "application/geo+json")
                return True
            boundary = query_boundary(json.loads((folder / "boundary.geojson").read_text(encoding="utf-8")))
            import geopandas as gpd
            from engine.sources.parcels.display import parcel_lines
            source = folder / "parcel_source.geojson"
            if not source.is_file(): source = folder / "parcel_original.geojson"
            features = json.loads(source.read_text(encoding="utf-8"))["features"]
            frame = gpd.GeoDataFrame.from_features(features, crs=4326) if features else gpd.GeoDataFrame(geometry=[],crs=4326)
            clipped = parcel_lines(frame, boundary)
            handler.send_data(200, clipped.to_json(drop_id=True, na="null").encode(), "application/geo+json")
        except FileNotFoundError:
            handler.send_json(404, {"error": "Saved parcel evidence not found."})
        except (ValueError, KeyError, TypeError):
            handler.send_json(422, {"error": "Saved parcel geometry could not be displayed."})
        return True
    match = re.fullmatch(r"/api/parcels/previews/([0-9a-f]{32})", path)
    if not match:
        return False
    result = registry(handler.server).status(match[1])
    handler.send_json(200 if result else 404, result or {"error": "Parcel preview expired. Start a new preview."})
    return True
