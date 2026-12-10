"""Read drafting evidence from plat PDFs with the Anthropic Python SDK."""
from base64 import b64encode
from io import BytesIO
import json
from math import atan, degrees, isclose, radians, sin, tan
import os
from pathlib import Path

from PIL import Image

from engine.common.paths import PROJECT_ROOT
from engine.plat.geometry import UNIT_METRES, number
from engine.plat.pdf import index_pdf

DEFAULT_MODEL = "claude-sonnet-4-6"
PROMPTS_DIR = Path(__file__).parent / "prompts"
DISTANCES = (
    "radius", "arc_length", "chord_length", "tangent_length", "line_length",
    "row_width", "boc_width", "eoc_width", "boc_offset",
)
ANGLES = ("delta", "chord_bearing", "inbound_bearing", "outbound_bearing", "line_bearing")
HINTS = {"row_width": "row", "boc_width": "boc", "eoc_width": "eoc"}


def object_schema(**properties):
    return {"type": "object", "properties": properties, "required": list(properties),
            "additionalProperties": False}


def choice(*values):
    strings = {"type": "string", "enum": [value for value in values if value is not None]}
    if None in values:
        return {"anyOf": [strings, {"type": "null"}]}
    return strings


TEXT = {"type": "string"}
NULL_TEXT = {"type": ["string", "null"]}
SCHEMA = object_schema(
    features={"type": "array", "items": object_schema(
        kind=choice("curve", "straight", "dimension"),
        edge=choice("centerline", "ROW", "BOC", "EOC", "unknown"),
        road=NULL_TEXT, cross_road=NULL_TEXT, curve_id=NULL_TEXT, location=NULL_TEXT,
        start_ref=NULL_TEXT, end_ref=NULL_TEXT, context=TEXT,
        turn=choice("cw", "ccw", None),
        measurements={"type": "array", "items": object_schema(
            kind=choice(*DISTANCES, *ANGLES), status=choice("readable", "unreadable", "ambiguous"),
            value={"type": ["number", "null"]}, unit=choice(*UNIT_METRES, "deg", None),
            label=TEXT, tile={"type": "integer"}, box={"type": "array", "items": {"type": "integer"}},
        )},
    )},
    notes={"type": "array", "items": TEXT},
)


CURVE_SCHEMA = object_schema(
    features={"type": "array", "items": object_schema(
        **SCHEMA["properties"]["features"]["items"]["properties"],
        association=choice("verified", "needs_review"),
        curve_role=choice("corner_return", "cul_de_sac", "easement", "other", "unknown"),
        corner=choice("NE", "NW", "SE", "SW", None),
    )},
    notes={"type": "array", "items": TEXT},
)


def _curve_crops(payload, boxes, preview):
    tiles = sorted({item["tile"] for feature in payload["features"] if feature["kind"] == "curve"
                    for item in feature["measurements"] if item["tile"] in boxes and item["tile"] != 0})
    # A curve flagged on the overview alone warrants searching the existing detailed tiles.
    if not tiles and any(feature["kind"] == "curve" for feature in payload["features"]):
        tiles = sorted(set(boxes) - {0})
    if not tiles:
        return [], {}
    crops = {}
    with Image.open(preview) as image:
        overview = image.copy()
        overview.thumbnail((1000, 1000))
        content = [{"type": "text", "text": "Tile 0: full-page overview"}, _image_block(overview)]
        crops[0] = boxes[0]
        width, height = image.size
        for tile in tiles:
            a, b, c, d = boxes[tile]
            # Include adjacent leaders and tangent lines at the original crop margins.
            left = max(0, round((a - 0.025) * width))
            top = max(0, round((b - 0.025) * height))
            right = min(width, round((c + 0.025) * width))
            bottom = min(height, round((d + 0.025) * height))
            crops[tile] = left / width, top / height, right / width, bottom / height
            content.extend([{"type": "text", "text": f"Tile {tile}. Locate the printed radius and follow its leader."},
                            _image_block(image.crop((left, top, right, bottom)))])
    return content, crops


class PlatReaderError(ValueError):
    """A reader error suitable for the workbench."""


