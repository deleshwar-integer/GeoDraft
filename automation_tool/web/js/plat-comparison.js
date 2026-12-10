// Plat PDF-versus-field comparison panel (loaded by web/index.html after workbench.js).
const platCompare = get("plat-comparison");
const comparisonFilters = {
  sheet: get("plat-sheet-filter"), callout: get("plat-callout-filter"), field: get("plat-field-filter")
};
const manual = {
  measurement: get("plat-compare-type"), value: get("plat-confirmed-value"), unit: get("plat-confirmed-unit"),
  result: get("plat-manual-result"), sources: get("plat-manual-sources"), page: get("plat-open-sheet"),
  preview: get("plat-source-preview"), crop: get("plat-callout-crop"), button: get("plat-compare-button")
};
const measurementKeys = ["row_width", "boc_width", "eoc_width", "boc_offset"];
const comparisonUnits = {m: 1, ft: 0.3048, "us-ft": 1200 / 3937};
const decimal = new Intl.NumberFormat(undefined, {maximumFractionDigits: 3});
const quantity = (value, unit = "") => Number.isFinite(value)
  ? decimal.format(value) + (unit ? " " + unit : "") : "-";
const pointLabel = point => (point.road || "Unnamed road") + " / #" + point.fid
  + (point.direction ? " " + point.direction : "");
const hintLabel = hint => hint.replace(/_hint$/, "").replaceAll("_", " ");
let compareRun, compareData, selectedCallout, selectedObservation;

function fillFilter(select, values, allLabel) {
  select.replaceChildren(new Option(allLabel, ""), ...values.map(value => new Option(value, value)));
}

function compareRow(body, values, pick, pressed = false) {
  const row = document.createElement("tr");
  for (const value of values) {
    const cell = document.createElement("td");
    cell.textContent = value;
    row.append(cell);
  }
  if (pick) {
    const cell = document.createElement("td");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Select";
    button.setAttribute("aria-label", "Select " + values[0]);
    button.setAttribute("aria-pressed", String(pressed));
    button.addEventListener("click", () => {
      body.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
      button.setAttribute("aria-pressed", "true");
      pick();
    });
    cell.append(button);
    row.append(cell);
  }
  body.append(row);
}

function updateManual() {
  const callout = selectedCallout
    ? selectedCallout.name + " p." + selectedCallout.page + ": " + selectedCallout.label : "Select a PDF callout";
  const point = selectedObservation ? pointLabel(selectedObservation) : "Select a field point";
  const match = selectedCallout?.curve_match;
  manual.sources.textContent = [callout, point, match?.message].filter(Boolean).join(" | ");
  get("plat-show-corner").hidden = !(match?.lon_lat);
  get("plat-pick-curve").hidden = !(selectedCallout?.hints.includes("radius_hint") &&
    selectedCallout.numbers.length === 1 && comparisonUnits[selectedCallout.unit]);
  const kind = selectedCallout?.measurement;
  const comparable = !kind || measurementKeys.includes(kind);
  manual.measurement.disabled = Boolean(kind && comparable);
  manual.button.disabled = !(selectedCallout && selectedObservation && comparable);
  manual.result.textContent = comparable ? "" : "This callout has no matching field measurement type.";
}

function showCalloutImage(item) {
  manual.preview.hidden = manual.page.hidden = true;
  if (!item.url) return;
  manual.page.href = item.url;
  manual.page.hidden = false;
  if (!Array.isArray(item.box) || item.box.length !== 4) return;
  const image = new Image();
  image.onload = () => {
    if (selectedCallout !== item) return;
    const [left, top, right, bottom] = item.box;
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    const x = Math.max(0, left * width - 100);
    const y = Math.max(0, top * height - 75);
    const w = Math.min(width, right * width + 100) - x;
    const h = Math.min(height, bottom * height + 75) - y;
    if (w <= 0 || h <= 0) return;
    const canvas = manual.crop;
    const scale = Math.min(1, 820 / w, 440 / h);
    canvas.width = Math.ceil(w * scale);
    canvas.height = Math.ceil(h * scale);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, x, y, w, h, 0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = "#b64b17";
    ctx.lineWidth = 2;
    ctx.strokeRect((left * width - x) * scale, (top * height - y) * scale,
                   (right - left) * width * scale, (bottom - top) * height * scale);
    manual.preview.hidden = false;
  };
  image.src = item.url;
}

