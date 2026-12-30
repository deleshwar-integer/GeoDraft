"""Generate map drafting vertices and a projected, layered CAD drawing."""
from decimal import Decimal
from hashlib import file_digest
from math import atan2, degrees, hypot, pi, tan
from pathlib import Path
from xml.etree.ElementTree import Element, SubElement, fromstring, indent, tostring
from zipfile import ZIP_DEFLATED, ZipFile

import ezdxf
from ezdxf import bbox
import geopandas as gpd
from pandas import notna
from ezdxf.enums import TextEntityAlignment
from ezdxf.entities.geodata import EPSG_3395
from ezdxf.math import Vec2, Vec3
from shapely.geometry import Point

from engine.roads.curve_review import calculate_curve
from engine.cad.crs import NATIVE_GEOLOCATION_WARNING, NATIVE_STATE_PLANE_EPSG, REFERENCE_RADIUS_M, UNIT_SYMBOLS
from engine.cad.validation import DXF_TOLERANCE_M, add_controls, validate_controls
from engine.common.exporter import write_json

CAD_LAYERS = {
    "boundary": ("DA_BOUNDARY", 1),
    "road_centerlines": ("ROAD_CENTERLINES", 4),
    "road_left_edges": ("ROAD_LEFT_EDGES", 3),
    "road_right_edges": ("ROAD_RIGHT_EDGES", 3),
    "road_surfaces": ("ROAD_SURFACES", 8),
    "observed_road_edges": ("OBSERVED_ROAD_EDGES", 2),
    "road_junctions": ("ROAD_JUNCTIONS", 4),
    "engineering_buildings": ("BUILDINGS", 5),
    "road_dimensions": ("ROAD_DIMENSIONS", 7),
    "fiber_alignments": ("PROPOSED_FIBER", 6),
    "road_crossings": ("PROPOSED_CROSSINGS", 6),
    "review_flags": ("QC_FLAGS", 1),
    "drafting_points": ("DRAFTING_POINTS", 2),
}
PLAT_CAD_LAYERS = {
    "plat_row_edges": ("PLAT_ROW", 30, (182, 75, 23)),
    "plat_boc_edges": ("PLAT_BOC", 4, (0, 125, 145)),
    "plat_eoc_edges": ("PLAT_EOC", 6, (126, 53, 189)),
    "plat_field_points": ("PLAT_FIELD_POINTS", 5, (23, 91, 150)),
    "plat_boc_midpoints": ("PLAT_BOC_MIDPOINTS", 4, (0, 125, 145)),
    "plat_boc_centerlines": ("PLAT_BOC_CENTERLINES", 4, (0, 125, 145)),
    "plat_corner_arcs": ("PLAT_BOC_ARCS", 6, (160, 62, 139)),
    "plat_arc_endpoints": ("PLAT_BOC_ARC_ENDPOINTS", 6, (160, 62, 139)),
    "plat_width_dimensions": ("PLAT_WIDTH_DIMENSIONS", 7, (250, 250, 250)),
}


# Text height of a parcel's house number. It is readable with a few streets in view, and smaller where the parcel is.
PARCEL_NUMBER_M = 5
PARCEL_NUMBER_MIN_M = 0.8


MAPGUIDE_NAMESPACE = "http://www.osgeo.org/mapguide/coordinatesystem"
MAPGUIDE_DECLARATION = '<?xml version="1.0" encoding="UTF-16" standalone="no" ?>\n'


def autocad_dictionary_xml(dictionary):
    indent(dictionary, space="  ")
    return MAPGUIDE_DECLARATION + tostring(dictionary, encoding="unicode") + "\n"


