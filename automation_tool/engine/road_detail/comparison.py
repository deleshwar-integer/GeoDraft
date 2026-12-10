"""Stage 2 map previews and measurements on the shared valid area."""
from math import ceil, hypot

from branca.element import MacroElement
import cv2
import folium
from jinja2 import Template
import numpy as np
from PIL import Image
from pyproj import Transformer
import rasterio
from rasterio.features import geometry_mask
from rasterio.transform import from_origin
from rasterio.warp import calculate_default_transform, reproject, Resampling, transform_bounds
from shapely import transform
from shapely.geometry import Polygon, mapping

from engine.road_detail.imagery import affine_xy


def project_area(area, source, target):
    return transform(area, Transformer.from_crs(source, target, always_xy=True).transform, interleaved=False)


def _rgb(source):
    names = [band.name for band in source.colorinterp]
    colors = ("red", "green", "blue")
    if all(color in names for color in colors):
        bands = [names.index(color) + 1 for color in colors]
    else:
        bands = [1, 2, 3] if source.count >= 3 else [1, 1, 1]
    return source.read(bands)


def _grid_size(source, crs):
    to_metric = Transformer.from_crs(source.crs, crs, always_xy=True)
    col, row = source.width / 2, source.height / 2
    x, y = to_metric.transform(*affine_xy(source.transform, col, row), errcheck=True)
    return [hypot(px - x, py - y) for px, py in (
        to_metric.transform(*affine_xy(source.transform, *point), errcheck=True)
        for point in ((col + 1, row), (col, row + 1))
    )]


def _coverage(source, valid, area, crs):
    area_native = project_area(area, "EPSG:4326", source.crs)
    inside = geometry_mask([mapping(area_native)], out_shape=valid.shape, transform=source.transform, invert=True)
    if not inside.any():
        return 0.0
    affine, width, height = source.transform, source.width, source.height
    footprint = Polygon([affine_xy(affine, *point) for point in ((0, 0), (width, 0), (width, height), (0, height))])
    overlap = project_area(area_native.intersection(footprint), source.crs, crs).area
    total = project_area(area, "EPSG:4326", crs).area
    return round(min(1.0, overlap / total) * float(valid[inside].mean()), 5)


def build_preview(path, area, crs, metadata):
    with rasterio.open(path) as source:
        rgb = _rgb(source)
        valid = source.dataset_mask()
        grid = _grid_size(source, crs)
        coverage = _coverage(source, valid > 0, area, crs)
        if not coverage:
            raise ValueError("The image has no valid pixels in the Stage 1 DA.")
        affine, width, height = calculate_default_transform(
            source.crs, "EPSG:3857", source.width, source.height, *source.bounds,
        )
        scale = max(1, width / 1800, height / 1800)
        affine = from_origin(affine.c, affine.f, affine.a * scale, -affine.e * scale)
        width, height = ceil(width / scale), ceil(height / scale)
        pixels = np.zeros((4, height, width), dtype="uint8")
        reproject(np.vstack((rgb, valid[None])), pixels, src_transform=source.transform, src_crs=source.crs,
                  dst_transform=affine, dst_crs="EPSG:3857", resampling=Resampling.nearest)
        west, south, east, north = transform_bounds(
            "EPSG:3857", "EPSG:4326", *rasterio.transform.array_bounds(height, width, affine),
        )
        Image.fromarray(pixels.transpose(1, 2, 0)).save(path.with_suffix(".png"))
        return {
            **metadata, "file": path.name, "preview": path.with_suffix(".png").name,
            "preview_bounds": [[south, west], [north, east]], "preview_crs": "EPSG:3857",
            "pixel_spacing_m": grid, "coverage_fraction": coverage, "crs": source.crs.to_string(),
            "affine": list(source.transform)[:6], "width": source.width, "height": source.height,
            "bands": source.count, "positional_accuracy": "unverified",
        }