function drawPlatCallouts() {
  if (!compareData) return;
  const body = get("plat-callout-rows");
  body.replaceChildren();
  const search = comparisonFilters.callout.value.trim().toLowerCase();
  const radiiOnly = get("plat-radii-only").checked;
  const filtered = compareData.callouts.filter(item => (!radiiOnly || item.hints.includes("radius_hint")) &&
    (!comparisonFilters.sheet.value ||
    item.name === comparisonFilters.sheet.value) && (!search ||
    [item.label, item.road, item.cross_road, item.edge, item.corner, item.curve_id, ...item.numbers, ...item.hints.map(hintLabel)]
      .join(" ").toLowerCase().includes(search)));
  get("plat-callout-count").textContent = filtered.length + " of " + compareData.callouts.length +
    " callouts" + (compareData.isOcr ? " | PDF candidates require review" : " | Reviewed values");
  for (const item of filtered) {
    const pick = () => {
      clearPickedCurve();
      selectedCallout = item;
      const canCompare = !item.measurement || measurementKeys.includes(item.measurement);
      manual.value.value = canCompare && item.numbers.length === 1 && Number.isFinite(Number(item.numbers[0]))
        ? item.numbers[0] : "";
      manual.unit.value = canCompare ? item.unit || "" : "";
      if (item.measurement && canCompare) manual.measurement.value = item.measurement;
      showCalloutImage(item);
      updateManual();
    };
    const label = [item.name + " p." + item.page, item.road, item.cross_road, item.corner, item.curve_id, item.label]
      .filter(Boolean).join(" | ");
    const type = [item.hints.map(hintLabel).join(", ") || "Unclassified", item.edge,
                  item.measurement && item.status !== "readable" ? item.status : null,
                  item.association === "verified" ? "crop verified" : item.association === "needs_review" ? "needs review" : null]
      .filter(Boolean).join(" | ");
    compareRow(body, [label, type], pick, selectedCallout === item);
  }
}

function drawFieldRows() {
  if (!compareData) return;
  const body = get("plat-field-rows");
  body.replaceChildren();
  const points = compareData.points.filter(item => !comparisonFilters.field.value ||
    item.road === comparisonFilters.field.value);
  get("plat-field-count").textContent = points.length + " of " + compareData.points.length +
    " field records" + (compareData.field?.unit ? " | " + compareData.field.unit : "");
  for (const point of points) {
    const pick = () => { selectedObservation = point; updateManual(); };
    compareRow(body, [pointLabel(point), ...measurementKeys.map(key => quantity(point[key]))],
               pick, selectedObservation === point);
  }
}

function drawReviewedChecks(report, sources) {
  const checked = get("plat-reviewed-comparison");
  checked.hidden = !report?.checks?.length;
  const body = get("plat-reviewed-rows");
  body.replaceChildren();
  if (checked.hidden) return;
  get("plat-reviewed-count").textContent = report.matches + " of " + report.comparable +
    " comparable width checks match | " + report.unassigned.length + " field records unassigned";
  for (const check of report.checks) {
    const source = check.evidence;
    const sheet = source ? (sources.get(source.pdf_sha256) || "Plat") + " p." + source.page : "-";
    const difference = check.difference == null ? "-" : quantity(check.difference, report.unit) +
      " (" + percentage(check.percent_difference) + ")";
    compareRow(body, [check.road + " / #" + check.fid, sheet, quantity(check.plat_width, report.unit),
      quantity(check.field_width, report.unit), difference, check.status.replaceAll("_", " ")]);
  }
}