def _api_options():
    from dotenv import dotenv_values

    file_config = dotenv_values(PROJECT_ROOT / ".env", encoding="utf-8-sig")
    key = os.getenv("ANTHROPIC_API_KEY") or file_config.get("ANTHROPIC_API_KEY")
    if not key:
        raise PlatReaderError("Set ANTHROPIC_API_KEY in the project .env before using Claude.")
    return key, os.getenv("ANTHROPIC_MODEL") or file_config.get("ANTHROPIC_MODEL") or DEFAULT_MODEL


def _image_block(image):
    with BytesIO() as output:
        image.save(output, "JPEG", quality=90)
        return {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg",
                                            "data": b64encode(output.getvalue()).decode("ascii")}}


def _render_page(page, preview):
    # Keep preview and tile coordinates on the same rendered page.
    bitmap = page.render(scale=6000 / max(page.get_size()), grayscale=True)
    try:
        image = bitmap.to_pil()
        image.save(preview)
        width, height = image.size
        overview = image.copy()
        overview.thumbnail((1300, 1300))
        content = [{"type": "text", "text": "Tile 0: full-page overview"}, _image_block(overview)]
        boxes = {0: (0, 0, 1, 1)}
        for row in range(4):
            for column in range(4):
                tile = row * 4 + column + 1
                left = max(0, round((column - 0.08) * width / 4))
                top = max(0, round((row - 0.08) * height / 4))
                right = min(width, round((column + 1.08) * width / 4))
                bottom = min(height, round((row + 1.08) * height / 4))
                boxes[tile] = (left / width, top / height, right / width, bottom / height)
                content.extend([{"type": "text", "text": f"Tile {tile} at row {row + 1}, column {column + 1}"},
                                _image_block(image.crop((left, top, right, bottom)))])
        return content, boxes, width, height
    finally:
        bitmap.close()


def _measurement(item, boxes, source, page):
    tile = boxes.get(item.pop("tile"))
    coords = item.pop("box")
    box = None
    if tile is not None and len(coords) == 4:
        x1, y1, x2, y2 = [number(coord) / 1000 for coord in coords]
        if 0 <= x1 < x2 <= 1 and 0 <= y1 < y2 <= 1:
            left, top, right, bottom = tile
            box = [left + x1 * (right - left), top + y1 * (bottom - top),
                   left + x2 * (right - left), top + y2 * (bottom - top)]
    item["evidence"] = {"pdf_sha256": source["sha256"], "page": page, "label": item["label"], "box": box}
    if item["status"] != "readable":
        item["value"] = None
    elif item["value"] is None or box is None or not item["label"].strip():
        item.update(value=None, status="ambiguous")
    else:
        value = number(item["value"])
        kind = item["kind"]
        if kind in ANGLES:
            valid = item["unit"] == "deg" and 0 <= value < 360 and (kind != "delta" or value > 0)
        else:
            valid = (item["unit"] is None or item["unit"] in UNIT_METRES) and (
                value > 0 or (kind == "boc_offset" and value == 0))
        if not valid:
            item.update(value=None, status="ambiguous")


