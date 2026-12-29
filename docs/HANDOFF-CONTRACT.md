# Handoff contract v3 (legacy v1 readable)

bikinpakeai is spec-first and agent-agnostic: Planning, Tasks, and Design
produce an approved spec, and an external coding agent (Pi, Claude Code,
Codex, or OpenCode) implements it in a real repository. The Development
stage exports the handoff; the agent replies with a result file that
Development/Testing import (M1 Task 4).

## Files

| File | Direction | Purpose |
| --- | --- | --- |
| `handoff.md` | bikinpakeai → agent | Human/agent-readable prompt: plan, tasks, design, run binding, instructions. |
| `bikinpakeai-handoff.v3.json` | bikinpakeai → agent | Machine contract with approved intent, stable task ids, and run binding. |
| `bikinpakeai-result.v3.json` | agent → bikinpakeai | What was actually done, echoing the run binding, with verification evidence. |
| `bikinpakeai-handoff.v1.json` / `bikinpakeai-result.v1.json` | legacy | Pre-v3 files: readable as historical evidence only (below). |

Historical example artifacts live in [`examples/`](../examples/). Export a
fresh handoff from Development to exercise current intent binding.

## Run contract v3 (M3 PR #16)

v1 identified only the specification (`ctxId`). v3 additionally binds
one execution attempt, so a stale or replayed result from an earlier
run of the same spec cannot satisfy the current run:

```jsonc
// in bikinpakeai-handoff.v3.json (schemaVersion: 3)
"run": {
  "runId": "run-<uuid>",        // unique per export, immutable
  "projectId": "klinik-gigi",   // slug id for now (= project.id)
  "repositoryId": null,         // bridge-observed repo id, or null
  "specDigest": "sha256:<hex>", // canonical spec (same object ctxId hashes)
  "handoffDigest": "sha256:<hex>", // canonical handoff content,
                                // excluding exportedAt + this field
  "baseCommit": null,           // bridge-observed HEAD at export, or
                                // explicit null (unknown / new repo)
  "createdAt": "2026-12-15T00:00:00.000Z"
}
```

The agent echoes the binding in `bikinpakeai-result.v3.json`
(`schemaVersion: 3`) and reports the revision it produced:

```jsonc
"run": {
  "runId": "run-<uuid>",        // copied from the handoff
  "specDigest": "sha256:<hex>", // copied
  "handoffDigest": "sha256:<hex>", // copied
  "baseCommit": null,           // copied (explicit null stays null)
  "headCommit": "0123…cdef"     // commit produced, or null if uncommitted
}
```

Rules:

- Digests are SHA-256 over canonical JSON (sorted keys), computed
  synchronously (`src/run-contract.ts`). `validateHandoff` recomputes
  both digests: a tampered or hand-edited v3 handoff is rejected.
- `plan.approvedIntent` includes approved requirements (including notes),
  flows (including steps), and inclusion/exclusion decisions for scope.
  Both JSON and Markdown carry this intent separately from editable tasks.
  A note, step, or scope change therefore changes `ctxId`, `specDigest`,
  and `handoffDigest` even when reviewed task text is unchanged. Results
  bind the intent through the echoed digests; they do not repeat the plan.
- A result can only report task IDs from that handoff's board and
  implementation checklist. App import, CLI pair validation, and MCP
  binding reject unknown IDs even when every echoed binding field matches.
  Board and implementation IDs must be unique across both lists; a
  board task cannot claim an implementation checkbox by sharing its ID.
- Restoring a project backup preserves the original result as history.
  Before it can count as current evidence, the workspace rechecks task
  IDs and the complete active export binding, including the handoff digest
  and explicit base commit. A failed recheck cannot establish readiness.
- `headCommit` is null exactly when `commit` is null, and equals
  `commit.sha` when both are present. `baseCommit`/`headCommit` are
  7–40 hex chars or explicit `null` — omitting them is invalid.
- Import binding: a v3 result's `specDigest` must match the current
  spec; when its latest export is known (persisted per project as
  `handoff-run` at export/copy, including the observed `repositoryId`
  and `baseCommit`), `runId` + `handoffDigest` + echoed `baseCommit`
  must match that exact export — including an explicit null base (a
  reported SHA never satisfies an exported null, or vice versa). The
  base is copied exactly, including its length and case. Prefix-based
  comparison is only for independently observed repository commits.
