# Stage 2 imagery and road-edge review

Phase 2 reads the finished Phase 1 DA boundary and modeled left and right edge layers. It writes a separate review folder with a georeferenced orthophoto, candidate lines, QC hints and a map. Recommendations stay pending for manual review. This pilot never replaces edges or exports a corrected DXF on its own.

Install the optional dependency after the normal requirements.

    python -m pip install -r requirements-vision.txt

Select **Satellite** from the results map?s **Basemap** control to inspect the exported road and building geometry over the selected DA's native-resolution orthophoto before downloading the CAD package. Imagery review runs without segmentation. The map reports the source pixel size and keeps the street map available. Source candidates are checked for valid natural-color pixels before display. Above the source resolution, zoom displays the existing pixels at a larger scale. Coverage depends on the imagery services available for the DA.

The imagery workflow starts from a completed extraction. It can search the NAIP catalog and acquire up to two public captures. The comparison map uses a reprojected preview with an opacity slider. The downloaded GeoTIFFs preserve the source grid, and the report records native GSD, delivered pixel spacing, valid DA coverage, and comparison metrics.

For areas outside NAIP coverage, upload an 8-bit georeferenced TIFF that you may store and compare. Explicit approval for automated road-edge analysis also lets Stage 2 use that raster for candidate extraction when its pixel spacing and coverage qualify. Nearmap and EagleView can be evaluated through licensed imports while direct API entitlements are pending.

Stage 1 run files are under output/web_runs. Each Stage 2 attempt writes to output/stage2_runs/<stage1-run-id>/<attempt-id>/ with a progress.log and a result folder. The result includes comparison imagery and metadata. The roads folder is published after successful candidate review. For direct CLI use, create a new output parent and run:

    python -m engine.road_detail.stage_two --run PATH_TO_STAGE1_RUN --out PATH_TO_NEW_RESULT

Pass --imported PATH_TO_GEOTIFF to compare a licensed local orthophoto. Include --allow-import-analysis only if its license allows automated analysis.

The local server supports POST /api/runs/<stage1-run-id>/stage-2 to start a job and GET on the same path to poll it. For optional imports the POST body is the TIFF with Content-Type image/tiff and X-Imagery-Permission set to compare or analyze. Fetch an artifact via GET on the same endpoint with its filename appended.

From the CLI, substitute the directory from the actual user run and a new output directory.

    python -m engine.road_detail --run PATH_TO_COMPLETED_RUN --out PATH_TO_NEW_REVIEW --auto-imagery

The CLI also accepts a local 8-bit georeferenced GeoTIFF with --imagery-file or an authorized ArcGIS ImageServer with --image-service. Check the imagery's capture date, coverage and permitted use. Supply a verified date with --imagery-date. For larger DAs, use the optional --extent to select a smaller user-supplied review area. Automatic discovery is limited to compatible public services in the ArcGIS catalog.

Open review.html to inspect thin blue pavement-edge candidates. Turn on Phase 1 modeled edges for comparison. The QC layer marks a baseline section when some or all of its samples lacked support. It can be toggled in the map. Road ID, side and apparent shift are available on candidate hover. The image is reprojected for display. Edge detection uses the source grid, valid pixels and its original affine transform. The default candidate filter is a project setting of 0.35 m/pixel, an image sampling limit. It does not represent a ground tolerance.

The detector follows color and intensity changes within a configurable search radius of each modeled edge. It samples lateral profiles at about one native pixel apart, uses continuity to favor connected features, and estimates the gradient peak between pixels. A strong ridge can still be a lane marking, vegetation boundary, shadow or driveway. Occluded, low-contrast and out-of-coverage sections may have no useful candidate. The reported shift measures change from the modeled line. It does not measure accuracy against the actual curb. Image capture date is recorded only when verified and supplied.

For a correction, verify the line against the visible pavement edge or independent survey. Correct gaps or joins as needed. Prepare only the approved lines and a coverage polygon for which they represent the full replacement geometry. Upload those using the existing Phase 1 reviewed-edge import. Raw candidate output deliberately has no coverage polygons and cannot be applied as a finished correction.

## Optional SAM 2 dependencies

