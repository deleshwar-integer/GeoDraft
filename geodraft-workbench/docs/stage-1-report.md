# Stage 1 report: faster editing, safer saving

GeoDraft Workbench, 16 December 2026.

## Summary

- **The slow editing steps now depend much less on drawing size.** Snapping looks only near the cursor, and tools calculate only the lines they can change. On a drawing of 98,000 vertices, the draw tool's response to a mouse move fell from 17 ms to 2.2 ms. Moving 500 lines together fell from 1,354 ms to 5 ms.
- **Edits are now saved on the server**, as records of about 270 bytes. Before, the browser rewrote the whole drawing into its own storage after every edit, and that failed from 98,000 vertices on.
- **Exports are unchanged.** The data sent for a DXF export is identical for 38 saved runs, before and after 1,026 edits. All automated tests pass.
- **One thing became slightly slower:** confirming a single-vertex edit takes 4.1 ms instead of 2.8 ms at 98,000 vertices, because the edit is now also recorded.
- **One behaviour changed:** a run has one draft, shared by everyone who uses that server. Before, each browser had its own.

Dragging a single vertex was already smooth and still is: about 60 frames per second in both versions at every size. It now draws a quarter as many lines, but takes about the same time except on the largest drawing.

The largest saved run today has 2,735 vertices. At that size the old code was already quick; the gains matter for larger projects. The 10,000 to 506,000 vertex drawings in this report are synthetic.

## A. How it worked before

The specification assumed MapLibre. The workbench uses **Leaflet 1.9.4** with canvas rendering, and this stage keeps it.

| Question | Before this stage |
| --- | --- |
| Loading | The browser fetched one GeoJSON file per engine layer through Node when the layer was switched on |
| Where geometry lived | One immutable document in a React reducer. Unchanged lines were already shared between versions |
| Dragging | Leaflet markers changed the line on the map directly. React did not render and no request was sent |
| Saving | The whole document went into the browser's local storage 0.8 s after an edit. The server never had it |
| Undo and redo | Up to 100 earlier documents |
| Versions | None |
| WebAssembly | One use: clipping mapped roads to the view, already inside a Web Worker |
| Node and Python | Node forwards extraction, previews and export to the Python engine over HTTP and serves its result files |

Some problems the specification asked about did not exist: requests while dragging, React renders while dragging, and repeated WebAssembly start-up. Nothing was built for them.

## B. Problems found

File names are under `src/modules/`. Line numbers are those of the original code. Times are for 98,000 vertices unless stated.

| # | Problem | Where | Evidence |
| --- | --- | --- | --- |
| 1 | Snapping measured the distance to every vertex of the drawing, on every mouse move of the draw tool | `editor/lib/snap-vertex.ts:20` | 17 ms per mouse move, 56 ms at 506,000 |
| 2 | A dragged line shared one canvas with all others, so each move redrew its neighbours | `editor/hooks/useVertexHandles.ts:109` | 429 strokes for 90 moves |
| 3 | Three kinds of drag recalculated the whole drawing on each move: points mode, green squares, black dots | `useVertexHandles.ts:116`, `useLocalEdgeHandles.ts:46` | 5.6, 3.2 and 8.6 ms per move; 42, 23 and 64 ms at 506,000 |
| 4 | Picking a road to shift compared its edges with every other edge, segment by segment | `editor/lib/road-section-shift.ts:112` | 551 ms; 6.3 s at 506,000 |
| 5 | Moving several lines copied the table of all lines once per moved line | `editor/lib/document-ops.ts:56` | 1,348 ms for 500 lines; 9.1 s at 506,000 |
| 6 | Every edit rewrote the whole drawing into browser storage | `editor/lib/draft-storage.ts:30` | 5.4 million characters per edit. The browser refused it, so nothing was kept |
| 7 | Undo kept a table of all lines for every step | `editor/state/editor-reducer.ts:161` | 9.9 MB for 50 edits; 75 MB at 506,000 |
| 8 | Clipping sent all road segments to the worker for every view | `viewport-clip/lib/road-clipper.ts:42` | 2.8 MB for 5 pans; 14.4 MB at 506,000 |
| 9 | Edits had no revision, so nothing could tell that a result was out of date or that two windows disagreed | whole editor | No version field existed |

The review also found five faults that were not about speed:

- **Escape during a drag** left the line displaced on screen and no longer clickable, and dropped the selection.
- **After reopening a run with edits**, no line could be selected. Which layer loaded first decided which canvas was on top. On a first open it also happened at times: 2 of 7 opens of one test drawing.
- **Edits made during an export** were marked as exported although the file did not contain them.
- **Drawing a line before its layer had loaded** hid the engine's lines of that layer.
- **A failed clipping worker** was never reported or restarted.

All five are fixed.

## C. What was changed

### 1. Dragging draws on its own canvas

- **Problem:** 2 and 3.
- **Solution:** During a drag the moving lines are drawn on a separate, empty canvas and the originals are hidden. The preview works on a small document holding only the lines that can change. However many mouse events arrive, it draws once per frame.
- **Escape** now restores the drawing exactly. An edit is confirmed only on drop.
- **Files:** `editor/map/` (`drag-lifecycle.ts`, `drag-preview.ts`, `panes.ts`), `editor/lib/editing-scope.ts`, and the drag hooks in `editor/hooks/`.

### 2. A spatial index finds nearby lines

- **Problem:** 1.
- **Solution:** An R-tree (the `rbush` package) holds the bounding box of every 16 segments. A search converts the 8-pixel snap radius to map units at the current zoom, asks the index for lines in that box, and measures exact distances only on those.
- After an edit only the changed lines are replaced in the index, 0.1 s after the edit is drawn.
- A test compares the index with a search of the whole drawing over random edits. The results are the same.
- **Files:** `editor/lib/line-index.ts`, `editor/lib/snap-vertex.ts`.

### 3. Lines that cannot matter are skipped

- **Problem:** 4 and 5.
- **Solution:** Road shift compares bounding boxes first and looks at segments only where they meet. Moving many lines copies the line table once. On 2,116 picks and 382 shifts the road shift gave exactly the original's results.
- **Files:** `editor/lib/road-section-shift.ts`, `editor/lib/document-ops.ts`.

### 4. Only the change is recorded, sent and undone

- **Problem:** 6, 7 and 9.
- **Solution:** Each confirmed edit becomes one transaction: an operation ID, the revision it was made on, and the values before and after. The same record serves saving, undo and redo.
- **The server checks every edit** against its own copy, using the same code as the browser. A wrong revision or previous value is refused with 409 and nothing is saved. An edit sent twice is saved once.
- **Storage** is one append-only file per run. An edit is acknowledged only after it is on disk.
- **If the server does not answer**, the edit stays in the browser, the panel says so, and it is sent again later, also after the page was closed.
- **If another window changed the draft**, the drawing on screen stays, saving stops, and the engineer chooses which one to keep. Nothing is merged automatically.
- **Files:** `shared/draft/`, `server/modules/drafts/`, `editor/state/` (`history.ts`, `open-draft.ts`, `useDraftSaving.ts`), `editor/lib/draft-storage.ts`. The README section "Saved drafts" describes the API and file format.

### 5. Out-of-date results are recognised

- **Problem:** 9.
- **Solution:** Every line carries the revision that last changed it, and revisions never go down, even on undo. A slow operation notes what it started from (`basisOf`) and checks it before its result is used (`checkResult`). Lines being dragged count as changed too.
- Export uses this now. The check is ready for Python or worker results that would change geometry; no such operation exists in this editor yet.
- **File:** `editor/lib/result-basis.ts`.

### 6. The worker keeps the roads in memory

- **Problem:** 8.
- **Solution:** The roads are copied into WebAssembly memory once. After that, each view sends only its four bounds. The memory is reused for the next run and released when the roads change or the run closes.
- The worker starts when clipping is first used and stays. If it fails it is restarted, at most twice in a row, and then the failure is shown. Messages have types on both sides.
- **Files:** `viewport-clip/lib/` (`road-clipper.ts`, `clip-worker.ts`, `clip-messages.ts`, `segment-store.ts`), `wasm/src/lib.rs`.

### Considered and not done

- **Moving editing calculations to a worker or WebAssembly:** each now takes well under a millisecond per mouse move, so sending it to a worker would add delay.
- **Binary messages and automatic merging:** no measurement called for them.

## D. Architecture now

