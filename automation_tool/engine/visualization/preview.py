"""Generate a Folium preview from the exported geometries."""
from html import escape
import json
from os import getenv

from branca.element import MacroElement, Template
import folium
import geopandas as gpd
from folium.plugins import MeasureControl

from engine.cad.crs import UNITS, UNIT_SYMBOLS, metric_crs
from engine.cad.layer_export import PICKABLE_LINES
from engine.roads.curve_review import review_points
from engine.visualization.aerial_review import AerialReviewControl
from engine.visualization.draft_review import DraftReviewControl
from engine.visualization.map_tools import MapToolsControl


def render_saved_preview(folder, engineering_layers, *, hd_imagery=None, satellite_endpoint=None,
                         google_satellite_endpoint=None, google_maps_js_key=None):
    """Build the current review map using the completed run's saved geometry."""
    def read(name):
        return json.loads((folder / name).read_text(encoding="utf-8"))

    boundary = read("boundary.geojson")
    bounds = gpd.GeoDataFrame.from_features(boundary["features"], crs=4326).total_bounds
    engineering = None
    if (folder / "road_centerlines.geojson").is_file():
        engineering = {}
        for name in (*engineering_layers, "drafting_points", "reference_circle", "review_points", "review_curves",
                     "plat_row_edges", "plat_boc_edges", "plat_eoc_edges", "plat_field_points",
                     "plat_width_dimensions", "plat_boc_midpoints", "plat_boc_centerlines",
                     "plat_corner_arcs", "plat_arc_endpoints", "parcels"):
            filename = f"{name}.geojson"
            if (folder / filename).is_file():
                engineering[name] = read(filename)
            elif name not in {"reference_circle", "review_points", "review_curves", "plat_boc_centerlines"}:
                engineering[name] = {"type": "FeatureCollection", "features": []}
        if "review_points" not in engineering:
            centerlines = gpd.GeoDataFrame.from_features(engineering["road_centerlines"]["features"], crs=4326)
            if not centerlines.empty:
                area = gpd.GeoDataFrame.from_features(boundary["features"], crs=4326)
                engineering["review_points"] = json.loads(
                    review_points(centerlines.to_crs(metric_crs(area))).to_json(drop_id=True))
    if engineering and engineering.get("parcels", {}).get("features"):
        from engine.sources.parcels.display import parcel_lines
        parcel_frame = gpd.GeoDataFrame.from_features(engineering["parcels"]["features"], crs=4326)
        area_frame = gpd.GeoDataFrame.from_features(boundary["features"], crs=4326)
        engineering["parcels"] = json.loads(parcel_lines(parcel_frame, area_frame).to_json(drop_id=True, na="null"))
    georeference = folder / "cad_georeference.json"
    metadata = read(georeference.name) if georeference.is_file() else {}
    base = metadata.get("base_point")
    overlay = None
    if hd_imagery is not None:
        from engine.road_detail.imagery import load_map_overlay

        raster, imagery = hd_imagery
        image, bounds_on_map = load_map_overlay(raster)
        overlay = (image, bounds_on_map, imagery.get("source", {}).get("attribution", ""))
    return render_preview(
        bounds, boundary, read("roads.geojson"), read("buildings.geojson"),
        nodes=read("road_nodes.geojson") if (folder / "road_nodes.geojson").is_file() else None,
        intersections=read("intersections.geojson") if (folder / "intersections.geojson").is_file() else None,
        engineering=engineering,
        base_point=(base["longitude"], base["latitude"]) if base else None,
        drawing_unit=metadata.get("drawing", {}).get("unit", "metre"),
        hd_overlay=overlay, satellite_endpoint=satellite_endpoint,
        google_satellite_endpoint=google_satellite_endpoint, google_maps_js_key=google_maps_js_key,
    )


def save_preview(path, bounds, boundary, roads, buildings, **options):
    path.write_text(render_preview(bounds, boundary, roads, buildings, **options), encoding="utf-8")