def compare_datasets(output, datasets, area, crs):
    if len(datasets) < 2:
        return None
    shape = project_area(area, "EPSG:4326", crs)
    west, south, east, north = shape.bounds
    spacing = max(*(max(item["pixel_spacing_m"]) for item in datasets), (east - west) / 1200, (north - south) / 1200)
    width, height = ceil((east - west) / spacing), ceil((north - south) / spacing)
    affine = from_origin(west, north, spacing, spacing)
    inside = geometry_mask([mapping(shape)], out_shape=(height, width), transform=affine, invert=True)
    gray, masks = [], []
    for item in datasets:
        with rasterio.open(output / item["file"]) as src:
            options = dict(src_transform=src.transform, src_crs=src.crs, dst_transform=affine,
                           dst_crs=crs, resampling=Resampling.nearest)
            for source, target in ((_rgb(src), gray), (src.dataset_mask(), masks)):
                values = cv2.cvtColor(source.transpose(1, 2, 0), cv2.COLOR_RGB2GRAY) if source.ndim == 3 else source
                result = np.zeros_like(inside, dtype="uint8")
                reproject(values, result, **options)
                target.append(result)
    common = inside & (masks[0] > 0) & (masks[1] > 0)
    interior = cv2.erode(common.astype("uint8"), np.ones((3, 3), dtype="uint8")).astype(bool)
    metrics = []
    for item, image in zip(datasets, gray):
        metrics.append({
            "file": item["file"],
            "contrast_stddev": round(float(image[common].std()), 3) if common.any() else None,
            "laplacian_variance": round(float(cv2.Laplacian(image, cv2.CV_64F)[interior].var()), 3)
            if interior.any() else None,
        })
    return {
        "grid_m": spacing, "common_valid_coverage_fraction": float(common.sum() / inside.sum()) if inside.any() else None,
        "metrics": metrics, "positional_accuracy": "unverified",
    }


class CompareControl(MacroElement):
    _template = Template("""
    {% macro script(this, kwargs) %}
      const images = {{ this.images | tojson }};
      const map = {{ this._parent.get_name() }};
      const layers = images.map(image => L.imageOverlay(image.preview, image.preview_bounds, {
        attribution: image.attribution, pane: 'tilePane'
      }).addTo(map));
      const control = L.control({position: 'topright'});
      control.onAdd = () => {
        const panel = L.DomUtil.create('div', 'leaflet-bar');
        panel.style.cssText = 'background:white;padding:10px;max-width:260px;font:14px/1.5 sans-serif';
        L.DomEvent.disableClickPropagation(panel);
        const append = (text) => {
          const row = document.createElement('div');
          row.textContent = text;
          panel.append(row);
        };
        for (const image of images) {
          const gsd = image.native_gsd_m == null ? 'Native GSD unknown' :
            (image.native_gsd_m * 100).toLocaleString() + ' cm native GSD';
          const coverage = (image.coverage_fraction * 100).toFixed(1) + '% DA coverage';
          append([image.provider, image.capture_date, gsd, coverage].filter(Boolean).join(' ? '));
        }
        if (layers.length > 1) {
          const slider = document.createElement('input');
          slider.type = 'range';
          slider.min = '0';
          slider.max = '100';
          slider.value = '50';
          slider.setAttribute('aria-label', 'Comparison image opacity');
          slider.oninput = () => layers[1].setOpacity(Number(slider.value) / 100);
          panel.append(slider);
          layers[1].setOpacity(0.5);
        }
        append('Web map preview');
        return panel;
      };
      control.addTo(map);
    {% endmacro %}
    """)

    def __init__(self, images):
        super().__init__()
        self.images = images


def write_comparison_map(output, datasets, area):
    west, south, east, north = area.bounds
    preview = folium.Map(tiles=None, control_scale=True, max_zoom=24)
    folium.GeoJson(mapping(area), style_function=lambda _: {"fillOpacity": 0, "color": "#2574da"}).add_to(preview)
    CompareControl(datasets).add_to(preview)
    preview.fit_bounds([[south, west], [north, east]], max_zoom=21)
    preview.save(str(output / "comparison.html"))


