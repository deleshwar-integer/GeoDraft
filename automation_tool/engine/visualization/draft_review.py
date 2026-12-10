"""Checkpoint measurement, curve and road-edge review tools for a drafted layout."""
from branca.element import MacroElement, Template


class DraftReviewControl(MacroElement):
    _template = Template("""
        {% macro script(this, kwargs) %}
        (() => {
            const map = {{ this._parent.get_name() }};
            const points = {{ this.points.get_name() }};
            const curves = {{ this.curves.get_name() }};
            const edgeGroups = [
                {% for side, group in this.edge_groups %}
                [{{ side | tojson }}, {{ group.get_name() }}],
                {% endfor %}
            ];
            {% if this.centerlines %}
            const centerlines = {{ this.centerlines.get_name() }};
            centerlines.eachLayer(group => group.eachLayer(line => {
                line.on("click", () => {
                    if (map.hasLayer(points) && !edgeSelection) {
                        send("draft-station-road", {road:line.feature.properties.road_id});
                    }
                });
            }));
            {% endif %}
            const workbenchOrigin = new URL(window.location.href).origin;
            let edgeSelection;
            const suggestions = new Map();
            const selectedEdges = L.layerGroup().addTo(map);
            const send = (type, data = {}) => {
                if (window.parent !== window) window.parent.postMessage({type, ...data}, workbenchOrigin);
            };
            const toolbar = L.control({position: "topleft"});
            const panel = L.DomUtil.create("div");
            panel.style.cssText = "background:white;padding:7px;border-radius:5px;max-width:190px;display:grid;gap:5px";
            function controlButton(label, action) {
                const button = document.createElement("button");
                button.type = "button";
                button.textContent = label;
                button.onclick = action;
                panel.append(button);
                return button;
            }
            const editButton = controlButton("Map measurements", () =>
                send("draft-station-toggle", {enabled:!map.hasLayer(points)}));
            const allButton = controlButton("Show all roads", () => send("draft-station-road", {road:""}));
            const cancel = controlButton("Cancel edge pick", () => stopEdgePicking());
            const redraft = controlButton("Redraft measured roads", () => send("draft-station-redraft"));
            const progress = document.createElement("small");
            progress.setAttribute("role", "status");
            progress.textContent = "Turn on measurements, then select a road or checkpoint.";
            panel.append(progress);
            cancel.hidden = allButton.hidden = redraft.hidden = true;
            redraft.disabled = true;
            toolbar.onAdd = () => panel;
            L.DomEvent.disableClickPropagation(panel);
            L.DomEvent.disableScrollPropagation(panel);
            function showToolbarState() {
                const enabled = map.hasLayer(points);
                editButton.textContent = enabled ? "Hide measurements" : "Map measurements";
                editButton.setAttribute("aria-pressed", String(enabled));
                allButton.hidden = redraft.hidden = !enabled;
            }
            map.on("layeradd layerremove", event => {
                if (event.layer === points) {
                    if (!map.hasLayer(points) && edgeSelection) stopEdgePicking();
                    showToolbarState();
                    if (map.hasLayer(points)) sections.addTo(map);
                    else sections.remove();
                }
            });

            const stationMarkers = new Map();
            const measurements = new Map();
            const sectionGraphics = new Map();
            const sections = L.layerGroup();
            let focusedRoad;
            function syncSections() {
                sections.clearLayers();
                for (const [id, graphic] of sectionGraphics) {
                    const marker = stationMarkers.get(id);
                    if (!focusedRoad || marker.feature.properties.road_id === focusedRoad) sections.addLayer(graphic);
                }
            }
            function drawSection(marker, measurement) {
                const data = marker.feature.properties;
                const id = data.checkpoint_id;
                sectionGraphics.delete(id);
                if (!measurement || !data.direction) return;
                const crs = L.CRS.EPSG3857;
                const project = ([lon, lat]) => crs.project(L.latLng(lat, lon));
                const [start, end] = data.direction.map(project);
                const tangent = end.subtract(start);
                const length = Math.hypot(tangent.x, tangent.y);
                if (!length) return;
                const center = project(marker.feature.geometry.coordinates);
                const normal = L.point(-tangent.y / length, tangent.x / length);
                const scale = 100 / map.distance(marker.getLatLng(), crs.unproject(center.add(normal.multiplyBy(100))));
                if (!Number.isFinite(scale)) return;
                const at = offset => crs.unproject(center.add(normal.multiplyBy(offset * scale)));
                const {width_m: width, offset_m: shift, radius_m: radius} = measurement;
                const ends = [at(shift + width/2), at(shift - width/2)];
                const grid = L.layerGroup();
                L.polyline(ends, {color:"#31f6c5", weight:4, dashArray:"6 4", interactive:false}).addTo(grid);
                for (const point of ends) {
                    L.circleMarker(point, {radius:5, color:"#126b52", fillColor:"#8affdc",
                        fillOpacity:1, interactive:false}).addTo(grid);
                }
                const feet = value => (value / 0.3048).toFixed(2) + " ft";
                const label = document.createElement("span");
                label.textContent = feet(width) + (radius == null ? "" : " | R " + feet(radius));
                L.tooltip({permanent:true, direction:"top", offset:[0,-4], interactive:false})
                    .setLatLng(at(shift)).setContent(label).addTo(grid);
                sectionGraphics.set(id, grid);
            }
            function colorStation(marker, filled) {
                marker.setStyle({fillColor: filled ? "#35b987" : "#ffd94e",
                    color: filled ? "#135c42" : "#3c2a0e"});
            }
            function stationPopup(marker, data) {
                const suggested = suggestions.get(data.checkpoint_id);
                const current = {...measurements.get(data.checkpoint_id), ...suggested};
                const panel = document.createElement("form");
                panel.style.cssText = "display:grid;gap:7px;min-width:190px";
                const title = document.createElement("strong");
                title.textContent = data.road_name || data.road_id;
                const subtitle = document.createElement("small");
                subtitle.textContent = data.kind + " ? station " + Number(data.station_m).toFixed(2) + " m";
                const detail = document.createElement("small");
                const [lon, lat] = marker.feature.geometry.coordinates;
                detail.textContent = lat.toFixed(7) + ", " + lon.toFixed(7);
                const units = document.createElement("select");
                units.setAttribute("aria-label", "Measurement units");
                units.add(new Option("Feet", "0.3048"));
                units.add(new Option("Metres", "1"));
                panel.append(title, subtitle, detail, units);
                const inputs = {};
                function field(key, label, required = false) {
                    const wrapper = document.createElement("label");
                    wrapper.style.display = "grid";
                    wrapper.textContent = label;
                    const input = document.createElement("input");
                    input.type = "number";
                    input.step = "any";
                    input.required = required;
                    const value = current?.[key];
                    if (value != null) input.value = String(Number((value / 0.3048).toFixed(6)));
                    wrapper.append(input);
                    panel.append(wrapper);
                    inputs[key] = input;
                }
                field("width_m", "Measured road width", true);
                field("offset_m", "Center shift (+ left, ? right)");
                const note = document.createElement("small");
                note.textContent = suggested ? "Drafted vector width and shift. Replace these with your measured values if needed."
                    : "Positive shift moves left in the orange direction of travel.";
                const bend = document.createElement("details");
                const summary = document.createElement("summary");
                summary.textContent = data.controls ? "Corner radius" : "Add a bend to this straight line";
                bend.append(summary);
                field("radius_m", "Radius");
                bend.append(inputs.radius_m.parentElement);
                let side;
                if (!data.controls) {
                    field("span_m", "Chord span across the bend");
                    bend.append(inputs.span_m.parentElement);
                    side = document.createElement("select");
                    side.setAttribute("aria-label", "Bend direction");
                    side.add(new Option("Bends left", "left"));
                    side.add(new Option("Bends right", "right"));
                    side.value = current.bend_side || "left";
                    bend.append(side);
                }
                bend.open = current.radius_m != null;
                panel.append(bend, note);
                if (edgeGroups.length === 2 && data.direction && window.parent !== window) {
                    const pickEdges = document.createElement("button");
                    pickEdges.type = "button";
                    pickEdges.textContent = "Select left and right road vectors";
                    pickEdges.onclick = () => startEdgePicking(marker, data);
                    panel.append(pickEdges);
                }
                const save = document.createElement("button");
                save.textContent = "Save checkpoint";
                save.type = "button";
                save.disabled = window.parent === window;
                const remove = document.createElement("button");
                remove.textContent = "Clear";
                remove.type = "button";
                remove.disabled = !measurements.has(data.checkpoint_id) || window.parent === window;
                remove.onclick = () => {
                    suggestions.delete(data.checkpoint_id);
                    send("draft-station-save", {id: data.checkpoint_id, measurement: null});
                    map.closePopup();
                };
                let previousScale = Number(units.value);
                units.onchange = () => {
                    const scale = Number(units.value);
                    for (const input of Object.values(inputs)) {
                        if (input.value !== "") input.value = String(Number((input.valueAsNumber * previousScale / scale).toFixed(6)));
                    }
                    previousScale = scale;
                };
                save.onclick = () => {
                    if (!panel.reportValidity()) return;
                    const scale = Number(units.value);
                    const width = inputs.width_m.valueAsNumber * scale;
                    const offset = (inputs.offset_m.valueAsNumber || 0) * scale;
                    const radius = inputs.radius_m.value ? inputs.radius_m.valueAsNumber * scale : null;
                    const span = radius !== null && inputs.span_m ? inputs.span_m.valueAsNumber * scale : null;
                    if (!Number.isFinite(width) || width < 0.5 || width > 60 || Math.abs(offset) > 30 ||
                        (radius !== null && (!Number.isFinite(radius) || radius < 0.5 || radius > 500))) {
                        note.textContent = "Use width 0.5?60 m, shift within ?30 m and radius 0.5?500 m.";
                        return;
                    }
                    if (span !== null && (!Number.isFinite(span) || span < 0.5 || span >= 2 * radius)) {
                        note.textContent = "Enter a chord span shorter than twice the radius.";
                        return;
                    }
                    suggestions.delete(data.checkpoint_id);
                    send("draft-station-save", {id: data.checkpoint_id,
                        measurement: {width_m: width, offset_m: offset, radius_m: radius,
                            span_m: span, bend_side: span === null ? null : side.value}});
                    map.closePopup();
                };
                panel.addEventListener("keydown", event => {
                    if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
                        event.preventDefault();
                        if (!save.disabled) save.click();
                    }
                });
                panel.append(save, remove);
                return panel;
            }
            let directionGuide;
            const checkpointRenderer = L.svg({pane:"measurement-checkpoints"});
            points.eachLayer(point => {
                point.options.renderer = checkpointRenderer;
                const data = point.feature.properties;
                point.bindTooltip((data.road_name || data.road_id) + " ? " + data.kind);
                if (data.checkpoint_id) {
                    stationMarkers.set(data.checkpoint_id, point);
                    if (data.measurement) {
                        measurements.set(data.checkpoint_id, data.measurement);
                        drawSection(point, data.measurement);
                    }
                    colorStation(point, !!data.measurement);
                    point.bindPopup(() => stationPopup(point, data), {maxHeight:300});
                    point.on("popupopen", () => {
                        send("draft-station-open", {id:data.checkpoint_id});
                        if (!data.direction) return;
                        directionGuide = L.polyline(data.direction.map(([lon, lat]) => [lat, lon]),
                            {color:"#ff821c", weight:5, interactive:false}).addTo(map);
                        const [lon, lat] = data.direction.at(-1);
                        directionGuide.end = L.circleMarker([lat, lon], {radius:5, color:"#ff821c",
                            fillOpacity:1, interactive:false}).bindTooltip("Forward").addTo(map).openTooltip();
                    });
                    point.on("popupclose", () => {
                        directionGuide?.end.remove();
                        directionGuide?.remove();
                        directionGuide = null;
                    });
                }
            });
            syncSections();
            if (stationMarkers.size && window.parent !== window) toolbar.addTo(map);
            curves.eachLayer(curve => {
                const radius = curve.feature.properties.radius_m;
                curve.bindTooltip("R " + (radius / 0.3048).toFixed(2) + " ft");
            });

            function stopEdgePicking() {
                edgeSelection = null;
                selectedEdges.clearLayers();
                cancel.hidden = true;
                map.getContainer().style.cursor = "";
                progress.textContent = lastProgress;
            }
            function startEdgePicking(marker, data) {
                map.closePopup();
                selectedEdges.clearLayers();
                edgeSelection = {marker, data, hits: {}};
                cancel.hidden = false;
                map.getContainer().style.cursor = "crosshair";
                for (const [, group] of edgeGroups) if (!map.hasLayer(group)) group.addTo(map);
                progress.textContent = "Select one left and one right vector on this road.";
            }
            function edgeIntersection(feature, marker, data) {
                const crs = L.CRS.EPSG3857;
                const project = ([lon,lat]) => crs.project(L.latLng(lat,lon));
                const [start, end] = data.direction.map(project);
                const center = project(marker.feature.geometry.coordinates);
                const tangent = end.subtract(start);
                const dot = point => (point.x-center.x)*tangent.x + (point.y-center.y)*tangent.y;
                const geometry = feature.geometry;
                const lines = geometry.type === "MultiLineString" ? geometry.coordinates : [geometry.coordinates];
                let closest;
                for (const coordinates of lines) {
                    const vertices = coordinates.map(project);
                    for (let i=1; i<vertices.length; i++) {
                        const a = vertices[i-1], b = vertices[i];
                        const x = dot(a), y = dot(b);
                        if (x*y > 0 || x === y) continue;
                        const point = a.add(b.subtract(a).multiplyBy(x/(x-y)));
                        const distance = point.distanceTo(center);
                        if (!closest || distance < closest.distance) closest = {point, distance};
                    }
                }
                if (!closest) return null;
                const point = crs.unproject(closest.point);
                const delta = closest.point.subtract(center);
                const sign = Math.sign(tangent.x * delta.y - tangent.y * delta.x);
                return {point, offset: sign * map.distance(marker.getLatLng(), point)};
            }
            for (const [side, group] of edgeGroups) {
                group.eachLayer(vector => vector.eachLayer(line => {
                    line.on("click", () => {
                        if (!edgeSelection) return;
                        map.closePopup();
                        const {marker, data, hits} = edgeSelection;
                        if (line.feature.properties.road_id !== data.road_id) {
                            progress.textContent = "Select an edge from the checkpoint's road.";
                            return;
                        }
                        const hit = edgeIntersection(line.feature, marker, data);
                        if (!hit) {
                            progress.textContent = "That edge does not cross this checkpoint.";
                            return;
                        }
                        hits[side] = hit;
                        selectedEdges.clearLayers();
                        for (const edge of Object.values(hits)) {
                            L.circleMarker(edge.point, {radius:6,color:"#ff821c",fillOpacity:1,interactive:false})
                                .addTo(selectedEdges);
                        }
                        if (!hits.left || !hits.right) {
                            progress.textContent = hits.left ? "Now select the right vector." : "Now select the left vector.";
                            return;
                        }
                        const width = map.distance(hits.left.point, hits.right.point);
                        if (width < 0.5 || width > 60) {
                            progress.textContent = "Those edges do not give a usable width.";
                            return;
                        }
                        suggestions.set(data.checkpoint_id, {width_m:width,
                            offset_m:(hits.left.offset + hits.right.offset)/2});
                        stopEdgePicking();
                        marker.openPopup();
                    });
                }));
            }
            let lastProgress = progress.textContent;
            window.addEventListener("message", event => {
                if (event.source !== window.parent || event.origin !== workbenchOrigin) return;
                if (event.data?.type === "draft-station-edit") {
                    if (event.data.enabled && !map.hasLayer(points)) points.addTo(map);
                    if (!event.data.enabled && map.hasLayer(points)) points.remove();
                }
                if (event.data?.type === "draft-station-focus") {
                    const road = event.data.road;
                    focusedRoad = road;
                    for (const marker of stationMarkers.values()) {
                        const show = !road || marker.feature.properties.road_id === road;
                        if (show && !points.hasLayer(marker)) points.addLayer(marker);
                        else if (!show && points.hasLayer(marker)) points.removeLayer(marker);
                    }
                    syncSections();
                }
                if (event.data?.type === "draft-station-update") {
                    const {id, measurement} = event.data;
                    if (measurement) measurements.set(id, measurement);
                    else measurements.delete(id);
                    const marker = stationMarkers.get(id);
                    if (marker) {
                        colorStation(marker, !!measurement);
                        drawSection(marker, measurement);
                        syncSections();
                    }
                }
                if (event.data?.type === "draft-station-status") {
                    lastProgress = event.data.text;
                    if (!edgeSelection) progress.textContent = lastProgress;
                    redraft.disabled = event.data.disabled;
                }
            });
        })();
        {% endmacro %}
    """)

    def __init__(self, points, curves, centerlines, edge_groups):
        super().__init__()
        self.points = points
        self.curves = curves
        self.centerlines = centerlines
        self.edge_groups = edge_groups
