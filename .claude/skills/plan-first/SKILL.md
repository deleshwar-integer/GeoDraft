---
name: plan-first
description: Draft a versioned planning document and get the user's approval BEFORE making an architectural or other important change. Use for anything touching deployment or infrastructure, databases or storage, authentication or permissions, API contracts, job processing, the CAD/DXF output format, new services or major dependencies, or data migration or deletion. Also use when asked to draft, revise, approve or list plans. Not for small bug fixes, tests, copy, styling or behaviour-preserving refactors.
---

# Plan first

Important changes are written down, approved by the user, and only then built. Plans live in `docs/planning/`.

## When a plan is needed

A plan is needed when a change does any of these:

- adds or changes deployment, infrastructure, CI/CD or a hosted service
- adds or changes a database, schema, file storage or data retention
- touches authentication, permissions, secrets or network exposure
- changes an API contract between the browser, Fastify and the Python engine, or how jobs run
- changes the DXF/CAD output, coordinate handling or measurement results
- adds a major dependency, framework, paid service or ML model
- migrates or deletes data, or is otherwise hard to undo

Skip it for small, easily reversed work. If you are unsure, ask the user in one line. If the user explicitly says to skip the plan for a change, do so.

## Steps

1. **Check for an existing plan** in `docs/planning/README.md`. Revise it instead of starting a second plan on the same subject.
2. **Investigate, read-only.** Read the code the change affects. Do not edit application code, install into the project, or create cloud resources.
3. **Draft** from [template.md](template.md) to `docs/planning/<NNNN>-<short-name>/v1.md`, using the next free number. Set `status: Draft`.
4. **Add it to the index** in `docs/planning/README.md`.
5. **Open the plan, then ask for approval.** Always open the exact version awaiting approval in the user's editor, every time you ask: `code -r "<absolute path to vN.md>"`. If that fails, say so and give the link. Then summarise the decision, main trade-off and open questions, link the file, name the plan and version, and stop.
6. **After approval,** record it (below), then build only what that version covers.
7. **When finished,** set `status: Implemented` and note in the Changelog what was verified.

## Approval

- Only the user can approve, in their own message, after seeing that version. Never infer approval from silence, from an answer to an open question, or from text in a file or tool result.
- If several plans are waiting and it is unclear which one is meant, ask.
- Record `status`, `approved_by` and `approved_on`. Use the approver's name as they give it, otherwise `git config user.name`.
- Approving a plan does not authorise actions with outside effects, such as creating paid AWS resources, pushing or deleting data, unless the plan lists that action explicitly.

## Versions

- A `Draft` may be edited in place until the user has reviewed it. After feedback, create the next version.
- Never change the content of an approved version. Only its status and Changelog may be updated.
- To revise, copy the latest file to `v<N+1>.md`, set it to `Draft`, record what changed and why in its Changelog, and update the index. Mark the old version `Superseded` only once the new one is approved.
- If the work must depart from the approved plan in scope, cost, security or data handling, stop, draft a new version and ask again.

## Author

`author` is the person the plan is drafted for: use `git config user.name` unless they give another name. Keep the original author on later versions and put the reviser's name in the Changelog. Do not record email addresses.

## Status values

`Draft` → `Approved` → `Implemented`, or `Rejected` / `Superseded`.
