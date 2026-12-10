"""Search for and apply a user-selected horizontal CAD CRS."""
from collections import defaultdict
from csv import DictReader
from dataclasses import dataclass
from functools import lru_cache
import json
from math import atan2, degrees, hypot, isclose, isfinite
from os import environ
from pathlib import Path
import re
import warnings

from pyproj import CRS, Geod, Proj, Transformer, proj_version_str
from pyproj.aoi import AreaOfInterest
from pyproj.database import get_database_metadata, query_crs_info, query_utm_crs_info
from pyproj.enums import PJType
from pyproj.exceptions import ProjError
from pyproj.transformer import TransformerGroup
from shapely import get_coordinates, transform
from shapely.geometry import MultiLineString, Polygon

from engine.boundary.core import BoundaryError, finite_number, geographic_base_point, is_lonlat

WGS84 = CRS.from_epsg(4326)
GEOD = Geod(ellps="WGS84")
# DXF INSUNITS codes and exact conversions to SI.
UNITS = {"metre": (6, 1.0), "foot": (2, 0.3048), "US survey foot": (21, 1200 / 3937)}
UNIT_SYMBOLS = {"metre": "m", "foot": "ft", "US survey foot": "ftUS"}
REFERENCE_RADIUS_M = 50.0
MAX_SCALE_ERROR = 0.01
CRS_SEARCH_LIMIT = 40
NATIVE_STATE_PLANE_EPSG = (2264, 3435)
NATIVE_GEOLOCATION_WARNING = "Apply the selected CRS, drawing units, WCS base point, and true north in AutoCAD."


def _unit(crs):
    axes = crs.axis_info
    if crs.is_projected and len(axes) == 2:
        for unit, (_, factor) in UNITS.items():
            if all(isclose(axis.unit_conversion_factor, factor, rel_tol=1e-12) for axis in axes):
                return unit
    raise BoundaryError("unsupported_target_crs", "Choose a 2D projected CRS in metres, feet, or US survey feet.")


@lru_cache(maxsize=1)
def _autocad_names():
    """Read Autodesk-to-EPSG mappings from the installation's NameMapper."""
    configured = environ.get("AUTOCAD_CRS_NAME_MAPPER")
    program_data = environ.get("ProgramData")
    if configured:
        mapper = Path(configured)
    elif program_data:
        mapper = Path(program_data) / "Autodesk" / "Geospatial Coordinate Systems" / "NameMapper.csv"
    else:
        return {}

    if not mapper.is_file():
        return {}
    with mapper.open(encoding="utf-8-sig", errors="replace", newline="") as stream:
        projected = [row for row in DictReader(stream) if row.get("NameType") == "16"]
    epsg_codes = defaultdict(set)
    for row in projected:
        code = (row.get("NumericId") or "").strip()
        group = row.get("GenericId")
        if group and row.get("Flavor") in {"EPSG", "1"} and re.fullmatch(r"[1-9][0-9]*", code):
            epsg_codes[group].add(code)
    names = defaultdict(set)
    for row in projected:
        codes = epsg_codes.get(row.get("GenericId"), set())
        name = (row.get("NameId") or "").strip()
        if row.get("Flavor") in {"Autodesk", "4"} and name and len(codes) == 1:
            names[next(iter(codes))].add(name)
    return {code: tuple(sorted(aliases, key=str.casefold)) for code, aliases in names.items()}


@lru_cache(maxsize=1)
def _published_crs():
    return tuple(item for authority in ("EPSG", "ESRI")
                 for item in query_crs_info(auth_name=authority, pj_types=PJType.PROJECTED_CRS,
                                            allow_deprecated=True))


