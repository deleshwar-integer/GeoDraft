"""Fit, click-to-measure and Google Street View tools for the review map."""
from branca.element import MacroElement, Template


class MapToolsControl(MacroElement):
    """Fit, click-to-measure and one-click Google Street View tools for the review map."""
    _template = Template("""
        {% macro script(this, kwargs) %}
        (() => {
            const map = {{ this._parent.get_name() }};
            const container = map.getContainer();
            const FT_US = 3937 / 1200;
            const style = document.createElement("style");
            style.textContent =
                ".map-tools-label{background:rgba(255,255,255,.95);color:#102a43;border:1px solid #0b57d0;" +
                "border-radius:3px;padding:1px 5px;font:600 12px/1.4 sans-serif;white-space:nowrap;" +
                "width:auto;height:auto;pointer-events:none}" +
                ".map-tools button[aria-pressed=true]{background:#0b57d0;color:#fff}" +
                ".street-view-full .leaflet-control:not(.map-tools),.street-view-full .map-overlay-legend" +
                "{display:none !important}" +
                ".street-view-dragging .leaflet-control:not(.map-tools):not(.map-tools-pegman)" +
                "{display:none !important}";
            document.head.append(style);

            const control = L.control({position: "topleft"});
            const panel = L.DomUtil.create("div", "map-tools");
            panel.style.cssText = "background:white;color:#152534;padding:8px;border-radius:4px;max-width:260px";
            const tool = (text, title) => {
                const item = document.createElement("button");
                item.type = "button";
                item.textContent = text;
                item.title = title;
                item.style.cssText = "margin:0 6px 4px 0";
                return item;
            };
            const fit = tool("Fit DA", "Return to the full boundary");
            const measure = tool("Measure distance", "Click points on the map to measure distance");
            const street = tool("Street View", "Click a place on the map to see Google Street View there");
            measure.setAttribute("aria-pressed", "false");
            street.setAttribute("aria-pressed", "false");
            const status = document.createElement("div");
            status.setAttribute("role", "status");
            const readout = document.createElement("div");
            readout.hidden = true;
            readout.setAttribute("aria-live", "polite");
            const last = document.createElement("div");
            const total = document.createElement("div");
            total.style.fontWeight = "600";
            const area = document.createElement("div");
            const undo = tool("Undo point", "Remove the last point");
            const clear = tool("Clear", "Remove the measurement");
            const note = document.createElement("div");
            note.style.cssText = "font-size:11px;color:#52606d";
            note.textContent = "Only as accurate as the displayed imagery.";
            readout.append(last, total, area, undo, clear, note);
            panel.append(fit, measure, street, status, readout);
            L.DomEvent.disableClickPropagation(panel);
            L.DomEvent.disableScrollPropagation(panel);
            control.onAdd = () => panel;
            control.addTo(map);

            fit.addEventListener("click", () => {
                map.fitBounds({{ this.bounds | tojson }}, {padding: [24, 24]});
            });

            // A transparent layer above the map and below the controls: clicks reach the map, never the roads,
            // vertices or popups underneath, while panning and zooming keep working.
            const shield = document.createElement("div");
            shield.style.cssText = "position:absolute;top:0;right:0;bottom:0;left:0;z-index:800;cursor:crosshair";

            // Street View becomes the map view itself (no new tab, no separate card): it covers the whole map,
            // the map's own controls step aside, and only the tool panel and a small floating bar stay on top.
            // A small corner panel is the alternative when the map underneath is needed (measuring).
            const viewer = document.createElement("div");
            viewer.className = "map-tools-viewer";
            viewer.style.cssText = "position:absolute;z-index:900;display:none;flex-direction:column;background:#222;" +
                "color:#152534;overflow:hidden;cursor:auto";
            const fullFrame = {left: "0", top: "0", right: "0", bottom: "0", width: "auto", height: "auto",
                               border: "0", borderRadius: "0", boxShadow: "none"};
            const cornerFrame = {left: "", top: "", right: "8px", bottom: "28px", width: "min(62%,760px)",
                                 height: "min(58%,430px)", border: "1px solid #0b57d0", borderRadius: "4px",
                                 boxShadow: "0 2px 10px rgba(0,0,0,.35)"};
            const cornerBar = "display:flex;align-items:center;gap:8px;padding:4px 8px;background:#eef3fb;" +
                "font:600 12px/1.4 sans-serif";
            const floatingBar = "position:absolute;top:10px;right:10px;z-index:2;" +
                "display:flex;align-items:center;gap:8px;padding:4px 10px;max-width:calc(100% - 24px);" +
                "background:rgba(255,255,255,.96);border-radius:16px;box-shadow:0 1px 6px rgba(0,0,0,.45);" +
                "font:600 12px/1.4 sans-serif";
            const bar = document.createElement("div");
            bar.style.cssText = floatingBar;
            const heading = document.createElement("span");
            heading.style.cssText = "flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis";
            const external = document.createElement("a");
            external.textContent = "Open in Google Maps";
            external.target = "_blank";
            external.rel = "noopener noreferrer";
            external.style.cssText = "white-space:nowrap;font-weight:400";
            const enlarge = tool("Smaller", "Switch between Street View filling the map and a small corner panel");
            const closeViewer = tool("Back to map", "Close Street View and return to the map");
            enlarge.style.margin = closeViewer.style.margin = "0";
            const view = document.createElement("div");
            view.style.cssText = "flex:1;min-height:0;background:#222";
            bar.append(heading, external, enlarge, closeViewer);
            viewer.append(bar, view);
            L.DomEvent.disableClickPropagation(viewer);
            L.DomEvent.disableScrollPropagation(viewer);
            container.append(viewer);

            const label = (latlng, text) => L.marker(latlng, {
                interactive: false, keyboard: false, zIndexOffset: 1000,
                icon: L.divIcon({className: "map-tools-label", html: text, iconSize: null, iconAnchor: [-8, 10]})
            });
            const meters = value => value.toFixed(2) + " m (" + (value * FT_US).toFixed(2) + " ftUS)";
            const squareMeters = value => value.toFixed(1) + " m\\u00b2 (" + (value * FT_US * FT_US).toFixed(1) +
                " ftUS\\u00b2)";
            function areaOf(list) {
                const R = L.CRS.Earth.R;
                const latitude = list.reduce((sum, p) => sum + p.lat, 0) / list.length * Math.PI / 180;
                const flat = list.map(p => [R * Math.cos(latitude) * p.lng * Math.PI / 180, R * p.lat * Math.PI / 180]);
                const [x0, y0] = flat[0];
                let twice = 0;
                flat.forEach(([x1, y1], index) => {
                    const [x2, y2] = flat[(index + 1) % flat.length];
                    twice += (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
                });
                return Math.abs(twice) / 2;
            }

            const drawing = L.layerGroup().addTo(map);
            const rubber = L.polyline([], {color: "#0b57d0", weight: 2, dashArray: "5 6", interactive: false});
            const points = [];
            let live = null;
            let mode = null;
            let marker = null;

            function render() {
                drawing.clearLayers();
                let length = 0;
                let segment = 0;
                points.forEach((point, index) => {
                    if (index) {
                        segment = points[index - 1].distanceTo(point);
                        length += segment;
                    }
                    drawing.addLayer(L.circleMarker(point, {
                        radius: 4, color: "#fff", weight: 2, fillColor: "#0b57d0", fillOpacity: 1, interactive: false
                    }));
                    if (index) drawing.addLayer(label(point, length.toFixed(1) + " m"));
                });
                if (points.length > 1) {
                    drawing.addLayer(L.polyline(points, {color: "#0b57d0", weight: 3, interactive: false}));
                }
                last.textContent = points.length > 1 ? "Last segment: " + meters(segment) : "Click points to measure.";
                total.textContent = points.length > 1 ? "Total: " + meters(length) : "";
                area.textContent = points.length > 2 ? "Area if closed: " + squareMeters(areaOf(points)) : "";
                undo.disabled = clear.disabled = !points.length;
                container.dataset.measurePoints = String(points.length);
                container.dataset.measureTotalM = length.toFixed(3);
                readout.hidden = !(mode === "measure" || points.length);
            }

            function setMode(next) {
                mode = mode === next ? null : next;
                const measuring = mode === "measure";
                const picking = mode === "street";
                // Measuring happens on the Leaflet map: Google's Street View view goes away, and a Street View
                // that fills the map moves to the corner first.
                if (measuring && googleOpen) hideGoogle();
                if (measuring && fullView && viewer.style.display !== "none") sizeViewer(false);
                measure.setAttribute("aria-pressed", String(measuring));
                street.setAttribute("aria-pressed", String(picking));
                measure.textContent = measuring ? "Stop measuring" : "Measure distance";
                street.textContent = picking ? "Cancel Street View" : "Street View";
                if (mode) container.append(shield);
                else shield.remove();
                if (!measuring) {
                    rubber.remove();
                    live?.remove();
                    map.doubleClickZoom.enable();
                } else {
                    map.doubleClickZoom.disable();
                }
                container.dataset.mapTool = mode || "";
                // While a new place is being picked, the open Street View panel steps aside so the whole map
                // can be clicked. It returns once the place is chosen, or when picking is cancelled.
                viewer.style.visibility = picking ? "hidden" : "";
                if (measuring) status.textContent = "Click points on the map. Double-click or press Esc to finish.";
                else if (picking) status.textContent = "Click a place on the map to see Street View there.";
                else if (!marker) status.textContent = "";
                render();
                syncViewer();
            }

            // Street View fills the whole map view by default. "Smaller" turns it into a corner panel.
            let fullView = true;
            function layoutViewer() {
                Object.assign(viewer.style, fullView ? fullFrame : cornerFrame);
                bar.style.cssText = fullView ? floatingBar : cornerBar;
                viewer.dataset.size = fullView ? "large" : "";
                enlarge.textContent = fullView ? "Smaller" : "Larger";
            }

            // While Street View covers the map, the map's own controls are hidden (they only act on the map
            // underneath). They return for picking another place, measuring, the corner panel, or closing.
            function syncViewer() {
                const open = viewer.style.display !== "none";
                // on the document, so the legends that sit outside the map container step aside too
                // Google's Street View view: while the yellow person is still being dragged the map's own controls
                // step aside except the yellow person; once it is dropped the view is full like the basic one.
                const dragging = googleOpen && Boolean(drag && drag.moved);
                const covered = (open && fullView && mode !== "street") || (googleOpen && !dragging);
                document.documentElement.classList.toggle("street-view-full", covered);
                document.documentElement.classList.toggle("street-view-dragging", dragging);
                // the yellow person goes away while Street View is shown, and comes back with the map
                pegman.style.display = (open && mode !== "street") || (googleOpen && !dragging) ? "none" : "block";
                if (open) layoutViewer();
            }

            function sizeViewer(full) {
                fullView = full;
                syncViewer();
                if (!full && marker && viewer.style.display !== "none") keepVisible(marker.getLatLng());
            }
            map.on("resize", syncViewer);

            function hideViewer() {
                viewer.style.display = "none";
                view.replaceChildren();
                syncViewer();
                marker?.remove();
                marker = null;
                delete container.dataset.streetViewUrl;
                delete container.dataset.streetViewEmbed;
                if (!mode) status.textContent = "";
            }

            // Keep the chosen place on the map, outside the Street View panel that now covers its lower right.
            function keepVisible(point) {
                const box = container.getBoundingClientRect();
                const pane = viewer.getBoundingClientRect();
                const at = map.latLngToContainerPoint(point);
                if (at.x > pane.left - box.left - 24 && at.y > pane.top - box.top - 24) {
                    map.panBy([at.x - box.width * 0.3, at.y - box.height * 0.3]);
                }
            }

            function openStreetView(point) {
                const coords = [point.lat.toFixed(6), point.lng.toFixed(6)].join(",");
                if (marker) marker.setLatLng(point);
                else marker = L.circleMarker(point, {
                    radius: 7, color: "#fff", weight: 2, fillColor: "#0369a1",
                    fillOpacity: 1, interactive: false
                }).addTo(map);
                // Google's keyless embeddable panorama; it shows the nearest imagery, if any, to the point.
                const embed = new URL("https://www.google.com/maps");
                embed.search = new URLSearchParams({layer: "c", cbll: coords, cbp: "12,0,0,0,0", output: "svembed"});
                const full = new URL("https://www.google.com/maps/@");
                full.search = new URLSearchParams({api: "1", map_action: "pano", viewpoint: coords});
                const frame = document.createElement("iframe");
                frame.title = "Google Street View near " + coords;
                frame.allowFullscreen = true;
                frame.style.cssText = "display:block;width:100%;height:100%;border:0";
                frame.src = embed.href;
                view.replaceChildren(frame);
                heading.textContent = "Street View | " + coords;
                external.href = full.href;
                viewer.style.display = "flex";
                container.dataset.streetViewUrl = full.href;
                container.dataset.streetViewEmbed = embed.href;
                if (!fullView) keepVisible(point);
                if (mode) setMode(mode);   // end picking (or measuring); never switch a tool on from here
                status.textContent = "Street View is the map view now. Coverage varies, so click on or beside a road. " +
                    "Choose Street View again to move it, or use Back to map." + (googleReason ? " " + googleReason : "");
                syncViewer();
            }
            // ---- Google's own Street View: the Maps JavaScript API, like the NBC map ----------------------------
            // When the page was given a key, Street View uses Google's map and panorama: blue lines where Street
            // View exists, the real yellow person, and the panorama itself, all inside this map. If Google refuses
            // the key or the API cannot load, the basic Street View above is used instead, so it never stops working.
            const googleKey = {{ this.google_maps_js_key | tojson }};
            const GOOGLE_PANO_RADIUS_M = 50;
            let googleBroken = !googleKey;
            let googleReason = "";   // why Google's own Street View is not used, shown beside the basic one
            let googleLoad = null;
            let googleLibsReady = false;
            let googleOpen = false;
            let gmap = null;
            let gpano = null;
            let gservice = null;
            let gstart = null;
            let gLastPano = null;
            let gPending = null;
            const googleUsable = () => Boolean(googleKey) && !googleBroken;

            const gview = document.createElement("div");
            gview.className = "map-tools-google";
            gview.style.cssText = "position:absolute;top:0;right:0;bottom:0;left:0;z-index:850;display:none;" +
                "background:#1b1b1b;cursor:auto";
            const gmapDiv = document.createElement("div");   // its own stacking context keeps Google's layers inside
            gmapDiv.style.cssText = "position:absolute;top:0;right:0;bottom:0;left:0;z-index:0";
            const gbar = document.createElement("div");
            gbar.style.cssText = floatingBar;
            gbar.className = "map-tools-google-bar";
            const gheading = document.createElement("span");
            gheading.style.cssText = heading.style.cssText;
            gheading.textContent = "Google Street View";
            const gexternal = document.createElement("a");
            gexternal.textContent = "Open in Google Maps";
            gexternal.target = "_blank";
            gexternal.rel = "noopener noreferrer";
            gexternal.style.cssText = external.style.cssText;
            gexternal.hidden = true;
            const gback = tool("Back to map", "Close Street View and return to the map");
            gback.style.margin = "0";
            gbar.append(gheading, gexternal, gback);
            gview.append(gmapDiv, gbar);
            L.DomEvent.disableClickPropagation(gview);
            L.DomEvent.disableScrollPropagation(gview);
            container.append(gview);

            function loadGoogle() {
                if (googleLoad) return googleLoad;
                window.gm_authFailure = () => failGoogle("Google did not accept the key for the Maps JavaScript API.");
                const script = new Promise((resolve, reject) => {
                    if (window.google && window.google.maps) return resolve();
                    window.__mapToolsGoogleReady = resolve;
                    const tag = document.createElement("script");
                    tag.src = "https://maps.googleapis.com/maps/api/js?" + new URLSearchParams(
                        {key: googleKey, v: "weekly", loading: "async", callback: "__mapToolsGoogleReady"});
                    tag.async = true;
                    tag.onerror = () => reject(new Error("The Google Maps script could not be loaded."));
                    document.head.append(tag);
                    setTimeout(() => reject(new Error("Google Maps did not load in time.")), 20000);
                });
                googleLoad = script.then(async () => {
                    if (google.maps.importLibrary) {
                        await google.maps.importLibrary("maps");
                        await google.maps.importLibrary("streetView");
                    }
                    googleLibsReady = true;
                });
                googleLoad.catch(error => failGoogle(error.message));
                return googleLoad;
            }

            // Google said no (key not allowed for this API or this page address): go back to the basic Street View.
            function failGoogle(reason) {
                if (googleBroken) return;
                googleBroken = true;
                const pending = gPending;
                gPending = null;
                hideGoogle(false);
                container.dataset.googleStreetView = "unavailable";
                if (pending) openStreetView(map.wrapLatLng(L.latLng(pending)));
                googleReason = reason + " The basic Street View is used instead. To get Google's own: enable " +
                    "the Maps JavaScript API for the key and allow this page's address in Google Cloud.";
                status.textContent = googleReason;
            }

            const bearing = (from, to) => {
                const rad = Math.PI / 180;
                const dLng = (to.lng - from.lng) * rad;
                const y = Math.sin(dLng) * Math.cos(to.lat * rad);
                const x = Math.cos(from.lat * rad) * Math.sin(to.lat * rad) -
                    Math.sin(from.lat * rad) * Math.cos(to.lat * rad) * Math.cos(dLng);
                return (Math.atan2(y, x) / rad + 360) % 360;
            };

            // Where a pixel of the Google map is, from the centre and zoom Google shows (Web Mercator, 256 px tiles).
            function googlePixelToLatLng(x, y) {
                const box = gmapDiv.getBoundingClientRect();
                const centre = gmap.getCenter();
                const scale = 256 * Math.pow(2, gmap.getZoom());
                const sine = Math.sin(centre.lat() * Math.PI / 180);
                const cx = (centre.lng() + 180) / 360 * scale;
                const cy = (0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI)) * scale;
                const px = cx + x - box.width / 2;
                const py = cy + y - box.height / 2;
                const lng = ((px / scale * 360 - 180 + 540) % 360) - 180;
                const lat = Math.atan(Math.sinh(Math.PI - 2 * Math.PI * py / scale)) * 180 / Math.PI;
                return {lat, lng};
            }

            // The road, boundary and building lines of this map, drawn on Google's map too, so the place is easy
            // to recognise while choosing where to look.
            function mirrorOverlays() {
                gmap.data.forEach(feature => gmap.data.remove(feature));
                let count = 0;
                map.eachLayer(layer => {
                    if (count > 6000 || !(layer instanceof L.Polyline) || layer === rubber) return;
                    const o = layer.options || {};
                    try {
                        const feature = layer.toGeoJSON();
                        feature.properties = {overlayStyle: {
                            strokeColor: o.color || "#3388ff", strokeWeight: Math.max(1, o.weight || 3),
                            strokeOpacity: o.opacity == null ? 1 : o.opacity, clickable: false,
                            fillColor: o.fillColor || o.color || "#3388ff",
                            fillOpacity: layer instanceof L.Polygon && o.fill !== false
                                ? (o.fillOpacity == null ? 0.2 : o.fillOpacity) : 0
                        }};
                        gmap.data.addGeoJson(feature);
                        count += 1;
                    } catch (error) { /* a layer Google cannot draw is skipped */ }
                });
            }

            function createGoogleMap() {
                const maps = google.maps;
                const place = name => (maps.ControlPosition && maps.ControlPosition[name]) || {BOTTOM_LEFT: 10, BOTTOM_CENTER: 11}[name];
                gmap = new maps.Map(gmapDiv, {
                    center: {lat: gstart.lat, lng: gstart.lng}, zoom: gstart.zoom, mapTypeId: "hybrid", tilt: 0, clickableIcons: false,
                    streetViewControl: true, fullscreenControl: false, gestureHandling: "greedy",
                    mapTypeControl: true,
                    mapTypeControlOptions: {position: place("BOTTOM_LEFT"), mapTypeIds: ["hybrid", "satellite", "roadmap"]}
                });
                gpano = gmap.getStreetView();
                gpano.setOptions({
                    enableCloseButton: true, fullscreenControl: false, motionTracking: false,
                    motionTrackingControl: false, addressControlOptions: {position: place("BOTTOM_CENTER")}
                });
                gservice = new maps.StreetViewService();
                new maps.StreetViewCoverageLayer().setMap(gmap);   // the blue lines where Street View exists
                gmap.data.setStyle(feature => feature.getProperty("overlayStyle"));
                gmap.addListener("click", event => {
                    if (event.latLng) openGooglePano({lat: event.latLng.lat(), lng: event.latLng.lng()});
                });
                gpano.addListener("visible_changed", onPanoVisible);
                gpano.addListener("position_changed", onPanoMoved);
            }

            function onPanoMoved() {
                const at = gpano.getPosition();
                if (!at) return;
                gLastPano = {lat: at.lat(), lng: at.lng()};
                const coords = gLastPano.lat.toFixed(6) + "," + gLastPano.lng.toFixed(6);
                gexternal.href = "https://www.google.com/maps/@?" + new URLSearchParams(
                    {api: "1", map_action: "pano", viewpoint: coords});
                gheading.textContent = "Street View | " + coords;
                container.dataset.streetViewUrl = gexternal.href;
            }

            function onPanoVisible() {
                const visible = Boolean(gpano.getVisible());
                gexternal.hidden = !visible;
                if (!googleOpen) return;
                container.dataset.googleStreetView = visible ? "panorama" : "open";
                if (visible) {
                    onPanoMoved();
                    status.textContent = "Street View is the map view now. Use the arrows in it to move along the " +
                        "street, the arrow at the bottom to return to the blue lines, or Back to map.";
                } else {
                    gheading.textContent = "Google Street View";
                    delete container.dataset.streetViewUrl;
                    status.textContent = "Drag the yellow person onto a blue line, or click one.";
                }
            }

            function syncGoogleButton() {
                street.setAttribute("aria-pressed", String(googleOpen));
                street.textContent = googleOpen ? "Close Street View" : "Street View";
            }

            // Google's map (with the blue lines and its own yellow person) replaces the map view, at the same place.
            async function showGoogle() {
                if (googleOpen) return;
                status.textContent = "Loading Google Street View.";
                await loadGoogle();   // if this fails, failGoogle has already switched to the basic Street View
                if (googleBroken || googleOpen) return;
                if (mode) setMode(mode);                                // end measuring or picking
                if (viewer.style.display !== "none") hideViewer();
                marker?.remove();
                marker = null;
                const centre = map.getCenter();
                gstart = {lat: centre.lat, lng: centre.lng, zoom: Math.max(1, Math.min(21, Math.round(map.getZoom())))};
                gview.style.display = "block";
                googleOpen = true;
                if (gmap) {
                    gmap.setCenter({lat: gstart.lat, lng: gstart.lng});
                    gmap.setZoom(gstart.zoom);
                    google.maps.event.trigger(gmap, "resize");
                } else createGoogleMap();
                mirrorOverlays();
                container.dataset.googleStreetView = "open";
                syncGoogleButton();
                syncViewer();
                status.textContent = "Drag the yellow person onto a blue line, or click one.";
            }

            function hideGoogle(moveMap = true) {
                if (!googleOpen) return;
                const centre = gmap.getCenter();
                const zoom = gmap.getZoom();
                if (gpano && gpano.getVisible()) gpano.setVisible(false);
                gview.style.display = "none";
                googleOpen = false;
                gexternal.hidden = true;
                gheading.textContent = "Google Street View";
                delete container.dataset.googleStreetView;
                delete container.dataset.streetViewUrl;
                // the map comes back where Google's view was left, with a dot at the last panorama
                if (moveMap && centre && gstart && (Math.abs(centre.lat() - gstart.lat) > 1e-9 ||
                    Math.abs(centre.lng() - gstart.lng) > 1e-9 || zoom !== gstart.zoom)) {
                    map.setView([centre.lat(), centre.lng()], zoom, {animate: false});
                }
                if (moveMap && gLastPano) {
                    if (marker) marker.setLatLng(gLastPano);
                    else marker = L.circleMarker(gLastPano, {
                        radius: 7, color: "#fff", weight: 2, fillColor: "#0369a1", fillOpacity: 1, interactive: false
                    }).addTo(map);
                }
                gLastPano = null;
                syncGoogleButton();
                syncViewer();
                if (!mode) status.textContent = "";
            }

            function openGooglePano(point) {
                status.textContent = "Looking for Street View within " + GOOGLE_PANO_RADIUS_M + " m of that point.";
                gservice.getPanorama({
                    location: {lat: point.lat, lng: point.lng}, radius: GOOGLE_PANO_RADIUS_M,
                    preference: "nearest", source: "outdoor"
                }, (data, state) => {
                    gPending = null;
                    if (state !== "OK" || !data || !data.location) {
                        status.textContent = "No Street View within " + GOOGLE_PANO_RADIUS_M +
                            " m of that point. The blue lines show where it exists.";
                        return;
                    }
                    const at = data.location.latLng;
                    gpano.setPano(data.location.pano);
                    gpano.setPov({heading: bearing({lat: at.lat(), lng: at.lng()}, point), pitch: 0});
                    gpano.setVisible(true);
                });
            }

            // Show Street View at a place of the Leaflet map (a link in a popup), or at a pixel of the map view
            // (the yellow person was dropped there).
            async function openGoogleAtLatLng(latlng) {
                gPending = latlng;
                try { await showGoogle(); } catch (error) { return; }
                if (googleUsable()) openGooglePano({lat: latlng.lat, lng: latlng.lng});
            }
            async function openGoogleAtPixel(x, y) {
                gPending = map.containerPointToLatLng([x, y]);
                try { await showGoogle(); } catch (error) { return; }
                if (googleUsable()) openGooglePano(googlePixelToLatLng(x, y));
            }

            // "Street View" button, a click on the yellow person, or Enter on it
            function streetTap() {
                if (!googleUsable()) return setMode("street");
                if (googleOpen) hideGoogle();
                else showGoogle().catch(() => {});
            }
            gback.addEventListener("click", () => hideGoogle());

            map.openStreetView = point => {
                const at = map.wrapLatLng(L.latLng(point));
                if (googleUsable()) openGoogleAtLatLng(at);
                else openStreetView(at);
            };

            // The yellow person ("Pegman") sits in the bottom right corner like in Google Maps: drag it onto the
            // map and drop it to see Street View there. A plain click (or Enter) picks a place with the next click.
            const pegmanControl = L.control({position: "bottomright"});
            const pegman = L.DomUtil.create("button", "map-tools-pegman");
            pegman.type = "button";
            pegman.title = "Drag the yellow person onto the map to see Street View there. " +
                "Or click it, then click a place.";
            pegman.setAttribute("aria-label", "Street View: drag onto the map, or click and then click a place");
            pegman.style.cssText = "display:block;width:40px;height:40px;padding:0;border:0;border-radius:2px;" +
                "background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.45);cursor:grab;touch-action:none";
            const figure = '<svg viewBox="0 0 24 34" width="100%" height="100%" aria-hidden="true" focusable="false">' +
                '<g stroke="#a85d00" stroke-width="1.2" stroke-linejoin="round" fill="#fbc02d">' +
                '<circle cx="12" cy="6.5" r="4.6"/>' +
                '<path d="M7.5 13.5Q12 11.6 16.5 13.5L19.6 22L16.6 23L16.2 32.2L12.9 32.2L12 25.5L11.1 32.2' +
                'L7.8 32.2L7.4 23L4.4 22Z"/></g></svg>';
            pegman.innerHTML = '<span style="display:block;width:22px;height:32px;margin:4px auto">' + figure + "</span>";
            L.DomEvent.disableClickPropagation(pegman);
            pegmanControl.onAdd = () => pegman;
            pegmanControl.addTo(map);

            let drag = null;
            const dropPoint = event => {
                const box = container.getBoundingClientRect();
                const x = event.clientX - box.left;
                const y = event.clientY - box.top;
                if (x < 0 || y < 0 || x > box.width || y > box.height) return null;
                // the tool panel, the other controls and a Street View panel are not the map itself
                const over = document.elementFromPoint(event.clientX, event.clientY);
                if (over && over.closest(".leaflet-control, .map-tools-viewer, .map-tools-google-bar")) return null;
                return {x, y};
            };
            function moveGhost(event) {
                const box = container.getBoundingClientRect();
                drag.ghost.style.left = (event.clientX - box.left) + "px";
                drag.ghost.style.top = (event.clientY - box.top) + "px";
            }
            function endDrag(accepted = false) {
                if (!drag) return;
                const closeGoogle = drag.openedGoogle && !accepted;   // Google's view was opened only for this drag
                drag.ghost.remove();
                pegman.style.opacity = "";
                pegman.style.cursor = "";
                delete container.dataset.pegman;
                if (pegman.hasPointerCapture(drag.id)) pegman.releasePointerCapture(drag.id);
                drag = null;
                if (closeGoogle) hideGoogle(false);
                syncViewer();
                if (!mode && !marker && !googleOpen) status.textContent = "";
            }
            pegman.addEventListener("pointerdown", event => {
                if (event.button !== 0 || drag) return;
                event.preventDefault();
                pegman.focus({preventScroll: true});   // keeps the keys (Esc) going to this map, not the page around it
                pegman.setPointerCapture(event.pointerId);
                if (googleUsable()) loadGoogle().catch(() => {});   // the script is ready by the time it is dropped
                const ghost = document.createElement("div");
                ghost.className = "map-tools-pegman-ghost";
                ghost.style.cssText = "position:absolute;z-index:1100;width:30px;height:42px;pointer-events:none;" +
                    "transform:translate(-50%,-100%);filter:drop-shadow(0 3px 3px rgba(0,0,0,.45))";
                ghost.innerHTML = figure;
                drag = {id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, ghost};
            });
            pegman.addEventListener("pointermove", event => {
                if (!drag || event.pointerId !== drag.id) return;
                if (!drag.moved) {
                    if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
                    drag.moved = true;
                    container.append(drag.ghost);
                    pegman.style.opacity = ".45";
                    pegman.style.cursor = "grabbing";
                    container.dataset.pegman = "dragging";
                    status.textContent = "Drop the yellow person on a road to see Street View there. Esc cancels.";
                    // Google's map with the blue Street View lines appears under it as soon as it is picked up
                    if (googleUsable() && googleLibsReady && !googleOpen) {
                        drag.openedGoogle = true;
                        showGoogle().catch(() => {});
                    }
                }
                moveGhost(event);
            });
            pegman.addEventListener("pointerup", event => {
                if (!drag || event.pointerId !== drag.id) return;
                const moved = drag.moved;
                const target = moved ? dropPoint(event) : null;
                endDrag(Boolean(target));
                if (!moved) streetTap();   // a plain click: Google's view, or the next click on the map picks the place
                else if (target && googleUsable()) openGoogleAtPixel(target.x, target.y);
                else if (target) openStreetView(map.wrapLatLng(map.containerPointToLatLng([target.x, target.y])));
                else status.textContent = "Drop the yellow person on the map itself to see Street View there.";
            });
            pegman.addEventListener("pointercancel", () => endDrag(false));
            pegman.addEventListener("click", event => { if (event.detail === 0) streetTap(); });   // keyboard
            for (const name of ["pointerenter", "focus"]) {
                pegman.addEventListener(name, () => { if (googleUsable()) loadGoogle().catch(() => {}); });
            }

            measure.addEventListener("click", () => setMode("measure"));
            street.addEventListener("click", streetTap);
            street.addEventListener("pointerenter", () => { if (googleUsable()) loadGoogle().catch(() => {}); });
            enlarge.addEventListener("click", () => sizeViewer(!fullView));
            closeViewer.addEventListener("click", hideViewer);
            undo.addEventListener("click", () => { points.pop(); render(); });
            clear.addEventListener("click", () => { points.length = 0; render(); });
            map.on("click", ({latlng}) => {
                const point = map.wrapLatLng(latlng);
                if (mode === "street") openStreetView(point);
                else if (mode === "measure" && (!points.length || points[points.length - 1].distanceTo(point) > .05)) {
                    points.push(point);
                    render();
                }
            });
            map.on("dblclick", () => { if (mode === "measure") setMode("measure"); });
            map.on("mousemove", ({latlng}) => {
                if (mode !== "measure" || !points.length) return;
                const from = points[points.length - 1];
                let length = 0;
                points.forEach((point, index) => { if (index) length += points[index - 1].distanceTo(point); });
                const segment = from.distanceTo(latlng);
                rubber.setLatLngs([from, latlng]);
                if (!map.hasLayer(rubber)) rubber.addTo(map);
                if (!live) live = label(latlng, "");
                live.setLatLng(latlng);
                if (!map.hasLayer(live)) live.addTo(map);
                live.getElement().textContent = segment.toFixed(2) + " m | total " + (length + segment).toFixed(2) + " m";
            });
            document.addEventListener("keydown", event => {
                if (event.key !== "Escape") return;
                if (drag) endDrag();
                else if (googleOpen) {
                    if (gpano && gpano.getVisible()) gpano.setVisible(false);   // back to the blue lines first
                    else hideGoogle();
                } else if (mode) setMode(mode);
                else if (viewer.style.display !== "none") hideViewer();
            });
            render();
        })();
        {% endmacro %}
    """)
