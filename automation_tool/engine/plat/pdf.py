"""Read scanned plat sheets with Windows OCR and retain word locations."""
import hashlib
import json
from pathlib import Path
import re
import subprocess

NUMBER = re.compile(r"\d+(?:[.,]\d+)?")
OCR_SCRIPT = Path(__file__).with_name("ocr.ps1")
LABEL_TYPES = (
    (re.compile(r"\b(?:building|bldg|setback)\b", re.I), "setback_hint"),
    (re.compile(r"\beasement\b", re.I), "easement_hint"),
    (re.compile(r"\b(?:rad(?:ius)?\.?\s*\d|\d+(?:\.\d+)?\s*['\u2032]?\s*R\b)", re.I), "radius_hint"),
    (re.compile(r"\b(?:ROW|right.of.way)\b", re.I), "row_hint"),
    (re.compile(r"\b(?:BOC|back.of.curb)\b", re.I), "boc_hint"),
    (re.compile(r"\b(?:EOC|edge.of.pavement|edge.of.carriageway)\b", re.I), "eoc_hint"),
)


def candidate_label(line, width, height):
    """Retain lexical hints and page evidence for a reviewer."""
    text = line["text"]
    words = line["words"]
    if not words or not (numbers := NUMBER.findall(text)):
        return None
    boxes = [word["box"] for word in words]
    left = min(box[0] for box in boxes)
    top = min(box[1] for box in boxes)
    right = max(box[0] + box[2] for box in boxes)
    bottom = max(box[1] + box[3] for box in boxes)
    hints = [kind for pattern, kind in LABEL_TYPES if pattern.search(text)]
    return {"line_id": line["id"], "label": text, "numbers": numbers, "hints": hints,
            "box": [max(0, left / width), max(0, top / height),
                    min(1, right / width), min(1, bottom / height)], "status": "needs_review"}


def index_pdf(path):
    path = Path(path)
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    return {"name": path.name, "sha256": digest}


def extract_pdf(path, preview_directory):
    """Return candidate labels with evidence, never approved measurements."""
    path = Path(path)
    source = index_pdf(path)
    preview_directory.mkdir(parents=True, exist_ok=True)
    preview_prefix = preview_directory / source["sha256"]
    result = subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-File", str(OCR_SCRIPT),
         "-PdfPath", str(path.resolve()), "-PreviewPrefix", str(preview_prefix.resolve())],
        capture_output=True, encoding="utf-8", check=False, timeout=300,
    )
    if result.returncode:
        raise ValueError(result.stderr.strip() or "Windows OCR failed")
    pages = json.loads(result.stdout.lstrip("\ufeff"))
    for page in pages:
        page["preview"] = f"evidence/{source['sha256']}-{page['page']}.png"
        candidates = []
        for i, line in enumerate(page["lines"], 1):
            line["id"] = f"{page['page']}:{i}"
            candidate = candidate_label(line, page["width"], page["height"])
            if candidate is not None:
                candidates.append(candidate)
        page["candidates"] = candidates
    return {**source, "pages": pages}