- Active-run currency (use time, not only import): exporting run B of
  the same spec supersedes an accepted result A immediately. A remains
  history and cannot pass Development/Testing, readiness, or a Repo-matched
  pin. The newest export for each spec stays recorded across plan edits
  and exports for other specs, so returning to the original spec still
  requires B's result and rejects A on re-import. A legacy v1 result cannot
  satisfy an active v3 run. The same hold
  applies when NO result was ever imported: after the first v3
  export, a manual checklist cannot pass
  Development/Testing/readiness until the active run's result is
  accepted (manual attestation counts only with no active run;
  simulation never counts). Testing additionally requires every
  required check — build, typecheck, unit, UI — independently
  established; one reported command establishes only its own check.
  An export matching only one of `ctxId` or `specDigest` is inconsistent,
  not absent or from another spec. Evidence stays blocked even without
  an imported result until a fresh export replaces that record.
- Companion exports reuse the outstanding run: copy prompt,
  `handoff.md`, and `bikinpakeai-handoff.v3.json` of an unchanged
  spec + `baseCommit` + `repositoryId` carry the identical
  `runId`/`handoffDigest` (the record persists `createdAt` so the
  handoff reproduces exactly). A changed binding — or re-export after
  the stored run's result was accepted — mints a fresh run. Export
  completion is generation/owner-guarded: a delayed clipboard copy
  finishing after a newer export cannot overwrite its record.
- Manual import rechecks project/spec/run after the async file read,
  before mutating state; a change during a delayed read cancels the
  import with zero state change.
- The bridge watches/reads both result filenames (v3 preferred, v1
  only when no v3 file exists) and excludes both from dirty/diff. A
  refused v3 file (symlink/non-regular) fails closed — never a
  fallback to v1 — and a refused v1 surfaces instead of reading absent.
