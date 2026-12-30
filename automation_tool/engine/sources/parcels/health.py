"""Check registered public parcel services: python -m engine.sources.parcels.health."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
from engine.sources.parcels.arcgis import request_json, ParcelError
from engine.sources.parcels.service import REGISTRY


def check(source):
    try:
        meta = request_json(source["url"], {"f": "json"})
        ok = meta.get("geometryType") == "esriGeometryPolygon" and "geojson" in meta.get("supportedQueryFormats", "").lower()
        return {"id": source["id"], "source": source["name"], "status": "available" if ok else "incompatible", "checked_at": datetime.now(timezone.utc).isoformat()}
    except ParcelError as error:
        return {"id": source["id"], "source": source["name"], "status": "unavailable", "error": str(error)}


def main():
    sources = json.loads(REGISTRY.read_text(encoding="utf-8"))
    with ThreadPoolExecutor(max_workers=4) as executor:
        for result in executor.map(check, sources):
            print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main()