def search_cad_crs(query):
    if not isinstance(query, str) or len(query) > 160:
        raise BoundaryError("invalid_crs_search", "Enter up to 160 characters to search the CRS catalog.", 400)
    term = query.strip().casefold()
    tokens = re.findall(r"\w+", term.replace("_", " "))
    if not tokens:
        return []
    code_query = re.fullmatch(r"(?:(epsg|esri)\s*:?\s*)?([0-9]+)", term)
    aliases = _autocad_names()
    matches = []
    for item in _published_crs():
        code = f"{item.auth_name}:{item.code}"
        names = aliases.get(item.code, ()) if item.auth_name == "EPSG" else ()
        if code_query:
            authority, number = code_query.groups()
            if item.code != number or (authority and item.auth_name.casefold() != authority):
                continue
        else:
            terms = " ".join((item.name, *names)).casefold().replace("_", " ")
            if not all(token in terms for token in tokens):
                continue
        exact = bool(code_query) or term in {item.name.casefold(), *(name.casefold() for name in names)}
        matches.append((not exact, item.deprecated, item.name.casefold(), code, item, names))

    results = []
    for _, deprecated, _, code, item, names in sorted(matches, key=lambda match: match[:4]):
        try:
            crs = CRS.from_authority(item.auth_name, item.code)
            unit = _unit(crs)
        except (BoundaryError, ProjError):
            continue
        results.append({"id": code, "name": item.name, "units": unit,
                        "reference": crs.datum.name, "epsg": int(item.code) if item.auth_name == "EPSG" else None,
                        "autocad_names": names, "deprecated": deprecated})
        if len(results) == CRS_SEARCH_LIMIT:
            break
    return results


@lru_cache(maxsize=64)
def _target_crs(target):
    try:
        crs = CRS.from_user_input(target)
    except (ProjError, ValueError) as exc:
        matches = [code for code, names in _autocad_names().items()
                   if target.casefold() in {name.casefold() for name in names}]
        if len(matches) != 1:
            raise BoundaryError("invalid_target_crs",
                                "Use a published code, an unambiguous AutoCAD catalog name, or the CRS WKT definition.") from exc
        try:
            crs = CRS.from_epsg(matches[0])
        except ProjError as alias_error:
            raise BoundaryError("invalid_target_crs",
                                "The AutoCAD catalog code maps to an EPSG definition unavailable in this installation.") from alias_error
    _unit(crs)
    return crs


def saved_cad_options(path):
    """Recover the CRS and drawing unit that produced a saved DXF."""
    report = json.loads(path.read_text(encoding="utf-8"))
    options = report["options"]
    selected = report["selected"]
    target = options.get("target_crs") or (
        "auto" if report.get("selection") == "automatic"
        else selected["id"] if selected.get("epsg") else report["target_wkt"]
    )
    return {**options, "target_crs": target, "drawing_unit": report["drawing"]["unit"]}


def _validate_pair(pair, message):
    if (not isinstance(pair, (tuple, list)) or len(pair) != 2
            or not all(finite_number(value) for value in pair)):
        raise BoundaryError("invalid_cad_options", message)
    return tuple(float(value) for value in pair)


def cad_options(options):
    if options is None:
        options = {}
    fields = {"target_crs", "drawing_unit", "reference", "insertion_base", "reference_circle"}
    if not isinstance(options, dict) or options.keys() - fields:
        raise BoundaryError("invalid_cad_options", "Supply supported CAD export settings as an object.")
    target = options.get("target_crs", "auto")
    if not isinstance(target, str) or not target.strip() or len(target) > 16384:
        raise BoundaryError("invalid_target_crs", "Enter a valid coordinate system code or WKT definition.")
    if target != "auto":
        _target_crs(target.strip())
    unit = options.get("drawing_unit", "auto")
    if not isinstance(unit, str) or (unit != "auto" and unit not in UNITS):
        raise BoundaryError("invalid_drawing_unit", "Select the AutoCAD drawing unit: metres, feet, or US survey feet.")
    reference = options.get("reference")
    if reference is not None:
        if (not isinstance(reference, dict) or reference.keys() != {"lonlat", "drawing_xy"}
                or not is_lonlat(reference["lonlat"]) or abs(reference["lonlat"][1]) >= 90):
            raise BoundaryError("invalid_cad_options", "Supply the reference longitude/latitude and its drawing X/Y.")
        _validate_pair(reference["drawing_xy"], "The reference drawing X/Y must be finite numbers.")
    if "insertion_base" in options:
        _validate_pair(options["insertion_base"], "The insertion base must contain finite drawing X/Y.")
    if type(options.get("reference_circle", False)) is not bool:
        raise BoundaryError("invalid_cad_options", "Select whether to export the 50 m reference circle.")
    return options


