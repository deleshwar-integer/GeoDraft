// Workbench page logic: map, runs, CRS, stations and exports (loaded by web/index.html).
const get = id => document.getElementById(id);
const button = get("run"), status = get("status"), log = get("log");
const frame = get("preview"), empty = get("empty"), cadPackage = get("cad-package");
let stationCheckpoints, stationMeasurements, stationEditing = false, stationDirty = false, activeStationRoad;
const metrics = get("metrics"), warnings = get("warnings");
const fields = [
  ["Road features", "road_feature_count"], ["Building footprints", "building_feature_count"],
  ["Graph nodes", "road_graph_node_count"], ["Directed edges", "directed_edge_count"],
  ["Intersection candidates", "intersection_candidate_count"],
  ["Physical road length (km)", "mapped_physical_road_length_km"]
];
const networkLabels = {success: "available", incomplete: "partial coverage", empty: "empty", unavailable: "unavailable"};

const form = get("form"), upload = get("boundary"), canvas = get("image-preview");
const convert = get("convert"), mapElement = get("boundary-map");
const palette = ["#d51c52", "#1770cc", "#008065", "#8b42bc", "#af5413"];
const cornerNames = {top_left: "Top left", top_right: "Top right",
  bottom_right: "Bottom right", bottom_left: "Bottom left"};
let image, imageUrl, map, zoneLayer, conversion, focusedMatch;
let inputVersion = 0, converting = false, running = false, checkingCRS = false;
const isImage = () => get("boundary-type").value === "image";
const isDraw = () => get("boundary-type").value === "draw";
const usesMatches = () => get("reference-mode").value === "control_points";
const jsonPost = data => ({method: "POST", headers: {"Content-Type": "application/json"},
  body: JSON.stringify(data)});

const platForm = get("plat-upload");
const platButton = get("plat-submit");
const platStatus = get("plat-status");
const platArtifacts = get("plat-artifacts");
const platResult = get("plat-result-map");
const platColors = {ROW: "#b64b17", BOC: "#007d91", EOC: "#7e35bd", pdf_curve: "#a33a93", boc_midpoint: "#007d91", points: "#175b96"};
let platMapLayer, platLengthLegend, platResultMap, platResultControl, platBusy = false;
let platResultLayers = [];
function platCoverageStatus(coverage) {
  const summary = "ROW preview covers " + coverage.covered + " of " + coverage.points +
    " field points across " + coverage.roads + " roads.";
  const edges = ["BOC", "EOC"].flatMap(feature => {
    const layer = coverage.layers?.[feature];
    if (!layer) return [];
    return layer.available
      ? [feature + " preview covers " + layer.covered + " of " + layer.available + " recorded widths."]
      : [feature + " width unavailable in this GeoPackage."];
  });
  return [summary, ...edges, "Dashed lines are estimates."].join(" ");
}
const platButtonLabel = () => "Scan and preview road lines";

function addPlatLink(label, url, download = true) {
  const row = document.createElement("li");
  const link = document.createElement("a");
  link.href = url;
  link.textContent = label;
  if (download) link.download = "";
  else {
    link.target = "_blank";
    link.rel = "noopener";
  }
  row.append(link);
  platArtifacts.append(row);
}

function platLength(feature, unit) {
  const shape = feature.properties;
  unit ||= shape.unit;
  if (!unit || feature.geometry.type !== "LineString") return null;
  let length = shape.length;
  if (shape.type === "line" && Array.isArray(shape.start) && Array.isArray(shape.end)) {
    length = Math.hypot(shape.end[0] - shape.start[0], shape.end[1] - shape.start[1]);
  } else if (shape.type === "arc") {
    length = shape.radius * shape.sweep_deg * Math.PI / 180;
  }
  if (!Number.isFinite(length) || length <= 0) return null;
  const label = String(shape.label || shape.id || shape.feature || "Edge").replaceAll("-", " ");
  const name = label.charAt(0).toUpperCase() + label.slice(1);
  const text = length.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2}) + " " + unit;
  return {name, text};
}

const platLocation = get("plat-location"), platCoordinates = get("plat-location-coordinates");
let platLocationRun, platLocations = [], platLocationVersion = 0;

function uploadLocations(run, geography) {
  if (platLocationRun === run) return;
  platLocationRun = run;
  platLocationVersion++;
  const points = geography.features.filter(item => item.geometry.type === "Point" &&
    Number.isInteger(item.properties.fid) && item.geometry.coordinates.length >= 2);
  const lines = geography.features.filter(item => item.geometry.type !== "Point");
  const names = new Map();
  for (const feature of lines) {
    for (const id of feature.properties.field_fids || []) names.set(id, feature.properties.road);
  }
  const groups = new Map();
  for (const feature of points) {
    const name = names.get(feature.properties.fid) || feature.properties.road;
    if (!name) continue;
    const key = name.trim().toLowerCase();
    const group = groups.get(key) || {label: name.trim(), points: []};
    group.points.push(feature);
    groups.set(key, group);
  }
  platLocations = points.length ? [{label: "Entire upload", points},
    ...[...groups.values()].sort((a, b) => a.label.localeCompare(b.label))] : [];
  const extentPoints = items => items.flatMap(item => item.geometry.type === "LineString"
    ? item.geometry.coordinates : item.geometry.type === "MultiLineString"
      ? item.geometry.coordinates.flat() : []);
  for (const item of platLocations) {
    item.ids = item.points.map(feature => feature.properties.fid);
    const ids = new Set(item.ids);
    const coords = item.points.map(feature => feature.geometry.coordinates).concat(extentPoints(
      lines.filter(feature => item.points === points || (feature.properties.field_fids || []).some(id => ids.has(id)))));
    const [west, south, east, north] = coords.reduce(([left, bottom, right, top], [x, y]) =>
      [Math.min(left, x), Math.min(bottom, y), Math.max(right, x), Math.max(top, y)],
      [Infinity, Infinity, -Infinity, -Infinity]);
    const middle = [(west + east) / 2, (south + north) / 2];
    const pad = 0.00045;
    const lonPad = pad / Math.max(0.15, Math.cos(middle[1] * Math.PI / 180));
    const minX = Math.max(-180, west - lonPad), maxX = Math.min(180, east + lonPad);
    const minY = Math.max(-89.999, south - pad), maxY = Math.min(89.999, north + pad);
    item.ring = [[minX, minY], [minX, maxY], [maxX, maxY], [maxX, minY]];
    item.anchor = item.points.map(point => point.geometry.coordinates).reduce((a, b) =>
      Math.hypot(b[0] - middle[0], b[1] - middle[1]) < Math.hypot(a[0] - middle[0], a[1] - middle[1]) ? b : a);
    item.unit = item.points[0].properties.unit;
  }
  const controls = get("plat-location-controls");
  controls.hidden = !platLocations.length;
  platLocation.replaceChildren(new Option("Choose a suggested location", ""),
    ...platLocations.map((item, index) => new Option(item.label + " | " + item.ids.length + " points | " +
      item.anchor[1].toFixed(6) + ", " + item.anchor[0].toFixed(6), String(index))),
    new Option("Use my own DA without this upload", "manual"));
  platLocation.value = "";
  platCoordinates.textContent = platLocations.length ? "Select the whole upload or one road." : "";
}

