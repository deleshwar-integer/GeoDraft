"""Assemble independent engineering layers without modifying source ways."""
from collections import defaultdict
from dataclasses import asdict, replace
from statistics import mean
from hashlib import sha256

import geopandas as gpd
from pandas import notna
from pyproj import Transformer
from shapely import STRtree, from_wkb, transform
from shapely.geometry import LineString, Point, shape
from shapely.ops import nearest_points, unary_union

from engine.boundary.core import BoundaryError
from engine.cad.crs import GEOD
from engine.engineering.fiber_alignment import propose_alignment, proposed_crossings
from engine.roads.processor import _parts, clip_features
from engine.roads.evidence import load_evidence
from engine.roads.geometry import RoadGeometry, build_road
from engine.roads.junction import junctions
from engine.roads.measurement import area, distance, measure_road
from engine.roads.width import RoadWidthEstimator
from engine.engineering.station_redraft import rebuild_station_road, validate_station

LAYERS = ("road_centerlines", "road_left_edges", "road_right_edges", "road_surfaces",
          "road_junctions", "observed_road_edges", "fiber_alignments", "road_crossings", "engineering_buildings",
          "building_service_candidates", "road_dimensions", "review_flags")


def build_engineering(roads, boundary, crs, *, options=None, coverage="unknown",
                      buildings=None, source_coverage=None, geometry_cache=None, base_lines=None):
    options = options or {}
    if geometry_cache is None:
        geometry_cache = {}
    if {"osm_type", "osm_id"}.issubset(roads.columns):
        duplicate = roads["osm_id"].notna() & roads.duplicated(["osm_type", "osm_id"])
        roads = roads.loc[~duplicate]
    projected = roads.to_crs(crs)
    mask = boundary.to_crs(crs).union_all()
    edge_coverage, observed_edges = (load_evidence(options["road_edge_evidence"], crs, mask)
                                     if options.get("road_edge_evidence") is not None
                                     else (None, []))
    geographic = Transformer.from_crs(crs, 4326, always_xy=True)
    to_metric = Transformer.from_crs(4326, crs, always_xy=True)
    station_inputs = defaultdict(list)
    for entry in options.get("station_measurements", {}).values():
        validate_station(entry)
        station_inputs[entry["road"]].append(entry)
    records = defaultdict(list)
    modeled = {}
    estimator = RoadWidthEstimator()
    road_info = {}
    measurements = {}

    def add(layer, geom, properties):
        if not geom.is_empty:
            records[layer].append(dict(properties, geometry=geom))

    def outside_evidence(geometry, dimension):
        if edge_coverage is None:
            return geometry
        return unary_union(_parts(geometry.difference(edge_coverage), dimension))

    for row in observed_edges:
        records["observed_road_edges"].append(row)

    for index, (_, tags) in enumerate(projected.iterrows(), 1):
        osm_id = tags.get("osm_id")
        road_id = f"{tags.get('osm_type', 'way')}/{osm_id}" if notna(osm_id) else f"road_{index}"
        if tags.get("source") == "Overture Maps":
            road_id = f"overture/{tags['source_id']}"
        config = options.get("roads", {}).get(road_id, {})
        width = estimator.resolve(tags, survey=config.get("survey"), manual=config.get("width"),
                                  estimate=options.get("estimated_width"),
                                  planning_defaults=options.get("planning_widths") is True)
        entries = station_inputs.pop(road_id, [])
        if entries:
            width = replace(width, width_m=mean(entry["width_m"] for entry in entries),
                            width_source="measured_stations", width_status="station_measured",
                            method="interpolated_width_and_offset")
        level = str(tags.get("layer")) if notna(tags.get("layer")) else (
            "1" if tags.get("bridge") == "yes" else "-1" if tags.get("tunnel") == "yes" else "0"
        )
        props = dict(road_id=road_id, osm_id=str(osm_id) if notna(osm_id) else None,
                     name=str(tags["name"]) if notna(tags.get("name")) else None,
                     highway=str(tags["highway"]) if notna(tags.get("highway")) else None,
                     **asdict(width), network_coverage=coverage, level=level,
                     source="Overture Maps" if tags.get("source") == "Overture Maps" else "OpenStreetMap",
                     source_id=(str(tags.get("source_id")) if notna(tags.get("source_id"))
                                else str(osm_id) if notna(osm_id) else None),
                     source_version=(str(tags.get("source_version")) if notna(tags.get("source_version")) else None),
                     width_source_id=(str(tags.get("width_source_id")) if notna(tags.get("width_source_id")) else None),
                     quality="derived_from_source_attributes" if width.width_status == "mapped"
                     else "generated_from_assumptions" if width.width_m is not None
                     else "requires_manual_verification",
                     geometry_method="station_profile" if entries else "centered_constant_width_preliminary")
        line = tags.geometry
        centerline = unary_union(_parts(line.intersection(mask), 1))
        if base_lines is not None and not centerline.is_empty:
            base_lines.append(dict(geometry=centerline, road_id=road_id, level=level, name=props["name"]))
        if entries:
            try:
                geometry = rebuild_station_road(line, entries, mask, crs, width.width_m)
            except ValueError as error:
                raise BoundaryError("invalid_station_profile", f"{props['name'] or road_id}: {error}") from error
            if geometry.centerline.is_empty:
                raise BoundaryError("invalid_station_profile",
                                    f"{props['name'] or road_id}: corrected centerline leaves the boundary.")
            line = centerline = geometry.centerline
        if centerline.is_empty:
            continue
        road_info[road_id] = (line, level)
        ground_length = GEOD.geometry_length(transform(centerline, geographic.transform, interleaved=False))
        if width.width_m is not None:
            digest = sha256(line.wkb).hexdigest()
            cached = geometry_cache.get(road_id)
            if not entries:
                if cached and cached["digest"] == digest and cached["width"] == width.width_m:
                    geometry = RoadGeometry(*(from_wkb(bytes.fromhex(value)) for value in cached["geometries"]))
                else:
                    geometry = build_road(line, width.width_m, mask, crs)
                    geometry_cache[road_id] = {
                        "digest": digest, "width": width.width_m,
                        "geometries": [part.wkb_hex for part in (
                            geometry.centerline, geometry.left, geometry.right, geometry.surface)],
                    }
            modeled[road_id] = (line, level, geometry, props)
            measures = measure_road(geometry, width.width_m, mask)
            measures["centerline_length"] = distance(ground_length)
            props.update(length_m=measures["centerline_length"]["m"],
                         area_m2=measures["surface_area"]["m2"],
                         width_ft=measures["width"]["ft"])
            measurements[road_id] = measures
        else:
            props.update(length_m=round(ground_length, 3), area_m2=None, width_ft=None)
            measurements[road_id] = dict(width=None, width_status=width.width_status,
                                         centerline_length=distance(ground_length))
        add("road_centerlines", centerline, props)
        if entries:
            for entry in entries:
                station = Point(to_metric.transform(*entry["point"]))
                add("road_dimensions", centerline.interpolate(centerline.project(station)),
                    dict(road_id=road_id, width_m=entry["width_m"], width_ft=distance(entry["width_m"])["ft"],
                         station_m=entry.get("station_m"), radius_m=entry.get("radius_m"),
                         length_m=props["length_m"],
                         width_status=width.width_status))
            measurements[road_id]["stations"] = entries
        else:
            add("road_dimensions", centerline.interpolate(0.5, normalized=True),
                dict(road_id=road_id, width_m=width.width_m, width_ft=props["width_ft"],
                     length_m=props["length_m"], width_status=width.width_status))
        if notna(tags.get("scoped_width_available")) and tags.get("scoped_width_available"):
            add("review_flags", centerline.representative_point(),
                dict(road_id=road_id, flag="scoped_width_requires_review"))
        if width.width_status != "mapped":
            add("review_flags", centerline.representative_point(),
                dict(road_id=road_id, flag=f"width_{width.width_status}", detail=width.limitations))
        measurements[road_id].update({key: value for key, value in props.items()
                                      if key not in {"area_m2", "length_m", "width_ft"}})

    if station_inputs:
        raise ValueError("A measured road no longer exists in the saved base layout.")
    patches, occupied = junctions(
        [(key, line, props["width_m"], level)
         for key, (line, level, _, props) in modeled.items()], mask
    )
    connected_ids = {road_id for _, props in patches for road_id in props["road_ids"]}
    for road_id, (_, _, geom, _) in modeled.items():
        if road_id not in connected_ids:
            add("review_flags", geom.centerline.representative_point(),
                dict(road_id=road_id, flag="no_modeled_junction"))
        if geom.left.is_empty or geom.right.is_empty or not geom.surface.is_valid:
            add("review_flags", geom.centerline.representative_point(),
                dict(road_id=road_id, flag="geometry_defect_or_clipped_edge"))
    junction_measurements = []
    for index, (patch, props) in enumerate(patches, 1):
        patch = outside_evidence(patch, 2)
        if patch.is_empty:
            continue
        if len(props["road_ids"]) > 3:
            add("review_flags", patch.representative_point(),
                dict(flag="complex_junction", road_ids=props["road_ids"]))
        props.update(junction_id=f"junction_{index}", area_m2=round(patch.area, 3))
        add("road_junctions", patch, props)
        junction_measurements.append(dict(**props, area=area(patch.area)))
    for road_id, (line, level, geometry, props) in sorted(modeled.items()):
        add("road_left_edges", outside_evidence(geometry.left, 1), props)
        add("road_right_edges", outside_evidence(geometry.right, 1), props)
        claimed = occupied.get(level, unary_union([]))
        surface = unary_union(_parts(geometry.surface.difference(claimed), 2))
        surface = outside_evidence(surface, 2)
        add("road_surfaces", surface, dict(props, area_m2=round(surface.area, 3)))
        measurements[road_id]["exported_surface_area"] = area(surface.area)
        occupied[level] = claimed.union(geometry.surface)

    building_measurements = []
    footprints = []
    if buildings is not None:
        centerlines = [row["geometry"] for row in records["road_centerlines"]]
        tree = STRtree(centerlines)
        for index, (_, feature) in enumerate(clip_features(buildings, boundary).to_crs(crs).iterrows(), 1):
            footprint = feature.geometry
            footprints.append(footprint)
            nearest = tree.nearest(footprint)
            gap = None if nearest is None else footprint.distance(centerlines[nearest])
            source = "Overture Maps" if feature.get("source") == "Overture Maps" else "OpenStreetMap"
            props = dict(building_id=f"building_{index}", source=source,
                         source_id=str(feature.get("source_id") if source == "Overture Maps"
                                       else feature.get("osm_id")),
                         area_m2=round(footprint.area, 2), road_proximity_m=None if gap is None else round(gap, 2),
                         quality="observed_source_footprint")
            add("engineering_buildings", footprint, props)
            building_measurements.append(dict(props, area=area(footprint.area),
                                              road_proximity=None if gap is None else distance(gap)))
            if gap is not None and 0 < gap <= 30:
                connection = LineString(nearest_points(footprint, centerlines[nearest]))
                if mask.covers(connection):
                    add("building_service_candidates", connection,
                        dict(building_id=props["building_id"], length_m=round(gap, 2),
                             approval_status="preliminary_proximity_only"))
        tree = STRtree(footprints)
        for road_id, (_, _, geom, _) in modeled.items():
            matches = tree.query(geom.surface, predicate="intersects")
            if len(matches):
                add("review_flags", geom.surface.representative_point(),
                    dict(road_id=road_id, flag="surface_intersects_building", count=len(matches)))
    sources = source_coverage or {}
    if (not records["road_centerlines"] or coverage != "success"
            or sources.get("osm_roads_and_buildings") == "potentially_incomplete"):
        add("review_flags", mask.representative_point(),
            dict(flag="missing_roads_or_unconfirmed_coverage", coverage=coverage,
                 osm_features=sources.get("osm_roads_and_buildings")))
    if not footprints:
        add("review_flags", mask.representative_point(), dict(flag="no_building_footprints"))
    add("review_flags", mask.representative_point(),
        dict(flag="telecom_inputs_missing_or_unverified",
             detail="Verify feeder, demand, utilities, access and permissions before design."))
    obstacle_union = unary_union(footprints)
    fiber_total = 0.0
    for index, route in enumerate(options.get("alignments", []), 1):
        road_id = route["road_id"]
        if road_id not in modeled:
            raise ValueError(f"Fiber proposal for {road_id} requires a supported road width.")
        line, level, geometry, props = modeled[road_id]
        edit = route.get("geometry")
        edited_line = (gpd.GeoSeries([shape(edit)], crs=4326).to_crs(crs).iloc[0]
                       if edit is not None else None)
        alignment, metadata = propose_alignment(
            line, props["width_m"], mask, crs, side=route["side"],
            setback=float(route.get("setback_m", 0)), edited_line=edited_line
        )
        alignment = unary_union(_parts(alignment.difference(obstacle_union), 1))
        metadata["length"] = distance(alignment.length)
        fiber_total += alignment.length
        metadata.update(road_id=road_id, alignment_id=f"alignment_{index}")
        add("fiber_alignments", alignment, metadata)
        for other_id, (other_line, other_level) in road_info.items():
            if other_id != road_id and other_level == level:
                for point in proposed_crossings(alignment, other_line):
                    add("road_crossings", point, dict(metadata, crossed_road_id=other_id))

    layers = {
        name: (gpd.GeoDataFrame(records[name], geometry="geometry", crs=crs)
               if records[name] else gpd.GeoDataFrame(geometry=[], crs=crs))
        for name in LAYERS
    }
    return layers, dict(metric_crs=str(crs), network_coverage=coverage,
                        roads=measurements, junctions=junction_measurements,
                        observed_road_edges=[{key: value for key, value in row.items() if key != "geometry"}
                                             for row in observed_edges],
                        buildings=building_measurements, source_coverage=source_coverage or {},
                        totals={"preliminary_fiber_length": distance(fiber_total),
                                "building_footprint_area": area(obstacle_union.area),
                                "road_centerline_length": distance(sum(
                                    feature["length_m"] for feature in records["road_centerlines"])),
                                "junction_area": area(sum(patch.area for patch, _ in patches))},
                        review_flags=[{k: v for k, v in item.items() if k != "geometry"}
                                      for item in records["review_flags"]])