def _drawing(feature):
    groups = {}
    for measure in feature["measurements"]:
        if measure["status"] in {"readable", "ambiguous"}:
            groups.setdefault(measure["kind"], []).append((measure["value"], measure["unit"]))
    values = {kind: series[0] for kind, series in groups.items()
              if series[0][0] is not None and all(value == series[0] for value in series)}
    conflicts = sorted(set(groups) - set(values))
    if feature["kind"] == "dimension":
        return {"status": "dimension_only", "conflicting_or_ambiguous": conflicts}

    unit = next((values[kind][1] for kind in DISTANCES[:5]
                 if kind in values and values[kind][1] in UNIT_METRES), None)

    def distance(kind):
        value, input_unit = values.get(kind, (None, None))
        return value * UNIT_METRES[input_unit] / UNIT_METRES[unit] if input_unit in UNIT_METRES else None

    def angle(kind):
        return values.get(kind, (None, None))[0]

    derived = {}
    edge = None
    if feature["kind"] == "straight":
        length, bearing = distance("line_length"), angle("line_bearing")
        missing = [key for key, val in (("line_length_with_unit", length), ("line_bearing", bearing)) if val is None]
        if not missing:
            edge = {"geometry": "line", "start": [0, 0], "length": length, "bearing_deg": bearing}
        frame = "start_at_origin"
        placement = "requires_segment_anchor"
    else:
        radius, delta, length = distance("radius"), angle("delta"), distance("arc_length")
        chord, tangent = distance("chord_length"), distance("tangent_length")
        turn = feature["turn"]
        inbound, outbound = angle("inbound_bearing"), angle("outbound_bearing")
        if turn and inbound is not None and outbound is not None:
            bearing_delta = ((outbound - inbound) if turn == "cw" else (inbound - outbound)) % 360
            if delta is None and bearing_delta:
                delta = derived["delta_deg"] = bearing_delta
            elif delta is not None and not isclose(delta, bearing_delta, abs_tol=0.01):
                conflicts.append("delta")
        if delta is None and radius and length:
            delta = derived["delta_deg"] = degrees(length / radius)
        if delta is None and radius and tangent:
            delta = derived["delta_deg"] = degrees(2 * atan(tangent / radius))
        if radius is None and delta and 0 < delta < 360:
            if length:
                radius = derived["radius"] = length / radians(delta)
            elif chord:
                radius = derived["radius"] = chord / (2 * sin(radians(delta) / 2))
            elif tangent and delta < 180:
                radius = derived["radius"] = tangent / tan(radians(delta) / 2)
        if radius and delta and 0 < delta < 360:
            theta = radians(delta)
            expected_distances = {"arc_length": radius * theta, "chord_length": 2 * radius * sin(theta / 2)}
            if delta < 180:
                expected_distances["tangent_length"] = radius * tan(theta / 2)
            for kind, expected in expected_distances.items():
                printed = distance(kind)
                if printed is None and kind not in conflicts:
                    derived[kind] = expected
                elif printed is not None and not isclose(printed, expected, rel_tol=0.001, abs_tol=0.01 / UNIT_METRES[unit]):
                    conflicts.append(kind)
        missing = [key for key, val in (("radius_with_unit", radius), ("curve_sweep", delta),
                                         ("turn_relative_to_start", turn)) if val is None]
        if delta is not None and not 0 < delta < 360:
            conflicts.append("delta")
        if not missing and not conflicts:
            sign = 1 if turn == "ccw" else -1
            edge = {"geometry": "arc", "center": [0, sign * radius], "start": [0, 0],
                    "radius": radius, "sweep_deg": sign * delta,
                    "dimension_tolerance": 0.01 / UNIT_METRES[unit]}
        frame = "start_at_origin_eastbound_tangent"
        placement = "requires_segment_anchor_and_orientation"

    return {"status": "needs_review" if edge and not conflicts else "incomplete",
            "unit": unit, "derived": derived, "missing": missing,
            "conflicting_or_ambiguous": sorted(set(conflicts)),
            "local_edge": edge if not conflicts else None, "frame": frame, "placement": placement}


def _page_records(payload, boxes, source, page, *, pass_name="scan"):
    features = payload["features"]
    candidates = []
    for index, feature in enumerate(features, 1):
        feature["id"] = f"{page}:{index}" if pass_name == "scan" else f"{page}:curve:{index}"
        feature["pass"] = pass_name
        for measure in feature["measurements"]:
            _measurement(measure, boxes, source, page)
            hint = HINTS.get(measure["kind"], measure["kind"])
            candidates.append({"line_id": feature["id"], "label": measure["label"], "hints": [hint + "_hint"],
                               "numbers": [] if measure["value"] is None else [str(measure["value"])],
                               "unit": measure["unit"], "road": feature["road"], "edge": feature["edge"],
                               "curve_id": feature["curve_id"], "box": measure["evidence"]["box"],
                               "measurement": measure["kind"], "status": measure["status"],
                               "association": feature.get("association"), "corner": feature.get("corner"),
                               "cross_road": feature.get("cross_road")})
        feature["drawing"] = _drawing(feature)
    return candidates, features


