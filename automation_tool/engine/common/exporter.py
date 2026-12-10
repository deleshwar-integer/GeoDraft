"""Serialize output with UTF-8 and RFC 7946 coordinates."""
import json

import osmnx as ox


def write_json(path, value):
    with path.open("w", encoding="utf-8") as stream:
        json.dump(value, stream, indent=2, ensure_ascii=False, allow_nan=False)
        stream.write("\n")


def export_geojson(path, frame):
    document = json.loads(frame.to_crs(4326).to_json(drop_id=True, na="null"))
    write_json(path, document)
    return document


def export_graphml(path, graph):
    ox.io.save_graphml(graph, filepath=path)
