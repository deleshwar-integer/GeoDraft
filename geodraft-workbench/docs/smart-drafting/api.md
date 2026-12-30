# API

The browser calls Fastify, which checks the IDs and passes the request to the Python engine. Lengths are in metres and coordinates are WGS84 `[longitude, latitude]`, unless a field says otherwise. Errors are `{ "error": "text" }`.

| Method and path | Purpose |
| --- | --- |
| `GET /api/drafting/config` | `{ "enabled": true }`. Fastify answers this itself. |
| `GET /api/runs/:id/drafting/context` | Coordinates, verified widths, references, limits and names for one run |
| `POST /api/runs/:id/drafting/analyze` | Check lines and suggest corrections |
| `POST /api/runs/:id/drafting/references` | Add a reference |
| `POST /api/runs/:id/drafting/references/remove` | Remove one: `{ "id": "…" }` |
| `GET /api/runs/:id/drafting/feedback` | Decisions so far |
| `POST /api/runs/:id/drafting/feedback` | Record a decision |
| `POST /api/runs/:id/drafting/verify-dxf` | Write the draft to a DXF in memory, read it back and compare |
| `POST /api/drafting/batch` | Start a batch analysis. Answers 202. |
| `GET /api/drafting/batch/:id` | Its progress |
| `POST /api/drafting/batch/:id/cancel` | Stop it after the current run |
| `GET /api/drafting/batch/:id/report.csv` | All findings as CSV |

Run and batch IDs are 32 hexadecimal characters. With the switch off, every path except `config` answers 404.

The TypeScript types are in `src/modules/smart-drafting/api/drafting-api.ts`.

## Context

| Field | Meaning |
| --- | --- |
| `origin`, `grid_angle` | The work frame: a transverse Mercator projection centred on the DA, turned to the drawing grid |
| `drawing` | Polynomials between the work frame and the DXF coordinates, with the CRS, the unit and the largest measured error. `null` when they could not be verified |
| `boundary` | Outline of the DA |
| `verified_widths` | Field widths with place, kind (`BOC`, `ROW`, `EOC`) and source |
| `points` | Survey points and calculated checkpoints |
| `sources` | References with their lines, points and quality grade |
| `conditions`, `strategies`, `usual_strategies`, `automatic_conditions` | Names and mapping |
| `settings`, `limits` | Starting limits, and the range for each |

## Analyze

```json
{
  "revision": 12,
  "lines": [{ "id": "l4", "layer": "plat_boc_edges", "points": [[-87.9061, 42.4313], [-87.9058, 42.4313]], "properties": { "road": "Elm Street" } }],
  "area": [-87.91, 42.43, -87.90, 42.44],
  "types": ["disconnected_endpoint", "overshoot"],
  "settings": { "endpoint_gap_m": 0.9 }
}
```

`area`, `types` and `settings` are optional. The answer repeats `revision`, so the browser can tell when the drawing has changed since.

Each item in `conditions` has `id`, `type`, `severity`, `message`, `line_ids`, `at`, `measurements`, `evidence`, `strategy`, `automatic`, `explanation` and `candidates`. Each candidate has `strategy`, `reason`, `valid`, `chosen`, `violations`, `parameters`, `metrics` and `changes`. A change is either `{ "line_id", "points", "arcs" }` or `{ "line_id", "remove": true }`.

The call changes nothing on the server.

## References

```json
{ "name": "Control points 2026", "kind": "survey", "accuracy_m": 0.02, "format": "points", "approved": true, "licence": "Own survey",
  "data": [{ "x": 1084512.5, "y": 1957230.1, "label": "CP 1" }, { "lat": 42.4314, "lng": -87.9062 }] }
```

| Field | Values |
| --- | --- |
| `kind` | `survey`, `reference`, `derived` |
| `format` | `points`, `geojson` (add `crs` when it is not WGS84), `gpkg` (Base64, with an optional `layer`) |
| `approved` | Must be `true`: the engineer confirms that the data may be used |

Data that is nowhere near the DA is refused, because the coordinate system is then usually wrong. A GeoPackage without a coordinate system is refused too.

## DXF check

The body is the same as for `manual-draft`: `{ "layers": {…}, "drafting": […] }`. The answer has `passed`, `lines`, `matched`, `arcs_expected`, `arcs_found`, `dimensions`, `max_difference_m`, `tolerance_m` (0.001), `skipped_layers`, `problems`, `unit` and `crs`.

## Export

`POST /api/runs/:id/manual-draft` takes one new optional field, `drafting`. It lists edited building outlines, the DA boundary and drafted dimensions:

```json
{ "id": "dimension:1", "layer": "drafted_dimensions", "points": [[…], […], […], […]], "properties": {} }
```

`layer` is `engineering_buildings`, `boundary` or `drafted_dimensions`. `"removed": true` leaves an extracted building out. Buildings are only in the file when the request has `"all_layers": true`. Without it, the export has parcels, the DA boundary, ROW, BOC, EOP, their measurements, and drawn lines and dimensions. The DXF check takes the same field and lists the layers it skipped in `skipped_layers`.

## Batch

`{ "runs": ["…"], "types": […], "settings": {…} }`. One batch runs at a time, and a second one gets 409. The last 10 batches are kept in memory and are gone after a restart of the engine.

## Limits

| Limit | Value |
| --- | --- |
| Request size | 8 MiB, as for the export. A GeoPackage sent as Base64 can be about 6 MB |
| Lines and vertices in one analysis | 20,000 and 500,000 |
| References for a run | 20, each with up to 5,000 features and 100,000 vertices |
| Runs in a batch | 100 |
| Time for an analysis or a DXF check | 180 seconds |

## Files

References and decisions are in `automation_tool/output/smart_drafting/<run id>/`. Saved runs are never written to.
