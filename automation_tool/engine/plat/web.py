"""Local workbench upload adapter for the plat scan and draft commands."""
from argparse import Namespace
from email import policy
from email.parser import BytesParser
from pathlib import Path, PureWindowsPath
from tempfile import TemporaryDirectory
from uuid import uuid4
import re

from engine.common.exporter import write_json
from engine.plat.auto_preview import generate_preview
from engine.plat.draft import draft, map_features, read_json, scan
from engine.plat.geometry import UNIT_METRES

MAX_PLAT_UPLOAD = 32 * 1024 * 1024
MAX_PLATS = 12
ARTIFACT_TYPES = {
    "plat_candidates.json": "application/json",
    "plat_measurements.json": "application/json",
    "field_observations.json": "application/json",
    "review_template.json": "application/json",
    "plat_records.json": "application/json",
    "comparison.json": "application/json",
    "validation.json": "application/json",
    "map.geojson": "application/geo+json",
    "auto_preview.json": "application/json",
    "plat_draft.dxf": "application/dxf",
}


def read_upload(content_type, body, inputs):
    message = BytesParser(policy=policy.default).parsebytes(
        b"Content-Type: " + content_type.encode("ascii") + b"\r\n\r\n" + body
    )
    if message.defects or not message.is_multipart():
        raise ValueError("Could not read the file upload.")
    files = {"pdf": [], "field": [], "review": []}
    text = {}
    signatures = {"pdf": b"%PDF-", "field": b"SQLite format 3\x00"}
    suffixes = {"pdf": ".pdf", "field": ".gpkg", "review": ".json"}
    for part in message.iter_parts():
        key = part.get_param("name", header="content-disposition")
        content = part.get_payload(decode=True)
        if part.defects or content is None or part.get_content_disposition() != "form-data":
            raise ValueError("Could not read an uploaded input.")
        if key in {"field_unit", "layer", "reader"}:
            if key in text or len(content) > 256:
                raise ValueError(f"Invalid {key} value.")
            text[key] = content.decode("utf-8").strip()
            continue
        if key not in files:
            raise ValueError("Unexpected upload field.")
        name = part.get_filename() or ""
        if (not name or len(name) > 180 or re.search(r'[\\/:*?"<>|\x00-\x1f]', name)
                or PureWindowsPath(name).is_reserved() or Path(name).suffix.lower() != suffixes[key]):
            raise ValueError(f"Choose a valid {suffixes[key]} file.")
        if len(files[key]) >= (MAX_PLATS if key == "pdf" else 1):
            raise ValueError(f"Choose up to {MAX_PLATS} PDFs, one GeoPackage, and one review JSON.")
        if key in signatures and not content.startswith(signatures[key]):
            raise ValueError(f"{name} does not contain a valid {suffixes[key]} header.")
        if any(existing.name.casefold() == name.casefold() for existing in files[key]):
            raise ValueError(f"More than one file is named {name}. Rename one of them.")
        folder = inputs / key
        folder.mkdir(exist_ok=True)
        path = folder / name
        path.write_bytes(content)
        files[key].append(path)

    # The field GeoPackage alone is enough for the scan and preview. Plat PDFs are optional extra evidence.
    if not files["field"]:
        raise ValueError("Choose the field GeoPackage.")
    if files["review"] and not files["pdf"]:
        raise ValueError("A reviewed dimensions JSON cites plat PDFs, so those PDFs must be uploaded with it.")
    unit = text.get("field_unit")
    if unit not in UNIT_METRES:
        raise ValueError("Select the unit used by the GeoPackage measurements.")
    reader = text.get("reader", "ocr")
    if reader not in {"ocr", "claude"}:
        raise ValueError("Choose Windows OCR or Claude as the PDF reader.")
    return Namespace(pdf=files["pdf"], field=files["field"][0], field_unit=unit, reader=reader,
                     layer=text.get("layer") or None, field_columns=None,
                     review=next(iter(files["review"]), None))


