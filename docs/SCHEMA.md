# Stored-state schema (schemaVersion 1)

M1 Task 2 schema trace: the state bikinpakeai actually persists today,
documented as-is. No speculative redesign — `schemaVersion: 1` stamps the
existing shape; v2 waits for real handoff/result round-trip learnings (M2).

## Where state lives

All persistence is `localStorage`, written through `useStored(key, initial)`
in `src/model.ts`. Every key is stored as `studio-v1:<key>` with a JSON
value. There is no backend, database, or account state.

## Versioning & migration

- Per project: `studio-v1:schema-version-<project>` holds `1`.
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

## Per-project keys (`<base>-<project name>`)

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
| `tests` | Testing | `(boolean \| null)[]` test-case results |
| `test-fix` | Testing | whether the suggested fix was applied |
| `environment` | Deploy | selected environment name |
| `preflight` | Deploy | `boolean[5]`; indexes 0/1 are derived, never trusted |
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
  "state": { "stage-v2-Klinik Gigi": 2, "product-plan-Klinik Gigi": { } }
}
```

`state` keys are the unprefixed storage keys above. Import validates the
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

Export composes the snapshot from active in-memory state overlaid on
persisted entries, because `useStored` swallows storage write failures —
re-reading storage alone could silently export stale data. Every
`useStored` key registers its latest value in a shared session store
(`src/model.ts`), so child-component state (tech-stack, environment-vars,
coding-agent, chat, diagrams) exports its newest value too. The exact
file text is validated with the import parser before download, including
the 5 MiB byte limit on the final indented UTF-8 JSON — export never
reports success for a file that cannot be re-imported.
The stored schema version is checked before the workspace renders and
before export, so an unsupported-version project is never editable or
re-exported as v1.