platLocation.addEventListener("change", async () => {
  const version = ++platLocationVersion;
  if (platLocation.value === "manual") {
    platCoordinates.textContent = "Manual DA selected.";
    return;
  }
  const item = platLocation.value ? platLocations[Number(platLocation.value)] : null;
  if (!item) {
    platCoordinates.textContent = "Select the whole upload or one road.";
    return;
  }
  const [lon, lat] = item.anchor;
  const boundaryType = get("boundary-type");
  if (boundaryType.value !== "draw") {
    boundaryType.value = "draw";
    boundaryType.dispatchEvent(new Event("change"));
  }
  cornerInput.value = item.ring.map(point => point.map(value => value.toFixed(8)).join(", ")).join("\n");
  baseInputs[0].value = lon.toFixed(8);
  baseInputs[1].value = lat.toFixed(8);
  showBasePoint();
  const boundary = manualBoundary();
  showEditorBoundary(boundary, true);
  announceDraftBoundary(boundary);
  platCoordinates.textContent = "WGS84: latitude " + lat.toFixed(8) + " | longitude " + lon.toFixed(8) +
    " | DA preview from selected field coverage";
  const crs = get("crs-result"), message = get("crs-search-status");
  crs.replaceChildren(new Option("Automatic from project location", "auto"));
  const units = {ft: "foot", "us-ft": "US survey foot", m: "metre"};
  get("cad-unit").value = units[item.unit] || "auto";
  cadVersion++;
  get("crs-summary").textContent = "";
  message.textContent = "Finding coordinate systems for the selected DA...";
  try {
    const {results} = await request("/api/crs/suggest", jsonPost({boundary, unit: units[item.unit]}));
    if (version !== platLocationVersion) return;
    for (const candidate of results) {
      const option = crsOption(candidate);
      option.dataset.unit = candidate.units;
      crs.append(option);
    }
    message.textContent = results.length ? "Choose a CRS here if you need to match an existing CAD drawing." : "";
  } catch {
    if (version === platLocationVersion) message.textContent = "CRS suggestions unavailable. Search by name or code.";
  }
});

get("crs-result").addEventListener("change", () => {
  const unit = get("crs-result").selectedOptions[0]?.dataset.unit;
  if (unit && get("cad-unit").value === "auto") get("cad-unit").value = unit;
});

function showPlatLocation(geography, drawingUnit) {
  if (!siteMap || !window.L) return;
  platMapLayer?.remove();
  platLengthLegend?.remove();
  platLengthLegend = null;
  const lengths = geography.features.filter(feature => feature.properties.status !== "auto_preview")
    .map(feature => platLength(feature, drawingUnit)).filter(Boolean);
  if (lengths.length) {
    platLengthLegend = L.control({position: "bottomleft"});
    platLengthLegend.onAdd = () => {
      const panel = L.DomUtil.create("div", "plat-length-map");
      const title = document.createElement("strong");
      title.textContent = "Draft edge lengths";
      panel.append(title);
      for (const {name, text} of lengths) {
        const item = document.createElement("p");
        item.textContent = name + ": " + text;
        panel.append(item);
      }
      L.DomEvent.disableClickPropagation(panel);
      return panel;
    };
    platLengthLegend.addTo(siteMap);
  }
  const options = {
    pointToLayer: (feature, latlng) => L.circleMarker(latlng, {
      radius: 5, color: platColors[feature.properties.feature] || platColors.points
    }),
    style: feature => {
      const {status, feature: edgeType} = feature.properties;
      const approximate = ["map_preview", "auto_preview", "plat_curve_preview"].includes(status);
      return {color: platColors[edgeType] || platColors.points, weight: approximate ? 4 : 3,
        dashArray: approximate ? (edgeType === "BOC" ? "3 5" : "8 6") : null};
    },
    onEachFeature: (feature, layer) => {
      const props = feature.properties;
      const measurement = platLength(feature, drawingUnit);
      const label = document.createElement("span");
      label.textContent = [
        props.road, props.status === "map_preview" ? "Approximate " + props.feature + " preview" : null,
        props.feature === "boc_midpoint" ? "BOC midpoint on mapped centerline" :
          props.status === "auto_preview" ? "Estimated " + props.feature + " from field width and mapped alignment" : null,
        props.status === "plat_curve_preview" ? "PDF radius preview on estimated " + props.edge + " edges" : null,
        props.cross_road, props.corner,
        measurement ? measurement.name + " length " + measurement.text : null,
        props.radius == null ? null : "Radius " + props.radius + ((props.unit || drawingUnit) ? " " + (props.unit || drawingUnit) : ""),
        props.fid == null ? null : "Field point " + props.fid,
        feature.geometry.type === "Point" ? "Lat " + feature.geometry.coordinates[1].toFixed(8) +
          ", Lon " + feature.geometry.coordinates[0].toFixed(8) : null,
        props.row_width == null ? null : "ROW " + props.row_width + " " + props.unit,
        props.boc_width == null ? null : "BOC " + props.boc_width + " " + props.unit
      ].filter(Boolean).join(" | ");
      layer.bindTooltip(label);
    }
  };
  platMapLayer = L.geoJSON(geography, options).addTo(siteMap);
  const geometry = geography.features.filter(feature => feature.geometry.type !== "Point");
  const bounds = geometry.length
    ? L.geoJSON(geometry).getBounds().pad(0.2)
    : platMapLayer.getBounds();
  if (bounds.isValid()) siteMap.fitBounds(bounds, {padding: [24, 24], maxZoom: 18});
  if (bounds.isValid() && geography.features.length) showPlatResult(geography, options, bounds);
}

function showPlatResult(geography, options, bounds) {
  empty.hidden = frame.hidden = mapElement.hidden = true;
  platResult.hidden = false;
  if (!platResultMap) {
    const street = L.tileLayer("/api/osm-tiles/{z}/{x}/{y}.png",
      {maxNativeZoom: 19, maxZoom: 22, attribution: "&copy; OpenStreetMap contributors"});
    const satellite = L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      {maxNativeZoom: 19, maxZoom: 22, attribution: "Imagery &copy; Esri, Maxar, Earthstar Geographics"});
    platResultMap = L.map(platResult, {layers: [satellite]});
    platResultControl = L.control.layers({Street: street, Satellite: satellite}, null,
      {collapsed: false}).addTo(platResultMap);
  }
  for (const layer of platResultLayers) {
    platResultControl.removeLayer(layer);
    layer.remove();
  }
  platResultLayers = [];
  for (const [key, name] of [["ROW", "ROW"], ["BOC", "BOC"], ["EOC", "EOC"], ["pdf_curve", "PDF radius previews"],
      ["boc_midpoint", "BOC midpoint references"], ["points", "Field points"]]) {
    const features = geography.features.filter(feature => key === "points"
      ? feature.geometry.type === "Point" && feature.properties.feature !== "boc_midpoint"
      : feature.properties.feature === key);
    if (!features.length) continue;
    const layer = L.geoJSON({type: "FeatureCollection", features}, options).addTo(platResultMap);
    const label = '<span class="plat-edge-key" style="color:' + platColors[key] + '"></span>' + name;
    platResultControl.addOverlay(layer, label);
    platResultLayers.push(layer);
  }
  platResultMap.invalidateSize();
  platResultMap.fitBounds(bounds, {padding: [24, 24], maxZoom: 18});
}

const platStages = {
  waiting: "Connecting to the local server",
  receiving: "Uploading files",
  validating: "Checking the GeoPackage file",
  reading_field: "Reading GeoPackage measurements",
  rendering: "Rendering the PDF page and zoomed tiles",
  claude_scan: "Waiting for Claude to read the page",
  preparing_curve_crops: "Preparing zoomed curve crops",
  claude_curves: "Waiting for Claude to verify radius and curve callouts",
  ocr: "Reading the PDF with Windows OCR",
  assembling: "Combining extracted measurements",
  matching_map: "Matching measurements to roads and preparing the map",
  reviewed_draft: "Building the reviewed drawing",
  saving: "Saving results",
  complete: "Results saved",
  failed: "Processing failed"
};

