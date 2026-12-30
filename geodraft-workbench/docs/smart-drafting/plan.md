# Smart Drafting: repository analysis and design

[Back to the overview](README.md)

Smart Drafting adds an AutoCAD-style 2D drafting workbench and a geometry correction layer to GeoDraft. It is a separate module behind one switch. With the switch off, the app behaves as it did before.

## Repository analysis

The repository holds two projects that run together.

| Part | What it does | Stack in the repository |
| --- | --- | --- |
| `automation_tool` | Extraction, road widths, imagery evidence (Stage 2), DXF export | Python, Shapely, GeoPandas, pyproj, rasterio, ezdxf |
| `geodraft-workbench/server` | API in front of the engine | Fastify, TypeScript |
| `geodraft-workbench/src` | Map editor | React, TypeScript, **Leaflet** |

### Where the requirements and the repository differ

| Requirement | Repository | Decision |
| --- | --- | --- |
| MapLibre GL JS renders the map | Leaflet renders it, and every overlay depends on it | Keep Leaflet. The requirements also say not to replace the map engine. The geometry core does not import a map library, so a later move to MapLibre only touches `map/`. |
| Terra Draw integration | Not installed | Not added. The existing editor already owns the drawing state. |
| Geometry runs in Python | Interactive edits cannot wait for a server round trip | Two layers. TypeScript runs commands, snaps and previews. Python runs analysis, reference quality, batch work and DXF checks. The browser checks each suggestion again with its own rules before it is applied. |

### Coordinate systems

- Every saved layer is WGS84 longitude and latitude.
- The engine measures in a metric projected CRS (usually UTM) and writes the DXF in the run's CRS and drawing unit, recorded in `cad_georeference.json`.
- The existing browser helper `localFrame` uses a spherical earth. Its scale error is up to about 0.3 percent, or 0.06 ft on a 20 ft road, so Smart Drafting does not measure with it.

Smart Drafting works in a transverse Mercator frame centred on the DA, on the WGS84 ellipsoid, with scale 1 at the centre. Distances inside a 10 km DA are true to about one part in a million. The engine also sends a mapping from that frame to the run's drawing coordinates, with its largest measured error, so typed and displayed X/Y match the DXF. When the mapping cannot be verified, the browser hides X/Y and refuses typed ones.

### What counts as a verified width

| Source | Status | Treated as verified |
| --- | --- | --- |
| Field survey BOC and ROW widths (`plat_width_dimensions`) | measured in the field | yes |
| `survey_width`, `station_measured` | measured | yes |
| `mapped` (OSM or Overture width tag) | unverified attribute | no |
| `assumed`, `estimated` (lane count or road class) | planning assumption | no |

## Reused components

| Existing component | Used for |
| --- | --- |
| `editor` document, undo history, draft saving | The only copy of the drawing. Smart Drafting commits through it, so one undo list covers both editors. |
| `shared/draft` edit records | Saving edits on the server, with the geometry before and after each one |
| `shared/ui` components and the portal's design tokens | Every panel, dialog and button |
| `corner_fit_arcs` line property and `corner_fit_vertices` in `drafting.py` | Keeping true arcs, exported as DXF bulges |
| `build_manual_draft` in `manual_draft.py` | DXF and package export |
| `select_cad_crs`, `CadProjection` in `crs.py` | Drawing coordinates |
| `layers` module | Read-only originals and reference geometry |
| Stage 2 outputs (`road_edges`, `stage2_report.json`) | Reference evidence and its licence flags |

## Architecture

