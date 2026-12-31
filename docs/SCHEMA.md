# Stored-state schema (v1 cache + v2 store)

PR #10: IndexedDB (`bikinpakeai-v2`) is the primary store with UUID
project identity; the `localStorage` layout below is the synchronous
write-through cache, hydrated from IndexedDB at boot and synced back
on every edit. Snapshot export is schema v2 (`private-backup` includes
environment/globals with a warning; `shareable` excludes them);
v1 snapshots still import. See PROJECT-SCHEMA-V2.md.

M1 Task 2 schema trace: the state bikinpakeai actually persists today,
documented as-is. No speculative redesign — `schemaVersion: 1` stamps the
existing shape; v2 waits for real handoff/result round-trip learnings (M2).

## Where state lives

All persistence is `localStorage`, written through `useStored(key, initial)`
in `src/model.ts`. Every key is stored as `studio-v1:<key>` with a JSON
value. There is no backend, database, or account state.

## Versioning & migration

- Per project: `studio-v1:p:<len>:<project>:schema-version` holds `1`
  (canonical key spelling below).
- State written before M1 Task 2 has no version key (**v0**). On workspace
  load, `migrateStoredProject` stamps v0 state as `1` — the shape did not
  change, so migration is lossless. A version other than 1 is rejected with
  a visible error instead of being silently misread.

## Registry keys (workspace-global)

| Key | Shape | Notes |
| --- | --- | --- |
| `projects` | `string[]` | Project names, creation order |
| `active-project` | `string` | Currently open project |
| `project-templates` | `Record<string, 'blank' \| 'clinic'>` | Template per project |
| `preferences` | `{ name, grid, reduceMotion }` | User preference; **not** exported |
| `coding-agent` | `string` | Selected agent in Development; exported |
| `tech-stack` | `string[][]`-ish rows | Development stack table; exported |
| `environment-vars` | rows | Clinic sample env vars (global, legacy); exported |
| `treatment-notes` | rows | Clinic preview notes (global, legacy); exported |

## Per-project keys (`p:<project length>:<project>:<base>`)

Canonical keys length-prefix the project segment (`src/storage-keys.ts`),
so the split is exact for any project name. The pre-PR#7 spelling
`<base>-<project name>` was ambiguous — `branch-snapshots` for project
"demo" and `branch` for project "snapshots-demo" were the same key, as
were the global `environment-vars` and `environment` for project "vars".
Legacy keys are still read as a fallback and migrated on load: each is
copied to its canonical key only when its shape is valid for the
destination base (colliding bases have disjoint shapes, e.g.
`branch-snapshots` object vs `branch` string), so the compatible
claimant keeps the raw value and an incompatible destination gets its
default instead of state the export parser would reject; an
already-poisoned canonical entry is repaired the same way. A legacy
entry is deleted only once every project that could claim it is
resolved: its canonical entry parses and is shape-valid for its base,
or it has a valid tombstone (below). A corrupt canonical entry — e.g.
migration's repair write failed on quota — is not resolved, so the
valid legacy copy is retained until the owner can repair from it,
whether the owner or another claimant migrates/imports first. The
global `environment-vars` entry is never adopted as project "vars"'s
`environment`.

When a complete import omits optional state whose legacy copy must be
retained for another colliding claimant, import stores a tombstone
marker (`p:<len>:<project>:tombstone-<base>` = `true`) instead of
deleting the shared legacy entry. Migration, the `useStored` fallback,
and export collection all honor a well-formed (`true`) marker, so the
deleted state cannot resurrect on reload or re-export; a corrupt or
non-`true` marker is not a deletion record and blocks neither
recovery nor cleanup. A later import (or edit) that re-creates the
entry clears it. Markers are never exported.

