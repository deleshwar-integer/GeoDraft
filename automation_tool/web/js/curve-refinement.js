(() => {
  const get = id => document.getElementById("curve-" + id);
  const panel = get("panel");
  const form = get("form");
  const select = get("select");
  const status = get("status");
  const review = get("review");
  const styles = {
    original: {label: "Original Road Curves", color: "#9f55de", weight: 5},
    boundary: {label: "Detected Boundary Points", color: "#ffe139", weight: 2},
    suggested: {label: "Suggested Refined Curves", color: "#27bf65", weight: 4},
    region: {label: "Search Regions", color: "#ff8f33", weight: 2, fillOpacity: .05},
    failed: {label: "Failed / Uncertain Curves", color: "#f5484d", weight: 3, dashArray: "6 8"},
  };
  let run, report, map, patch, groups, decisions = {}, edits = {}, generation = 0;
  let boundary, boundaryKey, previewMap, previewLayer, previewController;
  const statusOverview = get("overview-status");
  const overview = get("overview");
  const submitButton = form.querySelector("button[type=submit]");
  const reportURL = () => "/api/runs/" + run + "/curve-refinement";
  const batchURL = () => reportURL() + "/" + report.batch_id;
  const current = () => report?.curves.find(curve => curve.curve_id === select.value);
  const coordinate = ([x, y]) => [y, x];
  const number = (value, unit = "") => value == null ? "Unavailable" :
    (typeof value === "boolean" ? (value ? "Pass" : "Fail") : Number(value).toFixed(2) + unit);

  function storage(key, value) {
    try {
      if (value === undefined) return JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_) { return null; }
  }

  async function request(url, options) {
    const response = await fetch(url, options);
    if (!response.ok) throw new Error((await response.json()).error);
    return response;
  }

  function post(data) {
    return {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(data)};
  }

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  window.addEventListener("drafting-boundary-ready", async ({detail}) => {
    const key = detail ? JSON.stringify(detail) : null;
    if (key === boundaryKey) return;
    boundary = detail;
    boundaryKey = key;
    previewController?.abort();
    overview.hidden = !boundary;
    get("overview-map").hidden = true;
    if (!boundary) {
      if (!run) panel.hidden = true;
      return;
    }
    if (run) {
      generation++;
      run = report = null;
      form.hidden = review.hidden = get("report").hidden = true;
      status.textContent = "";
    }
    panel.hidden = false;
    statusOverview.textContent = "Finding imagery for the DA boundary…";
    const controller = new AbortController();
    previewController = controller;
    try {
      const response = await request("/api/curve-imagery/preview",
        {...post(detail), signal: controller.signal});
      const data = await response.json();
      if (controller.signal.aborted) return;
      statusOverview.textContent = data.source + " imagery ready. Refinement starts when the draft has eligible curb arcs.";
      if (!window.L || overview.hidden) return;
      get("overview-map").hidden = false;
      previewMap ??= L.map(get("overview-map"), {maxZoom: 23});
      previewLayer?.remove();
      previewLayer = L.layerGroup([
        L.imageOverlay(data.image_url, data.leaflet_bounds),
        L.geoJSON(detail, {style: {color: "#f45180", fillOpacity: 0, weight: 3}}),
      ]).addTo(previewMap);
      previewMap.invalidateSize();
      previewMap.fitBounds(data.leaflet_bounds, {padding: [10, 10]});
    } catch (error) {
      if (!controller.signal.aborted) statusOverview.textContent = error.message;
    }
  });

  window.addEventListener("drafting-run-started", () => {
    generation++;
    run = report = null;
    panel.hidden = false;
    form.hidden = review.hidden = get("report").hidden = true;
    status.textContent = "Waiting for the draft to finish before fitting curb arcs…";
  });

  function initMap() {
    if (map || !window.L) return;
    map = L.map(get("map"), {maxZoom: 24});
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "© OpenStreetMap contributors", maxNativeZoom: 19, maxZoom: 24,
    }).addTo(map);
    groups = {};
    const overlays = {};
    for (const [key, options] of Object.entries(styles)) {
      groups[key] = L.layerGroup().addTo(map);
      overlays[options.label] = groups[key];
    }
    L.control.layers(null, overlays, {collapsed: false}).addTo(map);
  }

  function draw(zoom) {
    const curve = current();
    if (!curve) return;
    initMap();
    if (map) {
      if (patch) {
        patch.remove();
        patch = null;
      }
      Object.values(groups).forEach(layer => layer.clearLayers());
      if (curve.image_preview) {
        patch = L.imageOverlay(batchURL() + "/" + curve.image_preview.file,
          curve.image_preview.leaflet_bounds).addTo(map);
      }
      L.geoJSON(curve.search_geometry, {style: styles.region}).addTo(groups.region);
      L.geoJSON(curve.original_geometry, {style: styles.original}).addTo(groups.original);
      if (["failed", "uncertain"].includes(curve.status)) {
        L.geoJSON(curve.original_geometry, {style: styles.failed}).addTo(groups.failed);
      }
      for (const point of curve.boundary_points) {
        L.circleMarker(coordinate(point), {...styles.boundary, radius: 3, fillOpacity: .8})
          .addTo(groups.boundary);
      }
      const action = decisions[curve.curve_id]?.action;
      const proposal = edits[curve.curve_id]?.geometry || curve.suggested_geometry;
      if (proposal && !["rejected", "restored"].includes(action)) {
        L.geoJSON(proposal, {style: styles.suggested}).addTo(groups.suggested);
      }
      map.invalidateSize();
      if (zoom) map.fitBounds(L.featureGroup(groups.region.getLayers()).getBounds(),
        {maxZoom: 23, padding: [35, 35]});
    }
    const edit = edits[curve.curve_id];
    const action = decisions[curve.curve_id]?.action;
    const display = edit || curve;
    get("selected-status").textContent = [action || curve.status, curve.reason].filter(Boolean).join(" · ");
    get("accept").disabled = !(edit || curve.status === "suggested") || action === "accepted";
    get("export").disabled = !Object.values(decisions).some(value => value.action === "accepted");
    get("inspect").disabled = !curve.boundary_points.length;
    const fields = {
      "Junction": curve.junction_type.replaceAll("_", " "),
      "Original radius": number(curve.original_radius_m, " m"),
      "Proposed radius": number(edit?.radius_m ?? curve.suggested_radius_m, " m"),
      "Radius change": number(display.radius_change_m, " m"),
      "Tangent displacement": display.tangent_point_displacement_m?.map(x => number(x, " m")).join(" / "),
      "Approach adjustments": display.approach_end_suggestions?.map(item =>
        item.end + " " + item.action + " " + number(item.distance_m, " m")).join(" / "),
      "Maximum displacement": number(display.max_curve_displacement_m, " m"),
      "Original fit RMSE": number(curve.original_fit_rmse_m, " m"),
      "Proposed fit RMSE": number(edit ? edit.fit_rmse_m : curve.refined_fit_rmse_m, " m"),
      "Boundary coverage": number(curve.boundary_coverage * 100, "%"),
      "Boundary points": curve.boundary_point_count,
      "Evidence confidence": number(curve.confidence_score),
      "Tangency": number(display.tangency_valid),
      "Geometry": number(display.geometry_valid),
      "Imagery": curve.image_source,
      "Image capture": curve.image_capture,
      "Acquisition": curve.image_acquisition_date,
      "Image resolution": curve.image_resolution_m_per_pixel?.map(x => number(x, " m/px")).join(" × "),
      "Processing time": number(curve.processing_time_s, " s"),
      "Active contour fit RMSE": curve.active_contour?.reason || (curve.active_contour &&
        number(curve.active_contour.fit_rmse_m, " m")),
    };
    get("metrics").replaceChildren();
    for (const [label, value] of Object.entries(fields)) {
      const term = document.createElement("dt");
      const detail = document.createElement("dd");
      term.textContent = label;
      detail.textContent = value ?? "Unavailable";
      get("metrics").append(term, detail);
    }
  }

  function updateOptions() {
    const selected = select.value;
    select.replaceChildren(...report.curves.map(curve => new Option(
      curve.curve_id + " · " + curve.junction_type.replaceAll("_", " ") + " · " +
      (decisions[curve.curve_id]?.action || curve.status), curve.curve_id)));
    if (report.curves.some(curve => curve.curve_id === selected)) select.value = selected;
    else if (report.curves.some(curve => curve.status === "suggested"))
      select.value = report.curves.find(curve => curve.status === "suggested").curve_id;
  }

  function show(data) {
    report = data;
    ({decisions = {}, edits = {}} = storage("curve-review-" + report.batch_id) || {});
    storage("curve-batch-" + run, report.batch_id);
    const s = report.summary;
    status.textContent = s.total_existing_curves + " existing · " + s.eligible_curves +
      " eligible · " + s.suggested_refinements + " suggested · " + s.retained +
      " retained · " + s.failed_detections + " failed · " + s.low_confidence + " uncertain";
    if (!s.eligible_curves) {
      status.textContent += report.ineligible_curves?.some(item => item.reason?.includes("reviewed BOC"))
        ? ". No curb return has reviewed BOC evidence at both tangent approaches."
        : ". No eligible curb-return arcs with two usable tangent supports were found.";
    } else if (report.imagery_mode === "automatic") {
      const source = s.curves_with_imagery + " of " + s.eligible_curves + " curves loaded " + report.image_source + " imagery.";
      status.textContent = source + " " + status.textContent;
      if (!s.curves_with_imagery) status.textContent += " " + report.curves[0].reason;
    }
    if (s.curves_with_imagery) overview.hidden = true;
    get("report").hidden = false;
    review.hidden = !report.curves.length;
    updateOptions();
    draw(true);
    window.dispatchEvent(new CustomEvent("curve-refinement-report", {detail:{id:run, report}}));
  }

  window.addEventListener("drafting-run-result", async ({detail}) => {
    const token = ++generation;
    run = detail?.id;
    report = null;
    panel.hidden = !run && !boundary;
    form.hidden = !run;
    submitButton.disabled = false;
    review.hidden = get("report").hidden = true;
    status.textContent = "";
    if (!run) return;
    const batch = storage("curve-batch-" + run);
    if (batch) {
      submitButton.disabled = true;
      try {
        const data = await (await request(reportURL() + "/" + batch)).json();
        if (token !== generation) return;
        show(data);
        submitButton.disabled = false;
        return;
      } catch (_) {
        if (token !== generation) return;
      }
    }
    if (detail.referenceReview) {
      status.textContent = "Run Refine Curb Returns from the reviewed imagery reference workspace.";
      return;
    }
    if (detail.hasBoc && !detail.aligned) {
      status.textContent = "Review and align the BOC edges in Stage 2 before refining arcs.";
      return;
    }
    await refine(detail.orthophoto, Boolean(detail.orthophoto));
  });

  window.addEventListener("imagery-reference-refine", ({detail}) => {
    if (detail?.id === run && !submitButton.disabled) refine(detail.file, Boolean(detail.file));
  });

  form.onsubmit = event => {
    event.preventDefault();
    refine(get("imagery").files[0]);
  };

  async function refine(image, stageTwoPermission = false) {
    if (!run) return;
    if (image && !stageTwoPermission && !get("permission").checked) {
      status.textContent = "Confirm permission to process the selected orthophoto.";
      return;
    }
    submitButton.disabled = true;
    status.textContent = image ? "Reading local orthophoto windows and fitting curb arcs…"
      : "Selecting USGS NAIP captures, loading junction imagery, and fitting curb arcs…";
    const token = ++generation;
    try {
      const query = new URLSearchParams({buffer: get("buffer").value,
        active: get("snake").checked ? "1" : "0", imagery: image ? "upload" : "auto"});
      const response = await request(reportURL() + "?" + query, {
        method: "POST", body: image || undefined, headers: {"Content-Type": "image/tiff",
          "X-Imagery-Permission": "analyze", "X-Imagery-Source": encodeURIComponent(image?.name || "")},
      });
      const data = await response.json();
      if (token === generation) show(data);
    } catch (error) {
      if (token === generation) status.textContent = error.message;
    } finally {
      if (token === generation) submitButton.disabled = false;
    }
  }

  function persist() {
    storage("curve-review-" + report.batch_id, {decisions, edits});
    updateOptions();
    draw(false);
  }

  select.onchange = () => {
    get("radius").value = "";
    get("action-status").textContent = "";
    draw(true);
  };
  get("zoom").onclick = () => draw(true);
  get("inspect").onclick = () => {
    if (!map) return;
    if (!map.hasLayer(groups.boundary)) groups.boundary.addTo(map);
    map.fitBounds(L.latLngBounds(current().boundary_points.map(coordinate)),
      {maxZoom: 24, padding: [35, 35]});
  };
  for (const [button, action] of [["accept", "accepted"], ["reject", "rejected"], ["restore", "restored"]]) {
    get(button).onclick = () => {
      const id = current().curve_id;
      if (action === "restored") delete edits[id];
      decisions[id] = {action};
      if (action === "accepted" && edits[id]) decisions[id].manual_radius_m = edits[id].radius_m;
      get("action-status").textContent = "";
      persist();
    };
  }
  get("edit").onclick = async () => {
    const radius = get("radius");
    if (!radius.reportValidity() || !radius.value) return;
    const token = generation;
    const id = current().curve_id;
    try {
      const edit = await (await request(batchURL() + "/edit",
        post({curve_id: id, radius_m: radius.valueAsNumber}))).json();
      if (token !== generation) return;
      edits[id] = edit;
      delete decisions[id];
      persist();
      if (select.value === id) get("action-status").textContent = "Radius preview ready for approval.";
    } catch (error) {
      if (token === generation && select.value === id) get("action-status").textContent = error.message;
    }
  };
  get("report").onclick = () => download(new Blob([JSON.stringify({...report, decisions, manual_edits: edits}, null, 2)],
    {type: "application/json"}), "curve-refinement-qc.json");
  get("export").onclick = async () => {
    const token = generation;
    try {
      const response = await request(batchURL() + "/export", post(decisions));
      download(await response.blob(), "da_drafting_image_curves.dxf");
    } catch (error) {
      if (token === generation) get("action-status").textContent = error.message;
    }
  };
})();