def run_plat_upload(content_type, body, runs, *, progress=None):
    runs.mkdir(parents=True, exist_ok=True)
    run_id = uuid4().hex
    with TemporaryDirectory(dir=runs, prefix=".upload-") as work:
        root = Path(work)
        inputs = root / "inputs"
        output = root / "results"
        inputs.mkdir()
        output.mkdir()
        if progress:
            progress("validating")
        args = read_upload(content_type, body, inputs)
        args.progress = progress
        if args.review is None:
            scan(args, output)
            report = read_json(output / "plat_candidates.json")
            field = read_json(output / "field_observations.json")
            overlay = map_features(field, {}, None)
            measurement_file = output / "plat_measurements.json"
            measurements = read_json(measurement_file) if measurement_file.is_file() else None
            curves = [{**curve, "pdf_sha256": pdf["sha256"]}
                      for pdf in (measurements or {}).get("pdfs", []) for page in pdf["pages"] for curve in page["features"]
                      if curve.get("pass") == "curve_review"]
            if progress:
                progress("matching_map")
            try:
                features, coverage = generate_preview(field, runs.parent / "web_runs", root, curves=curves)
            except (OSError, RuntimeError, ValueError) as error:
                features = []
                coverage = {"points": len(field["observations"]), "covered": 0, "roads": 0,
                            "error": str(error), "uncovered": [
                                {"fid": row["fid"], "road": row.get("road"),
                                 "reason": "could not prepare an alignment reference"}
                                for row in field["observations"]]}
            overlay["features"].extend(features)
            if measurements is not None:
                checks = coverage.get("curve_checks", [])
                measurements["curve_checks"] = checks
                write_json(measurement_file, measurements)
                for pdf in report["pdfs"]:
                    by_id = {item["id"]: item for item in checks if item["pdf_sha256"] == pdf["sha256"]}
                    for page in pdf["pages"]:
                        for candidate in page["candidates"]:
                            if candidate["line_id"] in by_id:
                                candidate["curve_match"] = by_id[candidate["line_id"]]
                write_json(output / "plat_candidates.json", report)
            write_json(output / "map.geojson", overlay)
            write_json(output / "auto_preview.json", coverage)
            observation_count = len(field["observations"])
            result = {
                "mode": "scan", "reader": args.reader, "field_points": observation_count,
                "pdfs": sum(any("error" not in page for page in pdf["pages"]) for pdf in report["pdfs"]),
                "preview": {**{key: coverage[key] for key in ("covered", "roads")},
                            "layers": {feature: {key: layer[key] for key in ("available", "covered")}
                                       for feature, layer in coverage.get("layers", {}).items()}},
                "candidates": sum(len(page["candidates"]) for pdf in report["pdfs"] for page in pdf["pages"]),
                "curves_reviewed": len(curves),
                "curve_previews": sum(item["preview"] for item in coverage.get("curve_checks", [])),
                "errors": [
                    *(item["pdf"] + (f" p.{item['page']}" if "page" in item else "") + ": " +
                      (item["error"] if args.reader == "claude" else "OCR could not read this file.")
                      for item in report["errors"]),
                    *(f"{pdf['name']} p.{page['page']} {page['curve_review_error']}"
                      for pdf in (measurements or {}).get("pdfs", []) for page in pdf["pages"]
                      if "curve_review_error" in page),
                ],
            }
        else:
            if progress:
                progress("reviewed_draft")
            draft(args, output)
            comparison = read_json(output / "comparison.json")
            validation = read_json(output / "validation.json")
            result = {
                "mode": "draft", "pdfs": len(args.pdf), "field_points": comparison["records"],
                "width_checks": comparison["comparable"], "width_matches": comparison["matches"],
                "placement": validation["placement"]["status"], "errors": [],
                "map_preview": "map_preview" in validation,
            }
        base_url = f"/plat-runs/{run_id}/"
        result["artifacts"] = {name: base_url + name for name in ARTIFACT_TYPES if (output / name).is_file()}
        if args.review is None:
            result["previews"] = [{"name": pdf["name"], "page": page["page"],
                                   "url": base_url + page["preview"]}
                                  for pdf in report["pdfs"] for page in pdf["pages"]]
        if progress:
            progress("saving")
        output.rename(runs / run_id)
    return result


def plat_artifact(runs, request_path):
    match = re.fullmatch(r"/plat-runs/([0-9a-f]{32})/(.+)", request_path)
    if match is None:
        return None
    run_id, name = match.groups()
    content_type = ARTIFACT_TYPES.get(name)
    if content_type is None and re.fullmatch(r"evidence/[0-9a-f]{64}-[1-9][0-9]*\.png", name):
        content_type = "image/png"
    path = runs / run_id / name
    if content_type and path.is_file():
        return path, content_type
    return None