class ClaudePlatReader:
    def __init__(self):
        try:
            import anthropic
            import pypdfium2
            key, self.model = _api_options()
        except ImportError as exc:
            raise PlatReaderError("Install the project requirements before using Claude.") from exc
        self.client = anthropic.Anthropic(api_key=key, timeout=180, max_retries=1)
        self.api = anthropic
        self.pdfium = pypdfium2
        self.prompt = (PROMPTS_DIR / "reader.txt").read_text(encoding="utf-8")
        self.curve_prompt = (PROMPTS_DIR / "curve.txt").read_text(encoding="utf-8")

    def close(self):
        self.client.close()

    def _read(self, content, prompt, schema):
        response = self.client.messages.create(
            model=self.model, max_tokens=16000, system=prompt,
            messages=[{"role": "user", "content": content}],
            output_config={"format": {"type": "json_schema", "schema": schema}},
        )
        if response.stop_reason != "end_turn":
            raise PlatReaderError(f"Claude stopped before completing the page ({response.stop_reason}).")
        return json.loads("".join(block.text for block in response.content if block.type == "text"))

    def _verify_curves(self, payload, boxes, preview, source, page, result, progress=None):
        try:
            if progress:
                progress("preparing_curve_crops")
            content, regions = _curve_crops(payload, boxes, preview)
            if not content:
                return
            if progress:
                progress("claude_curves", crops=len(regions) - 1)
            focused = self._read(content, self.curve_prompt, CURVE_SCHEMA)
            focused["features"] = [feature for feature in focused["features"] if feature["kind"] == "curve"]
            candidates, features = _page_records(focused, regions, source, page, pass_name="curve_review")
        except (self.api.APIError, OSError, ValueError, TypeError, KeyError) as error:
            status = getattr(error, "status_code", None)
            suffix = f" (HTTP {status})" if status else ""
            result["curve_review_error"] = "Curve crop review could not finish" + suffix + "."
            return
        result["notes"].extend(focused["notes"])
        result["candidates"].extend(candidates)
        result["features"].extend(features)

    def extract(self, path, preview_directory, *, progress=None):
        source = index_pdf(path)
        preview_directory.mkdir(parents=True, exist_ok=True)
        pages = []
        try:
            document = self.pdfium.PdfDocument(path)
        except self.pdfium.PdfiumError as error:
            raise PlatReaderError("Could not open PDF for Claude.") from error
        if not len(document):
            document.close()
            raise PlatReaderError("PDF contains no pages.")
        with document:
            for index in range(len(document)):
                page_number = index + 1

                def page_progress(stage, **details):
                    if progress:
                        progress(stage, page=page_number, pages=len(document), **details)

                page_progress("rendering")
                preview = f"{source['sha256']}-{page_number}.png"
                page = document[index]
                try:
                    content, boxes, width, height = _render_page(page, preview_directory / preview)
                except self.pdfium.PdfiumError as error:
                    raise PlatReaderError(f"Could not render PDF page {page_number}.") from error
                finally:
                    page.close()
                result = {"page": page_number, "preview": f"evidence/{preview}",
                          "width": width, "height": height, "candidates": [], "features": [], "notes": []}
                try:
                    page_progress("claude_scan")
                    payload = self._read(content, self.prompt, SCHEMA)
                    self._verify_curves(payload, boxes, preview_directory / preview, source, page_number, result,
                                        progress=page_progress)
                    candidates, features = _page_records(payload, boxes, source, page_number)
                    result["candidates"] = candidates + result["candidates"]
                    result["features"] = features + result["features"]
                    result["notes"] = payload["notes"] + result["notes"]
                except self.api.APIStatusError as error:
                    if error.status_code == 400:
                        result["error"] = "Claude rejected the extraction request (HTTP 400)."
                    elif error.status_code in {401, 403}:
                        result["error"] = f"Claude denied API access (HTTP {error.status_code}). Check the API key."
                    elif error.status_code == 429:
                        result["error"] = "Claude rate limit reached (HTTP 429). Retry after a short wait."
                    else:
                        result["error"] = f"Claude returned HTTP {error.status_code}."
                except self.api.APIError:
                    result["error"] = "Could not reach Claude. Check network access and retry."
                except PlatReaderError as error:
                    result["error"] = str(error)
                except (ValueError, TypeError, KeyError):
                    result["error"] = "Claude returned invalid plat measurements."
                pages.append(result)
        return {**source, "pages": pages}