```text
Browser
  React panels ──> editor reducer: the working drawing, its revision, undo steps
                      │                                │
                      │ confirmed edits                │ drawing
                      ▼                                ▼
                   draft saving                     Leaflet map, bottom to top
                      │                                1 read-only layers
                      │                                2 saved lines        (own canvas)
                      │                                3 lines being moved  (own canvas)
                      │                                4 handles and snap markers
                      │                                       ▲
                      │       spatial index ── nearby lines ──┘
                      │
                      │       clipping worker: road segments in WebAssembly memory
                      │         in: the roads once, then bounds   out: visible parts
──────────────────────┼─────────────────────────────────────────────────────────────
Node (Fastify)        ▼
  drafts module: checks each edit, one at a time per run ──> <run id>.jsonl
  other modules ──> Python engine: extraction, previews, checks, DXF export
```

| Part | Owns |
| --- | --- |
| Browser | The drawing on screen and unfinished drags |
| Clipping worker | A read-only copy of the mapped roads, numbered so that old answers are ignored |
| Node | The saved draft: checks, order and storage |
| Python | Extraction results and exports. It never writes to a draft |
| Draft file | The confirmed drawing |

## E. Code structure

| Folder | Responsibility |
| --- | --- |
| `shared/draft/` (new) | Drawing format, transactions, applying and reversing them. Used by browser and server |
| `server/modules/drafts/` (new) | Draft routes, input checks, the file per run |
| `src/modules/editor/lib/` | Geometry functions without React or the map. New: index, editing scope, result check |
| `src/modules/editor/map/` (new) | What all drags share: steps of a drag, preview canvas, layer order |
| `src/modules/editor/state/` | Reducer. New: history, opening and saving drafts |
| `src/modules/editor/hooks/` | One hook per tool, connecting the map to the reducer |
| `src/modules/viewport-clip/lib/` | Clipping in the worker. `wasm-kernel.ts` was replaced by `segment-store.ts` |

New code uses the names "GeoDraft" and "draft". Existing names containing "CAD" were left alone, because the specification rules out unrelated renaming.

## F. Measurements

**Method.** Both versions were built for production and run in turn in Chrome on the same laptop, three times each; the tables show the median. Map tiles were blank and the Python engine was replaced by a stub. Counts and byte sizes were the same in every run. Times vary between runs, sometimes by a factor of two, so read small differences as equal. One run of the original was repeated because no line could be selected (see section B). The new version was measured with the saved-curve and most Smart Drafting code that others added the same evening.

### In the browser

Original → now.

| Measure | 10,890 vertices | 51,840 | 98,010 | 506,250 |
| --- | --- | --- | --- | --- |
| Requests and React renders during a drag | 0 → 0 | 0 → 0 | 0 → 0 | 0 → 0 |
| Lines drawn during 90 drag moves | 406 → 93 | 268 → 92 | 429 → 93 | 398 → 93 |
| Browser work per drag move, ms | 4.6 → 7.3 | 5.8 → 6.5 | 5.5 → 6.4 | 14 → 11 |
| Draw tool, response to a mouse move, ms (95th percentile) | 3.7 → 1.0 | 11 → 2.7 | 17 → 2.2 | 56 → 11 |
| Dropping a vertex, longest pause, ms | 7.7 → 11 | 27 → 12 | 31 → 17 | 128 → 71 |
| Undo, longest pause, ms | 10 → 3.9 | 23 → 5.7 | 34 → 26 | 130 → 78 |
| Written to browser storage per edit, characters | 0.6 million → 266 | 2.9 million → 268 | 5.4 million → 268 | 28.3 million → 267 |
| Memory kept for 50 edits, MB | 1.6 → 0.5 | 9.8 → 0.5 | 9.9 → 0.5 | 75.5 → 0.5 |
| Memory after opening, MB | 15 → 16 | 35 → 37 | 59 → 63 | 275 → 288 |
| Sent to the clipping worker for 5 pans | 0.3 MB → 0 | 1.5 MB → 0 | 2.8 MB → 0 | 14.4 MB → 0 |

Browser work per drag move is about equal at the first three sizes. The index and the edit records make the drawing 1 to 13 MB larger in memory after opening.

### Single functions, in milliseconds

Mean of two medians, original → now.

| Operation | 10,890 | 51,840 | 98,010 | 506,250 |
| --- | --- | --- | --- | --- |
| Move 500 lines together | 103 → 2.0 | 717 → 3.5 | 1,348 → 5.4 | 9,073 → 30 |
| Pick a road to shift | 21 → 2.4 | 201 → 11 | 551 → 23 | 6,256 → 115 |
| Points mode, per move | 0.47 → 0.01 | 2.9 → 0.01 | 5.6 → 0.01 | 42 → 0.01 |
| Green square, per move | 0.41 → 0.14 | 1.9 → 0.27 | 3.2 → 0.08 | 23 → 0.12 |
| Black dot, per move | 1.1 → 0.32 | 4.8 → 0.32 | 8.6 → 0.33 | 64 → 0.28 |
| Apply a road shift | 5.5 → 6.0 | 23 → 20 | 43 → 35 | 275 → 222 |
| **Confirm one vertex edit** | **0.21 → 0.61** | **1.4 → 2.2** | **2.8 → 4.1** | **21 → 30** |
| Turn the whole drawing into text, once per edit | 2.5 → none | 11 → none | 22 → none | 124 → none |