def render_preview(bounds, boundary, roads, buildings, *, nodes=None, intersections=None,
                   engineering=None, base_point=None, drawing_unit="metre", hd_overlay=None,
                   satellite_endpoint=None, google_satellite_endpoint=None, google_maps_js_key=None):
    west, south, east, north = bounds
    imagery_url = getenv("GIS_SATELLITE_TILE_URL", "").strip()
    attribution = getenv("GIS_SATELLITE_ATTRIBUTION", "").strip()
    imagery_name = "Satellite"
    has_imagery = bool(imagery_url.startswith("https://") and attribution
                       and all(token in imagery_url for token in ("{z}", "{x}", "{y}")))
    preview = folium.Map(tiles=None, control_scale=True, prefer_canvas=True, max_zoom=24)
    attribution_control = MacroElement()
    attribution_control._template = Template("""
        {% macro script(this, kwargs) %}
        {{ this._parent.get_name() }}.attributionControl.setPrefix(false);
        {% endmacro %}
    """)
    attribution_control.add_to(preview)
    # Fetched through the server that serves this preview (app/routes/osm_tiles.py), which OpenStreetMap accepts
    # even when the viewer sends no Referer.
    street = folium.TileLayer("/api/osm-tiles/{z}/{x}/{y}.png", attr="&copy; OpenStreetMap contributors",
                              name="Street map", show=hd_overlay is None,
                              max_native_zoom=19, max_zoom=24, control=False).add_to(preview)
    basemaps = [("Street map", street)]
    if has_imagery and hd_overlay is None:
        native_zoom = getenv("GIS_SATELLITE_NATIVE_ZOOM", "19").strip()
        native_zoom = min(24, int(native_zoom)) if native_zoom.isascii() and native_zoom.isdecimal() and len(native_zoom) <= 2 else 19
        configured = folium.TileLayer(
            tiles=imagery_url, attr=escape(attribution), name=escape(imagery_name),
            max_native_zoom=native_zoom, max_zoom=24, show=False, control=False,
        ).add_to(preview)
        basemaps.append((imagery_name, configured))
    if hd_overlay is not None:
        image, bounds_on_map, source = hd_overlay
        name = "Satellite"
        layer = folium.raster_layers.ImageOverlay(
            image, bounds_on_map, name=name, opacity=1, interactive=False,
            overlay=False, attribution=escape(source), control=False,
        ).add_to(preview)
        basemaps.append((name, layer))
    export_layers, context_layers = {}, []
    if base_point is not None:
        lon, lat = base_point
        export_layers["geo_base"] = folium.Marker(
            [lat, lon], tooltip=f"CAD base point ({lon:.8f}, {lat:.8f})").add_to(preview)
    map_tools = MapToolsControl()
    map_tools.bounds = [[south, west], [north, east]]
    map_tools.google_maps_js_key = google_maps_js_key or None   # only when the page is served, never saved
    map_tools.add_to(preview)
    drawing_layers = []
    for name, data, color, opacity, weight in (
        ("Buildings", buildings, "#555b61", 0.55, 1),
        ("Roads", roads, "#1769d1", 0, 3),
        ("Boundary", boundary, "#cc2626", 0, 3),
    ):
        layer = folium.FeatureGroup(name=name, show=name == "Boundary" or engineering is None)
        if data["features"]:
            folium.GeoJson(
                data,
                style_function=lambda _, color=color, opacity=opacity, weight=weight: {
                    "color": color, "weight": weight, "fillOpacity": opacity
                },
            ).add_to(layer)
        layer.add_to(preview)
        if name == "Boundary":
            export_layers["boundary"] = layer
        else:
            context_layers.append(layer)
            drawing_layers.append(layer)
    if engineering and engineering.get("parcels", {}).get("features"):
        credit = "; ".join(sorted({str(feature.get("properties", {}).get("attribution") or feature.get("properties", {}).get("source", "Parcel GIS provider")) for feature in engineering["parcels"]["features"]}))
        parcel_layer = folium.GeoJson(engineering["parcels"], name="Parcel boundaries", attribution=escape(credit),
                       style_function=lambda _: {"color": "#f59e0b", "weight": 1.5, "fillOpacity": 0}).add_to(preview)
        for feature in engineering["parcels"]["features"]:
            props = feature.get("properties", {})
            number = props.get("house_number")
            lon, lat = props.get("label_lon"), props.get("label_lat")
            if isinstance(number, str) and number and isinstance(lon, (int, float)) and isinstance(lat, (int, float)):
                folium.Marker([lat, lon], icon=folium.DivIcon(html='<span style="font-size:11px;font-weight:bold;color:#8a5100;white-space:nowrap">' + escape(number) + '</span>'),
                              tooltip=escape(str(props.get("address") or "Address unavailable"))).add_to(parcel_layer)
        export_layers["parcels"] = parcel_layer
        drawing_layers.append(parcel_layer)
    for name, data, color, radius in (
        ("Road network nodes", nodes, "#126c54", 3),
        ("Intersection candidates", intersections, "#7625a6", 5),
    ):
        if data is None:
            continue
        layer = folium.FeatureGroup(name=name, show=False)
        if data["features"]:
            folium.GeoJson(
                data,
                marker=folium.CircleMarker(
                    radius=radius, color=color, fill=True, fill_opacity=0.85, weight=1
                ),
            ).add_to(layer)
        layer.add_to(preview)
        context_layers.append(layer)
    point_layer = centerline_layer = None
    edge_groups = []
    if engineering is not None:
        for key in PICKABLE_LINES:
            for index, feature in enumerate(engineering.get(key, {}).get("features", [])):
                feature["properties"]["_cad_line_index"] = index
        folium.map.CustomPane("road-edges", z_index=410, pointer_events=True).add_to(preview)
        for key, label, color, fill, dash in (
            ("engineering_buildings", "Drafted buildings", "#267af0", 0.12, None),
            ("building_service_candidates", "Candidate building connections", "#1872ad", 0, "3 4"),
            ("review_flags", "Engineer review flags", "#bd3127", 0.7, None),
            ("road_surfaces", "Preliminary road surfaces", "#516275", 0.35, None),
            ("observed_road_edges", "Surveyed or traced road edges", "#f79009", 0, None),
            ("road_left_edges", "Drafted left road edges", "#22b83c", 0, None),
            ("road_right_edges", "Drafted right road edges", "#007f85", 0, None),
            ("road_junctions", "Drafted junctions", "#00a9c0", 0.13, None),
            ("fiber_alignments", "Preliminary fiber alignments", "#b82773", 0, "7 5"),
            ("road_crossings", "Proposed road crossings", "#9b275c", 0.6, None),
            ("road_centerlines", "Engineering centerlines", "#1769d1", 0, None),
        ):
            if key == "road_centerlines" and "plat_boc_centerlines" in engineering:
                continue
            if key == "observed_road_edges" and not engineering.get(key, {}).get("features"):
                continue
            is_edge = key in {"road_left_edges", "road_right_edges", "observed_road_edges"}
            if (is_edge or key == "road_surfaces") and not engineering[key]["features"]:
                label += " (no geometry)"
            layer = folium.FeatureGroup(name=label, show=key in {
                "road_centerlines", "road_left_edges", "road_right_edges", "observed_road_edges",
                "road_junctions", "engineering_buildings",
            })
            if engineering[key]["features"]:
                popup = None
                if key == "road_centerlines":
                    for feature in engineering[key]["features"]:
                        props = feature["properties"]
                        for field in ("road_id", "name", "limitations"):
                            if isinstance(props.get(field), str):
                                props[field] = escape(props[field])
                    popup = folium.GeoJsonPopup(
                        fields=["road_id", "name", "width_m", "width_ft", "width_source",
                                "width_status", "confidence", "method", "limitations", "length_m", "area_m2", "network_coverage", "geometry_method"],
                        aliases=["Road", "Name", "Width (m)", "Width (ft)", "Width source",
                                 "Width status", "Confidence", "Width method", "Limitations", "Length (m)", "Area (m²)", "Coverage", "Method"],
                    )
                if is_edge:
                    fields = (["edge_id", "source", "source_type"] if key == "observed_road_edges"
                              else ["road_id", "name", "width_source"])
                    for feature in engineering[key]["features"]:
                        props = feature["properties"]
                        for field in fields:
                            value = props.get(field)
                            props[field] = escape(str(value)) if value is not None else ""
                    popup = folium.GeoJsonPopup(
                        fields=fields,
                        aliases=(["Edge ID", "Source", "Source type"] if key == "observed_road_edges"
                                 else ["Road ID", "Road name", "Width source"]),
                    )
                if key == "review_flags":
                    popup = folium.GeoJsonPopup(fields=["flag"], aliases=["Review flag"])
                folium.GeoJson(
                    engineering[key], popup=popup, **({"pane": "road-edges"} if is_edge else {}),
                    smooth_factor=0 if is_edge else None,
                    marker=folium.CircleMarker(radius=4, fill=True),
                    style_function=lambda _, color=color, fill=fill, dash=dash: {
                        "color": color, "weight": 2, "fillOpacity": fill, "dashArray": dash,
                    },
                ).add_to(layer)
            layer.add_to(preview)
            drawing_layers.append(layer)
            if key == "building_service_candidates":
                context_layers.append(layer)
            else:
                export_layers[key] = layer
            if key == "road_centerlines":
                centerline_layer = layer
            if key in {"road_left_edges", "road_right_edges"} and engineering[key]["features"]:
                edge_groups.append((key.split("_")[1], layer))
        for key, label, color in (
            ("plat_row_edges", "ROW from plat survey", "#b64b17"),
            ("plat_boc_edges", "BOC from plat survey", "#007d91"),
            ("plat_eoc_edges", "EOC from plat survey", "#7e35bd"),
            ("plat_field_points", "Plat field points", "#175b96"),
            ("plat_boc_midpoints", "BOC midpoint references", "#007d91"),
            ("plat_boc_centerlines", "BOC centerline", "#007d91"),
            ("plat_corner_arcs", "BOC corner and road-end arcs", "#a03e8b"),
            ("plat_arc_endpoints", "BOC arc endpoint points", "#a03e8b"),
        ):
            document = engineering.get(key)
            if not document or not document["features"]:
                continue
            if key == "plat_field_points":
                fields = ["road", "fid", "longitude", "latitude", "row_width", "boc_width", "eoc_width", "unit"]
            elif key == "plat_boc_midpoints":
                fields = ["road", "field_fid", "boc_width", "unit", "map_reference"]
            elif key == "plat_boc_centerlines":
                fields = ["road", "reference"]
            elif key in {"plat_corner_arcs", "plat_arc_endpoints"}:
                fields = ["kind", "radius_m"]
            else:
                fields = ["road", "edge_type", "side", "length_m", "reference", "position_status", "width_model"]
            for feature in document["features"]:
                props = feature["properties"]
                for field in fields:
                    value = props.get(field)
                    props[field] = escape(value) if isinstance(value, str) else value
            group = folium.FeatureGroup(name=label, show=key != "plat_arc_endpoints")
            folium.GeoJson(
                document, pane="road-edges", smooth_factor=0,
                marker=folium.CircleMarker(radius=5, color=color, fill=True),
                popup=folium.GeoJsonPopup(fields=fields),
                style_function=lambda feature, color=color: {
                    "color": color, "weight": 3,
                    "dashArray": "7 5" if feature["properties"].get("position_status") == "auto_preview" else None,
                },
            ).add_to(group)
            group.add_to(preview)
            drawing_layers.append(group)
            export_layers[key] = group
        points = engineering.get("drafting_points")
        if points and points["features"]:
            point_layer = folium.FeatureGroup(name="Drafting points", show=False)
            for feature in points["features"]:
                lon, lat = feature["geometry"]["coordinates"][:2]
                feature["properties"]["latitude"] = round(lat, 8)
                feature["properties"]["longitude"] = round(lon, 8)
            folium.GeoJson(
                points,
                marker=folium.CircleMarker(radius=2.5, color="#72570a",
                                           fill=True, fill_color="#ffdf44", fill_opacity=1, weight=1),
                popup=folium.GeoJsonPopup(
                    fields=["point_id", "source_layer", "latitude", "longitude"],
                    aliases=["Point", "Source layer", "Latitude", "Longitude"],
                    class_name="drafting-point-details",
                ),
            ).add_to(point_layer)
            point_layer.add_to(preview)
            drawing_layers.append(point_layer)
            export_layers["drafting_points"] = point_layer
            point_popup = MacroElement()
            point_popup._template = Template("""
                {% macro script(this, kwargs) %}
                (() => {
                    const map = {{ this._parent.get_name() }};
                    map.on("popupopen", ({popup}) => {
                        const root = popup.getElement();
                        if (!root?.classList.contains("drafting-point-details")) return;
                        const content = root.querySelector(".leaflet-popup-content");
                        const table = content?.querySelector("table");
                        if (!table || content.querySelector("a")) return;
                        const rows = table.rows;
                        const coords = [rows[2].cells[1].textContent, rows[3].cells[1].textContent];
                        const link = document.createElement("a");
                        const url = new URL("https://www.google.com/maps/@");
                        url.search = new URLSearchParams({
                            api: "1", map_action: "pano",
                            viewpoint: coords.join(",")
                        });
                        link.href = url.href;
                        link.target = "_blank";
                        link.rel = "noopener noreferrer";
                        link.textContent = "Show Street View near this point";
                        // A plain click shows Street View on this map; modified clicks keep the new-tab link.
                        link.addEventListener("click", event => {
                            const [latitude, longitude] = coords.map(Number);
                            if (event.button || event.ctrlKey || event.metaKey || event.shiftKey ||
                                    typeof map.openStreetView !== "function" ||
                                    !Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
                            event.preventDefault();
                            map.closePopup();
                            map.openStreetView([latitude, longitude]);
                        });
                        // No popup.update() here: it rebuilds the content from its function and would drop the link.
                        // The shared popup is rebuilt for each point, so the link is added again every time.
                        link.style.cssText = "display:block;margin-top:6px";
                        content.append(link);
                    });
                })();
                {% endmacro %}
            """)
            point_popup.add_to(preview)
        circle = engineering.get("reference_circle")
        if circle:
            export_layers["reference_circle"] = folium.GeoJson(circle, name="50 m geodesic reference circle",
                           style_function=lambda _: {"color": "#72570a", "fill": False,
                                                     "weight": 2, "dashArray": "5 5"}).add_to(preview)
        metres_per_unit = UNITS[drawing_unit][1]
        unit = UNIT_SYMBOLS[drawing_unit]
        plat_dimensions = engineering.get("plat_width_dimensions", {}).get("features", [])
        if plat_dimensions:
            width_group = folium.FeatureGroup(name="Plat width dimensions", show=True)
            width_colors = {"ROW": "#b64b17", "BOC": "#007d91", "EOC": "#7e35bd"}
            by_point = {}
            for feature in plat_dimensions:
                props = feature["properties"]
                coords = feature["geometry"]["coordinates"]
                edge = props["edge_type"]
                color = width_colors[edge]
                label = f"{edge} {props['width_m'] / metres_per_unit:.2f} {unit}"
                folium.PolyLine(
                    [(lat, lon) for lon, lat in coords], color=color, weight=2, pane="road-edges",
                    tooltip=label,
                ).add_to(width_group)
                point = by_point.setdefault(props["fid"], {
                    "lat": (coords[0][1] + coords[1][1]) / 2,
                    "lon": (coords[0][0] + coords[1][0]) / 2,
                    "widths": [],
                })
                point["widths"].append(f'<span style="color:{color}">{escape(label)}</span>')
            for point in by_point.values():
                folium.Marker(
                    [point["lat"], point["lon"]],
                    icon=folium.DivIcon(html='<span class="engineering-dimension plat-width-label">' +
                        " | ".join(point["widths"]) + "</span>", icon_anchor=(0, -7)),
                ).add_to(width_group)
            width_group.add_to(preview)
            drawing_layers.append(width_group)
            export_layers["plat_width_dimensions"] = width_group
        dimensions = folium.FeatureGroup(name="Road dimensions", show=False)
        for feature in engineering["road_dimensions"]["features"]:
            lon, lat = feature["geometry"]["coordinates"][:2]
            props = feature["properties"]
            width = props["width_m"]
            label = "Width unavailable" if width is None else f"Width {width / metres_per_unit:.1f} {unit}"
            length = props["length_m"] / metres_per_unit
            folium.Marker([lat, lon], icon=folium.DivIcon(
                html=f'<span class="engineering-dimension">{label} · {length:.1f} {unit} long</span>'
            )).add_to(dimensions)
        dimensions.add_to(preview)
        drawing_layers.append(dimensions)
        export_layers["road_dimensions"] = dimensions
        preview.get_root().header.add_child(folium.Element("""
            <style>
            .engineering-dimension {display:none; white-space:nowrap; background:#fff;
               color:#152534; padding:2px 5px; border:1px solid #667682; font-size:11px}
            .engineering-zoom .engineering-dimension {display:inline-block}
            .plat-width-label {font-weight:650; pointer-events:none}
            </style>
        """))
        zoom_labels = MacroElement()
        zoom_labels._template = Template("""
            {% macro script(this, kwargs) %}
            const drawingMap = {{ this._parent.get_name() }};
            const updateDimensionVisibility = () => drawingMap.getContainer().classList.toggle(
                "engineering-zoom", drawingMap.getZoom() >= 17);
            drawingMap.on("zoomend", updateDimensionVisibility);
            updateDimensionVisibility();
            {% endmacro %}
        """)
        zoom_labels.add_to(preview)
        MeasureControl(primary_length_unit="meters", secondary_length_unit="feet",
                       primary_area_unit="sqmeters", secondary_area_unit="sqfeet").add_to(preview)
    if engineering is not None:
        empty_features = {"type": "FeatureCollection", "features": []}
        folium.map.CustomPane("measurement-checkpoints", z_index=450, pointer_events=True).add_to(preview)
        checkpoints = folium.GeoJson(
            engineering.get("review_points", empty_features),
            name="Measurement edit checkpoints", show=False,
            marker=folium.CircleMarker(radius=6, color="#3c2a0e", fill_color="#ffd94e",
                                       fill_opacity=1, pane="measurement-checkpoints"),
        ).add_to(preview)
        curves = folium.GeoJson(
            engineering.get("review_curves", empty_features), name="Review curves",
            style_function=lambda _: {"color": "#ff55e1", "weight": 5},
        ).add_to(preview)
        DraftReviewControl(checkpoints, curves, centerline_layer, edge_groups).add_to(preview)
        export_layers.update(review_points=checkpoints, review_curves=curves)
    folium.LayerControl().add_to(preview)
    export_preview = MacroElement()
    export_preview.groups = export_layers
    export_preview.pickable = {key: layer for key, layer in export_layers.items() if key in PICKABLE_LINES}
    export_preview.context = context_layers
    export_preview._template = Template("""
        {% macro script(this, kwargs) %}
        (() => {
            const map = {{ this._parent.get_name() }};
            const origin = new URL(window.location.href).origin;
            const groups = {
                {% for key, layer in this.groups.items() %}"{{ key }}": {{ layer.get_name() }},{% endfor %}
            };
            const context = [{% for layer in this.context %}{{ layer.get_name() }},{% endfor %}];
            const pickable = {
                {% for key, layer in this.pickable.items() %}"{{ key }}": {{ layer.get_name() }},{% endfor %}
            };
            let picking = false;
            const lines = new Map();
            const arcEndpoints = [];
            // Retained Stage 1 geometry is blue, so a green line always means a section that actually moved.
            const stageStyles = {
                boc: {color: "#4f8cff", weight: 3}, curve: {color: "#4f8cff", weight: 3},
                midpoint: {color: "#8fb3ff", weight: 2, dashArray: "5 6"},
                refined_curve: {color: "#22c55e", weight: 5},
                original_boc_section: {color: "#94a3b8", weight: 2, dashArray: "3 5"}
            };
            function stageStyle(feature) {
                const props = feature.properties || {};
                if (props.kind === "changed_boc")
                    return {color: props.evidence_class === "width_mismatch_balanced" ? "#f59e0b" : "#22c55e",
                            weight: 6, opacity: .95};
                return Object.assign({opacity: .95}, stageStyles[props.kind] || stageStyles.boc);
            }
            const stageComparison = L.geoJSON(null, {interactive: false, style: stageStyle});
            const stageLegend = document.createElement("div");
            stageLegend.className = "map-overlay-legend";
            stageLegend.setAttribute("role", "group");
            stageLegend.setAttribute("aria-label", "Stage 2 map key");
            // right:60px keeps the yellow Street View person (bottom right corner) free of the key
            stageLegend.style.cssText = "position:absolute;right:60px;bottom:24px;z-index:1000;display:none;" +
                "background:white;padding:8px 12px;border:1px solid #555;font:12px/1.6 sans-serif;max-width:280px";
            const legendTitle = document.createElement("b");
            legendTitle.textContent = "Stage 2 key";
            stageLegend.append(legendTitle);
            for (const [line, label] of [
                ["3px solid #4f8cff", "Retained Stage 1 BOC (unchanged)"],
                ["6px solid #22c55e", "Changed: both curbs seen at the supplied width"],
                ["6px solid #f59e0b", "Changed: balanced placement, review (visible road differs from the supplied width)"],
                ["2px dashed #94a3b8", "Original position of a changed section"]]) {
                const row = document.createElement("div");
                const swatch = document.createElement("span");
                swatch.style.cssText = "display:inline-block;width:28px;height:0;margin-right:8px;" +
                    "vertical-align:middle;border-top:" + line;
                row.append(swatch, label);
                stageLegend.append(row);
            }
            map.getContainer().append(stageLegend);
            const evidenceColors = {original_boc: "#94a3b8", original_curve: "#94a3b8",
                subpixel_point: "#28d8f0", paired_point: "#4ceb84", uncertain: "#fa9850",
                reference_midpoint: "#35b4fd", raw_model: "#e05bf5", review_trial: "#ffc145",
                junction_trial: "#fe8f59", junction_conflict: "#fa5252"};
            const evidenceColor = feature => evidenceColors[feature.properties?.kind] || "#a79aef";
            const stageEvidence = L.geoJSON(null, {
                style: feature => ({color: evidenceColor(feature), weight: 2, dashArray: "4 5"}),
                pointToLayer: (feature, latlng) => L.circleMarker(latlng,
                    {radius: 3, color: evidenceColor(feature), fillOpacity: .85, weight: 1}),
                interactive: false
            }).addTo(map);
            const stageWindow = L.layerGroup().addTo(map);
            let stageJob = null;
            const replaced = ["plat_boc_edges", "plat_boc_centerlines", "plat_corner_arcs"];
            let baseLayers = [];
            function showComparison(visible) {
                const active = map.hasLayer(stageComparison);
                if (visible && !active) {
                    baseLayers = replaced.map(key => groups[key]).filter(layer => layer && map.hasLayer(layer));
                    for (const layer of baseLayers) map.removeLayer(layer);
                    stageComparison.addTo(map);
                } else if (!visible && active) {
                    stageComparison.remove();
                    for (const layer of baseLayers) map.addLayer(layer);
                    baseLayers = [];
                }
                map.getContainer().dataset.stageTwoLayout = String(map.hasLayer(stageComparison));
                stageLegend.style.display = map.hasLayer(stageComparison) ? "block" : "none";
            }
            window.addEventListener("message", event => {
                if (event.source !== window.parent || event.origin !== origin) return;
                if (event.data?.type === "stage-2-comparison") {
                    if (event.data.job !== stageJob) {
                        stageJob = event.data.job;
                        stageComparison.clearLayers();
                        if (event.data.geometry?.type === "FeatureCollection")
                            stageComparison.addData(event.data.geometry);
                    }
                    showComparison(Boolean(event.data.visible && stageComparison.getLayers().length));
                } else if (event.data?.type === "stage-2-evidence") {
                    stageEvidence.clearLayers();
                    if (event.data.geometry?.type === "FeatureCollection")
                        stageEvidence.addData(event.data.geometry);
                } else if (event.data?.type === "stage-2-window") {
                    stageWindow.clearLayers();
                    const b = event.data.bounds;
                    if (!Array.isArray(b) || b.length !== 4 || !b.every(Number.isFinite)) return;
                    const caption = document.createElement("span");
                    caption.textContent = event.data.source || "Native imagery window";
                    L.rectangle([[b[1], b[0]], [b[3], b[2]]],
                        {color:"#feae2f", weight:2, fill:false, dashArray:"6 5"})
                        .bindTooltip(caption).addTo(stageWindow);
                    if (event.data.inspect === true) map.fitBounds([[b[1], b[0]], [b[3], b[2]]], {padding: [24, 24], maxZoom: 21, animate: false});
                }
            });
            groups.plat_arc_endpoints?.eachLayer(geojson => geojson.eachLayer(layer => {
                arcEndpoints.push({geojson, layer, id: "plat_corner_arcs:" + layer.feature.properties.arc_id});
            }));
            for (const [key, group] of Object.entries(pickable)) {
                group.eachLayer(geojson => geojson.eachLayer((layer) => {
                    const feature = layer.feature;
                    if (!feature || !["LineString", "MultiLineString"].includes(feature.geometry.type)) return;
                    const index = feature.properties._cad_line_index;
                    const id = key + ":" + index;
                    lines.set(id, {layer, geojson});
                    const popup = layer.getPopup();
                    layer.on("click", () => {
                        if (!picking) return;
                        layer.closePopup();
                        window.parent.postMessage({type: "cad-line-picked", id,
                            road: feature.properties.road || feature.properties.name || ""}, origin);
                    });
                    layer.on("mouseover", () => {
                        if (picking && geojson.hasLayer(layer)) layer.setStyle({weight: 6});
                    });
                    layer.on("mouseout", () => {
                        if (geojson.hasLayer(layer)) geojson.resetStyle(layer);
                    });
                    lines.get(id).popup = popup;
                }));
            }
            window.addEventListener("message", event => {
                if (event.source !== window.parent || event.origin !== origin ||
                    event.data?.type !== "cad-layer-preview" || !Array.isArray(event.data.layers)) return;
                const selected = new Set(event.data.layers);
                const excluded = new Set(event.data.excluded || []);
                picking = Boolean(event.data.picking);
                for (const [id, {layer, geojson, popup}] of lines) {
                    if (excluded.has(id)) {
                        if (geojson.hasLayer(layer)) geojson.removeLayer(layer);
                    } else if (!geojson.hasLayer(layer)) {
                        geojson.addLayer(layer);
                    }
                    if (picking && layer.getPopup()) layer.unbindPopup();
                    else if (!picking && popup && !layer.getPopup()) layer.bindPopup(popup);
                }
                for (const {geojson, layer, id} of arcEndpoints) {
                    if (excluded.has(id)) geojson.removeLayer(layer);
                    else if (!geojson.hasLayer(layer)) geojson.addLayer(layer);
                }
                for (const layer of context) map.removeLayer(layer);
                const showingStageTwo = map.hasLayer(stageComparison);
                if (showingStageTwo)
                    baseLayers = replaced.filter(key => selected.has(key)).map(key => groups[key]).filter(Boolean);
                for (const [key, layer] of Object.entries(groups)) {
                    if (selected.has(key) && !(showingStageTwo && replaced.includes(key))) map.addLayer(layer);
                    else map.removeLayer(layer);
                }
            });
        })();
        {% endmacro %}
    """)
    export_preview.add_to(preview)
    deferred = satellite_endpoint if not has_imagery and hd_overlay is None else None
    AerialReviewControl(basemaps, point_layer, drawing_layers if len(basemaps) > 1 or deferred else [],
                        deferred, google_satellite_endpoint).add_to(preview)
    preview.fit_bounds([[south, west], [north, east]])
    preview.get_root().html.add_child(folium.Element("""
        <div class="map-overlay-legend" style="position:fixed;bottom:24px;left:12px;z-index:1000;
                    background:white;padding:8px 12px;border:1px solid #555">
          <b>Map legend</b><br>
          <span style="color:#cc2626">■</span> Project boundary<br>
          <span style="color:#1769d1">■</span> Mapped roads<br>
          <span style="color:#555b61">■</span> Buildings
        </div>
    """))
    return preview.get_root().render()
