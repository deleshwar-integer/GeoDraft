"""Extract plat evidence and draft reviewed geometry with field comparisons."""
import argparse
from math import dist
from pathlib import Path
import json
import tempfile
from subprocess import TimeoutExpired

import ezdxf
from shapely.geometry import LineString, Point

from engine.common.exporter import write_json
from engine.plat.claude import ClaudePlatReader
from engine.plat.field import compare, read_field
from engine.plat.geometry import (
    DXF_UNITS, UNIT_METRES, approximate_map_transform, arc_points, build_edge, endpoints, identity,
    placement, positive, xy,
)
from engine.plat.pdf import extract_pdf, index_pdf


CAD_EDGE_LAYERS = {"ROW": ("PLAT_ROW", 4), "BOC": ("PLAT_BOC", 5), "EOC": ("PLAT_EOC", 6)}


def read_json(path):
    with path.open(encoding="utf-8-sig") as stream:
        return json.load(stream)


def validate_evidence(ref, sources):
    if ref["pdf_sha256"] not in sources or type(ref["page"]) is not int or ref["page"] < 1:
        raise ValueError("evidence must identify an input PDF and a 1-based page")
    box = ref["box"]
    if len(box) != 4 or any(not 0 <= value <= 1 for value in box) or not (box[0] < box[2] and box[1] < box[3]):
        raise ValueError("evidence box must be normalized [left, top, right, bottom]")
    if not ref["label"].strip():
        raise ValueError("evidence must preserve the source label")


def take_review(review, sources, place):
    sections = review["sections"]
    if not sections:
        raise ValueError("review must contain at least one section")
    section_ids, shapes, dimensions = set(), {}, []
    for section in sections:
        section_id = section["id"]
        if not section_id or section_id in section_ids or not section["road"].strip():
            raise ValueError(f"duplicate or invalid section {section_id!r}")
        section_ids.add(section_id)
        width = section.get("row_width")
        if width is not None:
            width["value"] = positive(width["value"])
            validate_evidence(width["evidence"], sources)
        for edge in section.get("edges", []):
            edge_id = edge["id"]
            if not edge_id or edge_id in shapes:
                raise ValueError(f"duplicate or invalid edge {edge_id!r}")
            if edge["feature"] not in CAD_EDGE_LAYERS:
                raise ValueError(f"{edge_id}: reviewed edge type must be ROW, BOC or EOC")
            try:
                validate_evidence(edge["evidence"], sources)
                shape = build_edge(edge, place)
            except (KeyError, ValueError, TypeError) as error:
                raise ValueError(f"section {section_id}, edge {edge_id}: {error}") from error
            shapes[edge_id] = {"id": edge_id, "section": section_id, "road": section["road"],
                               "feature": edge["feature"], "evidence": edge["evidence"], **shape}
        for check in section.get("cross_sections", []):
            left, right = (place(xy(check[side])) for side in ("left", "right"))
            if width is None:
                raise ValueError(f"{section_id}: width check requires a recorded ROW width")
            measured = dist(left, right)
            tolerance = positive(check["tolerance"])
            edge_ids = check["edges"]
            if len(edge_ids) != 2 or edge_ids[0] == edge_ids[1]:
                raise ValueError(f"{section_id}: width check requires two distinct edges in left/right order")
            for edge_id, point in zip(edge_ids, (left, right)):
                shape = shapes[edge_id]
                if shape["section"] != section_id or shape["feature"] != "ROW":
                    raise ValueError(f"{section_id}: ROW width check must reference its own ROW edges")
                path = endpoints(shape) if shape["type"] == "line" else arc_points(shape, 1024)
                if LineString(path).distance(Point(point)) > tolerance:
                    raise ValueError(f"{section_id}: width check point does not lie on edge {edge_id}")
            dimensions.append({"section": section_id, "edges": edge_ids, "left": left, "right": right,
                               "drawn_width": measured, "recorded_width": width["value"],
                               "difference": measured - width["value"],
                               "status": "match" if abs(measured - width["value"]) <= tolerance else "width_conflict"})
    return sections, shapes, dimensions


def check_joins(joins, shapes):
    report = []
    for join in joins:
        first, second = (shapes[edge_id] for edge_id in join["edges"])
        a = endpoints(first)
        b = endpoints(second)
        end_indices = join["ends"]
        if len(end_indices) != 2 or any(type(index) is not int or index not in (0, 1) for index in end_indices):
            raise ValueError(f"join {join['edges']}: expected two endpoint indices, each 0 or 1")
        actual = dist(a[end_indices[0]], b[end_indices[1]])
        tolerance = positive(join["tolerance"])
        report.append({"edges": join["edges"], "gap": actual, "tolerance": tolerance,
                       "status": "match" if actual <= tolerance else "join_gap"})
    return report