| Base | Stage | Shape |
| --- | --- | --- |
| `schema-version` | — | `1` |
| `stage-v2` | all | stage index `0..5` |
| `approved-v2` | all | approved stage indexes |
| `plan-stage-review` | all | stale stage indexes awaiting re-review |
| `product-plan` | Planning | `ProjectPlan` (see below) |
| `planning-view` | Planning | `'map' \| 'document' \| 'detailed'` |
| `diagram-actors` / `diagram-app` / `diagram-infra` | Planning | `{ id, label, note }[]` |
| `task-board` | Tasks | `BoardTask[]` (see `src/planning.ts`) |
| `task-plan-version` | Tasks | plan fingerprint string the board was generated from |
| `task-view` | Tasks | `'board' \| 'list'` |
| `screens` | Design | `{ id, name, kind }[]`, kind in the `ScreenKind` union |
| `screen` | Design | current screen id |
| `design` | Design | `{ accent, typography: 'Editorial' \| 'Modern', headline }` |
| `branches` / `branch` | Design | branch names / current branch |
| `branch-snapshots` | Design | `Record<branch, { settings, screens }>` |
| `chat-<mode>` | Design/Planning | agent-panel `Message[]` per mode |
| `notes` | all | `{ id, text, time }[]` review notes |
| `tasks` | Development | `boolean[]` implementation checklist |
| `task-sources` | Development | `{ ctxId, resultKey, sources }` spec/result-bound per-item completion provenance (`'agent' \| 'manual' \| 'simulated' \| 'unknown' \| null`[]); only agent/manual under their binding establish completion; shareable exports strip manual (optional; absent/legacy array = provenance not recorded) |
| `manual-check-attestations` | Testing | `{ ctxId, resultKey, checks } \| null` explicit manual required-check attestation bound to spec+result (optional) |
| `tests` | Testing | `(boolean \| null)[]` simulated test-case results (display only, never readiness evidence) |
| `test-fix` | Testing | whether the suggested fix was applied |
| `environment` | Deploy | selected environment name |
| `preflight` | Deploy | Environment → `boolean[5]`; indexes 0/1 are derived, never trusted. Unscoped legacy arrays do not attest any environment. |
| `handoff-run` | Development | Latest successful binding overall and per spec; optional local export generations order completions across tabs. Older bindings without a generation remain readable. |
| `handoff-write-holds` | Development / Deploy | Unconfirmed repository writes or clipboard copies. Persisted before dispatch with the originating spec and export generation (`repositoryId: null` for clipboard). They block release until settled or superseded by a qualifying export. |
| `releases` | Deploy | `{ version, env, date }[]` |
| `published` | Deploy | whether a release was recorded |
| `appointments` | preview | clinic sample bookings |
| `environment-vars` | Deploy | env vars for non-clinic projects |

Legacy planning keys (`overview`, `requirements`, `flows`, `scope`,
`criteria`, each suffixed with the project name) may still exist in old
browsers; `initialPlan` reads them once to seed `product-plan`. They are
not part of schema v1 and are not exported.

### ProjectPlan

```ts
{
  overview: string
  requirements: { id, text, priority: 'High'|'Medium'|'Low', branch, note }[]
  flows: { id, name, steps, branch }[]
  scope: boolean[]
  criteria: string[]
}
```

## Export / import snapshot

Export (project menu → **Export project JSON**, or import on the Create
project page) produces one file:

```json
{
  "app": "bikinpakeai",
  "schemaVersion": 1,
  "exportedAt": "2026-12-14T00:00:00.000Z",
  "project": { "name": "Klinik Gigi", "template": "clinic" },
  "state": { "p:11:Klinik Gigi:stage-v2": 2, "p:11:Klinik Gigi:product-plan": { } }
}
```

`state` keys are the unprefixed storage keys above. Snapshots exported
before PR #7 carry legacy `<base>-<project>` state keys; import accepts
and normalizes them to canonical keys (both spellings of one entry in a
single file is rejected as ambiguous). Import validates the
whole envelope before writing anything (`src/project-snapshot.ts`):
app tag, exact `schemaVersion`, project name/template, a whitelist of
state keys for that project, deep per-entry shape checks (array/object
contents, not just top-level types), and presence of every required
per-project key (`REQUIRED_STATE_BASES`) — a snapshot is a complete
project, not a patch, so `state: {}` is rejected instead of deleting the
existing project. Malformed or wrong-version files fail with a specific
error and leave existing state untouched. A valid import replaces that
project's entries wholesale, registers the project, and makes it active.
If a write fails mid-import (e.g. storage quota), rollback deletes every
touched key before restoring the old values, verifies each restored
entry, and reports honestly if restoration is incomplete.

Export reads saved browser state under the workspace evidence lock. It
refuses when the rendered workspace fields it checks have drifted or when
persisted data cannot be read. A private backup also refuses if an included
edit is still only in memory after a failed write, including child and global
settings such as environment variables. Keep the tab open, free browser
storage space, and retry the edit before backing up; reloading would discard
the unsaved session value. The exact file text is validated with the import
parser before download, including
the 5 MiB byte limit on the final indented UTF-8 JSON — export never
reports success for a file that cannot be re-imported.
The stored schema version is checked before the workspace renders and
before export, so an unsupported-version project is never editable or
re-exported as v1.
