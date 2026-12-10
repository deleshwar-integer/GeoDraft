# Intelligent Road Refinement implementation report

This report covers the full C01?C54 registry in the supplied architecture. Existing means the current Stage 2 code provides relevant behavior. Partial means it covers part of the requirement. Experimental means the case has a POC implementation available through the Native Subpixel review path or an offline benchmark. Field qualification remains separate. Open means the scenario still needs implementation or independent evidence.

## Changes in this work

- Per-window station diagnostics distinguish selected pairs, modeled-width conflicts, unavailable windows, missing candidates by side, and pairs dropped by continuity tracking.
- The Stage 2 download includes road and DA totals. Per-window imagery measurements include provenance, bounds, GSD, valid coverage, luminance contrast and clipping, dark and green-excess fractions, Laplacian variance, and median-filter residual. These measurements describe image content. They do not establish material, physical obstruction, or geographic accuracy.
- The refinement benchmark offers an opt-in bilateral filter on candidate imagery. Quadratic localization still uses the original raster. The benchmark separates visible pair coverage, observed error, and detections at occluded stations.

- The native experiment evaluates balanced width mismatch, one-edge placement, and short gaps bracketed by direct observations. It fits fixed-width geometry, checks improvement against image-supported placement, and publishes a separate **Trial BOC proposals** map layer and per-station evidence labels. This layer requires review. The automatic comparison DXF path uses its existing paired proposals.
- Trial limits are 1.25 m of observed width mismatch, 1.0 m of lateral shift, and 8.0 m between gap anchors. They are conservative POC parameters pending independent field evaluation.

Implementation locations are `engine/imagery_reference/review_trials.py`, `engine/imagery_reference/automatic.py`, and `engine/imagery_reference/refinement_benchmark.py`.

The condition-driven POC adds an original-native retry router, local surface and boundary maps, across-window gap analysis, and review-only network diagnostics. The map includes a **Trial junction connections** layer. The report includes parameters, attempts, stop reasons, recipe reuse, and the station and offset axes of the reduced likelihood maps. Native Subpixel mode runs the new path. Automatic comparison DXF proposals still come from the original paired tracker.

The implementation links are [feature analysis](../engine/imagery_reference/feature_analysis.py), [trial geometry](../engine/imagery_reference/review_trials.py), [network analysis](../engine/imagery_reference/network_analysis.py), and [Stage 2 orchestration](../engine/imagery_reference/automatic.py). The POC closes the 14 formerly Open rows at the Experimental level. Registry totals are 7 Existing and 47 Experimental. Every row has a code path at the POC level. Experimental reflects the field-qualification status, including requirements that depend on ground control or site-specific review.

The workbench can save BOC trial decisions and rebuild a separate approved DXF from the selected sections. The comparison drawing remains a visual reference. The approval route checks the saved Stage 1 fingerprint, submitted trial IDs, width, overlapping intervals and adjacent-road conflicts. Source files are [trial approval](../engine/imagery_reference/trial_approval.py), [context checks](../engine/imagery_reference/boundary_context.py), and [network validation](../engine/imagery_reference/network_analysis.py).

## Workbench and field validation

- Select a road section to inspect original and enhanced candidate previews, feature layers, strategy attempts, measured imagery coverage, proposal width and QC state. Previews are temporary and follow imagery permissions.
- Both comparison and QC-approved DXF profiles use the same width, movement, correction-jump and network checks. The default review gap is 60 m. An explicit cap up to 800 m enables review-only inference with at least 12 consistent direct observations on each flank and compatible seams. Unbracketed gaps retain Stage 1. Junction proposals show mapped grade conflicts and flag unknown grade for review.
- In **Field validation**, upload independent surveyed or engineer-reviewed reference JSON. Use `kind` (either `surveyed` or `engineer_reviewed`), a source description, and a `stations` array. Each station has `road`, zero-based `axis_part`, `station_m`, `right_shift_m` and `left_shift_m`. Both shifts are signed along the original cross-section normal, positive to the left of increasing chainage. Use independent measurements referenced to the saved Stage 1 geometry.
- Stage 1, the comparison and a completed QC-approved layout are measured at identical reference stations. The editable starting thresholds are 0.25 m median and 0.50 m P95, with at least 20 stations on two roads. These are evaluation criteria. Independent field qualification and grade-verified junction reconstruction still require project evidence.

