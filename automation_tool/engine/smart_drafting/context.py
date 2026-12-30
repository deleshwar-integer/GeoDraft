"""What a saved run knows that the drawing itself does not: coordinates, verified widths, junctions and references."""
from dataclasses import dataclass, field
import json
from pathlib import Path

import shapely
from shapely.geometry import Polygon, shape

from engine.boundary.core import BoundaryError, finite_number, load_boundary
from engine.cad.crs import saved_cad_options, select_cad_crs
from engine.smart_drafting.frame import WorkFrame, drawing_frame, grid_angle
from engine.smart_drafting.model import ARC_LAYER, EDGE_KIND, LINE_LAYERS, OUTLINE_LAYERS, Line, make_line, text_key
from engine.smart_drafting.references import Source, field_points, latest_stage_two, stage_two_source, supplied_sources
from engine.smart_drafting.roads import VerifiedWidth

# These widths were measured. Mapped, assumed and estimated widths were not.
MEASURED_SOURCES = {"survey_width", "station_measured"}
# The drawing mapping is fitted over the DA and this much around it.
REACH_MARGIN_M = 300.0


def _features(folder: Path, name: str) -> list[dict]:
    path = folder / f"{name}.geojson"
    return json.loads(path.read_text(encoding="utf-8"))["features"] if path.is_file() else []


def _field_widths(folder: Path) -> list[dict]:
    """Survey widths of the run, as the browser and the analysis both use them."""
    widths = []
    for feature in _features(folder, "plat_width_dimensions"):
        properties, line = feature["properties"], shape(feature["geometry"])
        if finite_number(properties.get("width_m")) and properties["width_m"] > 0 and properties.get("edge_type") in ("BOC", "ROW", "EOC"):
            middle = line.interpolate(0.5, normalized=True)
            widths.append({"key": text_key(properties.get("road")), "kind": properties["edge_type"], "width_m": properties["width_m"],
                           "at": [middle.x, middle.y], "source": f"Field survey, point {properties.get('fid')}"})
    return widths


def _measured_width(properties: dict) -> bool:
    return properties.get("width_source") in MEASURED_SOURCES and finite_number(properties.get("width_m")) and properties["width_m"] > 0


def _meeting_roads(folder: Path) -> frozenset:
    """Roads that the extraction joined at a junction, by road id and by street name."""
    names = {text_key(feature["properties"].get("road_id")): text_key(feature["properties"].get("name")) for feature in _features(folder, "road_centerlines")}
    pairs = set()
    for feature in _features(folder, "road_junctions"):
        keys = [text_key(value) for value in feature["properties"].get("road_ids") or []]
        for index, a in enumerate(keys):
            for b in keys[index + 1:]:
                pairs.add(frozenset((a, b)))
                if names.get(a) and names.get(b):
                    pairs.add(frozenset((names[a], names[b])))
    return frozenset(pair for pair in pairs if len(pair) == 2)


@dataclass(eq=False)
class RunContext:
    folder: Path
    boundary: Polygon
    projection: object
    frame: WorkFrame
    boundary_xy: Polygon
    drawing: dict | None
    field_widths: list[dict]
    meets: frozenset
    arcs: list[Line]
    points: list[dict]
    sources: list[Source] = field(default_factory=list)

    def widths_for(self, lines: list[Line]) -> list[VerifiedWidth]:
        """Field widths of the run, and measured widths that the lines carry."""
        widths = [VerifiedWidth(item["key"], item["kind"], item["width_m"], tuple(self.frame.to_local([item["at"]])[0]), item["source"]) for item in self.field_widths]
        measured = {line.road_key: line.properties["width_m"] for line in lines if EDGE_KIND.get(line.layer) == "modeled" and line.road_key and _measured_width(line.properties)}
        return widths + [VerifiedWidth(key, "modeled", width, None, "Measured width") for key, width in measured.items()]

    def describe(self) -> dict:
        """Everything the browser needs to draw and check in the same coordinates as the engine."""
        outline = [list(point) for point in self.boundary.exterior.coords]
        return {"origin": list(self.frame.origin), "grid_angle": self.frame.grid_angle, "drawing": self.drawing, "boundary": outline,
                "verified_widths": self.field_widths, "points": self.points, "sources": [source.describe() for source in self.sources]}