function percentage(value) {
  return Number.isFinite(value) ? decimal.format(value) + "%" : "-";
}

async function loadPlatComparison(run) {
  if (compareRun === run && !platCompare.hidden) return;
  compareRun = run;
  clearPickedCurve();
  platCompare.hidden = true;
  get("plat-jump-compare").hidden = true;
  const status = get("plat-compare-summary");
  status.textContent = "Loading comparison data...";
  const base = "/plat-runs/" + run + "/";
  const [ocr, field, reviewed, compared] = await Promise.all(
    ["plat_candidates.json", "field_observations.json", "plat_records.json", "comparison.json"]
      .map(name => request(base + name).catch(() => null)));
  if (compareRun !== run) return;
  const documents = ocr?.pdfs.length ?? reviewed?.sources.length ?? 0;
  // A GeoPackage-only run has no plat PDF callouts to compare with, so the panel stays hidden.
  if (!documents) return;
  platCompare.hidden = false;
  get("plat-jump-compare").hidden = false;
  const sources = new Map((reviewed?.sources || []).map(item => [item.sha256, item.name]));
  const callouts = ocr ? ocr.pdfs.flatMap(pdf => pdf.pages.flatMap(page => page.candidates.map(callout => ({
    ...callout, name: pdf.name, page: page.page,
    url: /^evidence\/[a-f0-9]{64}-[1-9][0-9]*\.png$/.test(page.preview) ? base + page.preview : null
  })))) : (reviewed?.sections || []).filter(section => section.row_width).map(section => {
    const width = section.row_width;
    return {name: sources.get(width.evidence.pdf_sha256) || "Plat", page: width.evidence.page,
            label: section.road + " | " + width.evidence.label, numbers: [String(width.value)],
            hints: ["row_hint"], unit: reviewed.unit};
  });
  compareData = {callouts, field, points: field?.observations || [], isOcr: Boolean(ocr)};
  selectedCallout = selectedObservation = null;
  manual.value.value = "";
  manual.unit.value = "";
  manual.page.hidden = manual.preview.hidden = true;
  fillFilter(comparisonFilters.sheet, [...new Set(callouts.map(item => item.name))].sort(), "All sheets");
  fillFilter(comparisonFilters.field, [...new Set(compareData.points.map(item => item.road).filter(Boolean))].sort(), "All roads");
  comparisonFilters.callout.value = "";
  const count = key => compareData.points.filter(point => Number.isFinite(point[key])).length;
  const calloutKind = ocr?.reader === "claude" ? "Claude callouts" : ocr ? "OCR candidates" : "reviewed callouts";
  status.textContent = documents + " PDFs | " + callouts.length + " " + calloutKind +
    " | " + compareData.points.length + " field records | " + count("row_width") + " ROW, " +
    count("boc_width") + " BOC, " + count("eoc_width") + " EOC widths";
  if (!ocr && !reviewed && !field) status.textContent = "No comparison data is available for this run.";
  drawPlatCallouts();
  drawFieldRows();
  drawReviewedChecks(compared, sources);
  updateManual();
}