## Case coverage

| ID | Status | Current behavior or remaining scope |
|---|---|---|
| C01 | Experimental | Retain-aligned status requires at least seven paired stations, sufficient coverage and a low P90 offset. Weak evidence is reported separately. |
| C02 | Existing | Paired tracking and fixed-width shift. |
| C03 | Experimental | Bounded midpoint proposal from two credible edges. Review required. |
| C04 | Experimental | A credible right edge can support a review-only fixed-width proposal. |
| C05 | Experimental | A credible left edge can support a review-only fixed-width proposal. |
| C06 | Experimental | Road-level inference uses confirmed anchors and compatible raster seams. Unsupported or conflicting stretches retain baseline geometry. |
| C07 | Experimental | Original-image vegetation, luminance, chroma and surface-context disagreement can veto supplemental proposals. |
| C08 | Experimental | Local corridor widening bracketed by narrower supported sections is flagged as a possible opening and blocks supplemental proposals. |
| C09 | Experimental | Local LAB profiles adapt along the road using the interiors of original-native confirmed curb pairs. |
| C10 | Existing | Robust variable lateral shift fit with anchored ends. |
| C11 | Experimental | A bounded curved-approach retry regenerates fixed-width offsets and checks curvature against available lateral reach. |
| C12 | Existing | Local curb-return treatment with tangency and obstacle checks. Wider network review is tracked in C20. |
| C13 | Experimental | Window coverage and image quality route diagnostics, tuning, restoration or raw retention. Low valid coverage skips retries. |
| C14 | Experimental | Original-image inner/outer flank measurements, directional evidence and narrow bright-transition cues screen candidate geometry. |
| C15 | Existing | Unsupported sections retain the baseline and report uncertainty. |
| C16 | Experimental | Configured independent ground controls report signed XY residuals and source checks. DA offset hypotheses remain advisory. |
| C17 | Experimental | New intersections with independently modeled road axes or edges flag a network conflict and block approval. |
| C18 | Experimental | A bounded junction check proposes local connector geometry for isolated approach ends. Topology and grade require QC. |
| C19 | Experimental | Common-XY offset diagnostic cross-validates against held-out roads and reports available independent control RMSE separately. |
| C20 | Experimental | Adjacent-road and cross-trial topology checks run on review geometry. Existing contacts are compared with proposed contacts. |
| C21 | Experimental | Offline bilateral filter with a matched original-native baseline. |
| C22 | Experimental | Local contrast and darkness route CLAHE variants. Original-native support gates method selection. |
| C23 | Experimental | Metadata-identified or explicitly declared NIR generates NDVI with separate validity. Unknown fourth bands retain RGB processing. |
| C24 | Experimental | Low Laplacian variance can route bounded mild sharpening. Final positional evidence comes from original native pixels. |
| C25 | Experimental | Enhanced candidates must survive original-native localization. Production routing remains open. |
| C26 | Experimental | Surface similarity, directional structure, vegetation and native estimator evidence are used for consistency checks on supplemental candidates. |
| C27 | Experimental | Unsupported evidence is surfaced in the report. Conservative one-edge and bracketed inference remain separate review proposals. |
| C28 | Existing | Road-aligned strips with side search bands and overlap. |
| C29 | Experimental | One optional reread expands the curb search from 3.5 m to 4.5 m. Changed image sources, dates or station grids are rejected. |
| C30 | Experimental | The structural boundary layer scores transverse versus longitudinal gradient orientation at local road stations. |
| C31 | Existing | Tangents and normals vary along the saved axis. |
| C32 | Experimental | Adjacent seams check capture/source identity, CRS, affine scale and native pixel origin. Incompatible seams block gap inference. |
| C33 | Experimental | Quality measurements route bounded enhancement attempts, with reduced-strength shadow CLAHE available as a subsequent attempt. |
| C34 | Experimental | A candidate stream that loses too much original-native support or moves shared pairs inconsistently is rejected. Gentler CLAHE can then be tested. |
| C35 | Experimental | Runtime and offline comparisons cover multiple enhancement recipes with original-native confirmation. |
| C36 | Experimental | An accepted recipe can seed a similar window on the same road and acquisition. Its native gain must be checked again. |
| C37 | Experimental | The router stops at sufficient native gain, exhausted alternatives, or the three-attempt budget. It records the stop reason. |
| C38 | Experimental | Runtime routing keeps original-native raw evidence when tentative configurations fail to improve it. |
| C39 | Experimental | A half-resolution candidate image suppresses small-scale clutter. Candidate locations are rechecked against original native pixels. |
| C40 | Experimental | Fine and coarse cross-road gradients produce a structural boundary layer. Coarse candidate processing can run as a targeted retry. |
| C41 | Experimental | Cross-scale retries reject disagreement in both pair shift and the individual original-native edges. |
| C42 | Existing | Quadratic, Zernike, PAE, hybrid, and adaptive modes are available. |
| C43 | Experimental | The router keeps raw evidence when coarse analysis yields insufficient native-confirmed gain or regresses against raw. |
| C44 | Experimental | A bounded luminance adjustment targets dark pixels and is evaluated against native-supported raw pairs. |
| C45 | Experimental | Large luminance-only flank changes with low chroma difference flag possible shadows and hold supplemental geometry. |
| C46 | Experimental | Two controlled shadow CLAHE strengths are available in native routing and the matched offline enhancement benchmark. |
| C47 | Experimental | One credible edge can support a bounded review trial. Candidate loss alone does not identify physical obstruction. |
| C48 | Experimental | Road-level analysis stitches adjacent windows. The default review cap is 60 m. An explicit cap up to 800 m enables trials with longer, tighter brackets. Unbracketed or conflicted spans retain the baseline. |
| C49 | Experimental | Restored imagery proposes seeds. Original-native edge refinement and raw-pair regression checks gate review geometry. |
| C50 | Experimental | The report exposes separate structure, surface, texture, directional coherence and vegetation-cue layers. |
| C51 | Experimental | Conflicting contextual evidence blocks supplemental proposals. Cross-method localization disagreement falls back to raw evidence. |
| C52 | Experimental | Separate road-surface similarity and structural boundary likelihood maps are available in the JSON report when imagery visualization is authorized. Unobserved map cells are null. |
| C53 | Experimental | A compatible expanded ROI rechecks competing curb pairs with contextual and fixed-width validation. |
| C54 | Experimental | The workbench saves explicit trial accept/reject decisions, disallows overlapping or conflicting BOC trials, and exposes a separate QC-approved DXF after rebuilding. |

## Verification and remaining decisions

- 50 targeted Stage 2, BOC, curb-return, approval, spectral and imagery regression tests passed.
- On synthetic scenes, the bilateral experiment found 31/37 versus 30/37 visible pairs in the standard fixture and 30/37 versus 28/37 with added shadow and noise. Neither pipeline selected a pair at the three occluded reference stations.
- In the standard synthetic fixture, the extended benchmark found 30/37 visible pairs for raw and both shadow CLAHE strengths, and 31/37 for bilateral and coarse structure. All tested variants produced zero pairs at the three occluded reference stations.
- Independent NAIP field accuracy, NIR availability, and thresholds for production promotion remain unverified.
- Final production qualification requires independently reviewed or surveyed road references and agreed operating limits.
- The workbench has a dedicated approved export for BOC trials. Junction connectors remain diagnostic proposals until topology and grade are verified. The API regression verifies approval and download wiring using a stand-in for the CAD builder.