def write_dxf(path, shapes, dimensions, unit, placement_status):
    document = ezdxf.new("R2010", units=DXF_UNITS[unit])
    document.header["$MEASUREMENT"] = int(unit == "m")
    model = document.modelspace()
    for feature in sorted({shape["feature"] for shape in shapes.values()}):
        name, color = CAD_EDGE_LAYERS[feature]
        document.layers.new(name, dxfattribs={"color": color})
    document.layers.new("PLAT_DIMENSIONS", dxfattribs={"color": 7})
    document.layers.new("REVIEW_NOTES", dxfattribs={"color": 1})
    dim = {"layer": "PLAT_DIMENSIONS"}
    expected = {}
    for shape in shapes.values():
        draw = {"layer": CAD_EDGE_LAYERS[shape["feature"]][0]}
        if shape["type"] == "line":
            entity = model.add_line(shape["start"], shape["end"], dxfattribs=draw)
        else:
            start = shape["start_deg"]
            end = (start + shape["sweep_deg"]) % 360
            entity = model.add_arc(shape["center"], shape["radius"], start, end, dxfattribs=draw)
            model.add_radius_dim(shape["center"], radius=shape["radius"],
                                 angle=(start + shape["sweep_deg"] / 2) % 360, dxfattribs=dim).render()
        expected[entity.dxf.handle] = shape
    for check in dimensions:
        if check["status"] == "match":
            model.add_aligned_dim(check["left"], check["right"], distance=3, dxfattribs=dim).render()
    coords = [coord for shape in shapes.values() for coord in
              (endpoints(shape) if shape["type"] == "line" else arc_points(shape, 32))]
    eastings, northings = zip(*coords)
    west, east, south, north = min(eastings), max(eastings), min(northings), max(northings)
    model.add_text(f"PRELIMINARY PLAT DRAFT | {unit} | {placement_status}",
                   height=2, dxfattribs={"layer": "REVIEW_NOTES"}).set_placement((west, north + 4))
    document.set_modelspace_vport(1.25 * max(east - west, north - south, 15),
                                  center=((west + east) / 2, (south + north) / 2))
    document.saveas(path)
    export = ezdxf.readfile(path)
    if export.units != DXF_UNITS[unit] or export.audit().has_errors:
        raise ValueError("DXF reopen check failed: units or structure")
    for handle, shape in expected.items():
        entity = export.entitydb.get(handle)
        if entity is None or entity.dxf.layer != CAD_EDGE_LAYERS[shape["feature"]][0]:
            raise ValueError(f"DXF reopen check failed for {shape['id']}: missing edge")
        if shape["type"] == "line":
            intact = (entity.dxftype() == "LINE" and dist(entity.dxf.start.vec2, shape["start"]) < 1e-7
                      and dist(entity.dxf.end.vec2, shape["end"]) < 1e-7)
        else:
            intact = (entity.dxftype() == "ARC" and dist(entity.dxf.center.vec2, shape["center"]) < 1e-7
                      and abs(entity.dxf.radius - shape["radius"]) < 1e-7
                      and abs((entity.dxf.start_angle - shape["start_deg"] + 180) % 360 - 180) < 1e-7
                      and abs((entity.dxf.end_angle - entity.dxf.start_angle) % 360 - shape["sweep_deg"]) < 1e-7)
        if not intact:
            raise ValueError(f"DXF reopen check failed for {shape['id']}: changed geometry")
    return {"status": "passed", "edges_reopened": len(expected)}


def map_features(field, shapes, to_geo, *, preview_source=None):
    features = [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": record["lon_lat"]},
         "properties": {key: value for key, value in record.items() if key not in {"lon_lat", "source_xy"}}}
        for record in field["observations"] if "lon_lat" in record
    ]
    if to_geo is not None:
        status = "map_preview" if preview_source else "draft"
        for shape in shapes.values():
            coords = endpoints(shape) if shape["type"] == "line" else arc_points(shape, 128)
            features.append({"type": "Feature", "geometry": {"type": "LineString",
                             "coordinates": [to_geo(*point) for point in coords]},
                             "properties": {**shape, "status": status, "map_reference": preview_source}})
    return {"type": "FeatureCollection", "features": features}


