"""CAD export routes: layer catalogue, saved result summary and filtered DXF/ZIP downloads."""
import json
import re
from urllib.parse import parse_qs, urlsplit

import ezdxf

from app import config
from engine.cad.layer_export import filtered_drawing, filtered_package, layer_catalog


def handle(handler):
    url = urlsplit(handler.path)
    export = re.fullmatch(r"/api/runs/([a-f0-9]{32})/(cad-layers|cad-result|export\.dxf|export\.zip)", url.path)
    if export:
        run_id, artifact = export.groups()
        folder = config.RUNS / run_id
        dxf = folder / "da_drafting.dxf"
        if not dxf.is_file():
            handler.send_json(404, {"error": "CAD export not found."})
            return True
        try:
            if artifact == "cad-layers":
                arc_file = folder / "plat_corner_arcs.geojson"
                arcs = ([feature["properties"] for feature in json.loads(arc_file.read_bytes())["features"]]
                        if arc_file.is_file() else [])
                handler.send_json(200, {"layers": layer_catalog(ezdxf.readfile(dxf)), "boc_arcs": [
                    {key: arc[key] for key in ("arc_id", "kind", "radius_m")} for arc in arcs
                ]})
            elif artifact == "cad-result":
                handler.send_json(200, {
                    "status": "success", "saved_export": True,
                    "report": json.loads((folder / "report.json").read_bytes()),
                    "artifacts": sorted(name for name in config.ARTIFACTS if (folder / name).is_file()),
                })
            else:
                query = parse_qs(url.query, keep_blank_values=True)
                selection = query.get("layers", [])
                if len(selection) != 1 or len(selection[0]) > 1024:
                    raise ValueError("Choose the CAD export layers.")
                excluded = query.get("exclude", [])
                omitted = excluded[0].split(",") if len(excluded) == 1 and excluded[0] else []
                if len(excluded) > 1 or len(omitted) > 200:
                    raise ValueError("Select up to 200 individual lines to exclude.")
                drawing, metadata = filtered_drawing(folder, set(selection[0].split(",")), excluded_lines=omitted)
                if artifact == "export.zip":
                    payload = filtered_package(folder, drawing, metadata)
                    handler.send_data(200, payload, "application/zip", f"cad_autocad_{run_id[:8]}_selected.zip")
                else:
                    handler.send_data(200, drawing, "application/dxf", f"da_drafting_{run_id[:8]}_selected.dxf")
        except ValueError as error:
            handler.send_json(400, {"error": str(error)})
        except (OSError, ezdxf.DXFError, KeyError):
            handler.send_json(422, {"error": "Could not read the saved CAD export."})
        return True
    return False