def load_context(folder: Path, stage2_runs: Path, references: Path) -> RunContext:
    boundary_file, georeference = folder / "boundary.geojson", folder / "cad_georeference.json"
    if not boundary_file.is_file() or not georeference.is_file():
        raise BoundaryError("run_not_found", "Drafting run not found.", 404)
    boundary = load_boundary(boundary_file)
    outline = boundary.to_crs(4326).union_all()
    if outline.geom_type != "Polygon":
        outline = outline.convex_hull
    projection = select_cad_crs(boundary, saved_cad_options(georeference))
    west, south, east, north = outline.bounds
    origin = (round((west + east) / 2, 9), round((south + north) / 2, 9))
    frame = WorkFrame(origin, grid_angle(projection, origin))
    boundary_xy = shapely.transform(outline, frame.to_local)
    reach = max(abs(value) for value in boundary_xy.bounds) + REACH_MARGIN_M
    arcs = [make_line(frame, f"{ARC_LAYER}:{index}", ARC_LAYER, feature["geometry"]["coordinates"], feature["properties"])
            for index, feature in enumerate(_features(folder, ARC_LAYER)) if feature["geometry"]["type"] == "LineString"]
    context = RunContext(folder, outline, projection, frame, boundary_xy, drawing_frame(frame, projection, reach), _field_widths(folder),
                         _meeting_roads(folder), arcs, field_points(folder))
    stage_two = latest_stage_two(stage2_runs, folder.name)
    if stage_two:
        roads = [line.geometry for line in saved_lines(context) if line.layer == "road_centerlines"]
        source = stage_two_source(stage_two, frame, roads)
        if source:
            context.sources.append(source)
    context.sources += supplied_sources(references)
    return context


def saved_lines(context: RunContext) -> list[Line]:
    """Lines of the saved run, numbered from 1 in each layer like the browser numbers them."""
    lines = []
    for layer in (*LINE_LAYERS, *OUTLINE_LAYERS):
        count = 0
        for feature in _features(context.folder, layer):
            kind, coordinates = feature["geometry"]["type"], feature["geometry"]["coordinates"]
            # A courtyard stays with its building, so only the outer ring counts. The DXF export numbers outlines the same way.
            parts = {"LineString": [coordinates], "Polygon": coordinates[:1]}.get(kind) or [
                part[0] if kind == "MultiPolygon" else part for part in coordinates]
            for part in parts:
                if len(part) > 1:
                    count += 1
                    lines.append(make_line(context.frame, f"{layer}:{count}", layer, [point[:2] for point in part], feature["properties"]))
    return [line for line in lines if line.geometry.length > 0]


class ContextCache:
    """Reading a run takes a moment and it does not change, so the last few stay in memory."""

    def __init__(self, size: int = 4):
        self._size, self._items = size, {}

    def get(self, folder: Path, stage2_runs: Path, references: Path) -> RunContext:
        stage_two = latest_stage_two(stage2_runs, folder.name)
        stamp = (str(stage_two), (folder / "cad_georeference.json").stat().st_mtime if (folder / "cad_georeference.json").is_file() else None,
                 tuple(sorted(path.name for path in references.glob("*.json"))) if references.is_dir() else ())
        held = self._items.get(folder)
        if held is None or held[0] != stamp:
            held = (stamp, load_context(folder, stage2_runs, references))
        self._items.pop(folder, None)
        self._items[folder] = held
        for old in list(self._items)[:-self._size]:
            self._items.pop(old, None)
        return held[1]