function trackPlatUpload(uploadId) {
  const panel = get("plat-progress");
  const bar = get("plat-progress-bar");
  const stage = get("plat-progress-stage");
  const time = get("plat-progress-time");
  const controller = new AbortController();
  let active = true, pollTimer, latest = {}, connectionLost = false;
  const started = performance.now();
  const formatTime = seconds => Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  panel.hidden = false;
  bar.removeAttribute("value");
  stage.textContent = platStages.waiting;
  time.textContent = "Elapsed 0:00";

  function showTime() {
    const elapsed = Math.floor((performance.now() - started) / 1000);
    const pdfCount = latest.total ? " | " + latest.completed + " of " + latest.total + " PDFs processed" : "";
    const since = latest.stage_elapsed >= 15 ? " | Current step " + formatTime(latest.stage_elapsed) : "";
    time.textContent = "Elapsed " + formatTime(elapsed) + pdfCount + since +
      (connectionLost ? " | Progress connection lost. Reconnecting..." : "");
  }

  async function poll() {
    try {
      const response = await fetch("/api/plats/progress/" + uploadId,
        {cache: "no-store", signal: controller.signal});
      if (!response.ok) throw new Error("Progress unavailable");
      const state = await response.json();
      if (!active) return;
      latest = state;
      connectionLost = false;
      const page = state.page ? "page " + state.page + " of " + state.pages : null;
      const pdf = [state.pdf, page].filter(Boolean).join(", ");
      const message = [platStages[state.stage], pdf, state.crops ? state.crops + " curve crops" : null]
        .filter(Boolean).join(" | ");
      if (stage.textContent !== message) stage.textContent = message;
      if (state.total) {
        bar.max = state.total;
        bar.value = state.completed;
      }
    } catch {
      if (active) connectionLost = true;
    } finally {
      if (active) {
        showTime();
        pollTimer = setTimeout(poll, 1200);
      }
    }
  }

  const clock = setInterval(showTime, 1000);
  poll();
  return message => {
    active = false;
    controller.abort();
    clearInterval(clock);
    clearTimeout(pollTimer);
    showTime();
    stage.textContent = message;
    if (latest.total && message.startsWith("Finished")) bar.value = bar.max;
    else if (!latest.total) bar.hidden = true;
  };
}

platForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (platBusy) return;
  platBusy = true;
  const data = new FormData(platForm);
  platButton.disabled = true;
  platButton.textContent = "Processing files...";
  platStatus.textContent = "Checking the local upload service.";
  get("plat-progress").hidden = true;
  get("plat-progress-bar").hidden = false;
  let finishProgress;
  platArtifacts.hidden = true;
  platArtifacts.replaceChildren();
  try {
    const probe = await fetch("/api/plats/status", {cache: "no-store"});
    if (probe.status === 404) {
      throw new Error("This server started before plat uploads were added. Open the updated workbench or restart this local server and reload.");
    }
    const capabilities = probe.ok ? await probe.json() : null;
    if (!capabilities?.available) {
      throw new Error("The local plat upload service is unavailable. Reload the workbench and try again.");
    }
    if (!capabilities.field_only) {
      throw new Error("This local server is still running older code that needs plat PDFs. Stop it (Ctrl+C), start it again with python server.py, then reload this page.");
    }
    const uploadId = capabilities.progress ? crypto.randomUUID().replaceAll("-", "") : null;
    const upload = {method: "POST", body: data};
    if (uploadId) {
      upload.headers = {"X-Plat-Upload-Id": uploadId};
      finishProgress = trackPlatUpload(uploadId);
      platStatus.textContent = "";
    } else {
      platStatus.textContent = "Processing uploaded files. Detailed progress is available after restarting the local server.";
    }
    const result = await request("/api/plats/upload", upload);
    finishProgress?.(result.errors.length ? "Finished with warnings" : "Finished");
    const summary = result.mode === "scan"
      ? (result.pdfs
        ? result.pdfs + " PDFs read | " + result.candidates +
          (result.reader === "claude" ? " Claude callouts | " : " OCR candidates | ") + result.field_points + " field points." +
          (result.reader === "claude" && result.curves_reviewed != null ? " " + result.curves_reviewed +
            " curve records from crop review | " + result.curve_previews + " map previews." : "")
        : result.field_points + " field points read from the GeoPackage.")
      : result.width_matches + " of " + result.width_checks + " ROW width checks match. " +
        (result.map_preview ? "Dashed orange lines show approximate ROW. The DXF stays on the local grid." : result.placement === "local_draft" ? "Local draft. Survey control is required for map placement."
          : "Placement: " + result.placement.replaceAll("_", " ") + ".");
    const coverage = result.preview ? platCoverageStatus({...result.preview, points: result.field_points}) : "";
    platStatus.textContent = [summary, coverage, ...result.errors].filter(Boolean).join(" ");
    const names = {
      "plat_candidates.json": "PDF evidence report",
      "plat_measurements.json": "Claude measurements and local drawing geometry",
      "field_observations.json": "Field observations",
      "auto_preview.json": "Automatic preview coverage and missing points",
      "review_template.json": "Review template",
      "plat_records.json": "Reviewed plat records",
      "comparison.json": "Width comparison",
      "validation.json": "Draft validation",
      "map.geojson": "GeoJSON map layers",
      "plat_draft.dxf": "Draft DXF"
    };
    const pdfOnly = new Set(["plat_candidates.json", "review_template.json"]);
    for (const [name, url] of Object.entries(result.artifacts)) {
      if (result.mode === "scan" && !result.pdfs && pdfOnly.has(name)) continue;
      addPlatLink(names[name], url);
    }
    for (const page of result.previews || []) addPlatLink(page.name + " ? page " + page.page, page.url, false);
    platArtifacts.hidden = !platArtifacts.children.length;
    if (result.artifacts["map.geojson"]) {
      try {
        const recordsUrl = result.artifacts["plat_records.json"];
        const [geography, records] = await Promise.all([
          request(result.artifacts["map.geojson"]),
          recordsUrl ? request(recordsUrl).catch(() => null) : null
        ]);
        showPlatLocation(geography, records?.unit);
        const saved = result.artifacts["map.geojson"].match(/^\/plat-runs\/([a-f0-9]{32})\/map\.geojson$/);
        if (saved) {
          uploadLocations(saved[1], geography);
          history.replaceState(null, "", "#plat-run=" + saved[1]);
          loadPlatComparison(saved[1]);
        }
      }
      catch { platStatus.textContent += " Map overlay unavailable. The GeoJSON download is ready."; }
    }
  } catch (error) {
    finishProgress?.("Processing failed");
    platStatus.textContent = error instanceof TypeError
      ? "Could not reach the local workbench server. Check the address and reload the page."
      : error.message;
  } finally {
    platBusy = false;
    platButton.disabled = false;
    platButton.textContent = platButtonLabel();
  }
});

const cornerInput = get("manual-corners");
const baseInputs = [get("base-lon"), get("base-lat")];
let siteMap, baseMarker, editorBoundary, mapMode, drawHandler;

function getBasePoint() {
  if (baseInputs.every(input => input.value === "" && !input.validity.badInput)) return null;
  const [lon, lat] = baseInputs.map(input => input.valueAsNumber);
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) >= 90) {
    throw new Error("Enter a base longitude between -180 and 180 and a latitude between -90 and 90.");
  }
  return [lon, lat];
}

function manualBoundary() {
  const lines = cornerInput.value.trim().split(/\r?\n/).filter(line => line.trim());
  if (lines.length < 3) throw new Error("Draw a DA or enter at least three corners.");
  const ring = lines.map((line, index) => {
    const parts = line.split(",").map(part => part.trim());
    const [lon, lat] = parts.map(Number);
    if (parts.length !== 2 || parts.some(part => !part) ||
        !Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) {
      throw new Error("Enter a valid longitude, latitude pair on corner line " + (index + 1) + ".");
    }
    return [lon, lat];
  });
  const [lon, lat] = ring[0], last = ring.at(-1);
  if (last[0] !== lon || last[1] !== lat) ring.push([lon, lat]);
  const base = getBasePoint();
  return {type: "Feature", properties: base ? {cad_base_point: base} : {},
    geometry: {type: "Polygon", coordinates: [ring]}};
}

function announceDraftBoundary(boundary) {
  window.dispatchEvent(new CustomEvent("drafting-boundary-ready", {detail: boundary}));
}

function showEditorBoundary(document, fit = false) {
  if (!siteMap) return;
  editorBoundary.clearLayers().addData(document);
  if (fit) siteMap.fitBounds(editorBoundary.getBounds(), {padding: [22, 22], maxZoom: 19});
}