def scan(args, output):
    progress = getattr(args, "progress", None)
    if progress:
        progress("reading_field", completed=0, total=len(args.pdf))
    columns = read_json(args.field_columns) if args.field_columns else {}
    field = read_field(args.field, args.layer, args.field_unit, columns)
    write_json(output / "field_observations.json", field)
    pdfs, errors = [], []
    method = getattr(args, "reader", "ocr")
    # A GeoPackage-only scan has no pages to read, so the reader (and its API client) is not started.
    reader = ClaudePlatReader() if method == "claude" and args.pdf else None
    try:
        for index, path in enumerate(args.pdf):
            def pdf_progress(stage, **details):
                if progress:
                    progress(stage, pdf=path.name, completed=index, **details)

            try:
                if reader:
                    pdf = reader.extract(path, output / "evidence", progress=pdf_progress if progress else None)
                else:
                    pdf_progress("ocr")
                    pdf = extract_pdf(path, output / "evidence")
                pdfs.append(pdf)
                errors.extend({"pdf": path.name, "page": page["page"], "error": page["error"]}
                              for page in pdf["pages"] if "error" in page)
            except (OSError, TimeoutExpired, ValueError) as error:
                errors.append({"pdf": path.name, "error": str(error)})
    finally:
        if reader:
            reader.close()
    if progress:
        progress("assembling", completed=len(args.pdf))
    write_json(output / "plat_candidates.json", {
        "reader": method, "pdfs": pdfs, "errors": errors, "status": "needs_review",
    })
    if reader:
        write_json(output / "plat_measurements.json", {
            "schema_version": 1, "reader": method, "model": reader.model, "status": "needs_review", "errors": errors,
            "pdfs": [{**pdf, "pages": [{key: value for key, value in page.items() if key != "candidates"}
                                       for page in pdf["pages"]]} for pdf in pdfs],
        })
    write_json(output / "review_template.json", {
        "unit": args.field_unit, "width_tolerance": None, "field_columns": columns,
        "sections": [], "joins": [], "placement": None,
    })
    return not errors


def draft(args, output):
    review = read_json(args.review)
    unit = review["unit"]
    if unit not in UNIT_METRES:
        raise ValueError("review unit must be m, ft or us-ft")
    source_index = {item["sha256"]: item for item in map(index_pdf, args.pdf)}
    columns = read_json(args.field_columns) if args.field_columns else review.get("field_columns", {})
    field = read_field(args.field, args.layer, args.field_unit, columns)
    place, transform, controls = placement(review.get("placement"), unit)
    if controls["status"] == "control_conflict":
        place, transform = identity, None
    sections, shapes, dimensions = take_review(review, source_index, place)
    checks = compare(sections, field, unit, positive(review["width_tolerance"]))
    joins = check_joins(review.get("joins", []), shapes)
    validation = {"status": "review_required", "placement": controls, "joins": joins, "dimensions": dimensions,
                  "geometry_frame": "projected" if transform else "local",
                  "boc_eoc": "reviewed_edges" if any(
                      shape["feature"] != "ROW" for shape in shapes.values()) else "observations_only",
                  "dxf": {"status": "no_reviewed_edges"}}
    validation["issues"] = [
        *field["issues"],
        *({"code": item["status"], "id": item.get("fid", item.get("section", item.get("edges")))}
          for item in [*checks["checks"], *checks["unassigned"], *joins, *dimensions] if item["status"] != "match"),
    ]
    if not dimensions:
        validation["issues"].append({"code": "drawing_width_check_missing"})
    if shapes:
        validation["dxf"] = write_dxf(output / "plat_draft.dxf", shapes, dimensions, unit, controls["status"])
    map_transform = None
    if transform is not None:
        def map_transform(x, y):
            return transform.transform(x, y, errcheck=True)
    preview_source = None
    if controls["status"] == "local_draft" and (reference := review.get("map_preview")) is not None:
        preview_source = reference["source"].strip()
        if not preview_source:
            raise ValueError("an approximate map preview requires a source label")
        map_transform = approximate_map_transform(reference, unit)
        validation["map_preview"] = {"status": "approximate", "reference": reference}
    write_json(output / "plat_records.json", {
        "unit": unit, "sources": list(source_index.values()), "sections": sections,
        "edges": list(shapes.values()), "placement": controls,
    })
    write_json(output / "field_observations.json", field)
    write_json(output / "comparison.json", checks)
    write_json(output / "validation.json", validation)
    write_json(output / "map.geojson", map_features(field, shapes, map_transform, preview_source=preview_source))
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("scan", "draft"):
        command = commands.add_parser(name)
        # Scan works from the field GeoPackage alone; a reviewed draft cites PDF evidence, so it needs them.
        command.add_argument("--pdf", type=Path, nargs="+" if name == "draft" else "*",
                             required=name == "draft", default=[])
        command.add_argument("--field", type=Path, required=True)
        command.add_argument("--layer")
        command.add_argument("--field-columns", type=Path, help="JSON mapping of canonical fields to layer columns")
        command.add_argument("--field-unit", choices=UNIT_METRES, required=True)
        command.add_argument("--output", type=Path, required=True)
    commands.choices["scan"].add_argument("--reader", choices=("ocr", "claude"), default="ocr")
    commands.choices["draft"].add_argument("--review", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        parser.error("--output must be a new directory")
    try:
        with tempfile.TemporaryDirectory(dir=args.output.parent, prefix=".plat-draft-") as temporary:
            output = Path(temporary) / "completed"
            output.mkdir()
            success = (scan if args.command == "scan" else draft)(args, output)
            output.rename(args.output)
    except (KeyError, OSError, TypeError, ValueError) as error:
        parser.exit(2, f"{args.command}: {error}\n")
    print(args.output.resolve())
    if not success:
        parser.exit(1, "Some PDFs could not be read. See plat_candidates.json for per-file errors.\n")


if __name__ == "__main__":
    main()
