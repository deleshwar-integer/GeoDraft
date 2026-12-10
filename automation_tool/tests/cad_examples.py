"""Generate local DXF examples with reproducible geographic inputs."""
import argparse
from pathlib import Path

import geopandas as gpd
from shapely.geometry import LineString, box

from engine.boundary.core import BoundaryZone, boundary_frame
from engine.cad.crs import metric_crs, reference_circle, select_cad_crs
from engine.cad.drafting import drafting_points, save_dxf
from engine.engineering.layers import build_engineering
from engine.common.exporter import export_geojson, write_json

# Approximate landmark coordinates in WGS84. The example geometries are synthetic.
EXAMPLES = {
    "usa_illinois": (-87.92, 42.40, "EPSG:3435", "US survey foot"),
    "usa_new_york": (-73.9857, 40.7484, "EPSG:2263", "US survey foot"),
    "india_new_delhi": (77.2190, 28.6320, "EPSG:7760", "metre"),
    "uk_london": (-0.1276, 51.5072, "EPSG:27700", "metre"),
    "canada_toronto": (-79.3832, 43.6532, "EPSG:32617", "metre"),
}


def make_example(name, out):
    lon, lat, target, unit = EXAMPLES[name]
    boundary = boundary_frame([BoundaryZone(box(lon - 0.001, lat - 0.001,
                                                lon + 0.001, lat + 0.001), {})], [lon, lat])
    roads = gpd.GeoDataFrame({"width": ["6 m"], "highway": ["residential"]},
                            geometry=[LineString([(lon - 0.0007, lat - 0.0001),
                                                  (lon + 0.0007, lat + 0.0001)])], crs=4326)
    buildings = gpd.GeoDataFrame(geometry=[box(lon + 0.0001, lat + 0.0003,
                                              lon + 0.0003, lat + 0.0006)], crs=4326)
    crs = metric_crs(boundary)
    options = {"target_crs": target, "drawing_unit": unit, "reference_circle": True}
    projection = select_cad_crs(boundary, options)
    layers, _ = build_engineering(roads, boundary, crs, buildings=buildings)
    layers["drafting_points"] = drafting_points(layers, crs)
    layers["reference_circle"] = gpd.GeoDataFrame(geometry=[reference_circle((lon, lat))], crs=4326)
    out.mkdir(parents=True, exist_ok=True)
    metadata = save_dxf(out / "da_drafting.dxf", {**layers, "boundary": boundary}, projection)
    write_json(out / "cad_georeference.json", metadata)
    for label, layer in (("boundary", boundary), ("roads", roads), ("buildings", buildings),
                         ("reference_circle", layers["reference_circle"])):
        export_geojson(out / f"{label}.geojson", layer)
    return metadata


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("output/cad_examples"))
    args = parser.parse_args()
    summary = {}
    for name in EXAMPLES:
        metadata = make_example(name, args.output / name)
        validation = metadata["validation"]
        summary[name] = {
            "base_point": metadata["base_point"],
            "selected_crs": metadata["selected"]["id"],
            "drawing_unit": metadata["drawing"]["unit"],
            "selection": metadata["selection"],
            "numerical_transformation": validation["numerical_transformation"],
            "max_dxf_control_error_m": validation["cad_entity_coordinates"]["max_position_error_m"],
            "max_dxf_baseline_scale_error_ppm": max(abs(baseline["scale_error_ppm"])
                                                  for baseline in validation["cad_entity_coordinates"]["baselines"]),
            "max_dxf_baseline_rotation_error_deg": max(abs(baseline["rotation_error_deg"])
                                                     for baseline in validation["cad_entity_coordinates"]["baselines"]),
            "max_grid_vs_geodesic_ppm": max(abs(baseline["grid_vs_geodesic_ppm"])
                                           for baseline in validation["cad_entity_coordinates"]["baselines"]),
            "autocad_geolocation": validation["autocad_geolocation"],
            "source_data_accuracy": {"status": "not_measured", "fixture": "synthetic geometries at real locations"},
        }
    write_json(args.output / "global_validation.json", summary)


if __name__ == "__main__":
    main()