Confirming an edit is the one operation that got slower. The whole-drawing save that used to follow each edit is gone and cost more than the difference.

### Clipping 100,000 segments

Rust/WebAssembly takes 3.2 ms and TypeScript 4.7 ms. Loading the segments takes 0.3 ms, once.

### Memory over repeated use

Eight rounds of opening a run, editing, undoing, clipping and closing it: the original used 14.8 MB after the first round and 15.8 MB after the eighth; the new version 16.1 MB after the first round and 17.2 MB after the eighth. Both level off. One worker was started in total and no errors occurred.

## G. Tests

| Check | Result |
| --- | --- |
| Workbench tests (Vitest) | 676 of 676 pass |
| Type checks, web and server | No errors |
| Python engine tests | 384 of 384 pass |
| Saving and dragging in Chrome, with the server stopped, restarted and used from two windows | 23 of 23 pass |
| Export data, original against new, for 38 saved runs and 1,026 edits | Identical |
| Opening the extracted drawing of 38 saved runs through the new route | All open; nothing written |
| Road shift, original against new, 2,116 picks and 382 shifts | Identical |

The specification's thirteen acceptance criteria:

| Criterion | Shown by |
| --- | --- |
| 1. A moved vertex leaves others alone | Transaction tests; 283-byte edit |
| 2. No requests while moving | Browser check; 0 requests in all drags |
| 3. No unrelated redraws | Stroke counts above |
| 4. Index finds the right lines | Comparison with a full search |
| 5. Heavy work does not block | Clipping in a worker; longest tasks above |
| 6. Worker and WebAssembly start once | One worker in every run |
| 7. Memory reused safely | Worker tests with growing and shrinking data |
| 8. Small edits send little | About 270 bytes |
| 9. Old results cannot overwrite | Server refuses them; result check tests |
| 10. Undo and redo stay consistent | Random edits applied, undone and compared |
| 11. Resources are released | Memory rounds above |
| 12. Extraction, imagery and DXF still work | Python tests; identical export data. No new extraction was run |
| 13. Readable code | For your review |

Two faults were found and fixed during these final checks:

- A first save cut off halfway, for example by a power failure, would have made that draft impossible to open.
- A newer feature in the same folder, saved curves, had made moving many lines slow again (1,352 ms). It is back to 5 ms, with identical results on 300 random drawings.

## H. Limits

- **Real projects this large have not been tested.** The large drawings are synthetic.
- **Drafts are shared without user names or locks.** Two people editing one run at once will be asked to choose a drawing, not helped to combine them.
- **One server process per drafts folder.** Running several needs a database or file locking.
- **Draft files only grow.** Opening a draft replays all its edits. Typical edits are about 300 bytes, so this will take very long editing to matter.
- **Applying a road shift** still depends on drawing size (222 ms at 506,000 vertices).
- **Export sends the whole drawing** and is limited to 8 MB, as before. Very large drawings cannot be exported in one request.
- **A saved curve joined to a dragged line** follows on drop, not during the drag.
- **The test suite can time out on a busy computer.** `node node_modules/vitest/vitest.mjs run --maxWorkers=4` avoids it.

After updating another copy of the project, run `pnpm install` (new package `rbush`) and `pnpm build:wasm`. With an old WebAssembly file, clipping still works but uses TypeScript.

## I. Ready for the next stage

A new tool needs three things, all in place:

1. **A function** that takes a drawing and returns a changed one. Committing it through `commit-document` gives saving, undo, redo and conflict checks.
2. **`trackDrag` and the preview canvas** if it has handles. Escape, one update per frame and cleanup are included.
3. **`basisOf` and `checkResult`** if it waits for Python or a worker. A proposed correction is then an ordinary edit that the engineer can undo.

Two features added to the same folder since then already work this way: the saved-curve handles use the shared drag and index code, and Smart Drafting commits its edits through `commit-document`.
