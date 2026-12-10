(() => {
  const get = id => document.getElementById("stage2-" + id);
  const frame = document.getElementById("preview");
  let run, state, geometry, reference, stationWindows, generation = 0, timer, imageKey, boundsKey;
  let inspectionVersion = 0, reviewTimer, sectionReport, comparisonSource;
  const analyticalLayers = {
    surface: "Road-surface similarity", boundary: "Structural boundary likelihood",
    directional_coherence: "Directional coherence", texture_stddev: "Texture", vegetation_cue: "Vegetation"
  };
  const approach = get("approach");
  const experiment = get("experiment");
  approach.onchange = () => { get("settings").hidden = approach.value === "classical"; };
  const windowSelect = get("window");
  const stationSelect = get("station");
  const sideSelect = get("side");
  const layerChoices = [
    ["original_boc", "Original BOC"],
    ["raw_model", "Raw model boundaries"],
    ["subpixel_point", "Subpixel points", true],
    ["reference", "Geographic reference lines", true],
    ["paired_point", "Accepted paired observations"],
    ["uncertain", "Rejected or uncertain stations"],
    ["corrected_boc", "Corrected BOC", true],
    ["review_trial", "Trial BOC proposals ? review required"],
    ["junction_trial", "Trial junction connections ? review required"],
    ["junction_conflict", "Junction grade conflicts", true],
    ["original_curve", "Original curb returns"],
    ["refined_curve", "Refined curb returns", true],
  ];
  const inputs = new Map();
  for (const [key, label, checked] of layerChoices) {
    const node = document.createElement("label");
    node.style.display = "block";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = Boolean(checked);
    input.onchange = () => paint();
    inputs.set(key, input);
    node.append(input, " " + label);
    get("layers").append(node);
  }
  const panel = get("panel");
  const runButton = get("run");
  const toggle = get("toggle");
  const status = get("status");
  const endpoint = () => "/api/runs/" + run + "/stage-2-comparison";
  const output = name => endpoint() + "/" + state.job + "/" + name;

  async function request(url, options) {
    const response = await fetch(url, options);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Stage 2 request failed.");
    return result;
  }

  function paint() {
    const active = key => inputs.get(key)?.checked ?? true;
    let shown = geometry;
    let evidence = null;
    if (reference) {
      const kinds = {detected_right: "reference", detected_left: "reference",
        reference_midpoint: "reference", possible_bend: "reference"};
      evidence = {...reference, features: reference.features.filter(item =>
        active(kinds[item.properties.kind] || item.properties.kind))};
      if (geometry) {
        shown = {...geometry, features: geometry.features.filter(item =>
          item.properties.kind === "refined_curve" ? active("refined_curve") :
          item.properties.kind === "curve" || active("corrected_boc"))};
      }
    }
    frame.contentWindow?.postMessage({
      type: "stage-2-evidence", geometry: evidence,
    }, "*");
    frame.contentWindow?.postMessage({
      type: "stage-2-comparison",
      job: shown ? state.job + (reference ? ":" + [...inputs.values()].map(input => +input.checked).join("") : "") : null,
      geometry: shown, visible: Boolean(shown && toggle.checked),
    }, "*");
  }

  function focus(source, inspect = false) {
    if (source?.geographic_bounds) comparisonSource = source;
    const comparing = get("compare").checked;
    const target = source || (comparing ? comparisonSource : null);
    frame.contentWindow?.postMessage({type: "stage-2-window", bounds: target?.geographic_bounds,
      source: target?.source, inspect: Boolean(target && (inspect || comparing))}, "*");
    if (comparing) showFootprint(target);
  }

  function showFootprint(source) {
    const panel = get("reference-panel");
    const image = get("footprint");
    const alert = get("footprint-status");
    panel.hidden = false;
    const label = [source?.source, source?.acquisition_date,
      source?.native_gsd_m?.length ? Math.max(...source.native_gsd_m).toFixed(2) + " m/px native" : null,
      source?.id].filter(Boolean);
    get("footprint-source").textContent = label.join(" | ");
    get("footprint-caption").textContent = source?.source || "Processing imagery";
    if (!source?.id || !state?.job || !source.permissions?.visualization) {
      image.hidden = true;
      image.removeAttribute("src");
      alert.textContent = source?.id ? "Display is unavailable for this window."
        : "Waiting for an imagery window.";
      showGoogle(null);
      return;
    }
    const url = output("footprint.png") + "?" + new URLSearchParams({window: source.id});
    showGoogle(source);
    if (image.getAttribute("src") === url) return;
    image.hidden = true;
    alert.textContent = "Loading the processing crop.";
    image.onload = () => {
      image.hidden = false;
      alert.textContent = "";
      syncBlend();
    };
    image.onerror = () => {
      alert.textContent = "This temporary crop is unavailable. Run Stage 2 to refresh processing imagery.";
    };
    image.src = url;
  }

  const googleBox = get("google-capture");
  let googleVersion = 0, googleKey = null, googleTimer, googleImage = null;

  function syncBlend() {
    const base = get("footprint");
    const ready = Boolean(googleImage && !base.hidden && base.getAttribute("src"));
    get("blend-figure").hidden = !ready;
    if (!ready) return;
    get("blend-base").src = base.getAttribute("src");
    get("blend-top").src = googleImage;
    get("blend-top").style.opacity = get("blend").value / 100;
  }

  function clearGoogle(message = "") {
    clearTimeout(googleTimer);
    googleVersion++;
    googleKey = googleImage = null;
    get("reference-panel").dataset.google = "off";
    for (const id of ["google-figure", "edge-figure", "blend-figure", "google-verdict"]) get(id).hidden = true;
    for (const id of ["google-image", "edge-image", "blend-base", "blend-top"]) get(id).removeAttribute("src");
    get("google-metrics").replaceChildren();
    get("google-credit").textContent = "";
    get("google-capture-status").textContent = message;
  }

  const signed = value => (value < 0 ? "−" : "+") + Math.abs(value).toFixed(2);
  const verdictLabels = {aligned: "Sources agree", offset: "Sources are offset",
    large_offset: "Large offset between sources", inconclusive: "No reliable comparison"};

  function renderGoogle(result) {
    const metrics = result.comparison;
    get("google-image").src = result.google.image;
    get("google-image").hidden = false;
    get("google-caption").textContent = "Google Satellite · zoom " + result.google.zoom + " · " +
      result.google.ground_m_per_px.toFixed(2) + " m/px";
    get("google-figure").hidden = false;
    if (result.edge_overlay) {
      get("edge-image").src = result.edge_overlay;
      get("edge-figure").hidden = false;
    }
    googleImage = result.google.image;
    syncBlend();
    const verdict = get("google-verdict");
    verdict.dataset.verdict = metrics.verdict;
    verdict.textContent = (verdictLabels[metrics.verdict] || metrics.verdict) + ". " + metrics.message;
    verdict.hidden = false;
    const items = [];
    if (metrics.offset_m) {
      const offset = metrics.offset_m;
      items.push(measurement(metrics.verdict === "inconclusive" ? "Measured Google minus processing offset (unreliable)"
        : "Google minus processing offset", offset.magnitude.toFixed(2) + " m" +
        (offset.bearing ? " " + offset.bearing : "") + " (east " + signed(offset.east) + " m, north " +
        signed(offset.north) + " m)"));
      items.push(measurement("Match confidence", metrics.match_confidence.toFixed(2)));
      items.push(measurement("Edge correlation, as captured to offset removed",
        metrics.edge_correlation.as_captured.toFixed(2) + " → " +
        metrics.edge_correlation.after_offset_removed.toFixed(2)));
      const agreement = metrics.edge_agreement;
      items.push(measurement("Edge agreement F1 within " + agreement.tolerance_m.toFixed(2) + " m, as captured to offset removed",
        agreement.as_captured.f1.toFixed(2) + " → " + agreement.after_offset_removed.f1.toFixed(2)));
    }
    items.push(measurement("Compared at", metrics.analysis_m_per_px.toFixed(2) + " m/px with " +
      Math.round(metrics.shared_valid_fraction * 100) + "% shared valid imagery"));
    get("google-metrics").replaceChildren(...items);
    get("google-credit").textContent = "Google Maps | " + result.google.copyright + " · " + result.note;
    get("reference-panel").dataset.google = "on";
    get("google-capture-status").textContent = "";
  }

  function showGoogle(source) {
    if (!googleBox.checked || !source?.id || !state?.job || !source.permissions?.visualization) {
      clearGoogle();
      return;
    }
    const key = state.job + ":" + source.id;
    if (key === googleKey) return;
    clearGoogle("Capturing the Google Satellite view of the yellow box…");
    googleKey = key;
    const token = googleVersion;
    googleTimer = setTimeout(async () => {
      try {
        const result = await request(output("google-compare.json") + "?" + new URLSearchParams({window: source.id}),
          {headers: {"X-Imagery-Permission": "analyze"}});
        if (token === googleVersion) renderGoogle(result);
      } catch (error) {
        if (token !== googleVersion) return;
        googleKey = null;
        get("google-capture-status").textContent = error.message;
      }
    }, 500);
  }

  googleBox.onchange = () => showGoogle(comparisonSource);
  get("blend").oninput = () => { get("blend-top").style.opacity = get("blend").value / 100; };

  function setComparisonMode() {
    const enabled = get("compare").checked && Boolean(run);
    get("reference-panel").hidden = !enabled;
    if (!enabled) clearGoogle();
    get("google-status").textContent = "";
    frame.contentWindow?.postMessage({type: "stage-2-reference", enabled}, "*");
    if (enabled) focus(comparisonSource || state?.imagery);
  }

  get("compare").onchange = setComparisonMode;
  window.addEventListener("message", event => {
    if (event.source === frame.contentWindow && event.data?.type === "stage-2-reference-status" &&
        typeof event.data.text === "string" && get("compare").checked)
      get("google-status").textContent = event.data.text;
  });

  function reset() {
    clearTimeout(timer);
    clearTimeout(reviewTimer);
    get("review").hidden = true;
    get("workbench").hidden = true;
    for (const id of ["phase", "progress", "run-details", "warning", "toggle-label", "result-note"]) get(id).hidden = true;
    get("warning").textContent = "";
    get("result-note").textContent = "";
    get("field").hidden = true;
    get("field-file").value = "";
    get("field-run").disabled = false;
    get("field-status").textContent = "";
    get("field-results").replaceChildren();
    sectionReport = comparisonSource = null;
    get("reference-panel").hidden = true;
    clearGoogle();
    get("footprint").hidden = true;
    get("footprint").removeAttribute("src");
    for (const name of ["raw", "enhanced"]) {
      get(name + "-image").hidden = true;
      get(name + "-image").removeAttribute("src");
    }
    get("review-status").textContent = "";
    get("approved-dxf").hidden = true;
    get("decisions").replaceChildren();
    state = geometry = reference = stationWindows = imageKey = boundsKey = null;
    inspectionVersion++;
    experiment.hidden = true;
    toggle.checked = false;
    toggle.disabled = true;
    get("dxf").hidden = get("report").hidden = get("details").hidden = true;
    get("thumbnail").hidden = true;
    get("thumbnail").removeAttribute("src");
    get("image-caption").textContent = "";
    get("metrics").replaceChildren();
    get("source").textContent = "";
    status.textContent = "";
    paint();
    frame.contentWindow?.postMessage({type: "stage-2-window"}, "*");
  }

  function measurement(label, value) {
    const item = document.createElement("li");
    item.textContent = label + " " + value;
    return item;
  }

  function describeLayout(message) {
    get("result-note").textContent = message;
    get("result-note").hidden = !message;
  }

  function updateLayoutDescription() {
    if (!geometry) return;
    if (!toggle.checked) {
      describeLayout("Showing the original Stage 1 layout.");
      return;
    }
    const changed = geometry.features.filter(item => item.properties.kind === "changed_boc");
    if (!changed.length) {
      describeLayout("Showing the corrected layout. Blue lines are the retained Stage 1 BOC; nothing was moved.");
      return;
    }
    const review = changed.some(item => item.properties.evidence_class === "width_mismatch_balanced");
    describeLayout("Blue: retained Stage 1 BOC. Thick green: changed, both curbs seen at the supplied width." +
      (review ? " Thick amber: changed by balanced placement because the visible road differs from the supplied width; review it." : "") +
      " Grey dashed: original position of the changed sections.");
  }

  function renderReport(value) {
    const summary = value.summary;
    if (!summary) return;
    const meters = count => Number(count || 0).toFixed(1) + " m";
    const items = [
      measurement("Corrected BOC sections", summary.corrected_sections),
      measurement("Corrected length", meters(summary.corrected_length_m)),
    ];
    if (summary.width_mismatch_sections !== undefined) {
      items.push(
        measurement("Of these, balanced width-mismatch placements (review)",
          summary.width_mismatch_sections + " (" + meters(summary.width_mismatch_length_m) + ")"),
        measurement("Checked and already aligned (left unchanged)", meters(summary.aligned_length_m)),
        measurement("Inferred across short hidden gaps", meters(summary.inferred_gap_length_m)),
        measurement("Allowed width mismatch", meters(summary.width_mismatch_limit_m)));
    }
    items.push(
      measurement("Paired curb evidence", meters(summary.observed_length_m) + " of " + meters(summary.eligible_length_m)),
      measurement("Unreadable or unsupported windows", summary.uncertain_windows),
      measurement("Refined curb returns", summary.refined_curves),
      measurement("Independent ground accuracy", "requires reference measurements"));
    get("metrics").replaceChildren(...items);
    for (const note of summary.notes || []) get("metrics").append(measurement("Why:", note));
    if (summary.review_trial_sections !== undefined) {
      get("metrics").append(measurement("Trial BOC sections requiring review", summary.review_trial_sections));
    }
    get("report").href = output("report.json");
    get("report").hidden = false;
    get("details").hidden = false;
  }

  function showImagery(value) {
    const info = value.imagery;
    const namedSource = info?.source || value.source;
    get("source").textContent = namedSource
      ? "Processing source · " + namedSource + (info?.native_gsd_m?.length ?
        " · " + Math.max(...info.native_gsd_m).toFixed(2) + " m/px native" : "")
      : "";
    if (info && value.status === "running" && boundsKey !== info.id) {
      focus(info);
      boundsKey = info.id;
    }
    if (value.image_revision && imageKey !== value.job + ":" + value.image_revision) {
      imageKey = value.job + ":" + value.image_revision;
      get("details").hidden = false;
      if (value.image_revision === 1 || value.status === "running" && !get("thumbnail").getAttribute("src"))
        get("details").open = true;
      get("thumbnail").hidden = false;
      get("thumbnail").src = output("image.jpg") + "?v=" + value.image_revision;
      get("image-caption").textContent = [value.road, info?.source, info?.acquisition_date]
        .filter(Boolean).join(" · ");
    }
  }

  function inspectStation() {
    const token = ++inspectionVersion;
    const pixels = get("pixels");
    const graph = get("gradient");
    pixels.hidden = graph.hidden = true;
    const entry = stationWindows?.[windowSelect.selectedIndex];
    const station = entry?.stations[stationSelect.selectedIndex];
    const selected = station?.candidates.find(item => item.side === sideSelect.value);
    if (!station) {
      get("inspection").textContent = "No native stations were available.";
      return;
    }
    const format = (position, digits) => position?.map(value => value.toFixed(digits)).join(", ");
    const lines = [station.reason || "Accepted paired evidence"];
    if (!selected) lines.push("No classical candidate for this side.");
    else {
      if (selected.reason) lines.push(selected.reason);
      if (selected.selected_method) lines.push("Selected " + selected.selected_method);
      if (selected.disagreement_m != null)
        lines.push("Disagreement " + selected.disagreement_px.toFixed(3) + " px, " +
          selected.disagreement_m.toFixed(3) + " m");
      for (const estimate of selected.estimates || []) {
        const detail = [estimate.method.toUpperCase(), estimate.valid ? "valid" : estimate.reason];
        if (estimate.pixel) detail.push("pixel " + format(estimate.pixel, 3));
        if (estimate.residual != null) detail.push("residual " + estimate.residual.toFixed(2));
        if (estimate.curvature_per_px != null) detail.push("curvature " + estimate.curvature_per_px.toFixed(3) + " /px");
        lines.push(detail.join(", "));
      }
      lines.push("Original column, row " + format(selected.original_col_row, 3));
      if (selected.refined_col_row)
        lines.push("Refined column, row " + format(selected.refined_col_row, 3));
      if (selected.longitude_latitude)
        lines.push("Longitude, latitude " + format(selected.longitude_latitude, 7));
      if (station.shift_m !== null) lines.push("Observed BOC shift " + station.shift_m.toFixed(3) + " m");
      if (station.proposed_shift_m != null)
        lines.push("Fitted BOC shift " + station.proposed_shift_m.toFixed(3) + " m");
    }
    get("inspection").textContent = lines.join(" · ");
    if (!selected) return;

    if (selected.gradient?.length) {
      const context = graph.getContext("2d");
      const max = Math.max(1, ...selected.gradient);
      context.clearRect(0, 0, graph.width, graph.height);
      context.beginPath();
      selected.gradient.forEach((value, i, values) => {
        const x = 8 + i/(values.length-1)*(graph.width-16);
        const y = graph.height-8-value/max*(graph.height-16);
        if (i) context.lineTo(x, y); else context.moveTo(x, y);
      });
      context.strokeStyle = "#1c89bd";
      context.lineWidth = 2;
      context.stroke();
      graph.hidden = false;
    }
    const [column, row] = selected.original_col_row.map(Math.round);
    const query = new URLSearchParams({window: entry.id, column, row});
    const image = new Image();
    image.onload = () => {
      if (token !== inspectionVersion) return;
      const context = pixels.getContext("2d");
      const scale = pixels.width / image.width;
      const pixel = ([x, y]) => [(x-column+12.5)*scale, (y-row+12.5)*scale];
      const [x, y] = pixel(selected.original_col_row);
      const [dx, dy] = selected.normal_col_row;
      const span = Math.max(...selected.sample_offsets_px)*scale;
      context.imageSmoothingEnabled = false;
      context.drawImage(image, 0, 0, pixels.width, pixels.height);
      context.beginPath();
      context.moveTo(x-span*dx, y-span*dy);
      context.lineTo(x+span*dx, y+span*dy);
      context.strokeStyle = "#ffdf4d";
      context.lineWidth = 2;
      context.stroke();
      if (selected.refined_col_row) {
        context.beginPath();
        context.arc(...pixel(selected.refined_col_row), 4, 0, Math.PI*2);
        context.fillStyle = "#4ceaca";
        context.fill();
      }
      pixels.hidden = false;
    };
    image.onerror = () => {
      if (token === inspectionVersion) get("inspection").textContent += " · Temporary native image unavailable.";
    };
    image.src = output("station.png") + "?" + query;
  }

  function selectWindow() {
    const current = stationWindows?.[windowSelect.selectedIndex];
    stationSelect.replaceChildren(...(current?.stations || []).map(item =>
      new Option(item.station_m.toFixed(2) + " m" + (item.reason ? " · uncertain" : ""))));
    inspectStation();
  }

  windowSelect.onchange = selectWindow;
  stationSelect.onchange = sideSelect.onchange = inspectStation;

  function showAnalysis() {
    const row = sectionReport?.results?.[get("section").selectedIndex];
    const kind = get("analysis-layer").value;
    const values = row?.diagnostics?.likelihood_maps?.[kind];
    const canvas = get("analysis-map");
    canvas.hidden = !values?.length;
    get("analysis-caption").textContent = canvas.hidden ? "Layer unavailable for this section." :
      analyticalLayers[kind] + " ? Brighter cells indicate stronger evidence; blank cells indicate unavailable data.";
    if (canvas.hidden) return;
    canvas.width = values[0].length;
    canvas.height = values.length;
    const ctx = canvas.getContext("2d");
    const image = ctx.createImageData(canvas.width, canvas.height);
    const finite = values.flat().filter(Number.isFinite);
    const max = kind === "texture_stddev" ? Math.max(1, ...finite) : 1;
    values.forEach((line, y) => line.forEach((value, x) => {
      if (!Number.isFinite(value)) return;
      const level = Math.max(0, Math.min(1, value / max));
      const idx = (y * canvas.width + x) * 4;
      image.data.set([18 + 230 * level, 34 + 150 * level, 55 + 45 * level, 255], idx);
    }));
    ctx.putImageData(image, 0, 0);
  }

  function selectSection() {
    const row = sectionReport?.results?.[get("section").selectedIndex];
    if (!row) return;
    const diagnostics = row.diagnostics || {};
    const analysis = diagnostics.candidate_analysis || {};
    const quality = diagnostics.image_quality || {};
    const bounds = sectionReport.source_windows?.find(window => window.id === row.window_id);
    get("focus-section").disabled = !bounds?.geographic_bounds;
    if (bounds && get("compare").checked) focus(bounds);
    const options = Object.entries(analyticalLayers).map(([id, label]) => new Option(
      label + (diagnostics.likelihood_maps?.[id] ? "" : " (unavailable)"), id));
    get("analysis-layer").replaceChildren(...options);
    const available = Object.keys(analyticalLayers).find(id => diagnostics.likelihood_maps?.[id]);
    if (available) get("analysis-layer").value = available;
    showAnalysis();

    const view = diagnostics.window_views;
    for (const name of ["raw", "enhanced"]) {
      const img = get(name + "-image");
      const caption = get(name + "-caption");
      const title = name === "raw" ? "Original road strip" :
        (view?.enhanced_recipe?.replaceAll("_", " ") || "Enhanced road strip");
      img.hidden = true;
      img.removeAttribute("src");
      caption.textContent = title;
      if (!view || name === "enhanced" && !view.enhanced_recipe) {
        caption.textContent += " ? unavailable";
        continue;
      }
      if (name === "enhanced") caption.textContent += view.enhanced_selected ? " ? selected" : " ? evaluated";
      img.onload = () => { img.hidden = false; };
      img.onerror = () => { caption.textContent = title + " ? temporary preview unavailable"; };
      img.src = output("window.jpg") + "?" + new URLSearchParams({window: row.window_id, view: name});
    }

    const meters = value => Number(value).toFixed(2) + " m";
    const proposals = [...(row.proposals || []), ...(row.review_trials || [])];
    const evidence = proposals.flatMap(item => item.stations || []);
    const inferred = evidence.filter(item => /gap_inference|edge_only/.test(item.evidence_type || "")).length;
    const widths = evidence.map(item => item.recorded_boc_width_m).filter(Number.isFinite);
    const stats = [
      ["Decision", row.reason || diagnostics.alignment_check?.status || row.status],
      ["Selected strategy", (analysis.selected || "raw").replaceAll("_", " ")],
      ["Direct evidence length", meters(row.observed_length_m || 0)],
      ["Inferred or one-sided proposal stations", inferred + " / " + evidence.length],
      ["QC", proposals.some(item => item.qc_state === "network_conflict") ? "Network conflict" :
        row.review_trials?.length || proposals.some(item => item.qc_state === "review_required") ? "Review required" :
        "See comparison status"],
    ];
    if (widths.length) stats.push(["Supplied width", meters(Math.min(...widths)) + " to " + meters(Math.max(...widths))]);
    if (quality.valid_core_pixel_fraction != null)
      stats.push(["Valid image coverage", (100 * quality.valid_core_pixel_fraction).toFixed(0) + "%"]);
    const tags = Object.entries(diagnostics.boundary_context_counts || {}).map(([key, count]) =>
      key.replaceAll("_", " ") + " (" + count + ")");
    if (tags.length) stats.push(["Conditions", tags.join(", ")]);
    const junctions = (sectionReport.network_analysis?.junction_trials || []).filter(item =>
      item.road_id === row.road_id || item.target_road_id === row.road_id);
    if (junctions.length) stats.push(["Road junction checks", junctions.map(item =>
      item.road_id + " ? " + item.target_road_id + " (" + (item.grade_check || item.qc_state).replaceAll("_", " ") + ")").join(", ")]);
    for (const proposal of proposals) {
      const check = proposal.observed_placement_error_m;
      if (check) stats.push(["Placement error before / after", meters(check.median_before) + " / " + meters(check.median_after)]);
    }
    get("section-metrics").replaceChildren(...stats.map(([key, value]) => measurement(key, value)));
    get("attempts").replaceChildren(...(analysis.attempts || []).map(attempt => measurement(
      attempt.strategy.replaceAll("_", " "), (attempt.result || "complete").replaceAll("_", " ") +
      (attempt.elapsed_s != null ? " ? " + attempt.elapsed_s.toFixed(2) + " s" : "") +
      " ? " + Object.entries(attempt.parameters || {}).map(([key, value]) => key + "=" + value).join(", "))));
    const stationIndex = stationWindows?.findIndex(item => item.id === row.window_id);
    if (stationIndex >= 0) {
      windowSelect.selectedIndex = stationIndex;
      selectWindow();
    }
  }

  get("section").onchange = selectSection;
  get("analysis-layer").onchange = showAnalysis;
  get("focus-section").onclick = () => {
    const row = sectionReport?.results?.[get("section").selectedIndex];
    const info = sectionReport?.source_windows?.find(window => window.id === row?.window_id);
    if (info?.geographic_bounds) focus(info, true);
  };

  async function loadWorkbench(token) {
    try {
      const report = await request(output("report.json"));
      if (token !== generation || !report.results?.length) return;
      sectionReport = report;
      if (!state.changed && !state.summary?.review_trial_sections && Number(report.summary?.proposed_sections) === 0) {
        const counts = report.diagnostics?.da || {};
        const paired = (counts.paired || 0) + (counts.paired_width_mismatch || 0);
        const incomplete = (counts.no_left_candidate || 0) + (counts.no_right_candidate || 0);
        const width = counts.modeled_width_conflict || 0;
        const reasons = [];
        if (paired) reasons.push(paired + " stations had a usable pair of curb observations");
        if (incomplete) reasons.push(incomplete + " stations were missing one curb");
        if (width) reasons.push(width + " stations had a width mismatch");
        if (reasons.length) describeLayout("Original layout retained. " + reasons.join(", ") +
          ". No section had a validated correction.");
      }
      get("section").replaceChildren(...report.results.map(row =>
        new Option(row.road_id + " ? " + row.window_id, row.window_id)));
      get("workbench").hidden = false;
      selectSection();
    } catch (error) {
      if (token === generation) get("analysis-caption").textContent = error.message;
    }
  }

  function showFieldResult(result) {
    if (result.status !== "evaluated") {
      get("field-status").textContent = "Independent references are required.";
      return;
    }
    get("field-status").textContent = result.source + " ? " + result.stations + " stations on " +
      result.roads + " roads ? " + (result.sufficient_reference_coverage ? "Coverage threshold met" :
        "Insufficient reference coverage");
    get("field-results").replaceChildren(...Object.entries(result.layouts).map(([name, metrics]) =>
      measurement(name.replaceAll("_", " "), " ? Median " + metrics.median_m.toFixed(3) +
        " m ? P95 " + metrics.p95_m.toFixed(3) + " m ? worsened stations " + metrics.worse_station_count +
        " ? " + (metrics.meets_thresholds === null ? "not qualified" :
          metrics.meets_thresholds ? "meets thresholds" : "outside thresholds") +
        " ? " + Object.entries(metrics.evidence_station_counts).map(([key, count]) =>
          key.replaceAll("_", " ") + " " + count).join(", "))));
  }

  async function loadField(token) {
    try {
      const result = await request(output("field.json"));
      if (token !== generation) return;
      get("field").hidden = false;
      showFieldResult(result);
    } catch (error) {
      if (token === generation) get("field-status").textContent = error.message;
    }
  }

  get("field-run").onclick = async () => {
    const token = generation;
    const file = get("field-file").files[0];
    if (!file || file.size > 1800000) {
      get("field-status").textContent = "Choose an independent reference JSON file under 1.8 MB.";
      return;
    }
    const inputs = {median_m: "median", p95_m: "p95", min_stations: "stations", min_roads: "roads"};
    const thresholds = {};
    for (const [key, id] of Object.entries(inputs)) {
      const control = get("field-" + id);
      if (!control.reportValidity() || !control.value) return;
      thresholds[key] = Number(control.value);
    }
    get("field-run").disabled = true;
    try {
      const reference = JSON.parse(await file.text());
      if (token !== generation) return;
      const result = await request(output("field.json"), {method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({reference, thresholds})});
      if (token === generation) showFieldResult(result);
    } catch (error) {
      if (token === generation) get("field-status").textContent = error.message;
    } finally {
      if (token === generation) get("field-run").disabled = false;
    }
  };

  async function loadReview(token) {
    try {
      const ballot = await request(output("review.json"));
      if (token !== generation) return;
      const active = ballot.status === "running";
      const finalized = ballot.status === "ready";
      const list = get("decisions");
      list.replaceChildren();
      for (const trial of ballot.trials) {
        const row = document.createElement("p");
        const label = document.createElement("label");
        const choice = document.createElement("select");
        choice.dataset.trial = trial.id;
        choice.replaceChildren(new Option("Pending", ""), new Option("Accept", "accept"), new Option("Reject", "reject"));
        choice.options[1].disabled = Boolean(trial.network_conflicts.length);
        choice.value = ballot.decisions[trial.id] || "";
        choice.disabled = active || finalized;
        label.append(trial.road + " / " + trial.strategy.replaceAll("_", " ") +
          " (" + trial.station_start_m.toFixed(1) + "?" + trial.station_end_m.toFixed(1) + " m) " +
          (trial.network_conflicts.length ? "Network conflict. " : ""), choice);
        row.append(label);
        list.append(row);
      }
      get("review").hidden = !ballot.trials.length;
      get("submit-review").disabled = active || finalized;
      get("approved-dxf").hidden = !finalized;
      if (finalized) get("approved-dxf").href = output("approved.dxf");
      const messages = {running: "Rebuilding accepted BOC sections.", ready: "QC-approved DXF is ready.",
        failed: "The rebuild failed. Review the decisions and try again.", decisions_saved: "Decisions saved."};
      get("review-status").textContent = messages[ballot.status] || "";
      if (active) reviewTimer = setTimeout(() => loadReview(token), 1250);
    } catch (error) {
      if (token === generation) get("review-status").textContent = error.message;
    }
  }

  get("submit-review").onclick = async () => {
    const token = generation;
    const buttons = get("submit-review");
    const decisions = Object.fromEntries([...get("decisions").querySelectorAll("select")]
      .filter(choice => choice.value).map(choice => [choice.dataset.trial, choice.value]));
    if (!Object.keys(decisions).length) {
      get("review-status").textContent = "Choose at least one accept or reject decision.";
      return;
    }
    buttons.disabled = true;
    try {
      await request(output("review.json"), {method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({decisions})});
      if (token === generation) await loadReview(token);
    } catch (error) {
      if (token !== generation) return;
      get("review-status").textContent = error.message;
      buttons.disabled = false;
    }
  };

  const phaseLabels = {
    starting: "Preparing Stage 2", source: "Finding aerial imagery", identifying: "Identifying roads and sections",
    imagery: "Reading aerial imagery", detection: "Detecting curb edges",
    strategy: "Checking enhancement strategies", validation: "Validating corrections",
    rebuild: "Rebuilding corrected road layout", curves: "Checking junction curb returns",
    publishing: "Publishing map and DXF", complete: "Stage 2 complete", failed: "Stage 2 interrupted"
  };

  function showProgress(value) {
    const label = phaseLabels[value.stage];
    const active = value.status === "running";
    get("phase").hidden = !label;
    get("phase").textContent = label || "";
    const bar = get("progress");
    bar.hidden = !active;
    const details = [];
    if (active && value.total > 0) {
      bar.max = value.total;
      bar.value = value.done ?? 0;
      details.push((value.done ?? 0) + " / " + value.total + " windows checked");
    } else bar.removeAttribute("value");
    if (active && value.road) {
      const index = value.road_index && value.roads_total ? " (" + value.road_index + " / " + value.roads_total + ")" : "";
      details.push(value.road + index);
    } else if (active && value.roads_total) {
      details.push(value.roads_total + " roads identified");
    }
    if (active && value.window_id) details.push(value.window_id);
    if (active && Number.isFinite(value.roads_total) && value.stage !== "identifying")
      details.push("Road identification complete");
    if (active && Number.isFinite(value.elapsed_s)) {
      const seconds = value.elapsed_s;
      details.push(Math.floor(seconds / 60) + "m " + seconds % 60 + "s elapsed");
    }
    get("run-details").textContent = details.join(" | ");
    get("run-details").hidden = !details.length;
  }

  function warnResult(message) {
    const warning = get("warning");
    warning.textContent = [warning.textContent, message].filter(Boolean).join(" ");
    warning.hidden = false;
  }

  async function loadNativeDiagnostics(value, token) {
    const [evidence, stations] = await Promise.allSettled([
      request(output("reference.geojson")), request(output("stations.json")),
    ]);
    if (token !== generation) return;
    if (evidence.status === "fulfilled") {
      reference = evidence.value;
      get("reference").href = output("reference.geojson");
    }
    if (stations.status === "fulfilled") {
      stationWindows = stations.value.windows;
      get("diagnostics-file").href = output("stations.json");
    }
    get("reference").hidden = evidence.status !== "fulfilled";
    get("diagnostics-file").hidden = stations.status !== "fulfilled";
    get("layers").hidden = !reference;
    windowSelect.replaceChildren(...(stationWindows || []).map(item => new Option(item.road_id + " / " + item.id)));
    inputs.get("raw_model").disabled = true;
    inputs.get("review_trial").disabled = !value.summary?.review_trial_sections;
    inputs.get("review_trial").checked = !value.changed && Boolean(value.summary?.review_trial_sections);
    inputs.get("junction_trial").disabled = !value.summary?.junction_trial_count;
    inputs.get("junction_conflict").disabled = !value.summary?.junction_conflict_count;
    inputs.get("corrected_boc").disabled = !value.changed;
    inputs.get("refined_curve").disabled = !value.summary?.refined_curves;
    experiment.hidden = !reference && !stationWindows;
    if (stationWindows) selectWindow();
    paint();
    if (evidence.status === "rejected" || stations.status === "rejected")
      warnResult("Some native pixel diagnostics are unavailable for this run.");
  }

  async function update(value, token) {
    if (token !== generation) return;
    state = value;
    const active = value.status === "running";
    if (get("compare").checked && get("reference-panel").hidden) setComparisonMode();
    runButton.disabled = active || runButton.dataset.eligible !== "true";
    approach.disabled = active;
    status.textContent = value.message || "Ready. Stage 2 selects processing imagery for this area.";
    showProgress(value);
    showImagery(value);
    if (active) {
      timer = setTimeout(() => poll(token), 1250);
      return;
    }
    focus(null);
    if (value.report_available) {
      get("report").href = output("report.json");
      get("report").hidden = false;
      get("details").hidden = false;
    }
    if (value.status !== "success") {
      if (value.status === "failure" && value.failed_stage)
        warnResult("Interrupted during " + (phaseLabels[value.failed_stage] || value.failed_stage).toLowerCase() + ".");
      return;
    }
    renderReport(value);
    get("details").open = true;
    if (!value.changed) describeLayout(value.summary?.review_trial_sections
      ? "Original layout retained. Use the trial proposal layer to review candidate changes."
      : "Original layout retained. No validated corrected layout was generated.");
    if (value.summary?.review_trial_sections) loadReview(token);
    loadWorkbench(token);
    loadField(token);
    if (value.changed) {
      get("dxf").href = output("comparison.dxf");
      get("dxf").hidden = false;
      try {
        const overlay = await request(output("comparison.geojson"));
        if (token !== generation) return;
        if (overlay.type !== "FeatureCollection" || !overlay.features?.length) {
          describeLayout("The corrected map has no displayable lines. The comparison DXF is available.");
        } else {
          geometry = overlay;
          toggle.disabled = false;
          toggle.checked = true;
          get("toggle-label").hidden = false;
          updateLayoutDescription();
          paint();
        }
      } catch (error) {
        if (token !== generation) return;
        describeLayout("The corrected lines could not load on the map. The comparison DXF is available.");
      }
    }
    if (value.approach === "native_subpixel") loadNativeDiagnostics(value, token);
  }

  async function poll(token) {
    try {
      const result = await request(endpoint());
      await update(result, token);
    } catch (error) {
      if (token !== generation) return;
      status.textContent = error.message;
      if (state?.status === "running") {
        status.textContent = "Status temporarily unavailable. Reconnecting to the Stage 2 run.";
        timer = setTimeout(() => poll(token), 2500);
      } else runButton.disabled = runButton.dataset.eligible !== "true";
    }
  }

  runButton.onclick = async () => {
    const token = ++generation;
    reset();
    runButton.disabled = true;
    status.textContent = "Starting automatic Stage 2…";
    try {
      const query = new URLSearchParams({approach: approach.value});
      const mismatch = get("width-mismatch");
      if (!mismatch.reportValidity() || mismatch.value === "")
        throw new Error("Enter an allowed width mismatch between 0 and 4 m.");
      query.set("max_width_mismatch_m", mismatch.value);
      if (approach.value === "native_subpixel") {
        for (const id of ["disagreement", "min-contrast", "max-displacement", "road-gap"])
          if (!get(id).reportValidity() || !get(id).value) throw new Error("Enter valid numeric refinement settings.");
        query.set("mode", get("mode").value);
        query.set("disagreement_px", get("disagreement").value);
        query.set("min_contrast", get("min-contrast").value);
        query.set("max_displacement_px", get("max-displacement").value);
        query.set("max_road_gap_m", get("road-gap").value);
        query.set("diagnostics", get("diagnostics").checked ? "1" : "0");
      }
      await update(await request(endpoint() + "?" + query, {method:"POST"}), token);
    } catch (error) {
      if (token === generation) {
        status.textContent = error.message;
        runButton.disabled = false;
      }
    }
  };

  toggle.onchange = () => {
    paint();
    updateLayoutDescription();
  };
  get("thumbnail").onerror = () => { get("thumbnail").hidden = true; };
  frame.addEventListener("load", () => {
    paint();
    if (run && get("compare").checked) setComparisonMode();
    else if (state?.status === "running") focus(state.imagery);
  });
  window.addEventListener("drafting-run-started", () => {
    generation++;
    reset();
    run = null;
    panel.hidden = true;
  });
  window.addEventListener("drafting-run-result", ({detail}) => {
    const token = ++generation;
    reset();
    run = detail?.id;
    const original = Boolean(run && !detail.aligned);
    panel.hidden = !original;
    runButton.dataset.eligible = String(original && detail.hasBoc);
    runButton.disabled = true;
    if (!original) return;
    if (!detail.hasBoc) {
      status.textContent = "Stage 2 needs saved BOC linework from the base draft.";
      return;
    }
    poll(token);
  });
})();
