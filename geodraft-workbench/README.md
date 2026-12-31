# GeoDraft Workbench

A drafting workspace for engineers, built on the sibling `automation_tool` Python engine. The NBC project supplied the workflow, the layer palette and the polyline editing controls. The look is the production HR portal's (`../web`): its design tokens with light and dark themes, collapsible sidebar, page header and form components.

After [signing in](#people-and-projects), **Projects** lists your drawings and the ones shared with you. Open one to continue where you stopped. See [Finding and reopening drawings](#finding-and-reopening-drawings).

The workflow has four steps and a report page, one tab each:

1. **Extract.** Two tabs split the step. **Extraction** holds everything one extraction needs, top to bottom: optionally scan a field GeoPackage first (see [Field measurements](#field-measurements)), give the DA (design area) boundary as corners, a drawing or a GeoJSON file, set the CAD base point and the AutoCAD coordinate system and drawing unit, then run Stage 1 to pull the roads inside it. **Runs** opens a finished run by its ID. See [The Extract tabs](#the-extract-tabs).
2. **Edit.** Reshape the extracted road lines by hand: select, drag points, add bends, cut, delete, and draw new straight, smooth or arc lines. Undo and redo cover every change. Each confirmed edit is saved on the server, and the run opens with it next time. See [Saved drafts](#saved-drafts).
3. **Drafting.** AutoCAD-style commands, snapping and measuring on the same lines, and checks that suggest corrections for an engineer to accept or reject. See [Smart Drafting](docs/smart-drafting/README.md).
4. **Export.** Send the edited lines to the engine, which writes the final DXF or CAD package in the run's coordinate system and units.
5. **Report.** Read what the engine measured, flagged and validated for the open run: headline counts, source coverage, CAD validation checks, review flags and a filterable road table. The map stays mounted behind it, so the view and your edits are still there when you return.

## Code layout

The React app is organised by feature, not by MVC layer. Each feature module owns its components, state, hooks and library code, and exposes a small public API through its `index.ts`. Each component lives in its own folder (`Name/Name.tsx` plus `index.ts`).

```text
shared/settings/  Which drafting tools are off: the request, the reply and the tools that always stay on
shared/auth/, shared/projects/  People, roles, access levels and who is editing, as the API sends them
shared/draft/     What the browser and the server both use for drafts: the document, the edit records and how to apply them
src/
  app/            App shell: providers, theme, sidebar navigation, page header, tool panel, map workbench, footer, workflow-step hook
  shared/         Code with no feature knowledge: ui/ primitives (portal components), lib/ (geo math, http, cn), types/
  styles/         Tailwind entry (index.css), the portal's design tokens and sidebar styles (tokens.css)
  modules/
    auth/         Sign-in page, the signed-in person, the message when a session ends
    projects/     Project list, search, drawing names, copies, archive, sharing, the choice of project for a new extraction
    map/          Leaflet map, basemaps, toolbar, useMap
    boundary/     DA boundary (file parsing, drawing on the map, picker) and the CAD base point (fields, map marker, pick on map)
    field/        Field GeoPackage scan: upload and progress, estimated road edges on the map, suggested locations that fill the DA and base point
    cad/          AutoCAD settings: coordinate-system search and suggestions, drawing unit, projection preview
    run/          Starting and polling engine runs (street network, data source), opening saved runs, status and stage progress
    report/       Run report page: view model over the engine's report.json and road_measurements.json
    layers/       Layer catalogue, visibility state, layer panel, overlays
    viewport-clip/  Worker that clips mapped roads to the visible area (Rust/WASM or TypeScript)
    editor/       Editable road lines: pure document model, reducer, undo/redo, snapping index, map tools, handles, draft saving
    smart-drafting/  Drafting step: typed commands, snaps, geometry checks and suggested corrections (docs/smart-drafting)
    checkpoints/  Named versions of a drawing: the list, making, looking at and restoring one
    sections/     Areas that divide the work on a drawing: dividing and splitting, the list, the map outlines, hiding and locking
    notes/        Notes with pins, screenshots and files, and the project's own notes, files and links
    references/   Lines of other drawings shown underneath: the list, the versions, the map layer
    export/       Manual-draft export to the engine
    admin/        Admin step: settings for everyone, one tab for each kind (drafting tools on or off, people)
```

Modules depend on each other in one direction only: `map` ← `boundary` ← `field` ← `cad` ← `run` ← `layers` ← `viewport-clip` and `editor` ← `checkpoints` and `sections` ← `notes`, `references` and `smart-drafting` ← `export` and `admin` ← `app`. State lives in context providers that wrap a reducer or `useState`, so there are no controller classes. The editor's core is plain TypeScript with no React or Leaflet imports and is covered by unit tests: everything in `lib/` except `leaflet-helpers.ts`, plus `state/editor-reducer.ts`, `state/history.ts` and `state/open-draft.ts`. Only the hooks, components, `map/`, `EditorProvider` and `leaflet-helpers` touch React or Leaflet.

Inside the editor, `map/` holds what every drag shares: `trackDrag` (one preview per frame, then a drop or a cancel), `DragPreview` (the canvas the moving lines are drawn on) and the stacking order of the editor's map layers. `lib/line-index.ts` finds the lines near a point and `lib/editing-scope.ts` picks the lines one drag can change. Use these for a new tool instead of searching or redrawing the whole drawing.

Styling uses Tailwind CSS v4 and the HR portal's design system, so the two products read as one.

- `src/styles/tokens.css` is copied unchanged from the portal's `web/src/styles/tokens.css` (the token, light and dark theme and base rules, plus its tooltip and sidebar blocks). Change the look in the portal first, then copy the file again.
- `src/styles/portal-components.css` holds the portal's GlowCard and menu-highlight rules, also copied unchanged. Copy it again when the portal changes them.
- `src/styles/index.css` imports both and keeps the workbench's older colour names (`bg-panel`, `text-muted`, `border-edge`, `bg-accent` and so on) as aliases of the portal tokens, so every module follows the theme. New code should use the portal tokens directly (`bg-surface-0`, `text-surface-500`, `bg-brand-600`, `text-error`).
- `src/shared/ui` holds the portal's components. Most are ported from `../web/src/components/ui` with the same names, classes and props, so portal code can be copied across: Button, Input (also exported as `TextInput`), Textarea, Label, Select (Radix: `SelectTrigger`, `SelectContent`, `SelectItem` and so on), `SelectField` (a Select that takes native `<option>` children and an `onChange` event), Combobox (one choice with a search box), MultiSelect and CheckboxList (several choices), Checkbox (Radix, with an indeterminate state), SegmentedTabs (the portal's pill tab bar, plus an icon-over-label "underline" look), Popover, MenuList (the gliding highlight), FileInput (`link` or `button` variant), GlowCard (the edge-lit card), Section (a collapsible titled card), Card, Badge, Tooltip, Dialog, Progress, Skeleton, Table, SearchInput and Notice. Button variants are `default`, `secondary`, `outline`, `ghost`, `destructive`, `success`, `warning` and `info`. Left out because they need pieces this app does not have: SpecularButton (WebGL), `SelectField`'s `specular` option, the glass `Input` variant, and the HR-specific cards and festive widgets.
- Workbench additions on top of the portal set (`SegmentedTabs` and `Section` are rebuilt from the portal's `SegmentedTabs` and the `CollapsibleSection` card of its employee form, minus the HR-only parts): `CheckboxField` (a labelled Radix checkbox, with an optional colour swatch), `Field` (caption and hint around one control; pass `group` when the control brings its own label, because labels cannot nest), `Hint`, `ConfirmDialog` and `Spinner`.
- Tooltips use `Tooltip`, never the `title` attribute. For a button that can be disabled use `Hint`, because a disabled button reports no hover and the tooltip has to hang on a wrapper. Destructive steps use `ConfirmDialog` instead of `window.confirm`.
- The theme (light, dark or follow the OS) is chosen in the sidebar footer and saved in the browser under `geodraft-theme`. `Ctrl+B` folds the sidebar.

The Fastify server groups files by feature. The runs module owns its controller, response view, and contracts. Its HTTP engine client and local artifact store implement separate interfaces, so either can be replaced without editing the controller. The plats module (field GeoPackage scans) follows the same shape: controller, response view, contracts and an engine client. So do the crs module (catalogue search, suggestions for a boundary, projection preview) and the boundary module (checking a boundary the way an extraction would read it). The drafts module checks and stores the edits of each run (see [Saved drafts](#saved-drafts)). The auth module signs people in and checks every request, and the projects module knows who may open what (see [People and projects](#people-and-projects)). The workbench module serves static files. Code every feature shares lives outside the feature modules, in `server/http/`: the request guard, `EngineClient` (the one HTTP client for the Python engine, with its timeouts) and the reply helpers. `server/app.ts` composes the modules and `server.ts` starts the listener.

### The Extract tabs

The Extract step's sidebar is a `SegmentedTabs` bar over two panels, each tab an icon with its label (beside it in the compact size the sidebar uses, above it in the larger one) and a line sliding under the chosen one (`variant="underline"`; the portal's rounded pill look is `variant="pill"`, the default). Each panel holds `Section` cards: a titled card with a chevron header whose body folds shut. A new feature goes in as a new `Section` in the tab it belongs to, or as a new tab in `modules/run/components/ExtractPanel`.

| Tab | Sections |
| --- | --- |
| Extraction | Field measurements, Extraction settings, AutoCAD coordinate settings, Run extraction |
| Runs | Open a finished run, Run status |

Both panels stay mounted and the inactive ones are hidden, and a folded `Section` keeps its body mounted too, so a chosen file or a half-typed base point is still there when you come back. Leaving the Extraction tab ends drawing the DA and picking the base point, so a map click never edits something you can no longer see. The tab you were on is remembered while you visit the other steps. The bar follows the keyboard conventions for tabs: Left and Right arrows, Home and End.

The whole tool column (this step's tabs and cards, the Edit and Export panels) is a quarter smaller than the portal's density. `ToolPanel` puts the `tool-panel-compact` class on its `<aside>`, and `src/styles/index.css` redefines Tailwind's `--spacing` (0.75x), the `--text-*` sizes (about 0.87x, so type stays readable) and the radii for everything inside it. Every box, gap and control height follows, so the next control added needs no sizes of its own. Two rules keep that working: use theme sizes (`text-xs`, `text-2xs`, `text-label`) rather than an arbitrary `text-[13px]`, which would not scale, and expect Radix popovers and tooltips to keep the full size, because they render in a portal outside the column. The tab bar pins its own spacing unit so it stays at its compact size. To change the density, change those variables in one place.

`AppFooter` shows "Design & Developed by Integer" for three seconds when the app opens and is then removed. It lies over the page, so it never takes space. The state of the open run is in the page header.

On the Drafting step the command line and the status lie on the lower edge of the map, see-through, and take no space from it (`DraftingFrame`). Messages appear above the command line and go after 5 seconds, errors after 10; `F2` shows the whole history. The class `drafting-map` sets `--map-inset-bottom`, and everything the map itself puts at its lower edge (attribution, Street View button, notices, grid values) moves up by that much. Use the variable for anything new placed there.

### Field measurements

The Field measurements card (the top of the Extraction tab) holds a field survey, the same flow as the engine's own page on port 8000. Choose the survey GeoPackage and its unit (international feet, US survey feet or metres), optionally name the layer when the file holds more than one, then choose **Scan and preview road lines**. The map shows the field points and the ROW and BOC edges the engine estimates from their widths (dashed lines are estimates), and the panel says how much of the survey they cover. A GeoPackage is all the scan needs; plat PDFs are not part of the workbench.

After a scan, **Project location from field data** offers the whole survey or one road. Choosing one fills the DA with a padded rectangle around it, puts the CAD base point on the field point nearest the middle, and sends the survey with the extraction (`plat_run`) so the engine adds its ROW, BOC and EOC layers. The extraction waits for a choice, because skipping it would leave the survey out without saying so. **Use my own DA without this upload** leaves it out on purpose. The drawing unit follows the survey's unit.

The CAD base point is two WGS84 fields, a **Pick on map** button and **Center map on base point**. Blank fields leave the choice to the engine. A half-filled or out-of-range pair blocks the extraction, because dropping it would move the drawing's origin without warning.

```text
Browser ── POST /api/plats/upload (multipart, up to 32 MiB, X-Plat-Upload-Id) ──> Fastify ──> engine POST /api/plats/upload
        ── GET  /api/plats/progress/:id  (polled while the upload is open)    ──> Fastify ──> engine GET  /api/plats/progress/:id
        ── GET  /api/plats/:id/files/map.geojson                             ──> Fastify ──> engine GET  /plat-runs/:id/map.geojson
```

Fastify passes the multipart body to the engine untouched and waits up to 10 minutes for the answer (other calls wait 30 seconds). It rewrites the engine's `/plat-runs/...` links to `/api/plats/<id>/files/<name>`, adds the scan's `id`, and serves only `map.geojson`. Upload and progress IDs are 32 lowercase hex characters, the same shape as run IDs. The engine runs one upload at a time and answers 409 to a second.

Still parked for a later step: uploading a JPG or PNG with coordinates as the boundary, Stage 2 refinement and BOC alignment, and measuring and redrafting stations.

### Extraction settings

The **Extraction** tab holds everything the engine needs for Stage 1.

- **Project boundary** is either **Draw or enter DA corners** or **Upload GeoJSON**. The corner box takes one `longitude, latitude` pair per line in perimeter order (at least three; a last line that repeats the first is dropped). Drawing on the map fills the box, and so does choosing a field location; typing in it redraws the outline. A bad line is named when you leave the box. **Preview DA boundary** asks the engine to read the boundary the way an extraction will (`POST /api/boundary/preview`) and zooms the map to it. Switching to the file option drops the corner boundary until a file is chosen, and switching back restores what was typed.
- **AutoCAD coordinate settings** pick the coordinate system and drawing unit the DXF is written in. **Search coordinate systems** looks up a name or code (`POST /api/crs/search`, up to 160 characters), such as `utm 43n` or `EPSG:3435`. Choosing a field location also asks the engine for systems that cover it (`POST /api/crs/suggest`), sets the drawing unit to the survey's unit and resets the system to **Automatic from project location**. Choosing a system whose unit is known fills the drawing unit while it is still on Automatic. **Preview coordinate system** (`POST /api/crs`) shows the chosen system, the WCS base point, the drawing unit and INSUNITS code, true north and the engine's warnings; changing the boundary, base point, system or unit clears it.
- **Run extraction** takes the **Street network** (all mapped ways, public ways, driving, driving and service roads, walking or cycling), whether to estimate missing road widths for preliminary edges, and then **Run Stage 1** (OpenStreetMap) or **Run Stage 1 with Overture**. Both are off until there is a boundary, a valid base point and, after a scan, a location choice, and the button's tooltip says which is missing.

While an extraction runs, the progress bar follows the engine's `[n/5]` stage lines from its progress log. The log only marks stage starts, so the bar shows which stage is running (the running stage counts as half done), not a true percentage.

### Editing and export

Manual lines go on the `observed_road_edges` layer (CAD layer `OBSERVED_ROAD_EDGES`). The editable layers are `road_left_edges`, `road_right_edges`, `road_centerlines` and `observed_road_edges`.

`GET /api/runs/:id/report` returns `{ report, measurements }`, the engine's `report.json` and `road_measurements.json` for a saved run (404 until the run has written a report). The Fastify server reads them from the run folder; they are not in the file allowlist and are not offered as downloads. The report page builds its view from them in `modules/report/lib/report-model.ts`, which tolerates missing fields.

`POST /api/runs/:id/manual-draft` takes `{ "layers": { <layer>: <GeoJSON FeatureCollection of LineStrings in WGS84> }, "format": "zip" | "dxf", "all_layers": false }` and returns the file. The engine rebuilds the drawing from the saved run with the edited layers swapped in and does not change the saved run.

The drawing holds parcels with their house numbers (`PARCEL_ADDRESS_LABELS`), the DA boundary, the ROW, BOC and EOP (edge of pavement, `plat_eoc_edges`) lines with their width measurements, and hand-drawn lines and dimensions. A layer the run does not have is simply absent. The engine's generated BOC curves, modeled edges, centerlines, buildings, points, markers and notes are left out. The list is `DEFAULT_LAYERS` in `automation_tool/engine/cad/layer_export.py`. `"all_layers": true`, the **Include all other layers** box on the Export panel, adds them back, except road surfaces, junctions, road dimensions, drafting points and review flags, which are calculated from the original edges. The package's `manual_draft.json` lists what was left out.

### People and projects

Everyone signs in. A person has one role in the company, and one access level in each project:

| Role | May |
| --- | --- |
| Engineer | Create projects, and work in their own projects and the ones shared with them |
| Admin | Also open every project (recorded once a day), invite and deactivate people, change roles and the drafting tools |

| Access | May |
| --- | --- |
| Viewer | Open drawings and export them |
| Reviewer | Also give feedback on suggested corrections, write and resolve notes, add files, and set the status of a section |
| Editor | Also edit, rename and copy drawings, attach references, add links and run extractions into the project |
| Owner | Also change the details of the project, share it, archive it or its drawings, and take over a drawing someone else is editing |

A project is **Private** (its members only) or **Team** (every engineer can view it). It always has an owner. Extractions go to **My drawings**, a private project of your own, unless you choose another. Drawings from before there was a login belong to the first admin.

One person edits a drawing at a time, and the others see it read-only. It is free again when that person closes it or does nothing for 10 minutes. Editors can ask for it. Saving answers 423 while someone else has it.

**On a developer's PC** the sign-in page offers three test users. The server refuses to start this way when others could reach it.

**For everyone else** people sign in with Microsoft 365. Register GeoDraft in Microsoft Entra as a web application with the redirect address `<GEODRAFT_WEB_ORIGIN>/api/auth/callback`, and set `GEODRAFT_MICROSOFT_TENANT` (the directory ID), `GEODRAFT_MICROSOFT_CLIENT_ID` and `GEODRAFT_MICROSOFT_CLIENT_SECRET`. Then let the first admin in from the server:

```powershell
pnpm auth:admin name@company.com "Their Name"
```

That admin invites the others on **Admin → People**. GeoDraft sends no email, so tell them yourself. An invitation is for that Microsoft address and lasts 14 days. The same command helps when no admin can get in.

A session lasts 12 hours and ends at once when a person is deactivated. When it ends during work, sign in again in the message that appears: unsent edits stay in the browser and are saved afterwards.

In code, every route under `/api` states who may use it in `config.access` (`server/modules/auth/access-guard.ts`), and the server does not start when one does not. Runs, files and drawings are looked up through their project, so knowing an ID gives no access. `server/app.test.ts` tries every route as each kind of person. The Python engine has no login: only Fastify may reach it.

Without a database (`GEODRAFT_DRAFT_STORAGE=files`) there is no login, and the server only listens on this PC.

### Finding and reopening drawings

**Projects** shows the drawings you opened last, then every project with its drawings. The search looks at the name, number, client, location, description and owners of a project, and at the name of a drawing and the beginning of its ID. All its words must match.

- **Reopening.** A drawing opens on the step, map position, map style, layers and section where you left it. Each person has their own, viewers too. A drawing you never opened starts on Edit, zoomed to its boundary.
- **Save as copy** makes a second drawing in the same project, with every edit, checkpoint, section and reference up to now. Notes stay with the original. The two then change separately. Both use the files of the same run, so they share its report and its Smart Drafting references.
- **Archive** hides a project or a drawing and deletes nothing. **Show archived** lists them with **Restore**. An archived project takes no new extractions. "My drawings" cannot be archived.

The header shows `Project / Drawing` and whether the edits are saved: *Saved*, *Saving*, *Not saved yet*, or what is wrong. Click it to save now. Next to it is how many edits there are since the last [checkpoint](#checkpoints).

| Key | Does |
| --- | --- |
| `Ctrl+S` | Save now |
| `Ctrl+Shift+S` | Save as copy |
| `Ctrl+O` | Go to Projects |

| Endpoint | Does |
| --- | --- |
| `POST /api/drawings/:id/open` | Returns the `runId` and the saved `view`, and puts the drawing under the recent ones |
| `POST /api/drawings/:id/view` | Remembers the view of this person |
| `POST /api/drawings/:id` | Renames: `{ "name": "…" }` |
| `POST /api/drawings/:id/copy` | Copies: `{ "name": "…" }`, returns the new `id` |
| `POST /api/drawings/:id/archive`, `POST /api/projects/:id/archive` | `{ "archived": true }` or `false` |

### Checkpoints

A checkpoint is a version of the drawing to come back to. Click the button next to the saved state in the header to make one with a name and a comment, and to see the list. The command `CHECKPOINT` makes one too.

GeoDraft makes one itself before a restore, before all edits are discarded, and when you export to CAD. It skips that when a checkpoint already holds the same version, or when nothing was edited yet. An Edited GeoJSON download makes none.

- **Preview** shows a checkpoint on the map, read-only. The drawing itself does not change, and nothing can be exported meanwhile.
- **Restore** makes the drawing what it was. It is saved as a new edit on top, after a checkpoint of the present drawing, so later work can be restored as well. Undo does not go past a restore.
- **Sections** are part of a checkpoint, and restoring brings them back. A checkpoint from before there were sections leaves them as they are, and so does discarding all edits.
- Viewers can look at checkpoints. Editors can make them. Only the person who is editing the drawing can restore one.
- Undo and redo count as edits in "12 edits since checkpoint".

| Endpoint | Does |
| --- | --- |
| `GET /api/drawings/:id/checkpoints` | The list, newest first |
| `GET /api/drawings/:id/checkpoints/:checkpoint` | The whole drawing at that checkpoint |
| `POST /api/drawings/:id/checkpoints` | Makes one: `{ "name": "…", "comment": "…" }` |
| `POST /api/drawings/:id/restore` | Restores: `{ "checkpoint": "<id>" }`, or `null` for what the engine extracted. Answers 423 while someone else is editing |

A checkpoint stores the whole drawing, so it does not depend on the edits before it. Restoring, with its checkpoint, happens completely or not at all (`server/modules/drafts/checkpoint-store.ts`). Without a database there are no checkpoints, and discarding all edits cannot be undone.

### Sections

A section is an area inside a drawing, to work on by itself. It has a name, a colour, a status (Not started, In progress, In review, Done), a responsible person and notes. Click **Sections** on the map, or type `SECTION` in Drafting.

Sections change nothing in the drawing. Lines are never cut at an edge, and the exported files are the same with and without sections.

- **Divide the area** divides the DA boundary into 2 to 50 parts of the same size. It replaces the sections that are there.
- **Split with a line** (scissors) divides one section along a line that you click on the map. The section keeps its name, person and notes on one side, and the other side is a new section with the same status.
- **Draw a section** makes one with the corners you click.
- **Opening** a section zooms to it and dims the rest. **Show only** hides everything outside.
- **Edit only inside** refuses edits that change anything outside. A line that crosses the edge can be edited up to it. Undo and redo always work. The lock is always on while the rest is hidden.

Viewers can see and open sections. Reviewers can also set the status. Editors can change everything, also while someone else is editing the lines. The Projects page shows how many sections of a drawing are done.

| Endpoint | Does |
| --- | --- |
| `GET /api/drawings/:id/sections` | The list, in order |
| `POST /api/drawings/:id/sections` | Makes changes together, all or none: `{ "add": [{ "name", "area", "color", … }], "change": [{ "id", … }], "remove": ["<id>"] }`. Returns the new list |

An area is a list of outlines, each a list of `[longitude, latitude]`, saved without rounding. Dividing and splitting happen in the browser (`src/modules/sections/lib/divide.ts`), and two parts share the exact points of the cut. The lock is one check in the editor's reducer that covers every tool, and one in the drafting rules, so that a command can say why it stopped. Both use `src/shared/lib/area.ts`.

### Notes, files and links

Click **Notes** on the map, or type `NOTE` in Drafting. A note is about the drawing, a section or a place on the map, and is open or resolved. Notes on the whole project, its files and its links are on the Projects page under **Notes and links**.

- **Screenshots.** Paste one into the note with Ctrl+V, or click **Screenshot of the map**. The browser asks first, and only the map is kept. Browsers allow this on `https` or on this PC only.
- **Files** are PNG, JPEG, WebP and GIF images and PDF files of up to 20 MB. The server looks at the content, not at the name.
- **Links** go to a web page or to another project.
- Reviewers can write notes and resolve any of them. Only the author or an owner of the project can change or delete one.
- Nothing here is exported.

| Endpoint | Does |
| --- | --- |
| `GET`, `POST /api/projects/:id/notes` | The list, or a new note: `{ "text", "drawing", "section", "point": [longitude, latitude] }`. Only `text` is required |
| `POST /api/projects/:id/notes/:note` | Changes one: `text`, `section`, `point`, `{ "resolved": true }` or `{ "removed": true }` |
| `GET`, `POST /api/projects/:id/files` | The list, or a new file: the bytes as the body, with `?name=…` and `&note=<id>` for a file of a note |
| `GET /api/projects/:id/files/:file`, `POST …/remove` | The file itself, or remove it |
| `GET`, `POST /api/projects/:id/links` | The list, or `{ "add": { "url" or "project", "description" } }` or `{ "remove": "<id>" }` |

The files are in `automation_tool/output/attachments` (`GEODRAFT_ATTACHMENTS`), each under its ID. Their names and details are in the database. Removing a file or a note hides it, and the file stays on disk.

### References

A reference shows the lines of another drawing underneath this one, faded and dashed, like an external reference in AutoCAD. Click **References** on the map, or type `XREF` in Drafting. The lines are placed by their coordinates and cannot be selected, snapped to or edited, and they are not in the exported files.

- A reference follows the **latest version** of the other drawing, or stays at one of its checkpoints. **Load again** gets edits made since it was loaded.
- Hiding one is only for you. Attaching, detaching and choosing the version are for everyone, and need Editor access.
- Someone who may not open the other drawing sees neither its lines nor its name.
- A drawing can have 20 references. The references of a referenced drawing are not shown.

| Endpoint | Does |
| --- | --- |
| `GET /api/drawings/:id/references` | The list |
| `POST /api/drawings/:id/references` | `{ "add": { "drawing", "checkpoint" } }`, `{ "change": { "id", "checkpoint" } }` or `{ "remove": "<id>" }`. `checkpoint` is null for the latest version |
| `GET /api/drawings/:id/references/:reference` | The lines |

### Saved drafts

A drawing has one draft, for everyone who may open its project. Nothing is sent while you drag. Half a second after a drop, the browser sends what changed, for example one vertex with its position before and after:

```json
{ "operationId": "1x9f2kq8ab:6", "operation": "translate", "baseRevision": 5, "changes": [
  { "type": "MOVE_VERTICES", "featureId": "plat_boc_edges:122", "vertices": [{ "id": "v3", "before": [-80.84012, 35.22959], "after": [-80.84010, 35.22960] }] } ] }
```

- `POST /api/drawings/:id/draft` takes `{ "transactions": [...] }`. The server applies them to the saved drawing and answers with the new `revision` and the `acknowledged` operation IDs. It saves nothing and answers 409 when `baseRevision` or any previous value does not match the saved drawing. An operation sent twice is saved once.
- `GET /api/drawings/:id/draft` returns `{ revision, savedAt, reverted, document }`. `document` is null until the first edit. `?revision=N` returns the drawing as it was then; revision 0 is what the engine extracted.
- Undo, redo and **Discard all edits** are edits too. The revision only goes up, so a result worked out on an older drawing can always be recognised (`lib/result-basis.ts`).
- Edits the server has not acknowledged stay in the browser's local storage under `geodraft:unsent@<person>:<drawing id>:<session>`, for each person apart, and are sent again, also after the page was closed.
- When the draft was changed in another window, the Edit tab keeps your drawing on screen, stops saving, and asks whether to save your drawing over the other one or to drop your latest edits. It never merges the two by itself.
- Whole drawings that older versions kept in the browser (`geodraft:draft:<run id>`) become the first saved edit when the run is opened.

The first drawing of a run has the id of the run, so `:id` is the run ID there. A copy has an id of its own.

### Database

Drawings are kept in PostgreSQL 17. `pnpm dev` starts it in Docker on `127.0.0.1:5434` (`compose.yaml`) and writes a random password to `.env` the first time. The server applies the numbered files in `server/database/migrations` when it starts. Never change a migration that others have; add the next number. The server does not start on a database that has a migration it does not know, so after switching to an older branch, restore a backup from before.

| Command | Does |
| --- | --- |
| `pnpm db:start`, `pnpm db:stop` | Start or stop the database. Stopping keeps the data |
| `pnpm db:backup [file]` | Save the database to a file, by default in `automation_tool/output/backups`, and the attached files to `<file>.files` beside it |
| `pnpm db:restore <file>` | Back up the present database, then replace it with the file and put back attached files that are missing |
| `pnpm db:export-drafts <folder>` | Write the edited drawings as files again |

A backup holds the edits and the attached files, not the engine's run files. Copy `automation_tool/output` for those.

To use another PostgreSQL server, set `DATABASE_URL` in `.env`. Then back it up with its own tools.

Drafts from before the database, `<run id>.jsonl` in `automation_tool/output/geodraft_drafts` (`GEODRAFT_DRAFTS`), are copied into it when the server starts, compared with the original and left where they are. A draft that cannot be copied is reported in the log, and its drawing does not open until that is solved. To go back to files, export the drafts to an empty folder, then set `GEODRAFT_DRAFT_STORAGE=files` and point `GEODRAFT_DRAFTS` to that folder.

The database tests use a database of their own, `geodraft_test`, and are skipped with a warning when PostgreSQL is not running.

Why editing and saving work this way, with measurements and known limits: [docs/stage-1-report.md](docs/stage-1-report.md).

### Admin settings

The **Admin** step switches drafting tools on or off for everyone on the server. A tool that is off is not on the toolbar and does not run from the command line, an alias or a shortcut. Undo, redo, save, save as copy, checkpoint, section, note, references, open and the Drafting settings button always stay on. Dragging a point of a selected line is not a tool, so it keeps working. When the settings cannot be read, every tool has its default.

By default the road editing tools, FILLET, VSNAP, LAYER, undo, redo, save, save as copy, checkpoint, section, note, references and open are on, and every other command is off. The defaults are in `shared/settings/tool-access.ts`. A new command is off until it is added there or switched on.

The road editing tools are the Edit step's own (`RoadEditingTools` and `EditorLayer`), shown on the Drafting step as well. Admin lists them under **Draw**, and their switches apply to Drafting only. There are no other commands for drawing lines. On the Drafting step they have the map's clicks and keys until a command starts, and get them back when it ends (`useRoadToolsActive`).

On the Drafting step the road tools are at the start of the toolbar above the map (`DraftingToolbar`), and the card in the left column appears only for a selected line or a tool's own controls. On the Edit step the card holds the tools too. It shows icons only (`IconButton`), so it stays small. Each button must have a `label`, which is its accessible name. There are no tooltips on the card, because they cover the map and the tools: the line under the icons names the button under the pointer, and otherwise the tool in use (`HoveredName`). The actions for a selected line appear only when one is selected. On the Drafting step the same column holds the inspector (`Inspector`) as tabs: Properties, Layers, Checks, References and Verify. LAYER (`LA`) or its toolbar button opens the Layers tab, and again goes back to the tab before it. There is no panel right of the map. The Edit and Drafting steps open with a narrower tool column (`TOOLS_WIDTH`) than the other steps, and the browser remembers its dragged width separately.

**Corner curves.** A selected curve has three green squares. The middle one changes the bend, the ones left and right of it shape each side (`shaped-curve.ts`). A shaped curve is stored as true arcs that meet without a kink, so it stays arcs in the DXF. Typing a radius makes it one arc again.

**BOC to ROW.** For a corner or cul-de-sac the tool finds the ROW line beside each straight approach, trims both to the curve and joins them at the gap they already have (`row-around-curve.ts`). When the two roads have different gaps, the gap changes smoothly along the curve. An exact offset has a sharp corner where a BOC bend is tighter than the gap. It stays, because the gap is a measurement and a rounded corner would lie further out. A ROW that misses the gap by more than 0.01 ft is refused. A ROW line that goes on past the corner is split there and keeps its other part. Another ROW line that met the corner is shortened or lengthened along its own direction to the new curve. Before a BOC is picked, the tool offers **Apply to all BOC curves**, which does this for every corner and cul-de-sac as one step (`row-for-all-curves.ts`).

**Detect BOC edits for ROW** is a switch in the Edit and Drafting column, on unless it was switched off in this browser. After a BOC corner or cul-de-sac edit it draws the ROW that would follow in cyan and asks. *Update ROW* applies it as one step, *Not now* leaves it until that curve is edited again. Nothing changes without an answer. Each road keeps its own gap, measured between its straight BOC and ROW lines. An edit that bends or moves a straight BOC line itself is not followed.

- `GET /api/settings/drafting-tools` returns what was chosen, such as `{ "tools": { "TRIM": true } }`. A tool that is not listed has its default.
- `POST /api/settings/drafting-tools` takes `{ "changes": { "TRIM": false, "MOVE": true } }`, changes only those tools and returns every choice.

The settings are in one SQLite file, `automation_tool/output/geodraft_settings.sqlite` (change it with `GEODRAFT_SETTINGS`). Each row of `tool_access` has a `scope`, which is always `all` today. When there are roles, a role is another scope.

Only admins can open Admin. The switches decide what the workbench offers and are not a security limit, because the draft API does not know which tool made an edit.

## Develop together

From this folder, run:

```powershell
pnpm install
pnpm dev
```

Open http://127.0.0.1:5173. This command starts Vite with browser hot reload, Fastify with server watch mode on port 4173, and the existing Python engine on port 8000. Vite forwards `/api/*` requests to Fastify. Ctrl+C stops the development processes.

The Python engine uses `automation_tool/.venv`, created by `uv sync` in that folder. Set `GEODRAFT_PYTHON` to an absolute interpreter path if yours lives elsewhere. To work component by component, use `pnpm dev:web`, `pnpm dev:api`, or `pnpm dev:engine` in separate terminals.

Run `pnpm build:wasm` once to enable the Rust worker, or rerun it after changing Rust code. The build needs Rust with the `wasm32-unknown-unknown` target. The TypeScript worker runs when the WASM asset is unavailable.

## Deploy web and API separately

```text
Browser / WebView → HTTPS ingress
                     ├── /, /assets/*, /geometry/* → React static deployment
                     └── /api/*                    → Fastify API → Python engine
```

1. **Web:** Run `pnpm install`, `pnpm build:wasm`, and `pnpm build:web`. Publish the contents of `dist/` at the root of a static site. Serve `.wasm` as `application/wasm`. The browser uses relative `/api` URLs, so the same build can move between environments.
2. **API:** Deploy the workbench source with Node 24+, run `pnpm install --prod` and `pnpm start:api`. API-only mode works without `dist/`. Run `pnpm check:api` in CI after a full `pnpm install`. The service provides `/health` internally.
3. **Ingress:** Route `/api/*` to Fastify while keeping the path and original `Host` header. Route web files to the static host. Use one public HTTPS origin, such as `https://geodraft.example.com`, and set `GEODRAFT_WEB_ORIGIN` to that value for Fastify.
4. **Engine:** Keep Python on its internal listener. Fastify needs HTTP access to the existing engine and read access to its saved runs. Set `GEODRAFT_ENGINE` and `GEODRAFT_RUNS` to the engine URL and shared run directory if the sibling defaults differ. Set `DATABASE_URL` to a PostgreSQL 17 database that you back up: it holds the engineers' edits. Set `GEODRAFT_SETTINGS` to the SQLite file for the [admin settings](#admin-settings), on a disk that is kept and backed up.

Fastify uses `GEODRAFT_API_HOST` and `GEODRAFT_API_PORT` for its listener (default `127.0.0.1:4173`). Set the host to the private service interface if ingress runs on a different machine. It starts on such an address only with [Microsoft sign-in](#people-and-projects). Durable run orchestration is still pending.

## Run the bundled build locally

Start the Python engine with `pnpm dev:engine` in one terminal. In another, run `pnpm build` and `pnpm start`, then open http://127.0.0.1:4173. Fastify serves both the compiled web files and the API in this mode.

Upload a WGS84 GeoJSON boundary or draw one on the map, set the AutoCAD coordinate system and units, then run Stage 1. Or open a drawing from **Projects**.

Under every basemap lies the drawing area (`CadBaseLayer`): a grid at round X and Y of the open run, with the values along the edges and the axes in the corner. Choose **XY grid** in the map options to work on it without a map. It also shows by itself where tiles cannot be loaded. Without a run it shows longitude and latitude, because X and Y come from the run. GRID and SNAP use the same X and Y. Grid lines are drawn as whole screen pixels (`pixelRuns`), so they stay sharp although the axes are turned a little; the size of a square is written in the corner.

The Satellite basemap uses Esri World Imagery by default. Check that its terms cover your use, or set `VITE_SATELLITE_TILE_URL` (and `VITE_SATELLITE_ATTRIBUTION`) at build time to use a licensed provider.

## Tests

```powershell
pnpm test
```

This runs the Vitest suite for the geometry helpers, curve smoothing, document operations, feature conversion, the editor reducer, the edit records and saved drafts, the snapping index, the clipping worker, the report view model, the engine-progress parser, the field, base point, DA corner and CAD helpers, and the Fastify controllers (runs excluded) driven with a fake engine. Run it from PowerShell or a regular terminal. In Git Bash on Windows, Vitest's default worker pools can fail to start.

The engine's export has its own tests: from `automation_tool`, run `.venv\Scripts\python.exe -m pytest tests/cad`.

## Rust benchmark

The browser worker clips mapped roads to the viewport for display. It starts the first time clipping is turned on, gets the roads once, and then only the bounds of each view. With Rust/WASM the roads stay in WASM memory. Python computes export geometry and resolves projections.

Run `pnpm bench` to compare Rust/WASM and TypeScript on 100,000 synthetic segments. Pass a saved road layer with `pnpm bench path/to/roads.geojson` to compare both kernels on an existing engine run. The benchmark checks coordinate parity. It times one view, including copying the result out of WASM memory, and separately loading the roads. Browser rendering and worker round-trip are separate measurements.

GeoPandas/Shapely clipping, pyproj geodesy, and OpenCV/NumPy imagery already call compiled native code. Profile a real workload and check output parity before migrating those operations.
