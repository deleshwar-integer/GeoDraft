# Smart Drafting

The **Drafting** step of GeoDraft Workbench: AutoCAD-style commands on the map, snapping, measuring, and checks that suggest corrections. Engineers use it to review and correct road edges, curb lines, centrelines, junctions, building outlines and the DA boundary.

| To find out | Read |
| --- | --- |
| How to review and correct a run | [Manual QC workflow](qc-workflow.md) |
| Which commands, keys and snap modes there are | [Commands and shortcuts](commands-and-shortcuts.md) |
| What the checks look for, what they suggest, and which rules an edit must pass | [Checks, corrections and rules](checks-and-corrections.md) |
| How the browser, the API and the engine talk to each other | [API](api.md) |
| What was tested, with results, and what is not covered | [Test results and known limits](test-results.md) |
| How it is built and which existing files changed | [Repository analysis and design](plan.md) |

## Switch it on or off

It is on unless `GEODRAFT_SMART_DRAFTING` is set to `off`, `0`, `false` or `no`. The Fastify API and the Python engine both read this variable, so set it for both and restart them. When it is off, the Drafting step is hidden, its API calls answer 404, and the other steps work as they did before.

## What it never does

- It never changes a saved run. Edits go to the run's [draft](../../README.md#saved-drafts).
- It never changes geometry because of a check. A correction needs a click, or the Automatic mode, which an engineer has to switch on and which only handles the problems ticked there.
- It never moves geometry because of unverified imagery.
- It never changes its own limits or rules from recorded decisions.
- It does not prove accuracy on the ground. Coordinates are kept and exported precisely, which is not the same as being in the right place.