function showBasePoint(center = false) {
  if (!siteMap) return;
  if (baseMarker) baseMarker.remove();
  baseMarker = null;
  const point = getBasePoint();
  if (!point) {
    if (center) throw new Error("Enter a base point to center the map.");
    return;
  }
  const [lon, lat] = point;
  const position = [lat, lon];
  baseMarker = L.marker(position).bindTooltip("CAD base point").addTo(siteMap);
  if (center) siteMap.setView(position, Math.max(17, siteMap.getZoom()));
}

function setMapMode(mode, Handler) {
  if (drawHandler) drawHandler.disable();
  drawHandler = null;
  mapMode = mode;
  get("site-map").classList.toggle("picking", mode === "pick-base");
  for (const id of ["pick-base", "draw-polygon", "draw-rectangle"]) {
    get(id).setAttribute("aria-pressed", String(mode === id));
  }
  if (Handler) {
    drawHandler = new Handler(siteMap, {allowIntersection: false});
    drawHandler.enable();
  }
  get("site-map-help").textContent = {
    "pick-base": "Click the map to set the CAD base point.",
    "draw-polygon": "Click each DA corner, then click the first corner to close the polygon.",
    "draw-rectangle": "Press and drag across the map to draw the DA rectangle."
  }[mode] || "Locate the site, choose a base point, or draw the DA.";
}

function initializeSiteMap() {
  if (!window.L) {
    get("site-map-help").textContent = "Map unavailable. You can still enter coordinates manually.";
    return;
  }
  get("site-map").hidden = get("site-tools").hidden = false;
  get("locate-base").disabled = false;
  siteMap = L.map("site-map", {worldCopyJump: true, attributionControl: false}).fitWorld();
  L.tileLayer("/api/osm-tiles/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap contributors", maxNativeZoom: 19, maxZoom: 22
  }).addTo(siteMap);
  editorBoundary = L.geoJSON(null, {style: {color: "#d51c52", weight: 3}}).addTo(siteMap);
  get("pick-base").onclick = () => setMapMode(mapMode === "pick-base" ? null : "pick-base");
  get("locate-base").onclick = () => {
    try { showBasePoint(true); }
    catch (error) { get("site-map-help").textContent = error.message; }
  };
  baseInputs.forEach(input => input.addEventListener("input", () => {
    try { showBasePoint(); }
    catch (error) { get("site-map-help").textContent = error.message; }
  }));
  siteMap.on("click", ({latlng}) => {
    if (mapMode !== "pick-base") return;
    const {lng, lat} = latlng.wrap();
    baseInputs[0].value = lng.toFixed(8);
    baseInputs[1].value = lat.toFixed(8);
    showBasePoint();
    setMapMode(null);
  });
  setMapMode(null);
  if (!L.Draw) {
    get("draw-polygon").disabled = get("draw-rectangle").disabled = true;
    get("site-map-help").textContent = "Drawing tools unavailable. Enter DA corners manually.";
    return;
  }
  get("draw-polygon").onclick = () => setMapMode(mapMode === "draw-polygon" ? null : "draw-polygon",
    mapMode === "draw-polygon" ? null : L.Draw.Polygon);
  get("draw-rectangle").onclick = () => setMapMode(mapMode === "draw-rectangle" ? null : "draw-rectangle",
    mapMode === "draw-rectangle" ? null : L.Draw.Rectangle);
  siteMap.on("draw:created", ({layer}) => {
    const ring = layer.toGeoJSON(8).geometry.coordinates[0];
    cornerInput.value = ring.slice(0, -1)
      .map(([lon, lat]) => L.Util.wrapNum(lon, [-180, 180], true) + ", " + lat).join("\n");
    try {
      const boundary = manualBoundary();
      showEditorBoundary(boundary);
      announceDraftBoundary(boundary);
    } catch (error) { status.textContent = error.message; }
  });
  siteMap.on("draw:drawstop", () => {
    drawHandler = null;
    setMapMode(null);
  });
}

async function validateManualBoundary() {
  try {
    const text = JSON.stringify(manualBoundary());
    const file = new File([text], "boundary.geojson", {type: "application/geo+json"});
    const result = await uploadBoundary(file);
    if (!isDraw() || text !== JSON.stringify(manualBoundary())) return;
    showEditorBoundary(result.geojson, true);
    announceDraftBoundary(result.geojson);
    status.textContent = "DA boundary is ready for extraction.";
  } catch (error) {
    status.textContent = error.message;
  }
}

get("preview-manual").onclick = validateManualBoundary;
cornerInput.addEventListener("input", () => {
  editorBoundary?.clearLayers();
  announceDraftBoundary(null);
});
async function loadSavedPlatMap() {
  const run = new URLSearchParams(location.hash.slice(1)).get("plat-run");
  if (!run || !/^[a-f0-9]{32}$/.test(run)) return;
  loadPlatComparison(run);
  const base = "/plat-runs/" + run + "/";
  try {
    const [geography, records, automatic] = await Promise.all([
      request(base + "map.geojson"), request(base + "plat_records.json").catch(() => null),
      request(base + "auto_preview.json").catch(() => null)
    ]);
    showPlatLocation(geography, records?.unit);
    uploadLocations(run, geography);
    const approximate = geography.features.some(feature =>
      ["map_preview", "auto_preview", "plat_curve_preview"].includes(feature.properties.status));
    platStatus.textContent = automatic
      ? platCoverageStatus(automatic)
      : approximate
        ? "Dashed lines show approximate edge placement. Blue markers are field observations."
        : "Saved plat map layers loaded.";
    platArtifacts.replaceChildren();
    addPlatLink("GeoJSON map layers", base + "map.geojson");
    if (automatic) addPlatLink("Automatic preview coverage and missing points", base + "auto_preview.json");
    platArtifacts.hidden = false;
  } catch {
    platStatus.textContent = "Could not load this saved plat map.";
  }
}
window.addEventListener("DOMContentLoaded", () => {
  initializeSiteMap();
  loadSavedPlatMap();
});
window.addEventListener("hashchange", loadSavedPlatMap);

function coordinateRow(container, label, placeholders) {
  const fieldset = document.createElement("fieldset");
  const legend = document.createElement("legend");
  legend.textContent = label;
  fieldset.append(legend);
  const fields = document.createElement("div");
  fields.className = "coordinates";
  for (const name of placeholders) {
    const input = document.createElement("input");
    input.type = "number";
    input.step = "any";
    input.placeholder = name;
    input.setAttribute("aria-label", label + " " + name);
    fields.append(input);
  }
  fieldset.append(fields);
  container.append(fieldset);
  return fieldset;
}

function addMatch() {
  const matches = get("matches");
  if (matches.children.length >= 100) return;
  const row = coordinateRow(matches, "Point " + (matches.children.length + 1),
    ["Pixel X", "Pixel Y", "Longitude", "Latitude"]);
  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = "Remove point";
  remove.onclick = () => {
    if (matches.children.length <= 4) return;
    if (focusedMatch === row) focusedMatch = null;
    row.remove();
    [...matches.children].forEach((item, index) => {
      const label = "Point " + (index + 1);
      item.querySelector("legend").textContent = label;
      for (const field of item.querySelectorAll("input")) {
        field.setAttribute("aria-label", label + " " + field.placeholder);
      }
    });
    invalidatePreview();
  };
  row.append(remove);
  row.addEventListener("focusin", () => { focusedMatch = row; });
}

for (const [key, label] of Object.entries(cornerNames)) {
  coordinateRow(get("corners"), label, ["Longitude", "Latitude"]).dataset.corner = key;
}
for (let index = 0; index < 4; index++) addMatch();
get("add-match").onclick = addMatch;

function controls() {
  const hasFile = !!upload.files[0];
  convert.hidden = !hasFile;
  convert.disabled = converting || running;
  get("crs-preview").disabled = converting || running || checkingCRS;
  get("cad-regenerate").disabled = converting || running;
  if (stationCheckpoints) updateStationProgress();
  button.disabled = running || converting || (isImage() &&
    (!conversion || conversion.source_type !== "image" || !get("approved").checked))
    || (conversion?.status === "requires_review" && !get("approved").checked);
  get("overture-run").disabled = button.disabled;
}

