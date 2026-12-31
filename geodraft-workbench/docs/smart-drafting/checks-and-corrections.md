# Checks, corrections and rules

The checks are deterministic. The same drawing, references and settings give the same findings, with the same IDs. No trained model is involved.

## From problem to correction

Distances are the limits at the start. They can be changed under Drafting settings, **Checks**.

| Problem | Found when | Usual strategy | Automatic |
| --- | --- | --- | --- |
| Disconnected endpoint | Two line ends are up to 0.9 m apart | Smart endpoint snap | yes |
| Near-miss junction | An end stops up to 0.9 m beside another line | Vertex-to-segment correction | |
| Overshoot | An end runs up to 3 m past the line it meets | Smart trim | |
| Undershoot | An end stops up to 3 m short of the line ahead | Smart extend | |
| Duplicate vertices | Vertices are 5 mm apart or less | Controlled simplification | yes |
| Duplicate line | A line lies on another one of the same layer, within 5 mm | Smart trim | yes |
| Unnecessary vertices | At least 3 vertices, and a quarter of the line, can go without moving it more than 1 cm | Controlled simplification | yes |
| Too few curve vertices | The chords miss the curve by more than 0.1 m | Adaptive densification | |
| Vertex out of place | One vertex is more than 0.15 m off the line around it | Local vertex snap | |
| Several vertices out of place | The same for neighbouring vertices | Weighted local deformation | |
| Sharp corner | A curb turns more than 25 degrees at one vertex | Smart fillet | |
| Line crosses itself | The line makes a loop | Smart trim, for loops up to 3 m | |
| Road edges cross | Two edges of one road cross away from their ends | Manual QC | |
| Curve does not meet its straight smoothly | An arc meets its straight at more than 2 degrees | Tangency correction | |
| Width differs from the verified width | The difference is more than 0.06 m | Smart alignment | |
| Width differs inside a junction | The same, close to another road | Manual QC | |
| Centreline is not in the middle | It is more than 0.15 m off the middle of the road edges | Smart alignment | |
| Edge is not parallel | A road without a verified width changes width by more than 0.18 m | Smart alignment | |
| Road is displaced, width is correct | Both edges are the same distance from the reference | Paired BOC correction | |
| Whole edge is displaced | Nearly the whole edge has one offset from the reference | Controlled segment translation | |
| Edge differs from the reference | Part of an edge, or a surveyed point, is more than 0.15 m off | Smart alignment | |
| Reference is uncertain | The reference is weak, or its offsets scatter too much | Manual QC | |
| Reference quality is low | The reference is graded weak or rejected | Manual QC | |
| Reference is hidden or unclear | Less than half of the edge is visible, or shadow or plants cover over 30 percent | Manual QC | |

"Usual" is where the engine starts. It builds several corrections where it can and checks them all, so another strategy may win. For example, a disconnected endpoint may be better solved by carrying both lines on to where they cross, and a road that jogs is corrected as a pair even though the problem is a vertex on its centreline.

### Lines are not joined only because they are close

Two lines may join when they belong to the same road, when the extraction found a junction between their roads, when one is a corner arc, or when a line has no road at all. Otherwise the finding says so and goes to manual QC. Lines on different levels (bridges) and curb and right-of-way lines never join each other.

### Curves need evidence

A fillet takes its radius from a measured curve near the corner. Without one there is no suggestion, because a standard radius would be a guess. `FILLET` accepts any radius you know.

## How one correction is chosen

A correction that breaks a rule is out. From the rest, the engine takes the first by this order:

1. It brings the line within the position limit.
2. Its evidence is stronger: verified, then the drawing itself, then usable references.
3. It changes the width less.
4. It moves the line less.
5. It changes fewer vertices.

When no correction passes, the original geometry stays and the finding goes to manual QC with the reason.

## Verified widths

| Source | Verified |
| --- | --- |
| Field survey widths (`plat_width_dimensions`) | yes |
| `survey_width`, `station_measured` | yes |
| `mapped` (OSM or Overture width tag) | no |
| `assumed`, `estimated` | no |

Between two survey points the verified width is interpolated. An edit that brings a wrong width closer to the verified one is allowed.

## Rules for every edit

Commands, grips and suggestions all go through these rules in the browser. The engine checks its own suggestions with matching rules first.

| Rule | At the start | Can be changed |
| --- | --- | --- |
| Locked layers | Block | no |
| Locked vertices | Block | no |
| Valid coordinates | Block | no |
| Valid arc radius (0.3 m or more) | Block | only the value |
| Outlines stay closed, and the DA boundary stays | Block | no |
| No change outside the correction area | Block | no |
| No change outside the open section, while it is locked | Block | no |
| Verified road width (0.03 m tolerance) | Block | yes |
| Largest correction (1.524 m, 5 ft) | Block | yes |
| No self-crossing | Block | yes |
| Shortest segment (0.02 m) | Block | yes |
| Joined ends stay joined | Warn | yes |
| Stay inside the DA boundary | Warn | yes |
| Smooth joins stay smooth | Warn | yes |
| Square corners stay square | Warn | yes |
| Line ends stay in place | Off | yes |
| Parallel pieces stay parallel | Off | yes |

"Largest correction" applies to calculated corrections. Free drafting with `MOVE` or a grip may go further. Trimming, extending and filleting move line ends on purpose, so they have their own limits.

After every edit the workbench reports the largest movement, the change in length and width, and the number of changed vertices.

## Records

Each decision is written to `automation_tool/output/smart_drafting/<run id>/feedback.jsonl` with the numbers the engineer saw. The **Verify** tab adds them up. They are for reports. Nothing reads them to change a limit, a rule or a suggestion.

The geometry before and after each edit is in the [draft journal](../../README.md#saved-drafts) of the run.