def write_mapguide_projection(projection_node, crs, operation, linear_unit):
    projection_node.clear()
    SubElement(projection_node, "OperationMethodId").text = operation
    values = {parameter.code: parameter.value for parameter in crs.coordinate_operation.params}
    # AutoCAD's Transverse Mercator dictionary names EPSG parameter 8801
    # Latitude of false origin, even though EPSG/PROJ call it natural origin.
    latitude_name = "Latitude of false origin" if operation == "Transverse Mercator" else "Latitude of natural origin"
    for code, name, unit in (
        ("8802", "Longitude of natural origin", "degree"),
        ("8801", latitude_name, "degree"),
        ("8805", "Scaling factor for coord differences", "unity"),
        ("8806", "False easting", linear_unit),
        ("8807", "False northing", linear_unit),
    ):
        param = SubElement(projection_node, "ParameterValue")
        SubElement(param, "OperationParameterId").text = name
        SubElement(param, "Value", uom=unit).text = str(values[code])


def illinois_east_definition(crs):
    # Reuse the validated NAD83 datum, ellipsoid and transformation records.
    dictionary = fromstring(Path(__file__).with_name("nc83f.xml").read_bytes().decode("utf-8"))
    for node in dictionary.iter():
        node.tag = node.tag.removeprefix(f"{{{MAPGUIDE_NAMESPACE}}}")
    dictionary.set("xmlns", MAPGUIDE_NAMESPACE)
    system = dictionary.find("ProjectedCoordinateSystem")
    system.set("id", "IL83-EF")
    system.find("Name").text = "IL83-EF"
    system.find("Description").text = "NAD83 Illinois State Planes, Eastern Zone, US Foot"
    system.find("Authority").text = "Calculated from IL83-E by Mentor Software"
    bounds = system.find(".//GeographicBoundingBox")
    # CS-Map's IL83-EF dictionary describes its valid grid domain separately
    # from the EPSG area used to validate project selection.
    for tag, value in zip(("WestBoundLongitude", "SouthBoundLatitude", "EastBoundLongitude", "NorthBoundLatitude"),
                          (-90, 36, -86.5, 43)):
        bounds.find(tag).text = str(value)
    write_mapguide_projection(system.find("Conversion/Projection"), crs, "Transverse Mercator", "FOOT")
    alias = dictionary.find("Alias[@type='CoordinateSystem']")
    alias.set("id", "3435")
    alias.find("ObjectId").text = "IL83-EF"
    return autocad_dictionary_xml(dictionary)


def native_geodata_definition(crs):
    """Build a MapGuide dictionary for the supported projections."""
    epsg = crs.to_epsg()
    if epsg == 3435:
        return illinois_east_definition(crs)
    if epsg == 2264:
        # Git on Windows can check this file out with CRLF. DXF text must not contain a carriage return.
        return Path(__file__).with_name("nc83f.xml").read_bytes().decode("utf-8").replace("\r\n", "\n")
    if epsg == 3395:
        definition = EPSG_3395.replace("6.37814e+06", "6378137").replace("6.35675e+06", "6356752.314245179")
        return MAPGUIDE_DECLARATION + definition
    polar = epsg in (5041, 5042)
    if not polar and (epsg is None or not (32601 <= epsg <= 32660 or 32701 <= epsg <= 32760)):
        return None

    namespace = "{http://www.osgeo.org/mapguide/coordinatesystem}"
    dictionary = Element("Dictionary", version="1.0", xmlns=namespace[1:-1])
    template = fromstring(EPSG_3395)
    for node in template.iter():
        node.tag = node.tag.removeprefix(namespace)
    dictionary.extend(template)
    system = dictionary.find("ProjectedCoordinateSystem")
    if polar:
        system_id = "WGS84.UPSNorth" if epsg == 5041 else "WGS84.UPSSouth"
        operation = "Polar Stereographic"
    else:
        zone = epsg % 100
        system_id = f"UTM84-{zone}{'S' if epsg >= 32700 else 'N'}"
        operation = "Transverse Mercator"
    system.set("id", system_id)
    system.find("Name").text = system_id
    bounds = system.find(".//GeographicBoundingBox")
    for tag, value in zip(
        ("WestBoundLongitude", "EastBoundLongitude", "SouthBoundLatitude", "NorthBoundLatitude"),
        (crs.area_of_use.west, crs.area_of_use.east, crs.area_of_use.south, crs.area_of_use.north),
    ):
        bounds.find(tag).text = str(value)
    conversion = system.find("Conversion")
    conversion.clear()
    write_mapguide_projection(SubElement(conversion, "Projection"), crs, operation, "Meter")
    alias = dictionary.find("Alias")
    alias.set("id", str(epsg))
    alias.find("ObjectId").text = system_id
    dictionary.find(".//SemiMajorAxis").text = "6378137"
    dictionary.find(".//SemiMinorAxis").text = "6356752.314245179"
    return autocad_dictionary_xml(dictionary)