function drawImage(polygons = []) {
  canvas.hidden = !image;
  if (!image) return;
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const scaleX = canvas.width / image.naturalWidth;
  const scaleY = canvas.height / image.naturalHeight;
  polygons.forEach((polygon, index) => {
    context.beginPath();
    for (const ring of polygon) {
      ring.forEach(([x, y], vertex) => {
        if (vertex === 0) context.moveTo(x * scaleX, y * scaleY);
        else context.lineTo(x * scaleX, y * scaleY);
      });
      context.closePath();
    }
    context.strokeStyle = "#fff";
    context.lineWidth = 6;
    context.stroke();
    context.strokeStyle = palette[(index + 1) % palette.length];
    context.lineWidth = 3;
    context.stroke();
  });
}

function invalidatePreview() {
  announceDraftBoundary(null);
  inputVersion++;
  const hadPreview = !!conversion;
  conversion = null;
  get("approved").checked = false;
  get("approval").hidden = true;
  mapElement.hidden = true;
  if (hadPreview && !running) {
    warnings.replaceChildren();
    warnings.hidden = true;
    if (frame.hidden) {
      empty.hidden = false;
      empty.textContent = "Preview the boundary or run extraction to display the map.";
    }
    status.textContent = "Boundary changed. Preview the file again.";
  }
  drawImage();
  controls();
}

function modeChanged() {
  const drawing = isDraw();
  upload.hidden = get("boundary-hint").hidden = drawing;
  get("manual-boundary").hidden = !drawing;
  get("draw-polygon").hidden = get("draw-rectangle").hidden = !drawing;
  if (siteMap) {
    setMapMode(null);
    editorBoundary.clearLayers();
    if (drawing && cornerInput.value.trim()) {
      try { showEditorBoundary(manualBoundary()); }
      catch (error) { status.textContent = error.message; }
    }
  }
  get("references").hidden = !isImage();
  get("corners").hidden = get("corner-check").hidden = usesMatches();
  get("control-points").hidden = !usesMatches();
  canvas.classList.toggle("pick", isImage() && usesMatches());
  upload.accept = isImage() ? ".jpg,.jpeg,.png,image/jpeg,image/png"
    : ".geojson,.json,application/geo+json,application/json";
  get("boundary-hint").textContent = isImage()
    ? "Choose an image with clearly marked closed red outlines."
    : "Upload the project boundary as GeoJSON.";
}

function referencePayload() {
  const mode = get("reference-mode").value;
  const values = row => [...row.querySelectorAll("input")]
    .map(field => field.value === "" ? null : field.valueAsNumber);
  if (usesMatches()) {
    const points = [...get("matches").children].map(values)
      .filter(row => row.some(value => value !== null))
      .map(([x, y, lon, lat]) => ({pixel: [x, y], geographic: [lon, lat]}));
    return {mode, points};
  }
  const corners = Object.fromEntries([...get("corners").children]
    .map(row => [row.dataset.corner, values(row)]));
  return {mode, corners, confirmed: get("confirmed").checked};
}

