"""Basemap switching and aerial imagery review for the review map."""
from branca.element import MacroElement, Template


class AerialReviewControl(MacroElement):
    _template = Template("""
        {% macro script(this, kwargs) %}
        (() => {
            const map = {{ this._parent.get_name() }};
            const satelliteEndpoint = {{ this.satellite_endpoint | tojson }};
            const googleEndpoint = {{ this.google_satellite_endpoint | tojson }};
            const workbenchOrigin = new URL(window.location.href).origin;
            const basemaps = [
                {% for name, layer in this.basemaps %}
                    [{{ name | tojson }}, {{ layer.get_name() }}],
                {% endfor %}
            ];
            const googleLayer = googleEndpoint ? L.tileLayer(googleEndpoint + "/{z}/{x}/{y}", {
                maxNativeZoom: 20, maxZoom: 24, updateWhenIdle: true
            }) : null;
            if (googleLayer) basemaps.push(["Google Satellite", googleLayer]);
            if (satelliteEndpoint) basemaps.push(["Satellite", null]);
            const control = L.control({position: "topleft"});
            const panel = L.DomUtil.create("div", "aerial-review");
            panel.style.cssText = "background:white;color:#152534;padding:8px;border-radius:4px";
            const label = document.createElement("label");
            label.textContent = "Basemap ";
            const select = document.createElement("select");
            select.className = "aerial-review-basemap";
            const status = document.createElement("div");
            status.setAttribute("role", "status");
            status.style.maxWidth = "220px";
            for (const [index, [name, layer]] of basemaps.entries()) {
                select.add(new Option(name, index, false, !!layer && map.hasLayer(layer)));
                if (!layer || layer === googleLayer) continue;
                layer.on("loading", () => {
                    if (map.hasLayer(layer)) status.textContent = "";
                });
                if (index > 0) layer.on("tileerror", () => {
                    if (map.hasLayer(layer)) status.textContent = "Some imagery tiles are unavailable here.";
                });
            }
            function activate(layer) {
                for (const [, other] of basemaps) {
                    if (other && other !== layer && map.hasLayer(other)) map.removeLayer(other);
                }
                if (!map.hasLayer(layer)) map.addLayer(layer);
                map.getContainer().dataset.googleSatellite = String(layer === googleLayer);
            }
            let satelliteLoading = false;
            let satelliteLabel = "";
            function finishSatellite(result) {
                satelliteLoading = false;
                const index = basemaps.length - 1;
                if (result.error) {
                    if (Number(select.value) === index) {
                        select.value = "0";
                        status.textContent = result.error;
                    }
                    return;
                }
                const photo = L.imageOverlay(result.image, result.bounds, {attribution: result.attribution});
                basemaps[index][1] = photo;
                satelliteLabel = result.label;
                if (Number(select.value) === index) {
                    activate(photo);
                    status.textContent = satelliteLabel;
                }
            }
            if (satelliteEndpoint) {
                window.addEventListener("message", event => {
                    if (event.source === window.parent && event.origin === workbenchOrigin &&
                        event.data?.type === "satellite-result" &&
                        event.data.endpoint === satelliteEndpoint) finishSatellite(event.data);
                });
            }
            async function loadSatellite() {
                if (window.parent !== window) {
                    window.parent.postMessage({type: "satellite-request", endpoint: satelliteEndpoint}, workbenchOrigin);
                    return;
                }
                try {
                    async function request(path, options) {
                        const response = await fetch(satelliteEndpoint + path, options);
                        const result = await response.json();
                        if (!response.ok || result.status === "failure") throw Error(result.error);
                        return result;
                    }
                    await request("", {method: "POST"});
                    while ((await request("")).status !== "success") {
                        await new Promise(resolve => setTimeout(resolve, 1500));
                    }
                    finishSatellite(await request("/overlay.json"));
                } catch (error) {
                    finishSatellite({error: error.message});
                }
            }
            let googleRequest;
            let comparing = false;
            let priorBasemap = null;
            function tellWorkbench(text) {
                if (comparing)
                    window.parent.postMessage({type:"stage-2-reference-status", text}, workbenchOrigin);
            }
            const googleCredit = L.control({position: "bottomright"});
            const credit = L.DomUtil.create("div", "google-satellite-credit");
            credit.style.cssText = "background:white;color:#202124;padding:4px 8px;max-width:45vw;font:14px Roboto,Arial,sans-serif";
            googleCredit.onAdd = () => credit;
            const googleSelected = () => !!googleLayer && basemaps[Number(select.value)][1] === googleLayer;
            async function updateGoogleSatellite() {
                googleRequest?.abort();
                const controller = new AbortController();
                googleRequest = controller;
                const bounds = map.getBounds();
                const wrap = value => L.Util.wrapNum(value, [-180, 180], true);
                const fullWorld = bounds.getEast() - bounds.getWest() >= 360;
                const params = new URLSearchParams({
                    zoom: Math.min(20, Math.round(map.getZoom())),
                    north: Math.min(89.999999, bounds.getNorth()),
                    south: Math.max(-89.999999, bounds.getSouth()),
                    east: fullWorld ? 180 : wrap(bounds.getEast()),
                    west: fullWorld ? -180 : wrap(bounds.getWest())
                });
                status.textContent = "Loading Google satellite imagery.";
                tellWorkbench("Loading live Google Satellite.");
                try {
                    const response = await fetch(googleEndpoint + "/viewport?" + params, {
                        signal: controller.signal, credentials: "omit"
                    });
                    const result = await response.json();
                    if (!response.ok) throw new Error(result.error);
                    if (!googleSelected() || controller.signal.aborted) return;
                    credit.textContent = "Google Maps | " + result.copyright;
                    if (!map.hasLayer(googleLayer)) {
                        googleCredit.addTo(map);
                        activate(googleLayer);
                    }
                    status.textContent = "Extracted linework over Google Satellite";
                    tellWorkbench("");
                } catch (error) {
                    if (!googleSelected() || controller.signal.aborted) return;
                    select.value = "0";
                    googleCredit.remove();
                    activate(basemaps[0][1]);
                    status.textContent = error.message || "Google Satellite is unavailable.";
                    tellWorkbench("Google Satellite unavailable. The map is showing its fallback basemap.");
                }
            }
            if (googleLayer) {
                map.on("moveend", () => { if (googleSelected()) void updateGoogleSatellite(); });
                googleLayer.on("tileerror", () => {
                    if (googleSelected()) {
                        status.textContent = "Some Google satellite tiles are unavailable here.";
                        tellWorkbench(status.textContent);
                    }
                });
            }
            select.addEventListener("change", () => {
                if (googleSelected()) {
                    void updateGoogleSatellite();
                    return;
                }
                googleRequest?.abort();
                googleCredit.remove();
                const layer = basemaps[Number(select.value)][1];
                if (!layer) {
                    activate(basemaps[0][1]);
                    status.textContent = "Loading satellite imagery for this DA.";
                    if (!satelliteLoading) {
                        satelliteLoading = true;
                        void loadSatellite();
                    }
                    return;
                }
                activate(layer);
                status.textContent = Number(select.value) > 0 ? satelliteLabel : "";
            });
            window.addEventListener("message", event => {
                if (event.source !== window.parent || event.origin !== workbenchOrigin ||
                    event.data?.type !== "stage-2-reference") return;
                const enabled = event.data.enabled === true;
                if (enabled === comparing) return;
                comparing = enabled;
                if (enabled) {
                    priorBasemap = select.value;
                    if (!googleLayer) {
                        tellWorkbench("Google Satellite is unavailable in this project.");
                        return;
                    }
                    select.disabled = true;
                    select.value = String(basemaps.findIndex(([, layer]) => layer === googleLayer));
                    map.invalidateSize({pan:false});
                    void updateGoogleSatellite();
                } else {
                    select.disabled = false;
                    if (priorBasemap !== null && select.value !== priorBasemap) {
                        select.value = priorBasemap;
                        select.dispatchEvent(new Event("change"));
                    }
                    priorBasemap = null;
                    map.invalidateSize({pan:false});
                }
            });
            map.on("baselayerchange", ({layer}) => {
                const index = basemaps.findIndex(([, candidate]) => candidate === layer);
                if (index >= 0) select.value = String(index);
                status.textContent = "";
            });
            label.append(select);
            panel.append(label);
            {% if this.points %}
            const points = {{ this.points.get_name() }};
            const pointsLabel = document.createElement("label");
            pointsLabel.style.display = "block";
            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.checked = map.hasLayer(points);
            pointsLabel.append(checkbox, " Drafting points");
            panel.append(pointsLabel);
            checkbox.addEventListener("change", () => {
                if (checkbox.checked) map.addLayer(points);
                else map.removeLayer(points);
            });
            points.on("add remove", () => { checkbox.checked = map.hasLayer(points); });
            {% endif %}
            {% if this.drawing_layers %}
            const drawingLayers = [
                {% for layer in this.drawing_layers %}{{ layer.get_name() }},{% endfor %}
            ];
            let hiddenLayers = [];
            const drawingLabel = document.createElement("label");
            drawingLabel.style.display = "block";
            const drawing = document.createElement("input");
            drawing.type = "checkbox";
            drawing.checked = true;
            drawingLabel.append(drawing, " Drawing overlays");
            panel.append(drawingLabel);
            drawing.addEventListener("change", () => {
                if (drawing.checked) hiddenLayers.forEach(layer => map.addLayer(layer));
                else {
                    hiddenLayers = drawingLayers.filter(layer => map.hasLayer(layer));
                    hiddenLayers.forEach(layer => map.removeLayer(layer));
                }
            });
            {% endif %}
            panel.append(status);
            L.DomEvent.disableClickPropagation(panel);
            L.DomEvent.disableScrollPropagation(panel);
            control.onAdd = () => panel;
            control.addTo(map);
            // Satellite is the default view for the drafting map and the Stage 2 result drawn on it. Street map
            // stays the fallback: a failed Google request switches back to it with a message.
            map.whenReady(() => {
                if (!basemaps[0][1] || !map.hasLayer(basemaps[0][1])) return;
                const preferred = googleLayer
                    ? basemaps.findIndex(([, layer]) => layer === googleLayer)
                    : basemaps.findIndex(([name, layer], index) => index > 0 && name === "Satellite" && !!layer);
                if (preferred < 1) return;
                select.value = String(preferred);
                select.dispatchEvent(new Event("change"));
            });
        })();
        {% endmacro %}
    """)

    def __init__(self, basemaps, points, drawing_layers, satellite_endpoint, google_satellite_endpoint):
        super().__init__()
        self.basemaps = basemaps
        self.points = points
        self.drawing_layers = drawing_layers
        self.satellite_endpoint = satellite_endpoint
        self.google_satellite_endpoint = google_satellite_endpoint
