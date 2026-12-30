# GeoDraft-Engine

This Python CLI extracts mapped roads and buildings for a project boundary from OpenStreetMap. The sample rectangle covers part of Connaught Place around the southwest side of Rajiv Chowk and Palika Bazaar in New Delhi, India. Its coordinates are 77.215–77.219° E and 28.630–28.633° N. [View the sample area on OpenStreetMap](https://www.openstreetmap.org/#map=17/28.6315/77.2170)

## Run on Windows PowerShell

```powershell
Set-Location C:\POC_Projects\automation_tool
uv sync
.\.venv\Scripts\Activate.ps1
python main.py --boundary data/sample_boundary.geojson --target-crs EPSG:32643 --drawing-unit metre
python -m pytest
Start-Process .\output\preview.html
```

The first command selects the project. `uv sync` creates the .venv folder and installs the exact versions in uv.lock, including the vision and curve-refinement extras (add `--group sam2` for SAM 2). Activation normally prefixes your prompt with (.venv). To add or upgrade a package, use `uv add` or `uv lock --upgrade-package` and commit pyproject.toml with uv.lock. The CLI prints five stages and a summary with counts and road length. Pytest prints an offline test summary. Start-Process opens the interactive map in your default browser. Toggle layers using the control at the top right.

For a client boundary, replace the sample CRS and drawing unit below with the settings from your AutoCAD drawing. The integration script uses the sample boundary.

```powershell
python main.py --boundary 'C:\path\to\client_boundary.geojson' --target-crs EPSG:32643 --drawing-unit metre --output output/client_test
python -m tests.manual_osm
Start-Process .\output\integration\preview.html
```

The integration script runs the live CLI and checks positive counts, valid clipped geometries and preview creation. Visually compare the overlays with the basemap in the browser.

## Test in the local browser UI

From PowerShell, use the existing virtual environment:

```powershell
Set-Location C:\POC_Projects\automation_tool
.\.venv\Scripts\python.exe server.py
```

Open `http://127.0.0.1:8000` in your browser. Draw or upload the project DA, select the matching projected CRS and drawing units, and click **Run OpenStreetMap** or **Run Overture**. The completed run contains the base map and CAD files. For a GeoJSON upload, select a file and optionally preview its zones before running. The page shows progress and the drafting map, with one download for the AutoCAD package.

For JPEG or PNG, select **Upload JPG or PNG with coordinates**, then choose the matching reference mode.

- **Four image corners** uses the actual corner locations of the displayed image. Enter longitude and latitude in top-left, top-right, bottom-right and bottom-left order. Confirm the match before previewing.
- **Matched reference points** uses at least four widely spaced pairs. Enter pixel X and Y from the oriented image and the corresponding longitude and latitude. You can focus a pixel field and click the image to populate the pixel pair. Additional well-distributed points help detect inconsistent matches.

Click **Preview boundary** and inspect the outline and alignment on the map. Review the warnings and explicitly approve the result before running extraction. Edits to the upload or references reset approval. Preview conversion runs locally and the map loads browser assets and basemap tiles from the internet.

The server listens on this computer only and runs one extraction at a time. The engine needs internet access to retrieve OpenStreetMap data. Run files remain under `output/web_runs`. Press **Ctrl+C** in PowerShell to stop the server. If port 8000 is in use, run `server.py --port 8001` with the same Python executable and open the address it prints.

## Project structure

```text
main.py                 Command-line launcher for the extraction pipeline
server.py               Launcher for the local workbench
app/                    Local HTTP workbench
  config.py               Paths and limits shared by the routes
  server.py               Threaded server, run registry, job and plat-progress state
  handler.py              Response helpers and the ordered GET and POST route tables
  jobs.py                 Extraction job and its public report
  payload.py              JSON request parsing and the shared failure reply
  routes/                 One module per feature: runs, plats, boundary, crs, roads,
                          exports, satellite, stage_two, smart_drafting, features, static, json_api
engine/                 Domain library, one package per concern
  common/                 Project paths and the shared exporter
  boundary/               Project boundary (DA) ingestion and georeferencing
  sources/                OpenStreetMap, Overture and Google imagery acquisition
  roads/                  Road geometry, widths, junctions, measurements, street network
  engineering/            Engineering layers, fiber alignments, station redrafts
  cad/                    Coordinate systems, drafting, DXF and AutoCAD export, validation
  plat/                   Plat survey reading and drafting (prompts/ holds the reader prompts)
  boc/                    Back-of-curb alignment
  road_detail/            Stage 2 road-edge detection from aerial imagery
  visualization/          Folium review maps
  pipeline/               Acquisition, engineering export, saved-run review and the CLI
  curve_refinement/       Optional image-guided curb arc review
  imagery_reference/      Native imagery references and review-only BOC profiles
  smart_drafting/         Geometry checks and suggested corrections for the workbench's Drafting step
web/                    Workbench front end, served by app/routes/static.py
  index.html              Page markup
  css/workbench.css       Page styles
  js/                     workbench.js, plat-comparison.js, stage-comparison.js
tests/                  Pytest suite, one folder per engine package; tests that drive the
                        HTTP workbench sit with the feature they exercise
                        (cad_examples.py and manual_osm.py are manual scripts, not pytest tests)
docs/                   Feature notes
data/                   Sample boundary
output/                 Generated runs (not source)
```

Both launchers are thin wrappers, so `python main.py` and `python server.py` behave as before. Library modules run as `python -m`, for example `python -m engine.plat.draft`, `python -m engine.cad.validation`, `python -m engine.road_detail.stage_two` and `python -m engine.curve_refinement`. The page serves only `web/index.html` and the flat files under `web/css` and `web/js`.

## Input and outputs

RFC 7946 GeoJSON defaults to WGS84 longitude and latitude. The loader accepts Polygon and MultiPolygon geometries, Features, and polygon-only FeatureCollections. Conversion emits a canonical WGS84 FeatureCollection with a polygon and stable zone ID for each area, including interior rings. Explicit legacy CRS declarations must identify a known named CRS. The extraction CLI dissolves overlaps for queries and measurement and processes disconnected components independently.

OSMnx queries Overpass for highway lines and building footprints. If an Overpass query fails, the CLI downloads an official OSM map API bounding-box extract per affected area and loads both tagged layers through OSMnx. The report records the retrieval method and the original failure. The map API has bounding-box and node limits, so this fallback is intended for small sites. The engine retains OSM element IDs and available tags, deduplicates by element type and ID, and clips using GeoPandas and Shapely. Exported geometries use WGS84. Boundary and mapped road measurements use the WGS84 ellipsoid. Engineering uses a suitable metre-based projected CRS.

The CLI writes boundary.geojson, roads.geojson, buildings.geojson, preview.html and report.json. Empty layers produce valid empty FeatureCollections and warnings. A failed run returns exit code 1 and writes a failure report when the output directory is writable. Check report.json before using files left by any earlier run in the same directory.

## Street network

The CLI also builds a directed OSMnx MultiDiGraph. Use `--network-type drive`, `walk`, `bike`, `drive_service`, or `all_public` to change the default `all` preset. The default includes footpaths and other mapped ways that may be unsuitable for vehicles or construction. OSMnx caches Overpass responses.

- `road_network.graphml` preserves the original graph, including direction, connectivity and available OSM way attributes. Load it with `osmnx.io.load_graphml`.
- `road_edges.geojson` contains the clipped directed edges with their `u`, `v` and `key` identifiers. `roads.geojson` continues to contain the original clipped OSM highway features.
- `road_nodes.geojson` and `intersections.geojson` contain in-boundary points. Intersection candidates have at least three incident physical streets by the OSMnx street count. Complex junctions may contain several candidate nodes. Toggle the two point layers in the preview.
- Graph counts describe the GraphML, including any adjoining nodes outside the boundary. For disconnected boundaries, each component has its own graph and node IDs, with original OSM node IDs retained as node attributes. The physical road length uses the clipped edges after collapsing reciprocal edges in an undirected copy. The legacy road length still describes the highway feature layer.

The `all` preset can fall back to an OpenStreetMap bounding-box extract marked `incomplete` in the report. Ways near the boundary may be missing from that extract. If a graph cannot be obtained, the CLI still publishes the geographic layers and sets `network_status` to `unavailable`. Other presets require Overpass for graph acquisition.

## Automated DA engineering drawings

Run extraction with a georeferenced DA boundary. The road and building collector uses a 30 m evidence margin and clips the drawing layers to the DA. It automatically supplements OSM with Overture transportation. The official Overture client is installed by `uv sync`. Set `"overture_buildings": true` in the CLI engineering options JSON to supplement OSM footprints.

The resolver uses mapped widths and explicit engineering inputs. Missing widths stay unresolved by default. Set "planning_widths": true in the engineering options to enable the existing preliminary lane-count and road-class defaults. The map exposes separate corridor, junction, building, dimension and review layers. Dimension labels appear at zoom 17 or closer and use the selected AutoCAD drawing unit. Independent WGS84 GeoJSON files and `road_measurements.json` contain provenance, coverage and metric/imperial quantities. Building service candidates represent proximity to mapped roads.

For a correction, select a road under **Engineer review** after a completed run and enter a width such as `20 ft`. The new run reuses saved evidence and caches unchanged road edges and unpartitioned surfaces. It regenerates the drawing layers and junction partitions. From the CLI, use `--review-from` with a separate `--output` directory and `--engineering-options`. The API also accepts `review_run` and an `engineering` object with, for example, `{"roads":{"way/123":{"width":"20 ft"}}}`.

### Road edges from local data or imagery

Set "find_road_edge_sources" to true in the CLI engineering options JSON to look for pavement edges, planimetric data and orthophotography around the DA. The search sends the DA bounding box and lists overlapping catalog items. Esri World Imagery is listed as a reference where local sources are sparse. Review actual coverage, date and accuracy before using an item. A catalog match alone does not establish curb coverage.

Use surveyed or agency curb/edge-of-pavement linework when available. In QGIS, you can also trace visible pavement edges against a georeferenced orthophoto. Export RFC 7946 WGS84 GeoJSON. The web upload accepts the edge and coverage layers together or as separate files:

- LineString or MultiLineString features represent the road edges. Give each feature a `source` name and a `source_type` of `survey`, `agency` or `imagery`.
- Polygon or MultiPolygon features mark the areas where the supplied edges cover the roads. Include both sides and junction returns where applicable. The exporter removes modeled edges, junctions, and surfaces inside these polygons.

Upload the files with a new DA or choose **Apply road edge inputs to last run**. The same inputs are available through the CLI engineering options and the API `engineering` object as `road_edge_evidence` (one combined FeatureCollection) and `find_road_edge_sources` (boolean). The DXF writes `OBSERVED_ROAD_EDGES` and retains the traced curve as supplied vertices. Check where reviewed edges meet modeled edges at the coverage boundary. Imagery traces are preliminary and inherit source accuracy. Road-width and fiber calculations continue using the centerline model.

A DA-only run leaves the fiber layers empty. Optional selected corridor proposals use `"alignments":[{"road_id":"way/123","side":"right","setback_m":1}]` and trim mapped building overlaps. These are preliminary offsets, with field verification required. Surveyed edge delineation, varying-width reconstruction and feeder-to-demand routing remain future work.

Set `GIS_OVERPASS_URL`, `GIS_OVERPASS_TIMEOUT`, `GIS_OVERPASS_ATTEMPTS` or `GIS_OVERPASS_CACHE` to configure OSM acquisition. XML fallback, missing sources and partial retrieval remain visible in the report.

See [Image-guided curb arc refinement](docs/curve_refinement.md) for the optional plat-assisted BOC review, imagery requirements, CLI, and Illinois NAIP pilot.

See [High-resolution imagery reference](docs/imagery_reference.md) for native road strips, segment review, and fixed-width BOC proposals.

See [Road-edge detection from aerial imagery](docs/road_pixel_detection.md) for the full pixel pipeline, processing sources, and how to inspect a Stage 2 run.

## Boundary API

`POST /api/boundary/convert` accepts a JSON payload with `filename`, `mime`, `content_base64`, and an optional `reference` object. GeoJSON needs no reference object. For images, use one of these shapes.

- `{"mode":"image_corners","corners":{"top_left":[lon,lat],"top_right":[lon,lat],"bottom_right":[lon,lat],"bottom_left":[lon,lat]},"confirmed":true}`
- `{"mode":"control_points","points":[{"pixel":[x,y],"geographic":[lon,lat]}, ...]}`

Conversion returns `conversion_id`, canonical `geojson`, `zone_count`, `crs`, warnings and metadata. Image responses also include pixel polygon rings, oriented dimensions, and `status: "requires_review"`. Invalid uploads return a client error with `status: "failed"`, `code` and a readable `error`. Conversion does not call OpenStreetMap.

`POST /api/runs` accepts `network_type` and requires a user-provided boundary for new runs. Supply GeoJSON in `boundary` or use a `conversion_id`. For a new run, include the AutoCAD CRS and drawing unit in the `cad` object. To run a previewed result, send its `conversion_id` and network type. For image results, also send `approved: true` after review. The server keeps the 16 most recent conversions in memory. Preview again after a server restart or when a conversion expires.

## Stage A limits and Stage B

The web upload limit is 5 MiB per file and the image limit is 12 megapixels. Pillow decodes JPEG and PNG and applies EXIF orientation. Headless OpenCV uses a configurable HSV red mask, a small morphological close and contour hierarchy to detect enclosed areas and nested holes. Red map symbology can produce false positives. Filled-only masks and unclosed outlines are outside the detector's intended input.

The image fit uses one projective homography in a local WGS84 azimuthal equidistant CRS and exports EPSG:4326. Control-point fits are rejected when maximum residuals exceed 5 m or 5 pixels. Four-point fits cannot independently establish position accuracy, and the UI flags extrapolation outside the reference hull. Use local areas within a 100 km reference span and away from the antimeridian. Paper deformation, terrain distortion and inaccurate references require manual correction or a different model.

For Stage B, evaluate assisted segmentation on annotated telecom maps. Reuse the pixel-polygon detector interface and measure detection and topology against labeled boundaries. Keep the geographic reference and approval steps for boundaries proposed by a model.


Extraction depends on OpenStreetMap service availability, coverage and retrieval behavior. The preview needs internet access for browser assets and OSM tiles. Road features are mapped highway lines and can include paths and separately mapped carriageways. The preview is suitable for geographic review and the road measurement describes mapped geometry. Use local project boundaries for live extraction. Imagery and acquisition coverage depend on the map and data providers.


### Street-level and satellite inspection

The drafting map opens on satellite imagery: **Google Satellite** when `GOOGLE_MAPS_API_KEY` is configured, otherwise the tiles set through `GIS_SATELLITE_TILE_URL`. It stays on **Street map** when neither is available or the imagery request fails, and the panel says why. The Stage 2 corrected layout is drawn on the same map, so it also opens on satellite. Use **Basemap** to switch between **Street map** and the satellite views without changing the map view or drawing layers. Google Satellite makes Map Tiles API requests, so it counts against your Google Maps Platform quota.

**Measure distance** (top left): click points on the map. Each point shows the running distance, and a dashed line with a live label follows the cursor. The panel lists the last segment and the total in metres and US survey feet (ftUS), plus the area when the points enclose a polygon. **Undo point** removes the last point, **Clear** removes the measurement, and a double-click or Esc finishes. While measuring, clicks do not select roads or vertices. The numbers come from the points you click on the displayed imagery, so they are only as accurate as that imagery. The older ruler icon at the top right still measures lengths and areas.

**Google's own Street View** (Maps JavaScript API): when the page has a key, Street View is Google's real one, as in the NBC map. Pick up the yellow person (bottom right corner) and Google's satellite map opens under it at the same place with the **blue lines** showing where Street View exists, plus your roads and boundary. Drop the person on a blue line and the Google panorama opens as the map view itself, facing the spot you dropped it on, with Google's own arrows and controls. Clicking a blue line, or the **Street View** button and then Google's own yellow person, does the same. **Esc** goes from the panorama back to the blue lines, and again back to the map; **Back to map** returns straight away, and the map is left where you looked. Nothing opens in a new tab. **Measure distance** returns to the map, because measuring happens there.

The key is `GOOGLE_MAPS_API_KEY` (the same one that serves Google Satellite), or a separate `GOOGLE_MAPS_BROWSER_API_KEY` if you would rather use a different key for the browser. It needs the **Maps JavaScript API** enabled in Google Cloud, and, unlike the satellite tiles, it is visible to the page, so restrict it by HTTP referrer to this tool's address (for example `http://127.0.0.1:8000/*`). The server adds the key to the page only when it serves it. It is never written into the saved `preview.html`, a log or a download. Each panorama and map Google shows counts against your Google Maps Platform billing. If Google refuses the key (API not enabled, referrer not allowed) or cannot be reached, the map says so and uses the basic Street View below, so Street View keeps working.

The rest of this section describes the **basic Street View**, used when there is no key or Google refuses it.

**Yellow person** (bottom right corner, like in Google Maps): drag it onto the map and drop it where you want Street View. It needs no API key. A plain click on it works as well: click it, then click a place. It steps aside while Street View is showing and comes back with **Back to map**. Dropping it on a panel or outside the map does nothing.

**Street View** (top left): click it, then click a place on the map. The nearest available Google panorama becomes the map view itself: it covers the whole map edge to edge, with no separate card and no new tab. Only the tool panel (top left) and a small bar (top right) stay on top; the map's own zoom, basemap and layer controls and the legends step aside while it is showing. It uses Google's embeddable panorama, which needs no API key. Look around by dragging inside it. **Back to map** (or Esc while the map has focus) returns to the map, **Smaller** turns it into a corner panel (**Larger** brings it back), and **Open in Google Maps** is there if you do want a full tab. Choosing **Street View** again lets you pick another place on the map, then it returns to full view. Choosing **Measure distance** while Street View is open moves it to the corner, so you can measure on the map with the street view still in sight. It works over the Street map and the satellite basemaps alike. Coverage and capture date vary, so click on or beside a road. When the panel is open, Google receives the clicked coordinates.

Distances cannot be measured inside the panorama itself. Google's keyless embed does not report where the camera is pointing, and a distance in a street-level photo also needs the camera height and flat ground to be assumed. Measure on the map instead.

Click a road edge for its ID and source. Turn on **Drafting points** when you need the coordinates of individual vertices; a drafting point's popup has a **Show Street View near this point** link that opens the same panel.

For another provider or areas outside U.S. coverage, set `GIS_SATELLITE_TILE_URL` to a licensed HTTPS raster tile template with `{z}`, `{x}`, and `{y}` placeholders, and set `GIS_SATELLITE_ATTRIBUTION` to the provider's required attribution before starting the server. Optionally set `GIS_SATELLITE_NATIVE_ZOOM`. The HTML contains the tile URL, so use browser-approved credentials. Above native zoom, the map enlarges the imagery while keeping the drafting geometry sharp.

### Automated DA drafting

Each new or regenerated run produces a drafting map, da_drafting.dxf and
drafting_points.geojson. The map shows green modeled road edges, blue building
footprints and cyan junctions. Yellow drafting vertices are available through the Drafting points checkbox. Select a vertex to see its coordinates and open nearby Google Street View. Use **Fit DA** to return to the full boundary.
Use the layer selector to inspect individual drawing layers.

The DXF contains editable projected geometry with dedicated CAD layers. The companion report records the selected coordinate system, drawing units and base point. GIS coordinates and point IDs are also available in GeoJSON.

## GIS-to-CAD audit

The workbench runs the Python CLI through a loopback HTTP server. It uses Leaflet and Leaflet Draw for editing and a generated Folium map for review.

| Existing code | Coordinate flow before the upgrade |
| --- | --- |
| web/index.html | getBasePoint read WGS84 longitude and latitude. Leaflet used latitude, longitude for its marker. manualBoundary and the upload paths passed the polygon and optional point to the API. |
| server.py | The boundary conversion endpoint normalized uploads. The runs endpoint recorded an optional point as cad_base_point in the GeoJSON passed to the CLI. |
| engine/boundary/core.py, engine/boundary/upload.py, engine/boundary/georeference.py | GeoJSON defaulted to WGS84, with explicit file CRS metadata supported. Drawn boundaries, converted image rings and uploaded polygons became valid Polygon or MultiPolygon geometry. Image coordinates came from an existing local reference fit. |
| main.py, engine/sources/osm_fetcher.py, engine/sources/overture.py | The CLI acquired roads, buildings and the network in WGS84 through OSMnx and its OSM XML fallback. Supplementary geometry was reconciled in metres. |
| engine/roads/processor.py, engine/engineering/layers.py, engine/common/exporter.py, engine/visualization/preview.py | GeoPandas and Shapely clipped features. Engineering used an estimated local UTM grid. GeoJSON and the preview used WGS84. |
| engine/cad/drafting.py | ezdxf wrote the metre-based engineering grid to model space. A supplied point became a POINT with text at the same location. Both DXF insertion-base fields were set to the geographic point. The CRS lived in a custom metadata tag. |
| tests/, data/sample_boundary.geojson | Offline tests covered input, extraction, clipping, engineering, and a DXF point and insertion base. The bundled sample covers Connaught Place, New Delhi. |

The exporter already received the optional geographic point. Its display depended on POINT rendering and the opening viewport, and exports without a supplied point contained no marker. Setting the insertion base to that point explained a possible translation when inserting the DXF. A direct-open GEOMAP mismatch still required an application test. The existing export had no AutoCAD geographic-location assignment, and matching a different grid or drawing unit required a new export option.

The implementation kept the CLI, server, map, OSM pipeline and DXF exporter. It first added the persistent marker, then applied one validated target operation to all CAD layers, exposed the settings in the workbench and added DXF reopen checks. The last milestone requires running AutoCAD 2025 with the controls below.

### Changed files

| File | Purpose |
| --- | --- |
| engine/boundary/core.py | Retain original CRS provenance, validate declared source CRS, and carry a stable WGS84 point through saved boundaries and review runs. |
| engine/cad/crs.py | Search published CRS definitions and AutoCAD catalog names, validate the selected grid and units, and apply the selected projection and drawing settings. |
| engine/cad/validation.py | Place three distributed controls, validate saved positions and transformation round trips, and score positions observed in AutoCAD. |
| engine/cad/drafting.py | Write visible base-point geometry, projected model-space coordinates, the opening view, drawing units, the optional circle and an independent insertion base. |
| engine/roads/processor.py | Measure boundary area, perimeter and mapped road lengths on the WGS84 ellipsoid. |
| engine/engineering/layers.py, engine/roads/width.py | Keep engineering calculations in metres and require explicit planning settings before applying synthetic road widths. |
| engine/visualization/preview.py | Render the optional geodesic reference circle in the existing Folium preview. |
| main.py | Connect selection and export to extraction and saved-run regeneration. Persist CAD settings, engineering options and the validation report. |
| server.py, web/index.html | Add CRS preview and CAD settings to the existing API and Leaflet workbench. |
| tests/cad/test_cad_crs.py, tests/cad_examples.py | Exercise four countries, engineering grids and units, geometry coordinates, round trips, datum availability, control errors and projection seams. Generate reproducible examples. |
| tests/boundary/test_boundary_input.py, tests/pipeline/test_stage_a_extraction.py | Cover the API contract, supplied and derived points, extraction, and saved-run regeneration with explicit origin and drawing units. |
| tests/roads/test_geometry.py, tests/engineering/test_engineering.py | Verify geodesic measurements and keep coverage of the opt-in preliminary model. |
| README.md | Record the audit, workflow, measured results and AutoCAD 2025 procedure. |

## Coordinate systems and CAD export

Enter a WGS84 base point or pick one on the project map. When the point is omitted, the run records an interior point derived from the boundary as BP-001. The base-point ID is stable for the same WGS84 coordinates. GeoJSON positions and API arrays use longitude, latitude order. A GeoJSON file with an explicit trusted CRS declaration is transformed to WGS84, and the normalized boundary retains the input CRS for traceability. Coordinate arrays and geometry are treated according to their source contract. [RFC 7946](https://www.rfc-editor.org/rfc/rfc7946)

New exports automatically choose a georeferenced grid that covers the project boundary and reference points. The Illinois East and North Carolina State Plane grids are preferred within their supported regions, with WGS84 projected grids available for other sites. To match an existing AutoCAD drawing, select its GIS coordinate system and drawing units. **Preview coordinate system** shows the resolved settings and base-point X/Y before extraction. The search uses the local PROJ EPSG and ESRI catalogs. Definitions with published bounds must cover the boundary and reference points. The report records the datum operation and its accuracy estimate. [pyproj database documentation](https://pyproj4.github.io/pyproj/stable/api/database.html)

Search also accepts Autodesk names mapped to published EPSG codes when the AutoCAD installation provides `NameMapper.csv` in `%ProgramData%\Autodesk\Geospatial Coordinate Systems`. Set `AUTOCAD_CRS_NAME_MAPPER` to the exact file path to use a copy from the AutoCAD machine or a versioned installation. Restart the server after changing the file.

The export converts the selected grid into the drawing unit and defaults the DXF insertion base to (0, 0).

DXF uses INSUNITS 6 for metres, 2 for international feet, and 21 for US survey feet. Road annotations use the drawing unit and show ellipsoidal centerline lengths. The 1 m reference circle on GEO_BASE_POINT belongs to the visible marker. [AutoCAD INSUNITS](https://help.autodesk.com/cloudhelp/2025/ENU/AutoCAD-Core/files/GUID-A58A87BB-482B-4042-A00A-EEF55A2B4FD8.htm)

Use **Download AutoCAD package** to keep the DXF, its matching report, the WGS84 base-point KML, and drawing-specific setup instructions together. The report records the selected CRS and WKT, drawing units, projected and drawing X/Y, true-north direction, insertion base, datum operation, verification controls, and the SHA-256 checksum of the matching DXF. Select **Regenerate CAD from last run** to apply updated settings to saved evidence.

### CLI and API

Use the same Python environment as the extraction CLI.

```powershell
python main.py --boundary data/sample_boundary.geojson --target-crs EPSG:7760 --drawing-unit metre --output output/cad_new_delhi
python main.py --review-from output/cad_new_delhi --output output/cad_new_delhi_utm --target-crs EPSG:32643 --drawing-unit metre
python -m pytest -p no:cacheprovider
python -m pytest -p no:cacheprovider tests/cad/test_cad_crs.py tests/pipeline/test_stage_a_extraction.py
python -m tests.cad_examples
```

Use --cad-options with a path to a JSON file for more drawing settings. In an existing-drawing operation, enter coordinates supplied by the drawing owner.

```json
{
  "target_crs": "EPSG:2263",
  "drawing_unit": "US survey foot",
  "reference": {"lonlat": [-73.9857, 40.7484], "drawing_xy": [2500, 1400]},
  "insertion_base": [0, 0],
  "reference_circle": true
}
```

POST /api/crs/search accepts a JSON object with a query string and returns matching projected CRS definitions. POST /api/crs accepts the same boundary or conversion ID and optional base_point as POST /api/runs, plus optional target_crs and drawing_unit overrides in the cad object. It returns coordinate-system and base-point details without starting acquisition. POST /api/runs starts extraction with those settings. A review_run can reuse the CRS and unit recorded in its previous export, or accept a complete replacement cad object. The CLI can replace settings using --target-crs and --drawing-unit.

### Measured validation

| Example | Selected drawing CRS | Unit | Maximum numerical round trip | Maximum DXF control error |
| --- | --- | --- | ---: | ---: |
| USA, New York | EPSG:2263 | US survey foot | 2.12e-09 m | 0 m |
| India, New Delhi | EPSG:7760 | metre | 1.41e-09 m | 0 m |
| UK, London | EPSG:27700 | metre | 0.00101 m | 0 m |
| Canada, Toronto | EPSG:32617 | metre | 1.42e-09 m | 0 m |

The four examples use reproducible WGS84 landmark coordinates and synthetic roads and footprints. Each output directory includes the DXF, companion report and geographic inputs. See [global_validation.json](output/cad_examples/global_validation.json) for the machine-readable comparison.

The automation checks inverse round-trip error against 0.005 m, then reopens the DXF and checks saved path vertices, base-point coordinates and three control positions against 0.000001 m. It reports each control baseline's measured scale and rotation error and its expected projected-versus-geodesic length difference. Reported datum-operation accuracy estimates an independent source of uncertainty. London used a fallback for British National Grid because the preferred datum grid was unavailable. Its operation reported 2 m accuracy. New York's selected State Plane operation reported 4 m.

A live run on the bundled New Delhi boundary produced 140 mapped road features, 44 building footprints and 6.873 km of mapped road lines. Overpass returned HTTP 502 and the existing OSM XML fallback completed with partial network coverage. [Live extraction report](output/cad_live_sample/report.json)

AutoCAD geolocation and geographic source-data accuracy are pending independent measurements. The 0.10 m control target is for the AutoCAD comparison. Use independent surveyed controls if the project requires measurement of absolute source accuracy.

### AutoCAD 2025 geolocation and DWG test

Open the DXF directly. Exports using WGS 84 UTM or World Mercator include native DXF GEODATA with the projected base point, drawing units and grid orientation. Other coordinate systems use the manual setup below. Verify that your AutoCAD LT build recognizes the embedded reference and aligns the map before relying on it. The documented test requires a licensed AutoCAD 2025 installation and an Autodesk account with online maps available. An installation was unavailable on the development machine. [GEOGRAPHICLOCATION](https://help.autodesk.com/cloudhelp/2025/ENG/AutoCAD-Core/files/GUID-10A3B776-A0FA-4438-B29B-EA22C070A27E.htm) [GEOMAP](https://help.autodesk.com/cloudhelp/2025/ENU/AutoCAD-Core/files/GUID-DEF7EA7B-6A4B-4520-9A6F-08A944F78218.htm)

1. Open da_drafting.dxf directly. Switch to world UCS and use Zoom Extents as needed. Check BP-001 and all three GEO_CONTROL_POINTS, and compare INSUNITS with drawing.insunits in the JSON.
2. Run GEOGRAPHICLOCATION and choose **From File**. Open cad_base_point.kml from the package and check the latitude and longitude. Select the package's exact GIS CRS and drawing units. Enter the package's absolute WCS base point at the drawing-location prompt. For north direction, enter that point again followed by the package's WCS true-north point, or enter the reported angle if the prompt takes degrees from WCS +X. Record the actual AutoCAD CRS name and build. [Geographic Location dialog](https://help.autodesk.com/cloudhelp/2025/ENU/AutoCAD-Core/files/GUID-D7250F43-15F3-420A-89BE-9BBF5204854F.htm) [Assign from KML](https://help.autodesk.com/cloudhelp/2025/ENG/AutoCAD-Core/files/GUID-7AF0F811-A931-437E-9850-51D03559A040.htm)
3. Use GEOMARKLATLONG on BP-001 and confirm that its marker coincides with the DXF base point. Then repeat for each CP entry under validation.controls, entering latitude first and longitude second. Record the generated marker's WCS position at full available precision, using its actual marker point. Temporarily hide the DXF control layer while recording those independent observations. GEOMAP provides a visual comparison to imagery or the online vector map. [GEOMARKLATLONG](https://help.autodesk.com/cloudhelp/2025/ENG/AutoCAD-Core/files/GUID-845EBCCC-5367-4B35-A30A-3E72584C5940.htm)
4. Save the observed XY values and build as JSON, replacing the illustrative numbers below. Run the comparison command to record actual position, scale and rotation errors.

```json
{
  "autocad_build": "AutoCAD 2025 build from About",
  "controls": {"CP-01": [14, 30], "CP-02": [42, 10], "CP-03": [31, 50]}
}
```

```powershell
python -m engine.cad.validation output/cad_examples/usa_new_york/cad_georeference.json observations.json alignment.json
```

5. Use SAVEAS to make a DWG with the assigned geolocation. Close and reopen it, verify the assigned CRS and map again, and repeat the three marker comparisons. For an existing drawing, also test the intended INSERT or XREF workflow with the matching units and explicit insertion base. Record whether the assigned DWG reduces setup time or preserves useful settings on reopening. [AutoCAD SAVEAS](https://help.autodesk.com/cloudhelp/2025/ENU/AutoCAD-Core/files/GUID-1FF801F9-7FEE-4494-854D-4704A7784232.htm)

AutoCAD's Windows managed .NET API exposes GeoLocationData and Database.SaveAs. A candidate automation would run in an entitled AutoCAD 2025 host with the matching ObjectARX Managed SDK and .NET 8, assign the drawing reference and save the DWG. Autodesk Platform Services offers a hosted AutoCAD engine for an app bundle with the required entitlement and runtime selection. RealDWG offers separate licensing for file I/O. Desktop map behavior and persistence still require the application test above. The implemented Python output is DXF with the matching sidecar. [AutoCAD 2025 managed SDK setup](https://help.autodesk.com/cloudhelp/2025/ENU/OARX-DevGuide-Managed/files/GUID-23E33075-3C36-48CA-B937-B85606B77F71.htm) [GeoLocationData](https://help.autodesk.com/cloudhelp/2024/ENU/OARX-ManagedRefGuide/files/OARX-ManagedRefGuide-Autodesk_AutoCAD_DatabaseServices_GeoLocationData.html) [Database.SaveAs](https://help.autodesk.com/cloudhelp/2026/ENU/OARX-ManagedRefGuide/files/OARX-ManagedRefGuide-Autodesk_AutoCAD_DatabaseServices_Database_SaveAs_string__MarshalAsUnmanagedType_U1__bool_DwgVersion_Autodesk_AutoCAD_DatabaseServices_SecurityParameters.html) [APS Automation](https://aps.autodesk.com/automation-apis) [RealDWG licensing](https://aps.autodesk.com/developer/overview/realdwg-api)

## Regrid API (optional)

Set `REGRID_API_KEY` in the server-only `automation_tool/.env`. In the extraction UI select **Include parcel boundaries**, then **Regrid API**, or explicitly allow Regrid fallback in **Automatic** mode. A configured key alone does not enable requests. Regrid bills by returned records and account geographic permissions still apply. `REGRID_PARCEL_LIMIT` defaults to 100; the new automatic workflow shares this budget across all fallback requests in one acquisition. Legacy CLI runs can still set `regrid_parcels: true` in engineering options when no new `parcels` settings are present.

Saved-run regeneration reuses downloaded parcel evidence without another request. Regrid's documented datasets do not include driveway geometry, so no driveway outlines are inferred from parcels.

## Automatic public parcel sources

Select **Include parcel boundaries** and **Automatic (public GIS first)**. Use **Show parcels on map** to preview the DA or base-point search area without running roads. Regrid fallback is separately opt-in. See [multi-source parcel coverage, uploads and CLI options](docs/parcels.md).
