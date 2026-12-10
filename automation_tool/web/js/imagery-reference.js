(() => {
  const get = id => document.getElementById("ref-" + id);
  const panel = get("panel"), status = get("status");
  const labels = {
    photo: "Original imagery", vectors: "Original mapped roads", field: "GPKG field points",
    boc: "Original BOC", pixels: "Detected pixel candidates", reference: "Temporary reference geometry",
    mid: "Corrected BOC midpoint", corrected: "Corrected BOC",
    row: "Original ROW", originalArcs: "Original curb returns",
    arcs: "Refined curb returns", uncertain: "Uncertain or rejected sections",
  };
  const colors = {
    vectors: "#a9b1be", field: "#005fce", boc: "#cb55ed", pixels: "#ffe236",
    reference: "#28d2ea", mid: "#ffb545", corrected: "#1dd178", row: "#d18b42",
    originalArcs: "#b063f3", arcs: "#76e839", uncertain: "#f45862",
  };
  let run, aligned, base, batch, map, layers, rasterFile, imageState, planReport, proposed;
  let decisions = {}, stage = 0, generation = 0;
  const stages = ["strips", "detect", "reference", "check", "correct", "apply", "curves"];
  const endpoint = action => "/api/runs/" + run + "/imagery-reference" +
    (action === "prepare" ? "/prepare" : action ? "/" + batch + "/" + action : "");
  const selected = () => get("segment").value;

  async function request(url, init) {
    const response = await fetch(url, init);
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Imagery reference request failed.");
    return payload;
  }

  function json(data) {
    return {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(data)};
  }

  function collection(features = []) {
    return {type:"FeatureCollection", features};
  }

  function initMap() {
    if (map) return;
    if (!window.L) throw new Error("The map library is unavailable.");
    map = L.map(get("map"), {maxZoom: 24});
    const street = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png",
      {maxNativeZoom:19, maxZoom:24, attribution:"© OpenStreetMap contributors"}).addTo(map);
    map.createPane("reference-raster").style.zIndex = 240;
    layers = {};
    for (const key of Object.keys(labels)) {
      layers[key] = key === "photo" ? L.layerGroup() : L.geoJSON(null, {
        style: {color:colors[key], weight:key === "corrected" || key === "arcs" ? 4 : 2,
          dashArray:key === "uncertain" ? "5 6" : undefined},
        pointToLayer: (feature, point) => L.circleMarker(point, {
          radius:key === "pixels" ? 2 : 3, color:colors[key], fillOpacity:.85, weight:1}),
        onEachFeature: (feature, layer) => {
          const info = feature.properties || {};
          const caption = document.createElement("span");
          caption.textContent = info.reason || info.road_id || info.road || info.segment_id || labels[key];
          layer.bindTooltip(caption);
        },
      });
      if (!["vectors", "field", "pixels", "row", "originalArcs"].includes(key)) layers[key].addTo(map);
    }
    L.control.layers({OpenStreetMap:street}, Object.fromEntries(
      Object.entries(labels).map(([key, label]) => [label, layers[key]]))).addTo(map);
  }

  function replace(key, document) {
    layers[key].clearLayers().addData(document);
  }

  function statusButtons(busy = false) {
    get("prepare").disabled = busy || Boolean(aligned && !batch);
    for (const [i, action] of stages.entries()) {
      const ready = action === "curves" ? Boolean(aligned) :
        action === "apply" ? stage >= i+1 && !aligned && Object.values(decisions).includes("accept") :
        stage >= i+1 && !aligned;
      get(action).disabled = busy || !ready;
    }
    get("inspect").disabled = busy || !get("strip").value;
  }

  async function open() {
    const token = generation;
    base = await request(endpoint());
    if (token !== generation) return;
    get("workspace").hidden = false;
    initMap();
    for (const key of Object.keys(layers)) layers[key].clearLayers();
    replace("vectors", base.vectors);
    replace("field", base.field_points);
    replace("row", base.row);
    replace("boc", base.edges);
    replace("originalArcs", base.curves);
    if (aligned && aligned !== run) {
      const reviewed = await request("/api/runs/" + aligned + "/imagery-reference");
      if (token !== generation) return;
      replace("corrected", reviewed.edges);
      replace("mid", reviewed.centerlines);
    }
    map.invalidateSize();
    const bounds = L.geoJSON(base.boundary).getBounds();
    if (bounds.isValid()) map.fitBounds(bounds, {padding:[20,20]});
    const names = [...new Set(base.centerlines.features.map(row => row.properties.road))].sort();
    get("road").replaceChildren(new Option("All roads", ""), ...names.map(name => new Option(name, name)));
    statusButtons();
  }

  get("open").onclick = async () => {
    try {
      await open();
      status.textContent = aligned ? "The reviewed BOC draft is ready for curb-return refinement."
        : "Choose an authorized GeoTIFF or prepare catalog imagery.";
    } catch (error) { status.textContent = error.message; }
  };

  get("prepare").onclick = async () => {
    const token = generation;
    const file = get("file").files[0];
    if (file && (!get("process").checked || !get("derivatives").checked)) {
      status.textContent = "Confirm imagery processing and derivative-geometry rights.";
      return;
    }
    statusButtons(true);
    try {
      status.textContent = "Checking coverage, source metadata and engineering coordinates…";
      const settings = {label:file?.name, kind:get("provider").value,
        search_buffer_m:get("search").valueAsNumber,
        acquisition_date:get("date").value || null,
        positional_accuracy_m:get("accuracy").valueAsNumber || null,
        permissions:{acquisition:true, processing:true, derivatives:true,
          visualization:get("view").checked, persistent_cache:false}};
      const manifest = await request(endpoint("prepare"), {method:"POST", body:file || undefined,
        headers:{"Content-Type":file ? "image/tiff" : "application/octet-stream",
          "X-Reference-Options":encodeURIComponent(JSON.stringify(settings))}});
      if (token !== generation) return;
      batch = manifest.batch_id;
      rasterFile = file;
      stage = 1;
      proposed = planReport = null;
      imageState = null;
      decisions = {};
      get("decision").hidden = get("pixel-panel").hidden = get("download-qc").hidden = true;
      get("strip").replaceChildren();
      for (const key of ["photo", "pixels", "reference", "mid", "corrected", "uncertain", "arcs"])
        layers[key].clearLayers();
      if (manifest.overview) {
        L.imageOverlay(manifest.overview.image_url, manifest.overview.leaflet_bounds,
          {pane:"reference-raster", opacity:get("opacity").valueAsNumber/100}).addTo(layers.photo);
      }
      const gsd = manifest.source.native_gsd_m ? Math.max(...manifest.source.native_gsd_m).toFixed(2) + " m/px" :
        "native resolution determined per NAIP capture";
      const coverage = Math.round(manifest.source.da_coverage_fraction*100);
      status.textContent = [manifest.source.source, gsd, coverage + "% DA footprint coverage",
        manifest.source.acquisition_date, manifest.grid.length + " overlapping cells",
        manifest.eligible_windows + " road windows", manifest.overview_note].filter(Boolean).join(" · ");
    } catch (error) {
      if (generation === token) status.textContent = error.message;
    } finally {
      if (generation === token) statusButtons();
    }
  };

  get("opacity").oninput = () => layers?.photo.eachLayer(layer =>
    layer.setOpacity(get("opacity").valueAsNumber/100));

  function drawDecisions() {
    if (!proposed) return;
    const blocked = proposed.features.filter(row => ["reject", "restore"].includes(decisions[row.properties.segment_id]));
    const active = proposed.features.filter(row => !["reject", "restore"].includes(decisions[row.properties.segment_id]));
    replace("mid", collection(active.filter(row => row.properties.kind === "corrected_midpoint")));
    replace("corrected", collection(active.filter(row => row.properties.kind === "corrected_boc")));
    const flagged = [...layers.uncertain.getLayers()].map(layer => layer.feature)
      .filter(row => row && !row.properties.review_decision);
    for (const row of blocked) if (row.properties.kind === "corrected_boc")
      flagged.push({...row, properties:{...row.properties, review_decision:true,
        reason:decisions[row.properties.segment_id]}});
    replace("uncertain", collection(flagged));
  }

  function updateDecision() {
    const section = planReport?.proposals.find(row => row.segment_id === selected());
    get("detail").textContent = section ? [
      section.road_id, section.length_m.toFixed(1) + " m section",
      section.maximum_displacement_m.toFixed(2) + " m maximum shift",
      "width checked", decisions[section.segment_id] || "awaiting review",
    ].join(" · ") : "";
    if (section) {
      const bounds = L.geoJSON(section.corrected_midpoint).getBounds();
      map.fitBounds(bounds, {maxZoom:22, padding:[45,45]});
    }
    statusButtons();
  }

  for (const vote of ["accept", "reject", "restore"]) {
    get(vote).onclick = () => {
      const byRoad = get("all-for-road").checked;
      const section = planReport.proposals.find(row => row.segment_id === selected());
      if (!section) return;
      const entries = byRoad ? planReport.proposals.filter(row => row.road_id === section.road_id) : [section];
      for (const row of entries) decisions[row.segment_id] = vote;
      drawDecisions();
      updateDecision();
    };
  }
  get("segment").onchange = updateDecision;

  const messages = {strips:"Sampling native pixels along roads…", detect:"Tracking pairs of curb candidates…",
    reference:"Building temporary geographic evidence…", check:"Optimizing fixed-width lateral profiles…",
    correct:"Building candidate midpoint and BOC layers…", apply:"Rebuilding the reviewed CAD draft…"};

  for (const action of stages.slice(0, -1)) {
    get(action).onclick = async () => {
      const token = generation;
      statusButtons(true);
      status.textContent = messages[action];
      try {
        const road = get("road").value;
        const options = action === "apply" ? {decisions} : action === "strips" && road ? {roads:[road]} : {};
        const data = await request(endpoint(action), json(options));
        if (token !== generation) return;
        if (action === "strips") {
          get("strip").replaceChildren(...data.strips.map(item =>
            new Option(item.road + " · " + item.id + " · " + item.native_gsd_m.toFixed(2) + " m/px", item.id)));
          const count = Object.keys(data.failures).length;
          status.textContent = data.strips.length + " native strips · " + count + " unavailable. " +
            (count ? Object.values(data.failures)[0] : "");
          get("pixel-panel").hidden = !data.strips.length;
          proposed = planReport = null;
          decisions = {};
          get("decision").hidden = get("download-qc").hidden = true;
          for (const key of ["pixels", "reference", "mid", "corrected", "uncertain"]) layers[key].clearLayers();
          stage = data.strips.length ? 2 : 1;
        } else if (action === "detect") {
          replace("pixels", collection(data.features.filter(row => row.properties.kind === "pixel_candidate")));
          replace("uncertain", collection(data.features.filter(row => row.properties.kind === "uncertain")));
          status.textContent = "Pixel candidates and uncertain sections are ready to inspect.";
          stage = 3;
        } else if (action === "reference") {
          replace("reference", data);
          status.textContent = "Temporary curb and midpoint evidence is visible on the map.";
          stage = 4;
        } else if (action === "check") {
          planReport = data;
          decisions = {};
          status.textContent = data.proposal_count + " sections proposed · " +
            data.observed_length_m.toFixed(1) + " m with paired evidence of " +
            data.eligible_length_m.toFixed(1) + " m eligible · " + data.failed_or_unprocessed +
            " road windows unavailable or unprocessed.";
          get("download-qc").hidden = false;
          stage = 5;
        } else if (action === "correct") {
          proposed = data;
          get("segment").replaceChildren(...planReport.proposals.map(item =>
            new Option(item.road_id + " · " + item.segment_id, item.segment_id)));
          get("decision").hidden = !planReport.proposals.length;
          drawDecisions();
          stage = 6;
          status.textContent = "Review the corrected midpoint and both BOC edges.";
          updateDecision();
        } else if (action === "apply") {
          let state;
          while (token === generation) {
            state = await request("/api/runs/" + data.id);
            if (state.status !== "running") break;
            await new Promise(resolve => setTimeout(resolve, 1000));
          }
          if (token !== generation) return;
          if (state.status !== "success") throw new Error(state.report?.error || "The reviewed CAD draft failed.");
          const url = new URL(location.href);
          url.searchParams.set("cad-run", data.id);
          history.replaceState(null, "", url);
          aligned = data.id;
          await window.showResult(data.id, state);
          status.textContent = "Reviewed BOC draft ready. Run Refine Curb Returns or open the DXF.";
        }
      } catch (error) {
        if (generation === token) status.textContent = error.message;
      } finally {
        if (generation === token) statusButtons();
      }
    };
  }

  function plotTrace(trace) {
    const canvas = get("profile"), ctx = canvas.getContext("2d");
    ctx.clearRect(0,0,canvas.width,canvas.height);
    if (!trace?.intensity.length) return;
    const height = canvas.height, width = canvas.width, count = trace.intensity.length;
    const x = i => 12+i*(width-24)/Math.max(1,count-1);
    ctx.strokeStyle = "#156354";
    ctx.beginPath();
    let drawing = false;
    trace.intensity.forEach((value, i) => {
      if (!trace.valid[i]) { drawing = false; return; }
      const y = height-9-value*(height-18)/255;
      if (drawing) ctx.lineTo(x(i),y); else ctx.moveTo(x(i),y);
      drawing = true;
    });
    ctx.stroke();
    const candidates = [...trace.left_candidates, ...trace.right_candidates];
    ctx.strokeStyle = "#ad5c00";
    for (const item of candidates) {
      const px = x((item.offset_m-trace.offset_m[0])/(trace.offset_m.at(-1)-trace.offset_m[0])*(count-1));
      ctx.beginPath(); ctx.moveTo(px,4); ctx.lineTo(px,height-4); ctx.stroke();
    }
  }

  async function inspect(station = 0) {
    const token = generation;
    const key = get("strip").value;
    try {
      imageState = await request(endpoint("inspect") + "?" + new URLSearchParams({strip:key,station}));
      if (token !== generation || get("strip").value !== key) return;
      const {image, station_count, selected_columns, metadata, trace} = imageState;
      get("station").max = Math.max(0, station_count-1);
      get("station").value = station;
      get("station").disabled = !station_count;
      const canvas = get("strip-image"), ctx = canvas.getContext("2d");
      canvas.hidden = !image;
      if (image) {
        const artwork = new Image();
        artwork.onload = () => {
          if (generation !== token || get("strip").value !== key) return;
          ctx.clearRect(0,0,canvas.width,canvas.height);
          ctx.drawImage(artwork, 0, 0, canvas.width, canvas.height);
          const scaleX = canvas.width/metadata.strip_shape[1];
          const y = offset => (offset-metadata.offset_range_m[0]) /
            (metadata.offset_range_m[1]-metadata.offset_range_m[0])*canvas.height;
          ctx.fillStyle = "#fceb44";
          for (const row of selected_columns)
            for (const offset of [row.left,row.right])
              ctx.fillRect(row.column*scaleX,y(offset),3,3);
          if (trace) {
            const x = imageState.station_columns[station]*scaleX;
            ctx.strokeStyle = "#fff";
            ctx.beginPath(); ctx.moveTo(x,0); ctx.lineTo(x,canvas.height); ctx.stroke();
          }
        };
        artwork.src = image;
      }
      plotTrace(trace);
      get("station-note").textContent = trace ? "Station " + trace.station_m.toFixed(2) + " m · " +
        (trace.reason || ("Estimated lateral shift " + trace.selected_shift_m.toFixed(2) + " m")) :
        "Run Detect Reference Boundaries to inspect measurements.";
    } catch (error) { if (token === generation) status.textContent = error.message; }
  }

  get("inspect").onclick = () => inspect();
  get("station").onchange = () => inspect(get("station").valueAsNumber);
  get("curves").onclick = () => {
    const file = rasterFile || get("file").files[0];
    if (file && !rasterFile && (!get("process").checked || !get("derivatives").checked)) {
      status.textContent = "Confirm processing and derivative rights for the selected GeoTIFF.";
      return;
    }
    window.dispatchEvent(new CustomEvent("imagery-reference-refine", {detail:{id:aligned, file}}));
    document.getElementById("curve-panel").scrollIntoView({block:"start"});
  };
  get("download-qc").onclick = () => {
    if (!planReport) return;
    const href = URL.createObjectURL(new Blob([JSON.stringify({...planReport, decisions},null,2)],
      {type:"application/json"}));
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = "imagery-reference-qc.json";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  };
  window.addEventListener("curve-refinement-report", ({detail}) => {
    if (detail?.id !== aligned || !layers) return;
    const curves = detail.report.curves.filter(row => row.suggested_geometry);
    replace("arcs", collection(curves.map(row => ({
      type:"Feature", geometry:row.suggested_geometry, properties:{segment_id:row.curve_id},
    }))));
  });

  window.addEventListener("drafting-boundary-ready", async ({detail}) => {
    if (run) return;
    const token = ++generation;
    panel.hidden = !detail;
    get("open").disabled = true;
    if (!detail) return;
    status.textContent = "Checking available imagery for the confirmed DA…";
    try {
      const found = await request("/api/imagery-reference/preflight", json(detail));
      if (token !== generation) return;
      const sources = found.sources.map(item => item.source).join(", ") || "Authorized GeoTIFF needed";
      status.textContent = sources + " · " + found.crs + " · " + found.native_grid_cells +
        " grid cells. Complete the base draft to prepare road strips.";
    } catch (error) { if (token === generation) status.textContent = error.message; }
  });

  window.addEventListener("drafting-run-result", ({detail}) => {
    if (detail?.referenceReview && detail.parent === run && batch) {
      aligned = detail.id;
      get("export").hidden = false;
      get("export").href = "/runs/" + aligned + "/da_drafting.dxf";
      statusButtons();
      return;
    }
    generation++;
    aligned = detail?.referenceReview ? detail.id : null;
    run = aligned ? (detail.parent || aligned) : detail?.id;
    get("open").disabled = !run;
    batch = planReport = proposed = rasterFile = null;
    decisions = {};
    stage = 0;
    panel.hidden = !detail?.hasBoc || Boolean(detail.aligned && !aligned);
    get("workspace").hidden = get("download-qc").hidden = get("decision").hidden = get("pixel-panel").hidden = true;
    get("export").hidden = !aligned;
    if (aligned) get("export").href = "/runs/" + aligned + "/da_drafting.dxf";
    status.textContent = aligned ? "Review the aligned DXF or refine the curb returns." : "";
  });
})();