get("boundary-type").onchange = () => {
  upload.value = "";
  upload.dispatchEvent(new Event("change"));
  modeChanged();
};
get("reference-mode").onchange = () => { modeChanged(); invalidatePreview(); };
get("references").addEventListener("input", event => {
  if (event.target === get("reference-mode")) return;
  if (get("corners").contains(event.target)) get("confirmed").checked = false;
  invalidatePreview();
});
get("approved").onchange = () => {
  controls();
  announceDraftBoundary(get("approved").checked ? conversion?.geojson : null);
};
upload.onchange = () => {
  if (imageUrl) URL.revokeObjectURL(imageUrl);
  image = null;
  get("confirmed").checked = false;
  invalidatePreview();
  const file = upload.files[0];
  if (!file || !(/\.(jpe?g|png)$/i.test(file.name) || isImage())) return;
  if (file.size > 5 * 1024 * 1024) return;
  const url = imageUrl = URL.createObjectURL(file);
  const raster = new Image();
  raster.onload = () => {
    if (imageUrl !== url || upload.files[0] !== file) return;
    image = raster;
    const scale = Math.min(1, 1400 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    drawImage(conversion?.preview?.polygons);
    if (conversion?.status === "requires_review" && !mapElement.hidden) get("approval").hidden = false;
  };
  raster.src = url;
};
canvas.addEventListener("click", event => {
  if (!image || !isImage() || !usesMatches() || running) return;
  const row = focusedMatch || [...get("matches").children].find(item =>
    item.querySelector("input").value === "");
  if (!row) return;
  const rect = canvas.getBoundingClientRect();
  const [x, y] = row.querySelectorAll("input");
  x.value = Math.round((event.clientX - rect.left) / rect.width * (image.naturalWidth - 1));
  y.value = Math.round((event.clientY - rect.top) / rect.height * (image.naturalHeight - 1));
  invalidatePreview();
});

function addWarning(message) {
  const item = document.createElement("li");
  item.textContent = message;
  warnings.append(item);
  warnings.hidden = false;
}

function showBoundary(result) {
  platResult.hidden = true;
  warnings.replaceChildren();
  warnings.hidden = true;
  for (const warning of result.warnings) addWarning(warning);
  if (result.metadata.max_residual_m != null) {
    addWarning("Reference fit RMSE " + result.metadata.rmse_m.toFixed(2) + " m.");
  }
  frame.hidden = true;
  empty.hidden = true;
  mapElement.hidden = false;
  if (window.L) {
    if (!map) {
      map = L.map(mapElement, {attributionControl: false});
      L.tileLayer("/api/osm-tiles/{z}/{x}/{y}.png", {
        attribution: "&copy; OpenStreetMap contributors", maxZoom: 19
      }).addTo(map);
    }
    if (zoneLayer) zoneLayer.remove();
    zoneLayer = L.geoJSON(result.geojson, {
      style: feature => ({color: palette[Number(feature.properties.zone_id.split("_")[1]) % palette.length],
        fillOpacity: 0.14, weight: 3}),
      onEachFeature: (feature, layer) => layer.bindTooltip(feature.properties.zone_id)
    }).addTo(map);
    map.invalidateSize();
    map.fitBounds(zoneLayer.getBounds(), {padding: [22, 22], maxZoom: 18});
  } else {
    mapElement.hidden = true;
    empty.hidden = false;
    empty.textContent = "The geographic preview needs access to the map library.";
  }
  drawImage(result.preview?.polygons);
}

async function uploadBoundary(file) {
  if (file.size > 5 * 1024 * 1024) throw new Error("Upload a file of 5 MiB or less.");
  const reference = isImage() ? referencePayload() : undefined;
  const reader = new FileReader();
  const encoded = await new Promise((resolve, reject) => {
    reader.onload = () => resolve(reader.result.split(",")[1]);
    reader.onerror = () => reject(new Error("The file could not be read."));
    reader.readAsDataURL(file);
  });
  return request("/api/boundary/convert", jsonPost({filename: file.name, mime: file.type,
    content_base64: encoded, reference}));
}

convert.onclick = async () => {
  const file = upload.files[0];
  if (!file) return;
  invalidatePreview();
  const version = inputVersion;
  converting = true;
  controls();
  status.textContent = "Converting boundary…";
  try {
    const result = await uploadBoundary(file);
    if (version !== inputVersion) return;
    conversion = result;
    showBoundary(result);
    if (result.status !== "requires_review") announceDraftBoundary(result.geojson);
    get("approval").hidden = result.status !== "requires_review" || mapElement.hidden || canvas.hidden;
    status.textContent = result.zone_count + (result.zone_count === 1 ? " zone" : " zones") +
      (result.status === "requires_review" ? " ready for alignment review." : " ready for extraction.");
  } catch (error) {
    if (version === inputVersion) status.textContent = error.message;
  } finally {
    converting = false;
    controls();
  }
};

modeChanged();
controls();

async function request(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

let cadVersion = 0, savedCadVersion = 0;
const cadSettings = get("cad-settings");
cadSettings.addEventListener("input", event => {
  if (event.target.id === "crs-query") return;
  cadVersion++;
  get("crs-summary").textContent = "";
});

function crsOption(item) {
  const names = item.autocad_names.join(", ");
  const label = [item.id, names, item.name, item.reference, item.units,
                 item.deprecated ? "Deprecated" : ""].filter(Boolean).join(" \u00b7 ");
  return new Option(label, item.id);
}

async function searchCoordinateSystems() {
  const query = get("crs-query").value.trim();
  const feedback = get("crs-search-status");
  if (!query) {
    feedback.textContent = "Enter a coordinate system name or code.";
    return;
  }
  const search = get("crs-search");
  search.disabled = true;
  feedback.textContent = "Searching coordinate systems\u2026";
  try {
    const {results} = await request("/api/crs/search", jsonPost({query}));
    const select = get("crs-result");
    const chosen = select.value !== "auto" ? select.selectedOptions[0] : null;
    const options = results.map(crsOption);
    if (chosen && !results.some(item => item.id === chosen.value)) options.unshift(chosen);
    select.replaceChildren(new Option("Automatic from project location", "auto"), ...options);
    select.value = chosen?.value || "auto";
    feedback.textContent = results.length
      ? "Select the matching coordinate system from the results."
      : "No matching coordinate systems. Check the name or code.";
  } catch (error) {
    feedback.textContent = error.message;
  } finally {
    search.disabled = false;
  }
}

get("crs-search").onclick = searchCoordinateSystems;
get("crs-query").addEventListener("keydown", event => {
  if (event.key === "Enter") {
    event.preventDefault();
    if (!get("crs-search").disabled) searchCoordinateSystems();
  }
});

function cadConfiguration() {
  const target = get("crs-result").value;
  const unit = get("cad-unit").value;
  return {target_crs: target, drawing_unit: unit};
}

async function projectInput(forPreview = false) {
  if (isDraw()) {
    const boundary = manualBoundary();
    showEditorBoundary(boundary);
    if (!forPreview) announceDraftBoundary(boundary);
    return {boundary};
  }
  const base_point = getBasePoint();
  const file = upload.files[0];
  const version = inputVersion;
  if (!conversion && !file) throw new Error("Draw a DA or upload a boundary before starting.");
  const boundary = conversion || await uploadBoundary(file);
  if (version !== inputVersion) throw new Error("Boundary changed. Start again.");
  if (!forPreview && boundary?.status === "requires_review" && !get("approved").checked) {
    throw new Error("Preview and approve the image boundary before extraction.");
  }
  if (!forPreview) announceDraftBoundary(boundary.geojson);
  return {conversion_id: boundary?.conversion_id, approved: get("approved").checked, base_point};
}

function showCoordinateSystem(crs, anchor) {
  if (!crs || !anchor) return;
  const selected = crs.selected;
  const name = (selected.authority || selected.epsg) ? selected.id + " \u00b7 " + selected.name : selected.name;
  const decimal = value => value.toFixed(6);
  const body = [
    "Source " + crs.source_crs + " \u00b7 boundary input " + crs.boundary_input_crs,
    "GIS coordinate system " + name + (crs.selection === "automatic" ? " (automatic)" : "") +
      " \u00b7 grid unit " + selected.units,
    anchor.label + " \u00b7 " + anchor.latitude.toFixed(8) + "\u00b0, " + anchor.longitude.toFixed(8) + "\u00b0" +
      (anchor.origin === "boundary_reference" ? " \u00b7 derived from boundary" : ""),
    "WCS base point X " + decimal(anchor.drawing_x) + " \u00b7 Y " + decimal(anchor.drawing_y),
    "Drawing unit " + crs.drawing.unit + " \u00b7 INSUNITS " + crs.drawing.insunits,
    "True north " + decimal(crs.drawing.wcs_true_north_angle_deg_at_base) + "\u00b0 counterclockwise from WCS +X",
  ];
  get("crs-summary").textContent = [...body, ...crs.warnings].join("\n");
}

get("crs-preview").onclick = async () => {
  checkingCRS = true;
  controls();
  const summary = get("crs-summary");
  const pending = "Checking coordinate systems...";
  summary.textContent = pending;
  try {
    const cad = cadConfiguration();
    const crs = await request("/api/crs", jsonPost({...await projectInput(true), cad}));
    if (summary.textContent === pending) showCoordinateSystem(crs, crs.base_point);
  } catch (error) {
    if (summary.textContent === pending) summary.textContent = error.message;
  } finally {
    checkingCRS = false;
    controls();
  }
};

const cadLayerPanel = get("cad-export-layers");
const cadLayerOptions = get("cad-layer-options");
const cadLayerStatus = get("cad-layer-status");
const platCadEdges = new Set(["plat_row_edges", "plat_boc_edges", "plat_eoc_edges"]);
const extraCadLines = new Set(["road_centerlines", "road_left_edges", "road_right_edges", "observed_road_edges",
  "plat_boc_centerlines", "plat_corner_arcs"]);
const excludedCadLines = new Set();
let cadLayerRun, cadLayerSelection, cadLinePicking = false;

function syncCadLayerPreview() {
  if (cadLayerSelection) sendDraftMessage({
    type: "cad-layer-preview", layers: cadLayerSelection,
    excluded: [...excludedCadLines], picking: cadLinePicking
  });
}

function applyCadLayerSelection(updatePreview = true) {
  cadLayerSelection = [...cadLayerOptions.querySelectorAll("input:checked")].map(input => input.value);
  if (updatePreview) syncCadLayerPreview();
  for (const input of get("cad-arc-options").querySelectorAll("input")) {
    input.checked = !excludedCadLines.has(input.value);
  }
  const enabled = cadLayerSelection.length > 0;
  const query = new URLSearchParams({layers: cadLayerSelection.join(",")});
  if (excludedCadLines.size) query.set("exclude", [...excludedCadLines].join(","));
  get("cad-undo-line").disabled = get("cad-restore-lines").disabled = !excludedCadLines.size;
  const base = "/api/runs/" + cadLayerRun + "/export.";
  const dxfLink = get("cad-dxf");
  for (const [link, file, extension] of [[dxfLink, "da_drafting", "dxf"], [cadPackage, "cad_autocad", "zip"]]) {
    link.hidden = !enabled;
    link.href = base + extension + "?" + query;
    link.download = file + "_" + cadLayerRun.slice(0, 8) + "_selected." + extension;
  }
  const removed = excludedCadLines.size ? " " + excludedCadLines.size + " individual lines or arcs excluded." : "";
  cadLayerStatus.textContent = (enabled ? cadLayerSelection.length + " layers selected for export." :
    "Select at least one layer to export.") + removed +
    (cadLinePicking ? " Click a line or arc on the map to exclude it." : "");
}

async function loadCadExportLayers(id) {
  cadLayerRun = id;
  cadLayerSelection = null;
  excludedCadLines.clear();
  cadLinePicking = false;
  get("cad-pick-lines").setAttribute("aria-pressed", "false");
  get("cad-undo-line").disabled = get("cad-restore-lines").disabled = true;
  cadLayerPanel.hidden = true;
  cadLayerPanel.open = false;
  cadLayerOptions.replaceChildren();
  const arcOptions = get("cad-arc-options");
  arcOptions.replaceChildren();
  get("cad-arc-list").hidden = true;
  try {
    const {layers, boc_arcs: arcs = []} = await request("/api/runs/" + id + "/cad-layers");
    if (cadLayerRun !== id) return;
    for (const layer of layers) {
      if (!layer.count && !platCadEdges.has(layer.id)) continue;
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = layer.id;
      checkbox.disabled = !layer.count;
      checkbox.checked = Boolean(layer.count) && layer.default;
      label.append(checkbox, layer.count ? layer.label : layer.label + " (unavailable)");
      cadLayerOptions.append(label);
    }
    for (const arc of arcs) {
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = "plat_corner_arcs:" + arc.arc_id;
      checkbox.checked = true;
      checkbox.onchange = () => {
        if (checkbox.checked) excludedCadLines.delete(checkbox.value);
        else if (excludedCadLines.size < 200) excludedCadLines.add(checkbox.value);
        else {
          checkbox.checked = true;
          cadLayerStatus.textContent = "You can exclude up to 200 individual items.";
          return;
        }
        applyCadLayerSelection();
      };
      const label = document.createElement("label");
      label.append(checkbox, arc.kind + " " + (arc.arc_id + 1) + " (R " + arc.radius_m.toFixed(2) + " m)");
      arcOptions.append(label);
    }
    get("cad-arc-list").hidden = !arcs.length;
    get("cad-edges-only").disabled = !layers.some(layer => layer.count && platCadEdges.has(layer.id));
    get("cad-pick-lines").disabled = !layers.some(layer => layer.count && extraCadLines.has(layer.id));
    applyCadLayerSelection(false);
    cadLayerPanel.hidden = false;
  } catch {
    // Original download links remain available even if this saved run has no layer catalog.
  }
}

cadLayerOptions.addEventListener("change", applyCadLayerSelection);
get("cad-pick-lines").onclick = () => {
  cadLinePicking = !cadLinePicking;
  get("cad-pick-lines").setAttribute("aria-pressed", String(cadLinePicking));
  if (cadLinePicking && ![...cadLayerOptions.querySelectorAll("input:checked")]
    .some(checkbox => extraCadLines.has(checkbox.value))) {
    cadLinePicking = false;
    get("cad-pick-lines").setAttribute("aria-pressed", "false");
    cadLayerStatus.textContent = "Check a road-line or arc layer before picking geometry.";
    return;
  }
  applyCadLayerSelection();
};
get("cad-undo-line").onclick = () => {
  excludedCadLines.delete([...excludedCadLines].at(-1));
  applyCadLayerSelection();
};
get("cad-restore-lines").onclick = () => {
  excludedCadLines.clear();
  applyCadLayerSelection();
};
window.addEventListener("message", event => {
  if (event.source !== frame.contentWindow || !cadLayerRun || !cadLinePicking ||
      event.data?.type !== "cad-line-picked") return;
  const id = event.data.id;
  const match = typeof id === "string" && /^([a-z_]+):[0-9]{1,7}$/.exec(id);
  if (!match || !extraCadLines.has(match[1]) || !cadLayerSelection.includes(match[1])) return;
  if (excludedCadLines.size >= 200) {
    cadLayerStatus.textContent = "The limit is 200 individual exclusions. Uncheck a whole layer to remove all its lines.";
    return;
  }
  excludedCadLines.add(id);
  applyCadLayerSelection();
});
for (const [id, edgesOnly] of [["cad-edges-only", true], ["cad-all-layers", false]]) {
  get(id).onclick = () => {
    for (const checkbox of cadLayerOptions.querySelectorAll("input")) {
      checkbox.checked = !checkbox.disabled && (!edgesOnly || platCadEdges.has(checkbox.value));
    }
    applyCadLayerSelection();
  };
}
for (const link of [get("cad-dxf"), cadPackage]) {
  link.addEventListener("click", async event => {
    if (!cadLayerSelection?.length) return;
    event.preventDefault();
    const url = link.href, name = link.download, run = cadLayerRun;
    try {
      cadLayerStatus.textContent = "Preparing the selected export...";
      const response = await fetch(url, {cache: "no-store"});
      if (!response.ok) {
        const failure = await response.json().catch(() => null);
        throw new Error(failure?.error || "Could not prepare the export.");
      }
      const blobUrl = URL.createObjectURL(await response.blob());
      const download = document.createElement("a");
      download.href = blobUrl;
      download.download = name;
      download.click();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      if (cadLayerRun === run) cadLayerStatus.textContent = "Selected export is ready.";
    } catch (error) {
      if (cadLayerRun === run) cadLayerStatus.textContent = error.message;
    }
  });
}

async function showResult(id, result, orthophoto = null) {
  const report = result.report || {};
  const successful = result.status === "success" && result.artifacts.includes("da_drafting.dxf");
  const hasBoc = Boolean(report.plat_layers?.layers?.BOC?.segments);
  window.dispatchEvent(new CustomEvent("drafting-run-result", {detail: successful ? {
    id, hasBoc, aligned: Boolean(report.boc_alignment), parent: report.boc_parent_run, orthophoto,
    detection: report.boc_auto_detection, referenceReview: report.imagery_reference_review,
  } : null}));
  const sourceHeading = get("result-source");
  const source = report.data_source;
  sourceHeading.hidden = !source || result.status !== "success";
  sourceHeading.textContent = source ? source + " results" +
    (report.overture_release ? " (" + report.overture_release + ")" : "") : "";
  const anchor = report.cad_base_point;
  const baseSummary = get("base-summary");
  baseSummary.hidden = !anchor;
  if (anchor) {
    baseSummary.textContent = anchor.label + " \u00b7 " + anchor.latitude.toFixed(8) + "\u00b0, " +
      anchor.longitude.toFixed(8) + "\u00b0";
    showCoordinateSystem(report.cad_coordinate_system, anchor);
  }
  const network = networkLabels[report.network_status];
  status.textContent = result.status === "failure" ? report.error || "Extraction failed. See the log."
    : network ? "Extraction finished. Street network: " + network + "." : "Extraction finished.";
  const list = metrics.querySelector("dl");
  for (const [label, key] of fields) {
    if (report[key] == null) continue;
    const item = document.createElement("div");
    const term = document.createElement("dt"), value = document.createElement("dd");
    term.textContent = label;
    value.textContent = Number(report[key]).toLocaleString(undefined, {maximumFractionDigits: 3});
    item.append(term, value);
    list.append(item);
  }
  metrics.hidden = !list.children.length;
  for (const warning of report.warnings || []) {
    const item = document.createElement("li");
    item.textContent = warning;
    warnings.append(item);
  }
  if (report.plat_layers) {
    const plat = report.plat_layers;
    const item = document.createElement("li");
    item.textContent = Object.entries(plat.layers).map(([type, layer]) => layer.segments
      ? type + ": " + layer.segments + " DXF segments" +
        (layer.width_dimensions != null ? ", " + layer.width_dimensions + " width dimensions" : "")
      : type + ": " + (layer.available ? "no matched geometry" : "no width supplied"))
      .join(" | ") + " | " + plat.outside_da + " selected points outside the DA.";
    warnings.append(item);
  }
  if (report.engineering_review_flag_count > 0) {
    const item = document.createElement("li");
    item.textContent = report.engineering_review_flag_count +
      " engineering review flags. See the map layer.";
    warnings.append(item);
  }
  warnings.hidden = !warnings.children.length;

  const runPath = "/runs/" + id + "/";
  if (result.artifacts.includes("preview.html")) {
    platResult.hidden = true;
    frame.src = runPath + "preview.html";
    frame.hidden = false;
    empty.hidden = true;
  }
  const dxf = get("cad-dxf");
  dxf.hidden = !result.artifacts.includes("da_drafting.dxf");
  if (!dxf.hidden) {
    dxf.href = runPath + "da_drafting.dxf";
    dxf.download = "da_drafting_" + id.slice(0, 8) + ".dxf";
  }
  cadPackage.hidden = !result.artifacts.includes("cad_autocad.zip");
  if (!cadPackage.hidden) {
    cadPackage.href = runPath + "cad_autocad.zip";
    cadPackage.download = "cad_autocad_" + id.slice(0, 8) + ".zip";
  }
  if (result.status === "success") {
    if (!dxf.hidden) loadCadExportLayers(id);
    if (result.saved_export) return;
    reviewRun = id;
    get("cad-regenerate").hidden = false;
    const checkpoints = result.artifacts.includes("review_points.geojson")
      ? (await request("/runs/" + id + "/review_points.geojson")).features : [];
    stationCheckpoints = Object.fromEntries(checkpoints.filter(f => f.properties.checkpoint_id)
      .map(({properties}) => [properties.checkpoint_id, properties]));
    stationMeasurements = Object.fromEntries(Object.entries(stationCheckpoints)
      .filter(([, point]) => point.measurement).map(([id, point]) => [id, point.measurement]));
    stationDirty = false;
    activeStationRoad = null;
    setStationEditing(false);
    get("measurement-phase").hidden = true;
    get("draft-view-actions").hidden = frame.hidden;
    updateStationProgress();
  }
  if (frame.hidden) empty.textContent = "This run did not produce a map.";
}

let reviewRun = null;

window.addEventListener("DOMContentLoaded", async () => {
  const id = new URLSearchParams(location.search).get("cad-run") ||
    new URLSearchParams(location.hash.slice(1)).get("cad-run");
  if (!/^[a-f0-9]{32}$/.test(id || "")) return;
  try {
    await showResult(id, await request("/api/runs/" + id + "/cad-result"));
  } catch (error) {
    status.textContent = error.message;
  }
});


function updateStationProgress() {
  if (!stationCheckpoints) return;
  const roads = new Set(Object.keys(stationMeasurements).map(id => stationCheckpoints[id]?.road_id));
  const missing = Object.entries(stationCheckpoints).filter(([id, point]) =>
    roads.has(point.road_id) && !stationMeasurements[id]).length;
  const count = Object.keys(stationMeasurements).length;
  const total = Object.keys(stationCheckpoints).length;
  const road = activeStationRoad && Object.entries(stationCheckpoints)
    .filter(([, point]) => point.road_id === activeStationRoad);
  const roadProgress = road?.length ? " Current road: " +
    road.filter(([id]) => stationMeasurements[id]).length + " of " + road.length + "." : "";
  const text = count + " of " + total + " checkpoints filled." +
    (missing ? " Fill " + missing + " remaining on edited roads." : "") + roadProgress;
  const disabled = running || converting || !stationDirty || missing > 0;
  get("redraft-stations").disabled = disabled;
  sendDraftMessage({type:"draft-station-status", text, disabled});
}

function sendDraftMessage(message) {
  frame.contentWindow?.postMessage(message, "*");
}

function setStationEditing(enabled) {
  stationEditing = enabled;
  sendDraftMessage({type:"draft-station-edit", enabled});
}

function focusStationRoad(road) {
  activeStationRoad = road;
  sendDraftMessage({type:"draft-station-focus", road});
  updateStationProgress();
}

frame.addEventListener("load", () => {
  syncCadLayerPreview();
  if (stationEditing) {
    setStationEditing(true);
    focusStationRoad(activeStationRoad);
  }
  updateStationProgress();
});

window.addEventListener("message", event => {
  if (event.source !== frame.contentWindow || !reviewRun || running) return;
  const data = event.data;
  if (data?.type === "draft-station-toggle") {
    setStationEditing(data.enabled === true);
  } else if (data?.type === "draft-station-road") {
    focusStationRoad(data.road);
  } else if (data?.type === "draft-station-open" && stationCheckpoints?.[data.id]) {
    focusStationRoad(stationCheckpoints[data.id].road_id);
  } else if (data?.type === "draft-station-save" && stationCheckpoints?.[data.id]) {
    activeStationRoad = stationCheckpoints[data.id].road_id;
    if (data.measurement) stationMeasurements[data.id] = data.measurement;
    else delete stationMeasurements[data.id];
    stationDirty = true;
    sendDraftMessage({type:"draft-station-update", id:data.id, measurement:data.measurement});
    updateStationProgress();
  } else if (data?.type === "draft-station-redraft" && !get("redraft-stations").disabled) {
    form.requestSubmit(get("redraft-stations"));
  }
});

get("draft-fullscreen").onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.querySelector("main").requestFullscreen();
  } catch (error) {
    status.textContent = "Full screen is unavailable in this browser.";
  }
};
document.addEventListener("fullscreenchange", () => {
  get("draft-fullscreen").textContent = document.fullscreenElement ? "Exit full screen" : "Full screen";
});