def reference_circle(point):
    lon, lat = point
    vertices = [GEOD.fwd(lon, lat, angle * 360 / 144, REFERENCE_RADIUS_M)[:2]
                for angle in range(144)]
    parts = [[vertices[0]]]
    for previous, current in zip(vertices, vertices[1:] + vertices[:1]):
        if abs(previous[0] - current[0]) > 180:
            edge = 180 if previous[0] > current[0] else -180
            longitude = current[0] + edge * 2
            width = longitude - previous[0]
            weight = (edge - previous[0]) / width if width else 0.5
            crossing_lat = previous[1] + weight * (current[1] - previous[1])
            parts[-1].append((edge, crossing_lat))
            parts.append([(-edge, crossing_lat)])
        parts[-1].append(current)
    if len(parts) == 1:
        return Polygon(vertices)
    # The first and last fragments meet at the start vertex.
    return MultiLineString([parts[-1] + parts[0][1:], *parts[1:-1]])


def _extent(boundary):
    if boundary.crs is None:
        raise BoundaryError("missing_source_crs", "Assign the boundary source CRS before selecting a CAD CRS.")
    geometry = boundary.to_crs(WGS84).union_all()
    boxes = [part.bounds for part in getattr(geometry, "geoms", (geometry,))]
    if not boxes or any(not all(isfinite(v) for v in box) for box in boxes):
        raise BoundaryError("invalid_geometry", "Supply a valid geographic boundary for CRS selection.")
    return tuple(boxes)


def _samples(boxes):
    return list(dict.fromkeys(
        (lon, lat)
        for west, south, east, north in boxes
        for lon in (west, (west + east) / 2, east)
        for lat in (south, (south + north) / 2, north)
    ))


def _covers(area, samples):
    if area is None:
        return False
    west, south, east, north = area.bounds
    return all(south - 1e-9 <= lat <= north + 1e-9 and (
        west - 1e-9 <= lon <= east + 1e-9 if west <= east
        else lon >= west - 1e-9 or lon <= east + 1e-9
    ) for lon, lat in samples)


def _aoi(boxes):
    return AreaOfInterest(min(b[0] for b in boxes), min(b[1] for b in boxes),
                          max(b[2] for b in boxes), max(b[3] for b in boxes))


def suggest_cad_crs(boundary, unit=None):
    """Return projected CRS candidates covering the selected site."""
    boxes = _extent(boundary)
    samples = _samples(boxes)
    area = _aoi(boxes)
    candidates = query_crs_info(auth_name="EPSG", pj_types=PJType.PROJECTED_CRS,
                                area_of_interest=area, contains=True)
    aliases = _autocad_names()
    ranked = []
    for info in candidates:
        extent = info.area_of_use
        if not extent or not _covers(extent, samples):
            continue
        longitude_span = (extent.east - extent.west) % 360 or 360
        coverage = longitude_span * (extent.north - extent.south)
        try:
            crs = CRS.from_epsg(info.code)
            crs_unit = _unit(crs)
        except (BoundaryError, ProjError):
            continue
        datum = crs.datum.name.casefold()
        local_reference = datum.startswith(("north american datum", "world geodetic system"))
        ranked.append((coverage > 75, not local_reference, crs_unit != unit if unit in UNITS else False,
                       coverage, int(info.code), info, crs, crs_unit))
    results = []
    for _, _, _, _, code, info, crs, crs_unit in sorted(ranked)[:30]:
        try:
            _assess(crs, area, samples)
        except (BoundaryError, ProjError):
            continue
        results.append({"id": f"EPSG:{code}", "name": info.name, "units": crs_unit,
                        "reference": crs.datum.name, "epsg": code,
                        "autocad_names": aliases.get(info.code, ()), "deprecated": False})
        if len(results) == 10:
            break
    return results


