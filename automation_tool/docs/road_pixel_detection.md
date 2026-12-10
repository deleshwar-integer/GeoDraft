# Road-edge detection from aerial imagery

This guide traces the current GIS Workbench from the Stage 1 road layout to Stage 2 pixel evidence and the comparison DXF. The map and detector use separate inputs. Switching the map to Satellite changes the visual background. Stage 2 reads georeferenced raster windows and uses the saved road layout to decide where to look for edges.

## 1. Identify the workflow

| Entry point | Road geometry | Pixels used | Main result |
| --- | --- | --- | --- |
| Workbench **Run Stage 2** under **Refine road layout** | Saved plat-assisted BOC (back of curb) layout and the DA (design area) boundary | Authorized local GeoTIFF from the imagery catalog or USDA NAIP windows from USGS National Map | Paired BOC evidence, validated local BOC proposals and a separate comparison DXF when corrections qualify |
| Road-edge review backend or `python -m engine.road_detail.stage_two` | Saved modeled left and right road-edge layers | Authorized uploaded GeoTIFF or USDA NAIP from Microsoft Planetary Computer | Pavement-edge candidates, QC and a comparison map for manual review |
| Workbench map controls | Existing drawing and DA overlays | Optional Google Satellite tiles, configured satellite tiles, or a georeferenced display overlay on the saved preview. The separate plat result view can also show Esri World Imagery. | Visual inspection and layer comparison |

The Workbench button calls `POST /api/runs/<run-id>/stage-2-comparison`. The separate road-edge review uses `/api/runs/<run-id>/stage-2` or the `detail` alias. Their thresholds and artifacts are different. Both detectors obtain image data directly from the georeferenced raster sources listed above, independently of the selected display basemap. [Workbench button](../web/stage-comparison.js) ? [Server dispatch](../server.py) ? [Map rendering](../engine/visualization/preview.py) ? [Plat result map](../web/index.html)

## 2. Follow the Workbench pixel pipeline

```mermaid
flowchart TD
    A["Stage 1 saved DA, BOC and road axes"] --> C["Select road windows in the engineering CRS"]
    B["Authorized GeoTIFF or USGS NAIP"] --> D["Read source pixels, mask, CRS and affine"]
    C --> D
    D --> E["Sample road-aligned strips"]
    E --> F["Find edge candidates on both sides"]
    F --> G["Track left and right pairs (exact width or bounded mismatch)"]
    G --> H["Fit and validate a fixed-width BOC correction"]
    H --> I["Recheck eligible curb returns and build comparison DXF"]
    H --> J["Keep the original where evidence is insufficient"]
```

### Step 1. Build and save the Stage 1 reference

The DA boundary limits the drafting area. OSM or Overture supplies mapped road geometry. For a plat-assisted run, GPKG field measurements and their road or station associations supply the inputs for modeled BOC and ROW widths. Stage 1 saves the projected engineering CRS, road axes, modeled BOC edges and existing curb-return arcs. The Workbench enables this Stage 2 path for an original saved draft with BOC linework. Survey-controlled BOC is excluded from automatic strip proposals. [Source selection](../main.py) ? [Plat layer construction](../engine/plat/run.py) ? [Window planning](../engine/imagery_reference/strips.py)

### Step 2. Choose processing imagery for each window

The Workbench loads any configured `GIS_ORTHOPHOTO_CATALOG` entries and adds USGS National Map / USDA NAIP as a source candidate. A local entry must provide an 8-bit RGB georeferenced GeoTIFF, a valid CRS and affine transform, and explicit acquisition, processing and derivative-geometry rights. Visualization permission separately controls whether the Workbench may show imagery previews. Optional independent control points can reject a misregistered raster.

The stack ranks sources by near-complete bounding-box coverage, pixel spacing, known registration or positional accuracy, capture date and remaining coverage. It ranks again for each window and can try another source if a read fails. The top-level `image_source` describes the initial selection. **Use `source_windows[]` to see what actually supplied the pixels.**