get("planning-widths").onchange = () => { planningWidthsEdited = true; };
function clearDraftResult() {
  cadLayerRun = null;
  cadLayerSelection = null;
  cadLinePicking = false;
  excludedCadLines.clear();
  cadLayerPanel.hidden = true;
  platResult.hidden = true;
  get("base-summary").hidden = true;
  get("result-source").hidden = true;
  get("draft-view-actions").hidden = get("measurement-phase").hidden = true;
  mapElement.hidden = true;
  status.textContent = "Starting extraction…";
  frame.hidden = true;
  frame.removeAttribute("src");
  empty.hidden = false;
  empty.textContent = "Waiting for extraction to finish…";
  for (const element of [cadPackage, get("cad-dxf"), metrics, warnings]) element.hidden = true;
  cadPackage.removeAttribute("href");
  metrics.querySelector("dl").replaceChildren();
  warnings.replaceChildren();
}

get("form").addEventListener("submit", async event => {
  event.preventDefault();
  const overture = event.submitter?.id === "overture-run";
  const stationReview = event.submitter?.id === "redraft-stations";
  if (stationReview && (!reviewRun || get("redraft-stations").disabled)) return;
  const savedRun = event.submitter?.id === "cad-regenerate" || stationReview;
  if (running || converting || (!savedRun && button.disabled)) return;
  let cad;
  try {
    if (!savedRun && platLocations.length && !platLocation.value)
      throw new Error("Select a location or choose the manual DA option before running extraction.");
    if (!savedRun || cadVersion !== savedCadVersion) cad = cadConfiguration();
  } catch (error) {
    status.textContent = error.message;
    return;
  }
  const submittedCadVersion = cadVersion;
  running = true;
  controls();
  get("station-error").hidden = true;
  status.textContent = stationReview ? "Redrafting measured roads?" : "Starting extraction?";
  log.textContent = "";
  log.hidden = true;
  if (!stationReview) clearDraftResult();
  try {
    let engineering = !savedRun || planningWidthsEdited
      ? {planning_widths: get("planning-widths").checked} : undefined;
    let payload;
    if (savedRun) {
      if (stationReview) engineering = {...engineering, station_measurements: stationMeasurements};
      payload = {review_run: reviewRun, engineering};
    } else {
      const input = await projectInput();
      payload = {...input, source: overture ? "overture" : "osm",
        network_type: "all", engineering: {...engineering, parcels: {enabled: get("include-parcels").checked, mode: get("parcel-source").value, allow_regrid: get("parcel-regrid-fallback").checked}}};
      const selected = platLocation.value ? platLocations[Number(platLocation.value)] : null;
      if (selected) payload.plat_run = {run_id: platLocationRun, field_ids: selected.ids};
    }
    if (cad) payload.cad = cad;
    if (!stationReview) {
      reviewRun = null;
    }
    const {id} = await request("/api/runs", jsonPost(payload));
    window.dispatchEvent(new Event("drafting-run-started"));
    status.textContent = savedRun ? "Regenerating from saved geographic evidence."
      : "Running " + (overture ? "Overture" : "OpenStreetMap") + " extraction.";
    while (true) {
      const result = await request("/api/runs/" + id);
      const parcelLog = (result.parcel_events || []).map(event =>
        (event.timestamp ? new Date(event.timestamp).toLocaleTimeString() + " " : "") +
        (event.source ? event.source + ": " : "") + event.message).join("\n");
      log.textContent = [result.log, parcelLog].filter(Boolean).join("\n");
      log.hidden = !log.textContent;
      log.scrollTop = log.scrollHeight;
      if (result.status !== "running") {
        if (stationReview) {
          if (result.status !== "success") throw new Error(result.report?.error || "Redraft failed. Review the measurements.");
          clearDraftResult();
        }
        await showResult(id, result);
        if (result.status === "success") {
          savedCadVersion = submittedCadVersion;
        }
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
  } catch (error) {
    status.textContent = error.message || "Could not reach the local server.";
    if (!stationReview) empty.textContent = "The map will appear after a successful extraction.";
    else {
      get("station-error").textContent = status.textContent;
      get("station-error").hidden = false;
    }
  } finally {
    running = false;
    controls();
  }
});