- Export paths: copy prompt, download `handoff.md` / JSON (permanent
  manual path), or — only when the bridge operator started it with
  `--allow-handoff-write` — explicit write of both files into the
  bound repository root after a destination/digest preview and a
  confirm click (PR #18, docs/LOCAL-BRIDGE.md). The written JSON is
  byte-identical to the download; the bridge re-validates it and
  requires the markdown to be exactly its render.
- Evidence pins bind `runId`/`baseCommit`/`headCommit`/digests for v3
  results (see EVIDENCE-MODEL.md). On snapshot import, pin provenance
  is cross-checked: `run-v3` requires all five binding fields valid,
  `legacy-v1`/absent provenance requires all five absent.

### Compatibility

- **Legacy v1 and pre-intent v3** fixtures remain readable and validate
  as individual files, but matching old files are historical, not a
  current pair. CLI refuses their result overlay; MCP shows the result
  only as history; the app requires the current spec digest for import
  and readiness. Missing intent or binding is never fabricated. Export
  a fresh handoff and obtain its result to establish current evidence.
  A `run` field inside a v1 file is rejected.
- **There is no contract v2.** `schemaVersion: 2` is the project
  snapshot/store schema (PROJECT-SCHEMA-V2.md), never a handoff/result
  version; validators reject it with that explanation. Snapshot v2 is
  unaffected and carries `handoff-run` as ordinary project state, including
  its optional `priorSpecs` bindings. Backups containing only one export
  still load; they cannot recover run history that was never recorded.

## `bikinpakeai-handoff.v3.json` (current export)

```jsonc
{
  "kind": "bikinpakeai-handoff",   // exact
  "schemaVersion": 3,              // exact (1 = legacy, no run field)
  "ctxId": "ctx-09511932",         // content hash of the spec below
  "run": { "runId": "run-<uuid>", "projectId": "klinik-gigi",
           "repositoryId": null, "specDigest": "sha256:<hex>",
           "handoffDigest": "sha256:<hex>", "baseCommit": null,
           "createdAt": "2026-12-15T00:00:00.000Z" },
  "exportedAt": "2026-12-15T00:00:00.000Z",
  "project": { "id": "klinik-gigi", "name": "Klinik Gigi", "template": "clinic" },
  "agent": { "preferred": "Pi", "supported": ["Pi", "Claude Code", "Codex", "OpenCode"] },
  "repository": {
    "suggestedSlug": "studio/klinik-gigi",
    "branch": "main",
    "stack": { "Frontend": "React + Vite", "Services": "Local services",
               "Database": "Browser storage", "Styling": "Tailwind CSS" }
  },
  "plan": {
    "overview": "…", "acceptanceCriteria": ["…"],
    "approvedIntent": {
      "requirements": [{ "id": "req-1", "text": "Book a visit", "priority": "High",
                         "branch": "appointments", "note": "Allow guest booking" }],
      "flows": [{ "id": "flow-1", "name": "Booking", "steps": "Pick a slot, then confirm",
                  "branch": "appointments" }],
      "scope": [{ "name": "Patient appointment booking", "included": true }]
    }
  },
  "tasks": [                        // board tasks, ids are stable
    { "id": "task-1", "title": "…", "description": "…", "status": "todo",
      "priority": "High", "area": "Development", "assignee": "agent",
      "acceptance": ["…"], "source": "Book an appointment" }
  ],
  "implementation": [               // Development checklist, ids impl-01…
    { "id": "impl-01", "title": "…", "description": "", "status": "done", "acceptance": [] }
  ],
  "design": {
    "settings": { "accent": "#7250d5", "typography": "Editorial", "headline": "Expert care." },
    "screens": [{ "id": "home", "name": "Landing / Home", "kind": "home" }]
  },
  "instructions": ["…"],            // numbered steps for the agent
  "result": { "filename": "bikinpakeai-result.v3.json", "contract": "…" }
}
```

Screens copied from a design starter include `starter` and `variant` together in
`design.screens`. Both are bound by the spec identity, even when screen IDs,
names, kinds, and design settings stay the same. Other screens omit both fields.

`ctxId` is a hash of the project/plan/tasks/design content (not the export
time): re-exporting an unchanged spec yields the same id, and any spec
change yields a new one. A result file must echo the `ctxId` it answers.

## `bikinpakeai-result.v3.json` (v1 identical minus `run`)

The agent writes this in the repository root when done (or when blocked).

```jsonc
{
  "kind": "bikinpakeai-result",    // exact
  "schemaVersion": 3,              // exact (1 = legacy, no run field)
  "ctxId": "ctx-09511932",         // must match the handoff
  "run": { "runId": "run-<uuid>", "specDigest": "sha256:<hex>",
           "handoffDigest": "sha256:<hex>", "baseCommit": null,
           "headCommit": "0123456789abcdef…" }, // echo + produced head
  "project": { "name": "Klinik Gigi" },
  "agent": { "name": "Pi" },
  "status": "completed",           // completed | partial | failed
  "summary": "Booking flow implemented and verified.",
  "tasks": [                       // one entry per task id worked on
    { "id": "task-1", "status": "done", "notes": "…" }
    // status: done | in-progress | blocked | skipped; ids must not repeat
  ],
  "changedFiles": [
    { "path": "src/booking.tsx", "change": "added" }  // added | modified | deleted
  ],
  "commit": { "sha": "0123456789abcdef…", "branch": "feat/booking" }, // or null
  "verification": [                // commands actually run, real outcomes
    { "command": "bun test tests/", "status": "passed", "output": "…" }
    // status: passed | failed | skipped
  ],
  "artifacts": [{ "name": "booking screenshot", "path": "shots/booking.png" }],
  "notes": ["No backend changes."]
}
```

Rules for agents:

1. Report against the handoff's task ids (`tasks[].id`, `impl-NN`).
2. Never claim a task or check passed without running it; use
   `partial`/`failed` and `blocked` honestly.
3. `commit.sha` is 7–40 hex chars, or `commit` is `null` when uncommitted.
   `changedFiles` must list exactly the files changed between
   `run.baseCommit` and `run.headCommit` (the whole run range, not
   only the last commit; result transport files excluded) — the
   bridge-observed run diff is checked against it before Repo
   matched is earned (PR #17).
4. Validation is strict (`src/handoff-contract.ts`): wrong `kind` or
   `schemaVersion`, missing fields, bad enum values, duplicate task ids,
   malformed run bindings, or digest mismatches are rejected with
   field-level errors. Unknown extra fields are ignored so readers
   tolerate additive extensions (in a v3 handoff they still change the
   handoff digest).