For NAIP, the USGS ImageServer identifies available captures and selects the most recent eligible one by year and acquisition date. The code requires a catalogued source at **0.65 m/pixel or finer** for that download. It locks the selected capture and requests a TIFF aligned to the catalog spacing in the engineering CRS, then checks the returned grid, CRS and shape. The road-strip reader has a separate **0.70 m/pixel** maximum on the raster it reads. These limits describe accepted ground sampling distance. [Source ranking and permissions](../engine/imagery_reference/raster.py) ? [NAIP capture and grid validation](../engine/curve_refinement/automatic_imagery.py) ? [Catalog configuration](imagery_reference.md#source-catalog)

### Step 3. Convert road stations into pixel coordinates

The planner divides each eligible axis into sections of about 90 m or less, with up to 8 m of extra context on each side of a section boundary. Along the road it builds stations, tangents and perpendicular normals. The expected left and right BOC offsets come from intersections with the saved BOC lines. The code skips stations near road ends, nearby roads or unsuitable turns, and stations whose expected BOC falls outside the DA.

The strip uses columns for **distance along the road** and rows for **signed distance across the road**. Right is negative and left is positive relative to the saved axis direction. At each station and offset:

1. Compute the ground point as `road center + signed offset ? road normal`.
2. Transform the point from the engineering CRS to the raster CRS.
3. Apply the inverse raster affine and subtract 0.5 from column and row to address zero-based pixel centers.
4. Sample RGB by bilinear interpolation and the valid-pixel mask by nearest neighbor.

The strip is therefore a sampled view of the source raster, with spacing based on the source GSD and a 0.05 m lower bound on the sampling step. In the native experiment, the original crop is also retained in memory so the second localization pass can work in native pixel coordinates. Conversion back to ground coordinates adds 0.5 before applying the affine. [Strip sampling](../engine/imagery_reference/strips.py) ? [Native pixel mapping](../engine/imagery_reference/native.py)

### Step 4. Find plausible boundaries on both sides

**Approach 1**, the default, processes each strip with OpenCV. It converts RGB to grayscale and LAB, applies local histogram equalization (CLAHE) and Gaussian smoothing, and computes Scharr gradients, Canny edges and local texture. It erodes the valid mask so edge scoring rejects samples too close to NoData.

At each eligible station, the detector searches up to **?3.5 m around each expected BOC side**. It scores transitions that are oriented across the road, show LAB contrast between the inner and outer sides, and have support along nearby stations. Up to six candidates are kept per side. A three-point interpolation can localize a peak between strip samples. Road paint, grass and shadow can all produce edges, so a strong individual peak is only a candidate. [Candidate scoring](../engine/imagery_reference/tracking.py)

### Step 5. Track a left/right pair along the road

At each station, the tracker pairs candidate left and right edges. Their order must be correct and their average shift must be within 3.5 m. The separation of the two edges is then compared with the recorded BOC width, which gives three outcomes:

| Outcome | Condition | Result |
| --- | --- | --- |
| Exact-width pair | The separation agrees with the recorded width within `max(0.24 m, 1.15 x GSD)`. | Evidence class `direct`. |
| Width-mismatch pair | The visible corridor differs from the recorded width by more than that tolerance, but by no more than the **allowed width mismatch**. | Kept, with a score that falls as the pair departs from the window's usual width gap (see the width prior below). Used as a balanced placement in Step 6. |
| Conflict | The visible corridor differs from the recorded width by more than the allowed mismatch. | No pair. The station is reported as `modeled_width_conflict`. |

The allowed width mismatch defaults to **2.0 m**. The Workbench field **Allowed width mismatch** and the `max_width_mismatch_m` request parameter accept 0 to 4 m, and 0 restores exact-width-only pairing. Real roads often differ from a recorded width by a metre or more, and refusing every such pair left most roads with no usable evidence. Values above 2 m are experimental.

Before pairs are finalized, the tracker estimates a **width prior** for the window: the visible-minus-recorded gap that most stations share, accepted only when it is a clear mode away from zero. Each pair is then scored by how far it departs from that gap. A shadow edge or a parked vehicle that happens to form an exact-width pair therefore cannot outrank the real, wider corridor seen at the neighboring stations. When no gap dominates, the recorded width is trusted and the prior is zero. A dynamic-programming pass links pairs across stations, penalizes abrupt lateral changes and permits a missing state where the evidence is weak.

For example, if the expected right and left offsets are -4.0 m and +4.0 m, and the image candidates are -3.7 m and +4.3 m, the observed separation is still 8.0 m and both sides indicate a +0.3 m lateral shift. The optimizer can use that shift only if neighboring stations and geometry checks support it.

If the candidates are -3.7 m and +5.3 m instead, the visible corridor is 9.0 m against the recorded 8.0 m, a +1.0 m width mismatch. The two edges indicate shifts of +0.3 m and +1.3 m, so the midpoint shift is +0.8 m. The BOC moves +0.8 m as a pair and keeps its recorded 8.0 m width, so each line lands 0.5 m inside the visible edge. The supplied width stays authoritative, and the placement is marked for engineer review. [Paired tracking and continuity](../engine/imagery_reference/tracking.py)

### Step 6. Turn evidence into a bounded correction

Evidence from overlapping windows is joined along the saved road part. A candidate interval requires at least **seven paired stations over six metres**. A gap of more than **2.5 m** without evidence ends a run of paired stations. Two runs are joined into one interval only when the gap is **12 m or shorter**, is not masked as junction or approach geometry, and the shifts on its two flanks (the median of the last and first five stations) agree within **0.6 m**. The CAD splice needs a corrected section to start and end on the original BOC, so cutting a consistent stretch into short pieces would cap the shift each piece can reach at about one taper length. Bridged gaps are listed as `inferred_gaps_m` on the proposal.

The optimizer fits a smooth shared lateral displacement with a robust loss, tapers the correction to zero at the ends and reconstructs left and right BOC using the saved width and offsets. The change between neighboring stations is limited by the rule that the shared profile validator applies, `min(0.25 m, 0.22 x station step)`, so a fit accepted here is not rejected later for a jump across a gap. It checks that proposal lines stay within the DA, remain simple and keep the two sides from crossing. The Workbench adds a residual gate of `max(0.18 m, 0.85 x GSD)` and requires width error of **1 mm or less**.

A balanced placement moves both BOC lines by the midpoint of the two visible edges, so the recorded width is preserved exactly and the 1 mm check still applies. A proposal whose median width gap is within the exact-width tolerance is `direct` and `supported`. A larger gap makes it `width_mismatch_balanced` and `review_required`. A span whose fitted shift stays within `max(0.15 m, 0.5 x GSD)` at the 90th percentile is already aligned. It is listed under `retained_aligned` and keeps its original line, so a few centimetres of noise are not reported as a change.

Eligible sections are rebuilt in a separate draft using the existing Stage 1 engineering CRS and CAD workflow. Stage 2 adjusts affected BOC geometry and BOC dimensions. ROW, EOC and the original field observations stay in the base workflow. Unsupported intervals retain their original geometry. The 1 mm setting is a geometric check on preservation of the modeled width. Image positioning accuracy requires independent control points. [Local displacement fit](../engine/imagery_reference/optimizer.py) ? [Comparison gates](../engine/imagery_reference/automatic.py) ? [BOC rebuild](../engine/imagery_reference/rebuild.py)

### Step 7. Validate eligible curb returns and export the comparison

After a validated BOC rebuild, the automatic workflow checks existing curb-return arcs against their tangent approaches. The curve detector samples local orthophoto windows near the original arc, looks for a continuous boundary with directional gradients and Canny contours, then fits a bounded circular fillet to the supported points. Two usable tangent approaches, sufficient valid evidence, acceptable residual and geometry checks are required. Competing contours or poorly fitting arcs are flagged for review. If no fitted curve qualifies, the comparison can still contain validated straight BOC corrections.

**Show corrected layout** switches the drawing displayed over the current basemap. The original Stage 1 DXF remains available. A separate comparison DXF is written only when a correction reaches the comparison rebuild. [Junction eligibility](../engine/curve_refinement/geometry.py) ? [Curve detection](../engine/curve_refinement/imagery.py) ? [Constrained fit and checks](../engine/curve_refinement/service.py)

### Reading the Stage 2 map

**Show corrected layout** adds a **Stage 2 key** to the map.

| Map line | Meaning |
| --- | --- |
| Blue | Stage 1 BOC and curb returns that Stage 2 kept. This includes sections that were checked and found already aligned. |
| Thick green | A changed BOC section whose two curbs were seen at the supplied width (`direct`). |
| Thick amber | A changed BOC section placed by balance, because the visible road is wider or narrower than the supplied width (`width_mismatch_balanced`). Review it before use. |
| Grey dashed | The original Stage 1 position of a changed section, so the shift is visible against the new line. |

Unchanged blue is neither a failure nor a confirmation: it means no correction passed the checks. Compare the blue line with the grey dashed line to see how far each changed section moved. The report summary (`summary.notes`) states in plain language how many metres moved, how many used a balanced placement, how many were already aligned, and the most common reasons the rest stayed unproven.

### If Stage 2 shows no change

Open the detection report and read `diagnostics.da`, or `diagnostics.roads.<road>`, for station counts:

| Count | What it means | What to try |
| --- | --- | --- |
| `window_unavailable_windows` | The aerial imagery for a window could not be retrieved (for example the USGS ImageServer was slow or unreachable), so nothing was checked there. The status line and `summary.notes` say so. | Run Stage 2 again, or upload a permitted GeoTIFF. |
| `no_candidates_either_side`, `no_left_candidate`, `no_right_candidate` | No curb edge was found on one or both sides: tree cover, shadow, vehicles, or low contrast at the imagery resolution. | Use a finer or more recent source through the imagery catalog. |
| `modeled_width_conflict` | Edges were found, but the visible corridor differs from the supplied width by more than the allowed mismatch. | Check the supplied width in Stage 1. Raise **Allowed width mismatch** only if the road really differs, because values above 2 m are experimental. |
| `pair_not_selected_by_tracking`, `no_eligible_pair` | Edges exist but did not form a consistent pair along the road. | Inspect the window in the evidence layers for shadows, driveways and lane paint. |
| `outside_modeled_approach` | Junction or turn geometry, which the straight-BOC tracker deliberately skips. | Curb returns are handled by the separate curve check. |
| `paired` or `paired_width_mismatch`, but no correction | Evidence was found, but it was already aligned (see `retained_aligned`), formed an interval shorter than seven stations or six metres, or failed a residual, geometry or shared validation gate. | Read `automatic_validation` and each proposal's `median_residual_m`. |

`results[].diagnostics.alignment_check` gives the same judgement for each window: `retain_aligned`, `displacement_detected` or `insufficient_support`.

### Open decisions and known limits

- **The 2.0 m default allowed mismatch is an engineering decision.** The architecture note leaves the maximum open. It is a request parameter, so change it per run until the team confirms a value.
- **A balanced placement can land inside the visible edge.** When the supplied width is narrower than the visible corridor, both lines sit about half the gap inside the edges. That keeps the supplied width authoritative, and it is why these sections need review.
- **One-edge inference is not part of the main tracker.** Where only one curb is visible, the main tracker makes no correction. The native review-trial path (Approach 2) can propose a one-edge placement for engineer approval.
- **Curb returns are not changed by this logic.** Curve refinement uses its own evidence and gates.
- **Short blocks between junctions cannot realize a full shift,** because each section must taper back to the original BOC at both ends.
- **There is no survey ground truth.** Agreement with visible edges, edge response and an earlier method are self-consistency checks. Positional accuracy needs independent control points.

## 3. What the native subpixel experiment changes

Approach 2 still starts with the same candidate extraction on the strip. Before pairing, it maps each plausible candidate and its normal back into the native crop, refines its position, and sends only accepted refinements into the existing checks. A rejected refinement can therefore leave a gap. The same native localizer can refine eligible curve observations. This Workbench option currently uses classical methods. The model contract exists in the code, while the report identifies the experimental path as the classical fallback. The separate SAM 2 review below is a different entry point. [Native candidate refinement](../engine/imagery_reference/subpixel.py) ? [Experiment wiring](../engine/imagery_reference/automatic.py)

| Setting | What the code does |
| --- | --- |
| None | Uses the existing Approach 1 pipeline. |
| Quadratic | Samples parallel profiles around the candidate and interpolates a stable native LAB contrast peak using three nearby samples. Rejects ambiguous peaks and inconsistent neighboring profiles. |
| Ramp-based Zernike | Uses moments from a 5 ? 5 native neighborhood to estimate edge orientation and location under a ramp model. |
| Partial-area effect (PAE) | Fits the fraction of each native pixel on either side of an edge. The curve path can try a local curved fit when it improves the model. |
| Hybrid Zernike + PAE | Requires both estimates to pass and agree on position and orientation, then uses the Zernike result. |
| Adaptive | Uses the same agreement gate and can select PAE when it models a curve or has a materially lower normalized residual. |

The UI defaults to quadratic when the experiment is selected, with **0.65 px** maximum estimator disagreement, **10** minimum LAB contrast and **2 px** maximum refinement displacement. Subpixel localization estimates a fraction of a source pixel. Its reliability is limited by image resolution, blur, occlusion and registration. [Mode implementation](../engine/imagery_reference/adaptive.py) ? [Controls](../web/index.html)

## 4. How the separate road-edge review works

This backend path reads `road_left_edges.geojson` and `road_right_edges.geojson` from Stage 1. It discovers NAIP through Microsoft Planetary Computer and may also load an uploaded orthophoto. The upload is considered for detection only when analysis is authorized. Current selection requires **at least 80% valid DA coverage** and **0.35 m/pixel or finer** delivered spacing. NAIP additionally has to meet the catalogued native GSD limit; that is a different gate from Section 2.

- **OpenCV path.** Samples LAB/Sobel gradients around each modeled road edge with a **?2 m** search in the Stage 2 wrapper, follows a continuous lateral ridge and interpolates its peak. Valid continuous fragments become candidate pavement-edge lines.
- **Optional SAM 2 path.** With a local checkpoint, the wrapper can segment road-surface masks using the modeled road geometry to guide prompts. It traces supported exteriors and checks junction connectivity. Those outlines remain pavement-edge candidates for review.
- **Output.** `stage2_report.json` records the selected raster under `road_review.source_file`. Match that filename to `datasets[]` for provider, date and spacing. The `roads/road_refinement_report.json` records the detector method when published. The candidate outputs require review before use as replacement geometry. [Separate Stage 2 runner](../road_detail/stage_two.py) ? [OpenCV profiles](../road_detail/detect.py) ? [SAM 2 prompts](../road_detail/sam_segment.py) ? [Review artifacts](../road_detail/README.md#phase-2-artifacts-and-engineering-handoff)

## 5. Reproduce the check on any saved DA

1. Open the original Stage 1 draft with saved BOC. Note the road source and the engineering CRS.
2. Select **Run Stage 2**. The server selects the analytical raster independently of the displayed basemap.
3. Open **Stage 2 detection report** and download the JSON. The Workbench comparison reports are under `output/imagery_reference_runs/<stage1-run-id>/automatic/<job-id>/report.json`.
4. Inspect `approach`, `refinement` and `source_windows[]`. For each window, check provider, capture date, pixel spacing, affine, valid-pixel fraction and permissions. Inspect `results[]` for gaps and rejection reasons. In the native experiment, `stations.json` and `reference.geojson` show selected candidates and station diagnostics. The visualization-authorized native crop and gradient preview can expire.
5. Compare the base and corrected layouts, looking closely at shadows, intersections, driveways, lane paint and vegetation. Use independently surveyed or reviewed curb points for positional error. Evidence coverage shows where the detector found apparent boundaries. Survey accuracy requires an independent ground reference.

### What the latest saved Workbench comparison used

The most recent saved **automatic comparison report inspected in this workspace** ran Approach 2 with **Adaptive**. It records **73 source windows**, all from **USGS National Map / USDA NAIP**, at approximately **0.60 m/pixel**. The captures were **9 August 2019** (69 windows) and **14 September 2019** (4 windows).

| Metric in that report | Result |
| --- | --- |
| Eligible modeled corridor | 6,428.21 m |
| Observed paired evidence | 1,314.72 m (20.45% of eligible length) |
| Sections included in the corrected layout | 21 sections, 467.94 m (7.28%) |
| Refined curb returns | 0 |
| Ground positional accuracy | Unverified |

[Saved automatic comparison report](../output/imagery_reference_runs/78a780bc6fbd4271a763a67249775a00/automatic/482fd184a80a43d38ed1b8f858e24f47/report.json)

The earlier **7 November 2018, 0.60 m/pixel** result came from the separate road-edge review folder. That archived run reports a completed review at spacing coarser than the current 0.35 m/pixel review gate. The historical settings used to produce that saved artifact are unverified. [Separate saved review](../output/stage2_runs/f7d465e429b8413a94c8508e01003876/07b4b730a58245b09310931b93400901/result/stage2_report.json)

## 6. Where Esri or a new source would fit

For a cleaner **visual** comparison, a licensed satellite basemap can sit under the DA and linework. To use different **processing** imagery, register an authorized local GeoTIFF for the Workbench comparison or use the permitted GeoTIFF import in the separate road-edge review. Verify the actual per-window source in the resulting report. The Workbench still includes NAIP as a fallback candidate. The separate review still discovers NAIP even when a GeoTIFF is uploaded. A strict local-only run would require an explicit change to source selection.

Image pixel spacing and georeferencing affect what the detector can see and where it places an edge. Compare sources over the same DA and saved road geometry, check registration against independent controls, and inspect both visible and obscured curb stretches before interpreting any change in coverage or fit as an accuracy improvement.