Phase 1 only needs the existing requirements.txt. The OpenCV Phase 2 path reuses its OpenCV and NumPy versions and adds Rasterio from requirements-vision.txt. The SAM 2 path additionally requires Git, matching PyTorch and TorchVision wheels, and the pinned Meta SAM 2 package in requirements-sam2.txt.

Install the project requirements first, then install a matched PyTorch and TorchVision pair for your system from https://pytorch.org/get-started/locally/. For CPU execution you can use:

    python -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu

Set SAM2_BUILD_CUDA=0 to skip the optional extension (PowerShell: $env:SAM2_BUILD_CUDA="0"; Bash: export SAM2_BUILD_CUDA=0), then install:

    python -m pip install --no-build-isolation -r requirements-sam2.txt

Meta recommends WSL with Ubuntu for Windows installations. For optional GPU acceleration, install the matched CUDA-enabled PyTorch and TorchVision pair before the same SAM 2 install step, then select the cuda device. CPU is the default.

Download the SAM 2.1 Hiera Tiny checkpoint from Meta's https://github.com/facebookresearch/sam2#download-checkpoints section and store it outside the repository. The package and official checkpoints are Apache 2.0 licensed. Use a trusted checkpoint with its matching model config. For Tiny the default is configs/sam2.1/sam2.1_hiera_t.yaml.

Run the standalone segmentation stage on a completed user DA and its georeferenced GeoTIFF:

    python -m engine.road_detail.sam_poc --run PATH_TO_COMPLETED_RUN --imagery-file PATH_TO_GEOTIFF --checkpoint PATH_TO_CHECKPOINT --out-mask PATH_TO_NEW_MASK

The mask uses 0 for unclassified/background pixels, 1 for candidate road, and 255 for source NoData. It preserves the source CRS and affine transform. A predicted region needs review before applying any correction.

## Phase 2 artifacts and engineering handoff

Run the complete review with SAM 2 by adding --sam2-checkpoint PATH_TO_CHECKPOINT to the normal engine.road_detail command. For a workbench process, set ROAD_DETAIL_SAM2_CHECKPOINT before starting the server. ROAD_DETAIL_SAM2_DEVICE and ROAD_DETAIL_SAM2_CONFIG are optional. The workbench also detects the official Tiny checkpoint named sam2.1_hiera_tiny.pt in its Python environment. Set ROAD_DETAIL_METHOD=opencv to explicitly use the OpenCV baseline.

- imagery_metadata.json records source, acquisition date if supplied, CRS, affine and pixel size.
- road_surface_mask.tif contains the candidate SAM 2 mask on the source grid. It is available when compatible imagery has been segmented by SAM 2.
- modeled_road_edges.geojson, imagery_road_edge_candidates.geojson and qc_required.geojson support visual comparison and review.
- refined_road_edges.geojson and refinement_coverage.geojson are empty until a reviewer supplies linework and a replacement polygon with --approved-evidence. The command validates them with the existing reviewed-evidence code. They contain the reviewed replacement sections, which can be supplied to the current Phase 1 import.
- road_refinement_report.json describes the method, imagery, QC and approved sections. road_detail_report.json is retained as a compatibility alias.

At shared junctions, a second SAM 2 pass prompts all road approaches together and uses off-road exclusion points. Curves are fitted only when they retain their endpoints and stay within a source pixel of the extracted boundary. Unconnected junction predictions leave a gap in the proposed lines near the center and are flagged in the QC layer.

The SAM 2 extractor traces connected pavement exteriors, removes interior holes from the curb candidates, and simplifies pixel stair-steps within the imagery resolution. It suppresses cuts at the DA and guide limits. The mask and candidate geometry are proposals. The workbench continues to use the existing reviewed-edge import to regenerate the DXF and georeference package.

## Next evaluation

Compare the baseline and reviewed candidates with independently measured curb data before defining an engineering acceptance tolerance. Use the same reference on both, report median and 95th-percentile perpendicular error in metres, record unsupported stretches, and inspect junction returns separately. Note image date, pixel size, registration and any datum operation uncertainty. A subpixel estimate only locates a feature within the raster grid and inherits the source image's position error.

Compare SAM 2 against the OpenCV baseline on the same visible and occluded stretches. The pilot processes overlapping model crops within one georeferenced raster. Multi-raster stitching and automatic junction replacement remain outside the current implementation.