```text
src/modules/smart-drafting/
  core/        Plain TypeScript. No React, no map library.
    geo/         work frame, drawing frame, units
    geometry/    vectors, line and arc elements, paths
    ops/         fillet, offset, trim, extend, join, break, stretch, deform, transforms
    snap/        snap modes, tracking, candidate choice
    commands/    registry, command definitions, prompts, input parser
    rules/       edit plans, constraint checks and impact
    drawing.ts   the lines in the work frame, with an index for finding what is near a place
    stored.ts    back to stored coordinates; unchanged vertices keep theirs exactly
    session.ts   the drafting session: active command, selection, grips, cursor
  adapter/     reads the editor document, and turns references and suggestions into drafting objects
  map/         Leaflet canvas overlay and pointer handling
  components/  toolbar, layer tree, inspector, command line, status bar, settings
  state/       workspace (one open run), checks, command input, React provider
  lib/         shortcuts, keyboard, preferences
  api/         calls to the engine
server/modules/smart-drafting/     ID checks and pass-through to the engine
automation_tool/engine/smart_drafting/
  context, frame, model, roads       what a run knows, the work frame, lines, cross-sections and verified widths
  references, quality                sources and their grades
  conditions, road_conditions        finding problems
  edits, strategies, rules           building corrections, and checking and choosing them
  analysis, batch                    one drawing, or many runs in the background
  records, dxf_check, settings       decisions, the DXF round trip, limits
automation_tool/app/routes/smart_drafting.py    the HTTP routes
```

Module order in the app: `editor` ← `smart-drafting` ← `export` ← `app`. The editor does not know that Smart Drafting exists.

Data flows one way. A command produces an `EditPlan`. The rules check it. Only a plan that passes is committed, as one undoable step.

```text
keyboard / mouse / suggestion -> command state machine -> EditPlan -> rules -> adapter -> editor document
```

## Phases

Built in this order, each with its own tests. All five are finished. See the [results and known limits](test-results.md).

1. Command registry, command line, shortcuts, selection, grips, undo and redo.
2. Snaps, vertex editing, stretch, offset, measuring, trim, extend, join.
3. Fillet, curve fitting, align, width preservation.
4. Condition analysis, strategy choice, reference quality, previews.
5. Batch analysis, feedback, performance, DXF round-trip checks.

## New files

| Place | Content |
| --- | --- |
| `geodraft-workbench/src/modules/smart-drafting/` | The browser module and its tests |
| `geodraft-workbench/server/modules/smart-drafting/` | The API routes and their test |
| `automation_tool/engine/smart_drafting/` | Analysis, references, batch and the DXF check |
| `automation_tool/app/routes/smart_drafting.py` | Engine routes |
| `automation_tool/tests/smart_drafting/` | Engine tests |
| `geodraft-workbench/docs/smart-drafting/` | These documents |

Smart Drafting added no package to either project.

## Changes to existing files

| File | Change |
| --- | --- |
| `src/app/App.tsx`, `AppProviders.tsx`, `useWorkflowStep.ts`, `ToolPanel.tsx` | Add the Drafting step when the switch is on |
| `src/app/layout/Workbench/Workbench.tsx` | Puts the drafting frame around the map and adds its map layers. The frame also keeps dialogs above the map controls |
| `src/modules/editor/index.ts` | Exports `SavingNotices` and `useSaving` |
| `src/modules/editor` reducer, `shared/draft` | One action that commits a finished document, and one optional field, `drafting`, for buildings, DA boundary and dimensions |
| `src/modules/export/api/export-api.ts`, `hooks/useDraftExport.ts` | Send that field with the export |
| `server/app.ts`, `server/config.ts` | Read the switch and register the routes |
| `automation_tool/app/handler.py`, `app/routes/runs.py` | Register the routes and pass `drafting` on to the export |
| `automation_tool/engine/cad/manual_draft.py` | Accepts edited outlines and dimensions |
| `automation_tool/engine/cad/drafting.py` | Writes drafted dimensions on `DRAFT_DIMENSIONS`, and keeps arcs on closed lines as bulges |

## Risks

| Risk | Handling |
| --- | --- |
| The editor's document or undo history changes | The shape of the document is only known in `adapter/`, and edits are committed in one place, `state/workspace.ts` |
| Low-quality imagery moves good geometry | Unverified evidence cannot override a verified width, and nothing applies without approval |
| Browser keeps some function keys | Every shortcut has a second mapping |
