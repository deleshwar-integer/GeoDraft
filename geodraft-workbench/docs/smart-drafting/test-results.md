# Test results and known limits

Results from 16 December 2026.

## Automated tests

| Suite | Result |
| --- | --- |
| Whole workbench (`pnpm test`) | 676 passed in 66 files |
| of which Smart Drafting, browser and API | 231 passed in 16 files |
| TypeScript checks, web and server | no errors |
| Whole engine (`pytest`) | 384 passed |
| of which Smart Drafting | 75 passed |

Run only this module's tests:

```powershell
# in geodraft-workbench
npx vitest run src/modules/smart-drafting server/modules/smart-drafting
# in automation_tool
.venv\Scripts\python.exe -m pytest tests/smart_drafting
```

### What they cover

| Area | Examples |
| --- | --- |
| Coordinates | The browser's work frame matches pyproj to 1 µm. Drawing coordinates match the DXF projection. Unchanged vertices keep their exact stored coordinates. |
| Commands | Every alias in any case, the full fillet flow, cancel without a trace, undo and redo of one command at a time, typed coordinates in all forms |
| Snapping | Every mode, fixed order of preference, no flicker between candidates, screen distance kept apart from ground distance |
| Local edits | One vertex moves and the others stay exactly the same. Influence fades to zero at anchors. |
| Road width | A paired shift of 2 ft keeps a 20 ft width. Moving one edge of a verified road is refused. Bends and curves keep their width. |
| Curves | Fillets are tangent at 30 to 160 degrees. A radius that does not fit is refused. Arcs stay true arcs. |
| Safety | Roads that are only close are not joined. Bridges do not join roads below. Weak references never move geometry. Outdated suggestions are refused. |
| Keyboard | Text fields and dialogs keep all their keys. Every browser key has a second key. |
| Service | Bad requests are refused, saved runs stay unchanged, and the switch turns everything off. |

## DXF round trip

The check writes a DXF, reads it with ezdxf and compares every line with the drawing.

| | Saved run `c3171c1e`, EPSG:3435, US survey foot |
| --- | --- |
| Lines found in the DXF | 250 of 250 |
| True arcs (bulges) | 4 of 4 |
| Largest difference | 0.20 mm |
| Allowed difference | 1 mm |

Automated tests also cover dimensions, edited and removed building outlines, and arcs on closed lines.

This proves that the file holds the drawing. It does not measure accuracy on the ground. The file was not opened in AutoCAD itself.

## Browser check

Done in headless Chrome on copies of two saved runs, from opening the run to exporting the DXF: drawing, editing, snapping, measuring, grips, paired shift, checks with accept, adjust and reject, Automatic, Batch, references, the DXF check, all settings tabs, both themes, and saving and reopening a draft. With the switch off, the Drafting step is gone and the other steps work.

Measured on those runs:

- Checking a whole drawing of 250 lines took about 1 second and gave 282 findings.
- Batch over two runs gave 279 and 15 findings, of which 238 and 12 had a suggested correction.
- Automatic made 51 corrections in one undo step.
- Moving Oak Knoll Road 2 ft with `PAIRSHIFT` kept its width at 22.01 ftUS.

A snap on a drawing of 3,000 lines with 60,000 vertices takes less than 5 ms (automated test).

## Not tested

- Microsoft Edge, Firefox, and Chrome with a visible window. This matters most for the keys that browsers share.
- Touch and pen input
- Opening the exported file in AutoCAD
- Accuracy against survey control
- A drawing near the limit of 20,000 lines

## Known limits

**Accuracy**

- No result was validated against survey data, so no centimetre accuracy on the ground may be claimed. The millimetres in the status bar and the DXF check describe how well the software keeps coordinates.
- Good alignment with imagery proves nothing about position.
- Widths from map tags or assumptions are not verified, and nothing protects them.

**Corrections**

- Imagery without a stated accuracy only leads to manual QC. In the current Stage 2 results that is the usual case.
- A sharp corner only gets a suggested radius when a measured curve lies near it.
- Junction layouts are reported but not rebuilt.
- `PAIRSHIFT` moves road edges and the centreline. Right-of-way lines stay where they are.
- Decisions are recorded for reports. Nothing learns from them.

**Application**

- The map is still Leaflet, not MapLibre. See [the design](plan.md#where-the-requirements-and-the-repository-differ).
- Batch needs run IDs typed in, because no API lists the runs. A batch checks the lines as extracted, without your edits.
- Batch results are lost when the engine restarts. Download the CSV first.
- One request can hold 8 MiB, so a GeoPackage reference can be about 6 MB. Clip larger files to the DA.
- A run has one draft that everyone shares. When two people edit it, the later one is asked what to keep.
- Surfaces, junctions and dimensions that the engine calculated are left out of an edited export. Drafted dimensions are in it.
- Aliases, shortcuts, snap settings and limits are kept in the browser, for each computer separately.
- Reference quality texts and the batch CSV are always in metres. Everything else is in the drawing unit.
