"""Route validated upload bytes and return a boundary conversion result."""
from dataclasses import dataclass, field
from pathlib import PurePath

from shapely.geometry import Polygon

from engine.boundary.core import BoundaryError, normalize, parse_geojson

MAX_UPLOAD = 5 * 1024 * 1024
JPEG = b"\xff\xd8\xff"
PNG = b"\x89PNG\r\n\x1a\n"


@dataclass(frozen=True)
class Conversion:
    source_type: str
    geojson: dict
    status: str = "success"
    warnings: list[str] = field(default_factory=list)
    metadata: dict = field(default_factory=dict)
    preview: dict | None = None

    def as_response(self) -> dict:
        return {"success": True, "zone_count": len(self.geojson["features"]),
                "crs": "EPSG:4326", **vars(self)}


def detect_format(content: bytes, filename: str = "", mime: str = "") -> str:
    if len(content) > MAX_UPLOAD:
        raise BoundaryError("upload_too_large", "Upload a file of 5 MiB or less.", 413)
    extension = PurePath(filename).suffix.lower()
    mime = mime.partition(";")[0].strip().lower()
    if content.startswith((b"%PDF-", b"GIF87a", b"GIF89a", b"PK\x03\x04", b"RIFF")):
        raise BoundaryError("unsupported_input", "Unsupported file type. Upload GeoJSON, JPG or PNG.", 415)
    if content.startswith(JPEG):
        kind, extensions, types = "JPEG", (".jpg", ".jpeg"), ("image/jpeg",)
    elif content.startswith(PNG):
        kind, extensions, types = "PNG", (".png",), ("image/png",)
    elif extension in (".jpg", ".jpeg", ".png") or mime in ("image/jpeg", "image/png"):
        raise BoundaryError("invalid_image", "The file does not contain a valid JPEG or PNG signature.")
    elif content.removeprefix(b"\xef\xbb\xbf").lstrip().startswith((b"{", b"[")) or extension in (".geojson", ".json") or not filename:
        kind, extensions, types = "GeoJSON", (".geojson", ".json"), ("application/geo+json", "application/json")
    else:
        raise BoundaryError("unsupported_input", "Unsupported file type. Upload GeoJSON, JPG or PNG.", 415)
    if (filename and extension not in extensions) or mime not in ("", "application/octet-stream", *types):
        raise BoundaryError("format_mismatch", "The file contents, extension and media type must agree.", 415)
    return kind


def convert_boundary(content: bytes, filename: str = "", mime: str = "",
                     reference: dict | None = None) -> Conversion:
    kind = detect_format(content, filename, mime)
    if kind == "GeoJSON":
        zones = parse_geojson(content)
        if any(zone.properties.get("source_type") == "image" for zone in zones):
            raise BoundaryError("approval_required", "Submit the image preview ID with explicit approval to extract an image-derived boundary.", 409)
        return Conversion("geojson", normalize(zones, "geojson"))

    if not reference:
        raise BoundaryError("missing_geographic_reference", f"A {kind} image requires geographic reference coordinates.")
    from engine.boundary.image import decode_image, detect_boundaries
    from engine.boundary.georeference import georeference

    raster = decode_image(content, kind)
    pixels = detect_boundaries(raster)
    zones, metadata, warnings = georeference(pixels, raster.size, reference)
    return Conversion("image", normalize(zones, "image"), "requires_review", warnings, metadata,
                      {"width": raster.width, "height": raster.height,
                       "polygons": [normalize_pixel(polygon) for polygon in pixels]})


def normalize_pixel(polygon: Polygon) -> list:
    return [list(ring.coords) for ring in (polygon.exterior, *polygon.interiors)]