get("plat-jump-compare").addEventListener("click", () => platCompare.scrollIntoView({block: "start"}));
comparisonFilters.sheet.addEventListener("change", drawPlatCallouts);
comparisonFilters.callout.addEventListener("input", drawPlatCallouts);
get("plat-radii-only").addEventListener("change", drawPlatCallouts);
let curvePick, pickedCurveLayer;
function clearPickedCurve() {
  if (curvePick) {
    curvePick.map.off("click", curvePick.click);
    curvePick.layer.remove();
    curvePick = null;
  }
  pickedCurveLayer?.remove();
  pickedCurveLayer = null;
  get("plat-pick-map-status").hidden = true;
  get("plat-pick-curve").textContent = "Pick corner tangents on map";
}
get("plat-pick-curve").onclick = () => {
  const wasPicking = Boolean(curvePick);
  clearPickedCurve();
  if (wasPicking || !platResultMap || platResult.hidden || !selectedCallout) return;
  const callout = selectedCallout;
  const status = get("plat-pick-map-status");
  const pickButton = get("plat-pick-curve");
  const points = [];
  const map = platResultMap;
  const layer = L.layerGroup().addTo(map);
  const hints = ["Pick a point on the first tangent edge.",
                 "Pick the intersection of the two tangent edges.",
                 "Pick a point on the second tangent edge."];
  const click = async ({latlng}) => {
    points.push([latlng.lng, latlng.lat]);
    L.circleMarker(latlng, {radius: 5, color: "#a33a93"}).addTo(layer);
    if (points.length < 3) {
      status.textContent = hints[points.length];
      return;
    }
    map.off("click", click);
    try {
      const arc = await request("/api/plats/preview-curve",
        jsonPost({points, radius: Number(callout.numbers[0]), unit: callout.unit}));
      if (curvePick?.click !== click) return;
      const tooltip = document.createElement("span");
      tooltip.textContent = "Radius " + arc.properties.radius + " " + arc.properties.unit;
      pickedCurveLayer = L.geoJSON(arc, {style: {color: "#a33a93", weight: 4, dashArray: "8 6"}})
        .addTo(map).bindTooltip(tooltip);
      status.textContent = "Estimated curve from your selected tangent points.";
    } catch (error) {
      if (curvePick?.click === click) status.textContent = error.message;
    } finally {
      if (curvePick?.click === click) {
        layer.remove();
        curvePick = null;
        pickButton.textContent = "Pick corner tangents on map";
      }
    }
  };
  curvePick = {map, click, layer};
  map.on("click", click);
  pickButton.textContent = "Cancel curve picking";
  status.hidden = false;
  status.textContent = hints[0];
  platResult.scrollIntoView({block: "center"});
};
get("plat-show-corner").onclick = () => {
  const coordinates = selectedCallout?.curve_match?.lon_lat;
  if (!coordinates) return;
  const [lon, lat] = coordinates;
  const map = platResultMap && !platResult.hidden ? platResultMap : siteMap;
  map?.setView([lat, lon], 19);
  (map === platResultMap ? platResult : get("site-map")).scrollIntoView({block: "center"});
};
comparisonFilters.field.addEventListener("change", drawFieldRows);
get("plat-manual-compare").addEventListener("input", () => { manual.result.textContent = ""; });
get("plat-manual-compare").addEventListener("submit", event => {
  event.preventDefault();
  if (!selectedCallout || !selectedObservation || manual.button.disabled) return;
  const recorded = manual.value.valueAsNumber;
  const measured = selectedObservation[manual.measurement.value];
  const unit = manual.unit.value;
  const measurement = manual.measurement.selectedOptions[0].textContent;
  if (!Number.isFinite(measured)) {
    manual.result.textContent = measurement + " is missing for this field point.";
    return;
  }
  if (!Number.isFinite(recorded) || recorded < 0 || (recorded === 0 && manual.measurement.value !== "boc_offset")) {
    manual.result.textContent = "Enter a valid confirmed PDF measurement.";
    return;
  }
  const scale = comparisonUnits[selectedObservation.unit] / comparisonUnits[unit];
  if (!Number.isFinite(scale)) {
    manual.result.textContent = "Select a valid unit for both measurements.";
    return;
  }
  const converted = measured * scale;
  const difference = converted - recorded;
  manual.result.textContent = measurement + " | PDF " + quantity(recorded, unit) +
    " | Field " + quantity(converted, unit) + " | Field minus PDF " + quantity(difference, unit) +
    " (" + percentage(recorded ? 100 * difference / recorded : null) + ")";
});