def corner_fit_vertices(geometry, points, arcs):
    """Collapse intact circular preview samples into native CAD bulge segments."""
    if geometry.geom_type != "LineString" or not isinstance(arcs, list):
        return None
    source = [(x, y) for x, y, *_ in geometry.coords]
    closed = geometry.is_closed and len(source) == len(points) + 1
    if closed:
        # A closed path leaves out the repeated last point. An arc may end there, so it is put back for now.
        points = [*points, points[0]]
    if len(source) != len(points):
        return None
    spans = {}
    for arc in arcs:
        if not isinstance(arc, list) or len(arc) < 3 or len(arc) > len(source):
            continue
        if not all(isinstance(point, list) and len(point) == 2 for point in arc):
            continue
        sample = [tuple(point) for point in arc]
        for start in range(len(source) - len(sample) + 1):
            if source[start] != sample[0] or source[start:start + len(sample)] != sample:
                continue
            end = start + len(sample) - 1
            a, middle, b = (Vec2(points[i]) for i in (start, (start + end) // 2, end))
            incoming, outgoing = middle - a, b - middle
            turn = atan2(incoming.det(outgoing), incoming.dot(outgoing))
            if 0 < abs(turn) < pi:
                spans[start] = (end, tan(turn / 2))
            break
    if not spans:
        return None
    vertices = []
    index = 0
    while index < len(points):
        next_index, bulge = spans.get(index, (index + 1, 0.0))
        vertices.append((*points[index], bulge))
        index = next_index
    return vertices[:-1] if closed else vertices


def traces(geometry):
    """Yield CAD coordinate paths with their closure flag."""
    if geometry.is_empty:
        return
    kind = geometry.geom_type
    if kind == "Polygon":
        for ring in (geometry.exterior, *geometry.interiors):
            yield list(ring.coords)[:-1], True
    elif kind in {"LineString", "LinearRing"}:
        closed = geometry.is_closed
        yield list(geometry.coords)[:(-1 if closed else None)], closed
    elif kind == "Point":
        yield list(geometry.coords), False
    elif hasattr(geometry, "geoms"):
        for part in geometry.geoms:
            yield from traces(part)


def parcel_number_height(number, clearance, units_per_metre):
    """Text height in drawing units for a number with ``clearance`` to the nearest line. A digit is as wide as it is high."""
    fitting = 2 * 0.8 * clearance / hypot(len(number), 1)
    return max(PARCEL_NUMBER_MIN_M * units_per_metre, min(PARCEL_NUMBER_M * units_per_metre, fitting))


def drafting_points(layers, crs):
    records = []
    for name in ("road_left_edges", "road_right_edges", "observed_road_edges",
                 "road_junctions", "engineering_buildings"):
        if name not in layers:
            continue
        for index, (_, row) in enumerate(layers[name].iterrows(), 1):
            vertices = dict.fromkeys((x, y) for path, _ in traces(row.geometry)
                                     for x, y, *_ in path)
            for vertex, (x, y) in enumerate(vertices, 1):
                records.append({
                    "point_id": f"{name}:{index}:{vertex}",
                    "source_layer": name,
                    "source_feature": str(row.get("edge_id") or row.get("road_id") or row.get("building_id") or index),
                    "geometry": Point(x, y),
                })
    if not records:
        return gpd.GeoDataFrame(geometry=[], crs=crs)
    return gpd.GeoDataFrame(records, crs=crs)


def save_cad_export(folder, layers, projection):
    dxf = folder / "da_drafting.dxf"
    report = folder / "cad_georeference.json"
    metadata = save_dxf(dxf, layers, projection)
    with dxf.open("rb") as stream:
        metadata["dxf_sha256"] = file_digest(stream, "sha256").hexdigest()
    write_json(report, metadata)

    base = metadata["base_point"]
    drawing = metadata["drawing"]
    target = metadata["selected"]
    kml = Element("kml", xmlns="http://www.opengis.net/kml/2.2")
    placemark = SubElement(SubElement(kml, "Document"), "Placemark")
    SubElement(placemark, "name").text = base["label"]
    coordinates = SubElement(SubElement(placemark, "Point"), "coordinates")
    lon = format(Decimal(str(base["longitude"])), "f")
    lat = format(Decimal(str(base["latitude"])), "f")
    # Match the latitude-first sidecar confirmed in AutoCAD LT.
    coordinates.text = f"{lat},{lon},0"
    anchor = f"{base['drawing_x']:.8f},{base['drawing_y']:.8f},0"
    nx, ny = drawing["wcs_true_north_point_xy"]
    angle = drawing["wcs_true_north_angle_deg_at_base"]
    if target["authority"] is None:
        crs_instruction = ("Use the exact custom CRS definition from target_wkt in the JSON report. "
                           "Confirm it is available in your AutoCAD coordinate system catalog before assigning.")
    else:
        crs_instruction = f"Select {target['id']} ({target['name']}) as the GIS coordinate system."
    guide = f"""AutoCAD geolocation for {base['label']}

1. Open da_drafting.dxf directly and set the UCS to World.
2. Run GEOGRAPHICLOCATION and choose From File. Open cad_base_point.kml.
   Confirm latitude {lat} and longitude {lon}.
3. {crs_instruction}
   Set Drawing Unit to {drawing['unit']}. The DXF uses INSUNITS {drawing['insunits']}.
4. At the drawing location prompt, type this absolute WCS point on the command line.
   {anchor}
5. For the two-point north direction, type these absolute WCS points in order.
   {anchor}
   {nx:.8f},{ny:.8f},0
   If prompted for a decimal-degree angle from WCS +X, use {angle:.8f} degrees counterclockwise.
6. Run GEOMARKLATLONG for the base and the three geographic controls in cad_georeference.json.
   Compare the resulting WCS points with the report before saving to DWG.
"""
    if metadata["native_dxf_geolocation"]:
        guide = (
            "Open da_drafting.dxf directly in AutoCAD LT and turn on the online map.\n"
            "Check the base point and geographic controls in cad_georeference.json.\n"
            "If your AutoCAD LT build does not recognize the embedded reference, "
            "use the manual setup below.\n\n"
        ) + guide
    with ZipFile(folder / "cad_autocad.zip", "w", compression=ZIP_DEFLATED) as package:
        package.write(dxf, dxf.name)
        package.write(report, report.name)
        indent(kml, space="  ")
        kml_header = '<?xml version="1.0" encoding="UTF-8"?>\n'
        kml_text = kml_header + tostring(kml, encoding="unicode") + "\n"
        package.writestr("cad_base_point.kml", kml_text.replace("\n", "\r\n"))
        package.writestr("AutoCAD Geolocation.txt", guide)
    return metadata


def fit_model_view(drawing, minimum_span):
    model = drawing.modelspace()
    bounds = bbox.extents(model, fast=True)
    if not bounds.has_data:
        raise ValueError("Generated DXF has no visible model-space geometry.")
    model.dxf.extmin, model.dxf.extmax = bounds.extmin, bounds.extmax
    drawing.set_modelspace_vport(
        height=1.2 * max(bounds.size.x, bounds.size.y, minimum_span),
        center=bounds.center.vec2,
    )
    return bounds


def embed_native_geolocation(drawing, metadata, definition):
    model = drawing.modelspace()
    base = metadata["base_point"]
    settings = metadata["drawing"]
    anchor = (base["drawing_x"], base["drawing_y"])
    geodata = model.new_geodata()
    geodata.dxf.block_record_handle = model.block_record.dxf.handle
    geodata.dxf.coordinate_type = geodata.LOCAL_GRID
    geodata.dxf.version = 3
    geodata.dxf.design_point = Vec3(anchor)
    geodata.dxf.reference_point = Vec3(base["projected_x"], base["projected_y"], 0)
    geodata.dxf.horizontal_units = settings["insunits"]
    geodata.dxf.vertical_units = settings["insunits"]
    geodata.dxf.horizontal_unit_scale = settings["metres_per_unit"]
    geodata.dxf.vertical_unit_scale = settings["metres_per_unit"]
    geodata.coordinate_system_definition = definition
    true_north = (Vec2(settings["wcs_true_north_point_xy"]) - Vec2(anchor)).normalize()
    if metadata["selected"]["epsg"] in NATIVE_STATE_PLANE_EPSG:
        # Match the state-plane records saved by AutoCAD LT.
        geodata.dxf.north_direction = true_north
    # The projected CRS supplies the convergence for WGS84 grids.
    geodata.dxf.geo_rss_tag = f"<georss:point>{base['latitude']:.6f} {base['longitude']:.6f}</georss:point>"
    drawing.header["$LATITUDE"] = base["latitude"]
    drawing.header["$LONGITUDE"] = base["longitude"]
    drawing.header["$NORTHDIRECTION"] = atan2(true_north.x, true_north.y)
    return geodata


def save_dxf(path, layers, projection):
    metadata = projection.describe()
    base = metadata["base_point"]
    unit = projection.drawing_unit
    unit_symbol = UNIT_SYMBOLS[unit]
    units_per_metre = 1 / projection.metres_per_unit
    insert_base = (*projection.insertion_base, 0)
    definition = native_geodata_definition(projection.candidate.crs)
    drawing = ezdxf.new("R2018" if definition else "R2010", units=projection.unit_code)
    drawing.header["$INSBASE"] = insert_base
    drawing.header["$MEASUREMENT"] = int(unit == "metre")
    drawing.header["$PDMODE"] = 35
    drawing.header["$PDSIZE"] = 0.6 * units_per_metre
    drawing.ezdxf_metadata()["GIS_CRS"] = projection.candidate.info["id"]
    drawing.ezdxf_metadata()["GIS_BASE_POINT_ID"] = base["id"]
    model = drawing.modelspace()
    model.dxf.insert_base = insert_base
    anchor = (base["drawing_x"], base["drawing_y"])
    if definition:
        geodata = embed_native_geolocation(drawing, metadata, definition)
        metadata["warnings"] = [
            warning for warning in metadata["warnings"] if warning != NATIVE_GEOLOCATION_WARNING
        ]
    metadata["native_dxf_geolocation"] = bool(definition)
    label = f"{base['label']} | LAT {base['latitude']:.8f} | LON {base['longitude']:.8f}"
    add_base_marker(drawing, label, anchor, units_per_metre)
    controls = add_controls(drawing, layers["boundary"], projection)

    layer_config = dict(CAD_LAYERS)
    if "parcels" in layers and not layers["parcels"].empty:
        aligned = any(str(value).startswith("ROW-aligned") for value in layers["parcels"].get("alignment_status", []))
        parcel_layer = ("PARCEL_ROW_REVIEW" if aligned else "REGRID_PARCELS" if set(layers["parcels"].get("source", [])) == {"Regrid"} else "PARCEL_BOUNDARIES")
        layer_config["parcels"] = (parcel_layer, 30)
    if "plat_boc_centerlines" in layers:
        del layer_config["road_centerlines"]
    layer_config.update({name: entry[:2] for name, entry in PLAT_CAD_LAYERS.items()
                         if name in layers and not layers[name].empty})
    plat_dimension_color = {"ROW": 30, "BOC": 4, "EOC": 6}
    plat_dimension_offset = {"ROW": 2.3, "BOC": 4.1, "EOC": 5.9}
    if "review_points" in layers and not layers["review_points"].empty:
        layer_config["review_points"] = ("REVIEW_CHECKPOINTS", 2)
    if "review_curves" in layers and not layers["review_curves"].empty:
        layer_config["review_curves"] = ("REVIEW_CURVES", 6)
        drawing.layers.new("CURVE_DIMENSIONS", dxfattribs={"color": 6})
    if "drafted_dimensions" in layers and not layers["drafted_dimensions"].empty:
        layer_config["drafted_dimensions"] = ("DRAFT_DIMENSIONS", 7)
    if "reference_circle" in layers:
        layer_config["reference_circle"] = ("GEO_MEASUREMENTS", 3)
        metadata["reference_circle_radius_m"] = REFERENCE_RADIUS_M
    paths = []
    for name, (cad_name, color) in layer_config.items():
        if name == "observed_road_edges" and (name not in layers or layers[name].empty):
            continue
        cad_layer = drawing.layers.new(cad_name, dxfattribs={"color": color})
        if name in PLAT_CAD_LAYERS:
            cad_layer.rgb = PLAT_CAD_LAYERS[name][2]
        if name in {"plat_row_edges", "plat_boc_edges", "plat_eoc_edges"}:
            inline_label = {"plat_row_edges": "ROW", "plat_boc_edges": "BOC", "plat_eoc_edges": "EOP"}[name]
            type_name = inline_label + "_INLINE"
            if type_name not in drawing.linetypes:
                scale = units_per_metre
                pattern = f'A,{12*scale},-{2*scale},["{inline_label}",STANDARD,S={.8*scale},R=0,X={-.72*scale},Y={-.4*scale}],-{2*scale}'
                drawing.linetypes.new(type_name).setup_pattern(pattern, length=16*scale)
            cad_layer.dxf.linetype = type_name
        attributes = {"layer": cad_name}
        for _, row in layers[name].to_crs(4326).iterrows():
            if name == "plat_corner_arcs":
                center, radius, start, sweep = calculate_curve({"points": row["points"]}, projection)
                model.add_arc(center, radius, degrees(start) % 360,
                              degrees(start + sweep) % 360, dxfattribs=attributes)
                continue
            if name == "review_curves":
                radius_input = row.get("radius")
                curve_definition = {"points": row["points"],
                                    "radius": radius_input if notna(radius_input) else None}
                center, radius, start, sweep = calculate_curve(curve_definition, projection)
                model.add_arc(center, radius, degrees(start) % 360,
                              degrees(start + sweep) % 360, dxfattribs=attributes)
                model.add_radius_dim(
                    center, radius=radius, angle=degrees(start + sweep / 2),
                    override={"dimtxt": 0.7 * units_per_metre, "dimasz": 0.35 * units_per_metre},
                    dxfattribs={"layer": "CURVE_DIMENSIONS"},
                ).render()
                continue
            for points, closed in traces(projection.geometry(row.geometry)):
                if name == "road_dimensions":
                    width = row.get("width_m")
                    width_label = (f" / {width * units_per_metre:.1f} {unit_symbol} wide"
                                   if width is not None and width == width else "")
                    station = row.get("station_m")
                    label_text = (f"STA {station * units_per_metre:.1f} {unit_symbol}{width_label}"
                                  if notna(station) else
                                  f"{row['length_m'] * units_per_metre:.1f} {unit_symbol} long{width_label}")
                    radius = row.get("radius_m")
                    if notna(radius):
                        label_text += f" / R {radius * units_per_metre:.1f} {unit_symbol}"
                    model.add_text(
                        label_text, height=units_per_metre, dxfattribs=attributes,
                    ).set_placement(points[0], align=TextEntityAlignment.LEFT)
                elif name == "plat_width_dimensions" and len(points) == 2:
                    edge = row["edge_type"]
                    width_label = f"{edge} {row['width_m'] * units_per_metre:.2f} {unit_symbol}"
                    dimension = model.add_aligned_dim(
                        points[0], points[1], distance=plat_dimension_offset[edge] * units_per_metre,
                        text=width_label, override={"dimtxt": 0.65 * units_per_metre, "dimasz": 0.35 * units_per_metre},
                        dxfattribs={**attributes, "color": plat_dimension_color[edge]},
                    )
                    dimension.render()
                elif name == "drafted_dimensions":
                    # Stored as measured point, dimension line, measured point. Two points mean no offset.
                    first, last = Vec2(points[0]), Vec2(points[-1])
                    offset = (last - first).orthogonal().normalize().dot(Vec2(points[1]) - first) if len(points) == 4 else 0
                    model.add_aligned_dim(
                        first, last, distance=offset, dimstyle="EZDXF",
                        override={"dimtxt": 0.65 * units_per_metre, "dimasz": 0.35 * units_per_metre, "dimlfac": 1, "dimdec": 2},
                        dxfattribs=attributes,
                    ).render()
                elif len(points) == 1:
                    model.add_point(points[0], dxfattribs=attributes)
                else:
                    vertices = corner_fit_vertices(row.geometry, points, row.get("corner_fit_arcs"))
                    if vertices is None:
                        entity = model.add_lwpolyline(points, close=closed, dxfattribs=attributes)
                    else:
                        entity = model.add_lwpolyline(vertices, format="xyb", close=closed, dxfattribs=attributes)
                        points = [vertex[:2] for vertex in vertices]
                    if name in {"plat_row_edges", "plat_boc_edges", "plat_eoc_edges"}:
                        entity.dxf.flags |= 128  # Continue the named pattern across polyline vertices.
                    paths.append((entity.dxf.handle, cad_name, points, closed))

    if "parcels" in layers and not layers["parcels"].empty:
        from math import isfinite
        da_outline = projection.geometry(layers["boundary"].to_crs(4326).union_all()).boundary
        for _, row in layers["parcels"].iterrows():
            number = row.get("house_number")
            if not isinstance(number, str) or not number.strip():
                continue
            try:
                lon, lat = float(row.get("label_lon")), float(row.get("label_lat"))
                if not isfinite(lon) or not isfinite(lat):
                    continue
            except (ValueError, TypeError):
                continue
            label_point = projection.geometry(Point(lon, lat))
            if "PARCEL_ADDRESS_LABELS" not in drawing.layers:
                drawing.layers.new("PARCEL_ADDRESS_LABELS", dxfattribs={"color": 30})
            number = number.strip()
            clearance = min(line.distance(label_point) for line in (projection.geometry(row.geometry), da_outline))
            model.add_text(number, height=parcel_number_height(number, clearance, units_per_metre),
                dxfattribs={"layer": "PARCEL_ADDRESS_LABELS"}).set_placement(
                    (label_point.x, label_point.y), align=TextEntityAlignment.MIDDLE_CENTER)

    drawing.layers.new("DRAFT_NOTES")
    view_layers = ["boundary", "reference_circle"] if "reference_circle" in layers else ["boundary"]
    bounds = [projection.geometry(layers[key].to_crs(4326).union_all()).bounds for key in view_layers]
    west = min(anchor[0], *(box[0] for box in bounds))
    north = max(anchor[1], *(box[3] for box in bounds))
    target = projection.candidate.info
    model.add_text(
        f"PRELIMINARY DA DRAFT | {target['id'] if target['authority'] else target['name']} | {unit}",
        height=2 * units_per_metre, dxfattribs={"layer": "DRAFT_NOTES"},
    ).set_placement((west, north + 4 * units_per_metre))
    drawing_bounds = fit_model_view(drawing, 15 * units_per_metre)
    drawing.saveas(path)
    exported = ezdxf.readfile(path)
    tolerance = DXF_TOLERANCE_M * units_per_metre
    if (exported.units != projection.unit_code or len(exported.modelspace()) != len(model)
            or exported.audit().has_errors or Vec3(insert_base).distance(exported.header["$INSBASE"]) > tolerance
            or Vec3(insert_base).distance(exported.modelspace().dxf.insert_base) > tolerance):
        raise ValueError("Generated DXF failed structure, units or insertion base validation.")
    if (Vec3(exported.header["$EXTMIN"]).distance(drawing_bounds.extmin) > tolerance
            or Vec3(exported.header["$EXTMAX"]).distance(drawing_bounds.extmax) > tolerance):
        raise ValueError("Generated DXF lost its model-space extents.")
    if definition:
        saved_geodata = exported.modelspace().get_geodata()
        if (saved_geodata is None or saved_geodata.coordinate_system_definition != definition
                or saved_geodata.dxf.block_record_handle != exported.modelspace().block_record.dxf.handle
                or saved_geodata.dxf.design_point != geodata.dxf.design_point
                or saved_geodata.dxf.reference_point != geodata.dxf.reference_point
                or saved_geodata.dxf.north_direction != geodata.dxf.north_direction
                or saved_geodata.dxf.horizontal_unit_scale != projection.metres_per_unit):
            raise ValueError("Generated DXF lost its native geographic reference.")
    for handle, layer, points, closed in paths:
        entity = exported.entitydb[handle]
        actual = entity.get_points("xy")
        if (entity.dxf.layer != layer or entity.closed != closed or len(actual) != len(points)
                or any(Vec3(saved).distance(expected) > tolerance for saved, expected in zip(actual, points))):
            raise ValueError(f"Generated DXF changed a path on {layer}.")
    base_error = validate_base_marker(exported, anchor, units_per_metre, label)
    metadata["validation"] = validate_controls(exported, projection, controls, base_error, len(paths))
    metadata["options"] = projection.options
    return metadata


def add_base_marker(drawing, label, xy, units_per_metre):
    drawing.layers.new("GEO_BASE_POINT", dxfattribs={"color": 2})
    model = drawing.modelspace()
    x, y = xy
    radius = units_per_metre
    attributes = {"layer": "GEO_BASE_POINT"}
    model.add_point(xy, dxfattribs=attributes)
    model.add_circle(xy, radius, dxfattribs=attributes)
    model.add_line((x - 2 * radius, y), (x + 2 * radius, y), dxfattribs=attributes)
    model.add_line((x, y - 2 * radius), (x, y + 2 * radius), dxfattribs=attributes)
    model.add_text(label, height=units_per_metre, dxfattribs=attributes).set_placement(
        (x + 3 * radius, y + radius)
    )


def validate_base_marker(drawing, xy, units_per_metre, label):
    layer = drawing.layers.get("GEO_BASE_POINT")
    entities = drawing.modelspace().query('*[layer=="GEO_BASE_POINT"]')
    point, circle, lines, labels = (entities.query(kind) for kind in ("POINT", "CIRCLE", "LINE", "TEXT"))
    tolerance = 1e-6 * units_per_metre
    if (layer.is_off() or layer.is_frozen() or len(point) != 1 or len(circle) != 1
            or len(lines) != 2 or len(labels) != 1 or labels[0].dxf.text != label
            or Vec3(xy).distance(point[0].dxf.location) > tolerance
            or Vec3(xy).distance(circle[0].dxf.center) > tolerance
            or abs(circle[0].dxf.radius - units_per_metre) > tolerance
            or any(Vec3(xy).distance(line.dxf.start.lerp(line.dxf.end)) > tolerance
                   or line.dxf.start.distance(line.dxf.end) <= tolerance for line in lines)):
        raise ValueError("Generated DXF lost the visible geographic base point or its coordinates.")
    return Vec3(xy).distance(point[0].dxf.location) / units_per_metre