def _longitude_midpoint(samples):
    # Find the middle of the shortest longitude interval enclosing the area.
    lons = sorted({lon % 360 for lon, _ in samples})
    extended = lons + [lons[0] + 360]
    cut = max(range(len(lons)), key=lambda i: extended[i + 1] - extended[i])
    return (extended[cut + 1] + (360 - (extended[cut + 1] - extended[cut])) / 2 + 180) % 360 - 180


def _local_metric_crs(samples):
    lon = _longitude_midpoint(samples)
    latitudes = [lat for _, lat in samples]
    lat = (min(latitudes) + max(latitudes)) / 2
    return CRS.from_proj4(f"+proj=aeqd +lon_0={lon:.12f} +lat_0={lat:.12f} +datum=WGS84 +units=m +type=crs")


def metric_crs(boundary):
    """Keep the existing WGS84 UTM processing grid where it covers the project."""
    boxes = _extent(boundary)
    samples = _samples(boxes)
    aoi = _aoi(boxes)
    utm = query_utm_crs_info(datum_name="WGS 84", area_of_interest=aoi, contains=True)
    for candidate in utm:
        if _covers(candidate.area_of_use, samples):
            return CRS.from_authority(candidate.auth_name, candidate.code)
    return _local_metric_crs(samples)


def _automatic_cad_crs(boxes, samples):
    # Use a published UTM zone, with UPS at the poles. A local boundary may cross
    # a zone or the equator while remaining close to the UTM central meridian.
    south = min(lat for _, lat in samples)
    north = max(lat for _, lat in samples)
    if north > 84 and south >= 60:
        return CRS.from_epsg(5041)
    if south < -80 and north <= -60:
        return CRS.from_epsg(5042)
    if south >= -80 and north <= 84:
        for candidate in query_utm_crs_info(datum_name="WGS 84", area_of_interest=_aoi(boxes), contains=True):
            if _covers(candidate.area_of_use, samples):
                return CRS.from_epsg(candidate.code)
        midpoint = _longitude_midpoint(samples)
        zone = int((midpoint + 180) // 6) + 1
        meridian = zone * 6 - 183
        distance = max(abs((lon - meridian + 180) % 360 - 180) for lon, _ in samples)
        if distance <= 4:
            return CRS.from_epsg((32600 if south + north >= 0 else 32700) + zone)
        return CRS.from_epsg(3395)
    raise BoundaryError("no_automatic_cad_crs", "This boundary spans polar and mid-latitude areas. Select a project CRS.")


@dataclass(frozen=True)
class Candidate:
    crs: CRS
    transformer: Transformer
    info: dict


def _assess(crs, aoi, samples, *, allow_extended_grid=False):
    unit = _unit(crs)
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", message="Best transformation is not available.*", category=UserWarning)
        try:
            group = TransformerGroup(WGS84, crs, always_xy=True, area_of_interest=aoi, allow_ballpark=False)
        except IndexError as exc:
            # Some PROJ records have no usable pipeline in pyproj 3.8.
            raise BoundaryError("unavailable_datum_transform", "PROJ cannot provide a usable operation for this datum.") from exc
    if not group.transformers:
        raise BoundaryError("unavailable_datum_transform", "No datum operation without a ballpark shift is available for this CRS.")
    transformer = next((item for item in group.transformers
                        if _covers(item.area_of_use, samples)
                        or (item.area_of_use is None and crs.area_of_use is None)), None)
    same_datum = crs.geodetic_crs.equals(WGS84, ignore_axis_order=True)
    if transformer is None and allow_extended_grid and same_datum:
        # UTM stays continuous just outside its published zone. The extent
        # and scale checks below still apply to the chosen grid.
        transformer = group.transformers[0]
    if transformer is None:
        raise BoundaryError("unavailable_datum_transform", "No available datum operation covers the full project extent.")
    lons, lats = zip(*samples)
    east, north = transformer.transform(lons, lats, errcheck=True)
    # Projection factors take longitude and latitude on the target's own datum.
    geodetic = Transformer.from_crs(crs, crs.geodetic_crs, always_xy=True)
    lon, lat = geodetic.transform(east, north, errcheck=True)
    factors = Proj(crs).get_factors(lon, lat, errcheck=True)
    scale_error = max(abs(scale - 1) for scales in (factors.tissot_semimajor, factors.tissot_semiminor)
                      for scale in scales)
    # A projection can have good local scale on both sides of a seam and still
    # place adjacent ground coordinates at opposite ends of the drawing.
    lon0, lat0 = samples[0]
    distances = GEOD.inv([lon0] * len(samples), [lat0] * len(samples), lons, lats)[2]
    metres_per_unit = UNITS[unit][1]
    for x, y, ground in zip(east, north, distances):
        grid = hypot(x - east[0], y - north[0]) * metres_per_unit
        if grid > ground * (1 + scale_error) + 0.10 and grid > 2 * ground:
            raise BoundaryError("projection_discontinuity",
                                "The target CRS has a map seam inside the project extent.")
        if ground >= 0.001:
            scale_error = max(scale_error, abs(grid / ground - 1))
    if not isfinite(scale_error):
        raise ProjError("Projection scale is undefined within the project.")
    accuracy = 0.0 if same_datum else transformer.accuracy if transformer.accuracy >= 0 else None
    caveats = []
    if not group.best_available:
        caveats.append("The preferred datum operation needs grids unavailable in this PROJ installation.")
    elif transformer is not group.transformers[0]:
        caveats.append("The highest-ranked available datum operation only covers part of the project.")
    if accuracy is None:
        caveats.append("PROJ gives no accuracy estimate for the available operation.")
    elif accuracy > 0.10:
        caveats.append(f"The datum operation reports {accuracy:g} m accuracy, above the proposed 0.10 m CAD alignment target.")
    if scale_error > MAX_SCALE_ERROR:
        caveats.append("Sampled grid scale differs from ground distance by more than 1%.")
    identity = crs.to_json_dict().get("id", {})
    authority = identity.get("authority")
    epsg = int(identity["code"]) if authority == "EPSG" else None
    if authority is None:
        caveats.append("Use the same custom CRS definition in AutoCAD.")
    area = crs.area_of_use
    info = {
        "id": f"{authority}:{identity['code']}" if authority else crs.to_string(),
        "name": crs.name, "epsg": epsg, "authority": authority, "units": unit,
        "projection": crs.coordinate_operation.method_name,
        "area_of_use": {"name": area.name, "bounds": area.bounds} if area else None,
        "operation": transformer.description, "operation_accuracy_m": accuracy,
        "scope": crs.scope,
        "preferred_operation_available": group.best_available,
        "max_sampled_scale_error_ppm": scale_error * 1e6,
        "warnings": caveats,
    }
    return Candidate(crs, transformer, info)


@dataclass(frozen=True)
class CadProjection:
    candidate: Candidate
    options: dict
    discovery: dict
    base: dict
    drawing_unit: str
    offset: tuple
    insertion_base: tuple

    @property
    def unit_code(self):
        return UNITS[self.drawing_unit][0]

    @property
    def metres_per_unit(self):
        return UNITS[self.drawing_unit][1]

    @property
    def grid_to_drawing_scale(self):
        return UNITS[self.candidate.info["units"]][1] / self.metres_per_unit

    def project(self, lon, lat):
        return self.candidate.transformer.transform(lon, lat, errcheck=True)

    def drawing_xy(self, lon, lat):
        x, y = self.project(lon, lat)
        scale = self.grid_to_drawing_scale
        return x * scale + self.offset[0], y * scale + self.offset[1]

    def geometry(self, geom):
        return transform(geom, self.drawing_xy, interleaved=False)

    def describe(self):
        lon, lat = self.base["longitude"], self.base["latitude"]
        x, y = self.project(lon, lat)
        drawing = self.drawing_xy(lon, lat)
        # Sample toward the equator so the geodesic step cannot cross a pole.
        southward = lat > 0
        neighbour = self.project(*GEOD.fwd(lon, lat, 180 if southward else 0, 1)[:2])
        sign = -1 if southward else 1
        dx, dy = sign * (neighbour[0] - x), sign * (neighbour[1] - y)
        angle = degrees(atan2(dy, dx)) % 360
        north_length = 10 / (hypot(dx, dy) * self.metres_per_unit)
        north_point = drawing[0] + dx * north_length, drawing[1] + dy * north_length
        return {
            **self.discovery,
            "selected": self.candidate.info,
            "base_point": {**self.base, "projected_x": x, "projected_y": y,
                           "target_crs": self.candidate.info["id"], "units": self.candidate.info["units"],
                           **({"easting_m": x, "northing_m": y} if self.candidate.info["units"] == "metre" else {}),
                           "drawing_x": drawing[0], "drawing_y": drawing[1]},
            "drawing": {"unit": self.drawing_unit, "insunits": self.unit_code,
                        "metres_per_unit": self.metres_per_unit, "offset_xy": self.offset,
                        "insertion_base_xy": self.insertion_base, "grid_to_drawing_scale": self.grid_to_drawing_scale,
                        "wcs_true_north_angle_deg_at_base": angle, "wcs_true_north_point_xy": north_point,
                        "reference": self.options.get("reference")},
            "target_wkt": self.candidate.crs.to_wkt(),
            "transformation": {"pipeline": self.candidate.transformer.definition,
                               "proj_version": proj_version_str,
                               "epsg_database_version": get_database_metadata("EPSG.VERSION")},
            "warnings": [*self.candidate.info["warnings"], NATIVE_GEOLOCATION_WARNING],
        }


def _regional_cad_candidate(aoi, samples):
    for epsg in NATIVE_STATE_PLANE_EPSG:
        crs = CRS.from_epsg(epsg)
        if _covers(crs.area_of_use, samples):
            try:
                return _assess(crs, aoi, samples)
            except (BoundaryError, ProjError):
                # Fall back to a WGS84 grid if the regional datum cannot be transformed.
                continue
    return None


def select_cad_crs(boundary, options=None):
    boxes = _extent(boundary)
    options = cad_options(options)
    if "geo_base_point" in boundary:
        base = boundary["geo_base_point"].iloc[0]
    else:
        interior = boundary.to_crs(WGS84).union_all().representative_point()
        base = geographic_base_point((interior.x, interior.y), "boundary_reference")
    point = base["longitude"], base["latitude"]
    points = [tuple(point)]
    if options.get("reference"):
        points.append(tuple(options["reference"]["lonlat"]))
    if options.get("reference_circle"):
        points.extend(get_coordinates(reference_circle(point)))
    boxes += tuple((lon, lat, lon, lat) for lon, lat in points)
    target = options.get("target_crs", "auto")
    automatic = target == "auto"
    samples = _samples(boxes)
    aoi = _aoi(boxes)
    selected = _regional_cad_candidate(aoi, samples) if automatic else None
    try:
        if selected is None:
            crs = _automatic_cad_crs(boxes, samples) if automatic else _target_crs(target.strip())
            if not automatic and crs.area_of_use and not _covers(crs.area_of_use, samples):
                raise BoundaryError("target_outside_area",
                                    "The selected AutoCAD CRS does not cover the full boundary and reference points.")
            selected = _assess(crs, aoi, samples, allow_extended_grid=automatic)
    except ProjError as exc:
        raise BoundaryError("invalid_target_crs", "The selected CRS cannot transform the project extent.") from exc
    unit = options.get("drawing_unit", "auto")
    if unit == "auto":
        unit = selected.info["units"]
    offset = (0.0, 0.0)
    if reference := options.get("reference"):
        x, y = selected.transformer.transform(*reference["lonlat"], errcheck=True)
        scale = UNITS[selected.info["units"]][1] / UNITS[unit][1]
        offset = (reference["drawing_xy"][0] - x * scale, reference["drawing_xy"][1] - y * scale)
    discovery = {
        "source_crs": WGS84.to_string(),
        "boundary_input_crs": (boundary["boundary_input_crs"].iloc[0]
                               if "boundary_input_crs" in boundary else boundary.crs.to_string()),
        "selection": "automatic" if automatic else "manual",
    }
    return CadProjection(selected, options, discovery, base, unit, offset,
                         tuple(options.get("insertion_base", (0, 0))))
