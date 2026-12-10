(() => {
  const get = id => document.getElementById("boc-" + id);
  const panel = get("panel");
  const workspace = get("workspace");
  const status = get("status");
  const road = get("road");
  const opacity = get("opacity");
  const photo = get("photo");
  const coordinates = get("coordinates");
  let run, data, map, image, imageFile, mapLayers, orthophotoReady, generation = 0;
  let controls = {}, checks = {}, picks = [], collecting = false;
  let recentPreview, imageryRequest = 0;
  const endpoint = action => "/api/runs/" + run + "/boc-alignment" + (action ? "/" + action : "");
  const selected = () => road.value;
  const json = body => ({
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body),
  });
  const expect = async (url, options) => {
    const response = await fetch(url, options);
    const value = await response.json();
    if (!response.ok) throw new Error(value.error || "Stage 2 request failed.");
    return value;
  };

  function identifyRoad() {
    const center = map.getCenter();
    const values = new URLSearchParams({api: "1", map_action: "map",
      center: center.lat.toFixed(7) + "," + center.lng.toFixed(7),
      zoom: Math.min(21, map.getZoom()), basemap: "satellite"});
    get("google").href = "https://www.google.com/maps/@?" + values;
  }

  function initMap() {
    if (map) return;
    map = L.map(get("map"), {maxZoom: 24});
    const street = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxNativeZoom: 19, maxZoom: 24, attribution: "© OpenStreetMap contributors",
    }).addTo(map);
    map.createPane("boc-photo").style.zIndex = 250;
    const linework = L.geoJSON(null, {style: feature => ({
      color: feature.properties.road === selected() ? "#da6aff" : "#9b7dad",
      weight: feature.properties.road === selected() ? 4 : 2,
    })}).addTo(map);
    const axes = L.geoJSON(null, {style: {color: "#fee075", dashArray: "5 7", weight: 2}}).addTo(map);
    const moved = L.geoJSON(null, {style: feature => ({
      color: feature.properties.kind === "centerlines" ? "#fff176" : "#1bea8a",
      dashArray: feature.properties.kind === "centerlines" ? "5 6" : "",
      weight: feature.properties.kind === "centerlines" ? 2 : 4,
    })}).addTo(map);
    const marks = L.layerGroup().addTo(map);
    mapLayers = {linework, axes, moved, marks};
    L.control.layers(null, {OpenStreetMap: street, "Original BOC": linework,
      "Original road axes": axes, "Aligned preview": moved, "Curb controls": marks}).addTo(map);
    map.on("moveend", identifyRoad);
    map.on("mousemove", ({latlng}) => {
      coordinates.textContent = latlng.lat.toFixed(7) + ", " + latlng.lng.toFixed(7);
    });
    map.on("click", ({latlng}) => {
      if (!collecting || !orthophotoReady || !selected()) return;
      picks.push([latlng.lng, latlng.lat]);
      showMarks();
      if (picks.length < 4) {
        status.textContent = ["", "Pick the opposite curb at station 1.",
          "Pick either curb at station 2, at least 8 m along the road.",
          "Pick the opposite curb at station 2."][picks.length];
      } else {
        collecting = false;
        previewAlignment();
      }
    });
  }

  function showMarks() {
    const layer = mapLayers.marks.clearLayers();
    for (const [i, point] of picks.entries()) {
      L.circleMarker([point[1], point[0]], {radius: 6, color: "#ffe94f", fillOpacity: .9})
        .bindTooltip("Station " + (Math.floor(i/2) + 1)).addTo(layer);
      if (i % 2) {
        const a = picks[i-1];
        L.polyline([[a[1], a[0]], [point[1], point[0]]], {color: "#ffe94f", weight: 2}).addTo(layer);
        L.circleMarker([(a[1]+point[1])/2, (a[0]+point[0])/2], {radius: 4, color: "#fff"})
          .addTo(layer);
      }
    }
  }

  function roadZoom() {
    const features = data.centerlines.features.filter(feature => feature.properties.road === selected());
    const bounds = L.geoJSON(features).getBounds();
    if (bounds.isValid()) map.fitBounds(bounds, {maxZoom: 21, padding: [45, 45]});
    identifyRoad();
  }

  function displayRoad() {
    mapLayers.linework.clearLayers().addData(data.edges);
    mapLayers.axes.clearLayers().addData(data.centerlines);
    mapLayers.moved.clearLayers();
    picks = (controls[selected()] || []).flat();
    recentPreview = null;
    collecting = false;
    get("save").disabled = true;
    get("decision").textContent = checks[selected()] || "Awaiting road review";
    showMarks();
    if (controls[selected()]) previewAlignment();
    roadZoom();
  }

  function showDetection(detection) {
    const list = get("auto-roads");
    get("auto-report").hidden = !detection;
    list.replaceChildren();
    if (!detection) return "";
    for (const [name, row] of Object.entries(detection.roads)) {
      const item = document.createElement("li");
      item.textContent = name + " · " + (row.status === "shifted"
        ? row.shift_m.toFixed(2) + " m shift, " + row.stations_consistent + "/" + row.stations_sampled + " consistent stations"
        : row.reason);
      list.append(item);
    }
    const counts = detection.summary;
    return counts.shifted + " roads shifted · " + counts.retained + " already aligned or surveyed · " +
      counts.uncertain + " kept for manual review.";
  }

  async function waitForDraft(id, token, orthophoto) {
    while (generation === token) {
      const state = await expect("/api/runs/" + id);
      if (state.status === "success") {
        const url = new URL(location.href);
        url.searchParams.set("cad-run", id);
        history.replaceState(null, "", url);
        await window.showResult(id, state, orthophoto);
        return;
      }
      if (state.status !== "running") throw new Error(state.report?.error || "Aligned draft failed.");
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }

  async function runAutomatic(source, token) {
    if (data.alignment || !get("auto").checked) return;
    get("review").disabled = get("apply").disabled = true;
    get("open").disabled = true;
    status.textContent = "Checking both curb edges at multiple stations along every BOC road…";
    try {
      const result = await expect(endpoint("auto"), {method: "POST", body: source || undefined,
        headers: source ? {"Content-Type": "image/tiff", "X-Imagery-Permission": "analyze"} : {}});
      if (generation !== token) return;
      const summary = showDetection(result.detection);
      status.textContent = summary + (result.id ? " Rebuilding tangent arcs…" : "");
      if (result.id) await waitForDraft(result.id, token, source);
    } catch (error) {
      if (generation === token) status.textContent = error.message;
    } finally {
      if (generation === token) {
        get("review").disabled = get("open").disabled = false;
        updateProgress();
      }
    }
  }

  function updateProgress() {
    const count = Object.keys(checks).length;
    get("progress").textContent = count + " of " + road.options.length +
      " roads reviewed · " + Object.keys(controls).length + " to realign";
    get("apply").disabled = Boolean(data?.alignment) || !Object.keys(controls).length || !orthophotoReady;
    get("pick").disabled = get("keep").disabled = Boolean(data?.alignment) || !orthophotoReady || !selected();
  }

  async function previewAlignment() {
    const token = generation;
    const name = selected();
    const pairs = [picks.slice(0, 2), picks.slice(2, 4)];
    status.textContent = "Checking curb controls and drawing the preview…";
    try {
      const result = await expect(endpoint("preview"), json({[name]: pairs}));
      if (generation !== token || selected() !== name || collecting) return;
      recentPreview = {name, pairs};
      mapLayers.moved.clearLayers().addData(result.geometry);
      const metric = result.measurements[name];
      status.textContent = "Center shift " + metric.center_shift_m.toFixed(2) + " m · Rotation " +
        metric.rotation_deg.toFixed(2) + "° · Measured curb widths " +
        metric.observed_widths_m.map(width => width.toFixed(2) + " m").join(" / ");
      get("save").disabled = false;
    } catch (error) {
      if (generation === token && selected() === name) status.textContent = error.message;
    }
  }

  function showImagery(result) {
    image?.remove();
    image = L.imageOverlay(result.image_url, result.leaflet_bounds,
      {pane: "boc-photo", opacity: opacity.valueAsNumber/100}).addTo(map);
    orthophotoReady = true;
    updateProgress();
  }

  function clearImagery() {
    image?.remove();
    image = imageFile = null;
    orthophotoReady = collecting = false;
    recentPreview = null;
    controls = {};
    checks = {};
    get("save").disabled = true;
    displayRoad();
    updateProgress();
  }

  get("open").onclick = async () => {
    const token = generation;
    get("open").disabled = true;
    status.textContent = "Loading saved BOC lines…";
    try {
      data = await expect(endpoint());
      if (generation !== token) return;
      if (!window.L) throw new Error("The map library is unavailable.");
      const roads = [...new Set(data.centerlines.features.map(feature => feature.properties.road))].sort();
      if (!roads.length) throw new Error("This draft has no usable BOC road axes.");
      road.replaceChildren(...roads.map(name => new Option(name, name)));
      workspace.hidden = false;
      initMap();
      map.invalidateSize();
      clearImagery();
      get("auto").disabled = Boolean(data.alignment);
      status.textContent = "Load an orthophoto to begin inspecting the roads.";
    } catch (error) {
      if (generation === token) status.textContent = error.message;
    } finally {
      if (generation === token) get("open").disabled = false;
    }
  };

  get("naip").onclick = async () => {
    const token = generation;
    const request = ++imageryRequest;
    clearImagery();
    status.textContent = "Loading public NAIP imagery for this drafting area…";
    try {
      const result = await expect("/api/curve-imagery/preview", json(data.boundary));
      if (generation !== token || request !== imageryRequest) return;
      showImagery(result);
      status.textContent = "USGS NAIP loaded.";
      await runAutomatic(null, token);
    } catch (error) {
      if (generation === token) status.textContent = error.message;
    }
  };

  get("load-photo").onclick = async () => {
    const source = photo.files[0];
    if (!source || !get("permission").checked) {
      status.textContent = "Choose a GeoTIFF and confirm permission for tracing and derived geometry.";
      return;
    }
    const token = generation;
    const request = ++imageryRequest;
    clearImagery();
    status.textContent = "Loading the permitted orthophoto…";
    try {
      const result = await expect(endpoint("imagery"), {method: "POST", body: source, headers: {
        "Content-Type": "image/tiff", "X-Imagery-Permission": "analyze",
      }});
      if (generation !== token || request !== imageryRequest) return;
      imageFile = source;
      showImagery(result);
      status.textContent = source.name + " is ready for curb alignment.";
      await runAutomatic(source, token);
    } catch (error) {
      if (generation === token) status.textContent = error.message;
    }
  };

  opacity.oninput = () => image?.setOpacity(opacity.valueAsNumber / 100);
  road.onchange = () => { displayRoad(); updateProgress(); };
  get("zoom").onclick = roadZoom;
  get("pick").onclick = () => {
    picks = [];
    collecting = true;
    recentPreview = null;
    mapLayers.moved.clearLayers();
    get("save").disabled = true;
    showMarks();
    status.textContent = "Pick either curb on the first straight cross-section.";
    get("map").scrollIntoView({block: "nearest"});
  };
  get("keep").onclick = () => {
    delete controls[selected()];
    checks[selected()] = "Reviewed · kept original";
    displayRoad();
    updateProgress();
    status.textContent = "Original BOC kept for " + selected() + ".";
  };
  get("save").onclick = () => {
    if (!recentPreview || recentPreview.name !== selected()) return;
    controls[selected()] = recentPreview.pairs;
    checks[selected()] = "Reviewed · alignment accepted";
    get("decision").textContent = checks[selected()];
    get("save").disabled = true;
    updateProgress();
  };
  get("apply").onclick = async () => {
    const token = generation;
    const orthophoto = imageFile;
    get("apply").disabled = true;
    get("review").disabled = true;
    collecting = false;
    status.textContent = "Rebuilding BOC edges and tangent arcs from reviewed controls…";
    try {
      const result = await expect(endpoint("apply"), json(controls));
      await waitForDraft(result.id, token, orthophoto);
    } catch (error) {
      if (generation === token) status.textContent = error.message;
    } finally {
      if (generation === token) {
        get("review").disabled = false;
        updateProgress();
      }
    }
  };

  window.addEventListener("drafting-run-result", ({detail}) => {
    generation++;
    run = detail?.id;
    panel.hidden = !detail?.hasBoc;
    workspace.hidden = true;
    get("open").textContent = detail?.aligned ? "Inspect aligned road edges" : "Inspect and align road edges";
    get("open").disabled = false;
    get("review").disabled = false;
    image?.remove();
    image = imageFile = null;
    get("parent").hidden = !detail?.parent;
    if (detail?.parent) get("parent").href = "?cad-run=" + detail.parent;
    const summary = showDetection(detail?.detection);
    status.textContent = detail?.aligned
      ? "Stage 2 draft ready. " + (summary || "Curve refinement uses the rebuilt BOC edges.")
      : "";
  });
})();
