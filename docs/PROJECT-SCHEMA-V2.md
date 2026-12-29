# Project schema v2 RFC (M2)

Status: **Implemented (PR #10)** — `src/project-store.ts`: UUID identity,
IndexedDB primary store (projects/specs/workspace/runs/repoBindings/
evidence/meta), v1 migration with quarantine report + retained v1
source, snapshot v2 private-backup/shareable, overlap reconciliation,
atomic quota failure. localStorage remains a synchronous write-through
cache hydrated from IndexedDB at boot (components are synchronous);
JSON snapshots stay the cross-origin path. v1 state is documented in
[SCHEMA.md](SCHEMA.md). Companion
docs: [LOCAL-BRIDGE.md](LOCAL-BRIDGE.md),
[EVIDENCE-MODEL.md](EVIDENCE-MODEL.md).

## Why v2

M1 persistence is safe but at its architectural limit: synchronous
`localStorage`, origin-shared quota, multi-key writes without
transactions, project *names* as storage identity (collision class
closed in PR #7 by length-prefixed keys, but rename is still an
identity migration), and no natural home for run history, diff
metadata, verification logs, or repository bindings. The 5 MiB
snapshot cap also does not guarantee a 5 MiB snapshot can be persisted
under origin quota.

M2 makes **IndexedDB the primary project store** and keeps JSON
snapshots as the portable backup/recovery mechanism. Copying every v1
key into IndexedDB unchanged is explicitly not schema v2.

## Identity

- Every project gets a stable **UUID** (`projectId`) at creation or
  migration. Name is metadata; rename never migrates storage.
- Storage layout is identity-first, e.g.:

```text
projects/{projectUUID}/branch
projects/{projectUUID}/branch-snapshots
projects/{projectUUID}/environment
preferences/coding-agent
```

- Global preferences (coding agent, UI preferences) are separate from
  project data and excluded from shareable exports (see
  EVIDENCE-MODEL.md privacy section). Legacy global keys
  (`environment-vars`, `treatment-notes`, `tech-stack`) are audited
  during migration: project-scoped where they belong to a project,
  preference-scoped otherwise, never silently dropped.

## Store interface first

Introduce the interface before replacing the implementation, so
components stop depending on synchronous key access:

```ts
interface ProjectStore {
  load(projectId: string): Promise<Project>
  save(project: Project): Promise<void>
  list(): Promise<ProjectSummary[]>
  export(projectId: string): Promise<ProjectSnapshot>
  import(snapshot: ProjectSnapshot): Promise<void>
}
```

Conceptual IndexedDB stores:

| Store | Responsibility |
| --- | --- |
| `projects` | Stable identity and metadata |
| `specs` | Approved specification revisions |
| `workspace` | Current editable state |
| `runs` | Latest imported result only, one slot per project — not a run-history archive (EVIDENCE-MODEL.md) |
| `repoBindings` | Local repository association (bridge) |
| `evidence` | Verification records and artifact references |

Extract persistence/domain boundaries as M2 features require them
(`src/persistence/`, `src/domain/`, `src/integrations/local-bridge/`);
no giant refactor milestone.

## Migration from v1

Requirements, all testable:

1. Read existing v1 projects (canonical length-prefixed keys, with the
   PR #7 legacy-fallback rules still honored for pre-canonical data).
2. Validate before migration; corrupt entries are quarantined with a
   visible report, not silently discarded or half-migrated.
3. Assign UUIDs; record name→UUID mapping in the migrated registry.
4. Transactional writes: a project migrates atomically or not at all.
5. Verify migrated records by re-reading and comparing against source.
6. Retain recoverable v1 source data until migration is verified;
   only then offer cleanup. A failed migration leaves v1 fully usable.
7. Support importing v1 JSON snapshots into v2 indefinitely.
8. Reject unsupported future versions with a visible error (M1 rule).
9. Surface unsaved state and storage failures in the UI; silent
   persistence failure is a bug, not a state.

Origin caveat: if the bridge changes how the workspace is served
(LOCAL-BRIDGE.md distribution decision), `localStorage` and IndexedDB
are both origin-partitioned. Snapshot export/import is the guaranteed
cross-origin path and must be tested as such.

### Cross-origin restore gate

"Guaranteed" is a tested gate, not an assumption. Before the
localhost-served distribution ships, restore must pass, end to end,
from the old origin's export into a fresh origin:

1. **Backup first**: export a private backup from the old origin and
   verify it re-imports there before touching the new origin. The old
   origin's data is not deleted by migration; cleanup is a separate,
   explicit user action after verified restore.
2. **Quota and caps**: a snapshot near the 5 MiB cap, and one whose
   restore would exceed the destination origin quota, must fail
   atomically — stop, report, leave destination unchanged, allow
   retry after freeing space. Partial restore is never presented as
   success.
3. **Overlap reconciliation**: restoring projects whose UUIDs or names
   already exist at the destination prompts per project (keep both
   with new UUID / replace / skip); silent overwrite and silent
   duplication are both forbidden. Retry after a failed restore must
   reconcile against what actually landed, not duplicate it.
4. **Cleanup**: a failed/aborted restore removes its own partial
   records; a successful restore leaves no tombstones or orphan keys
   that later exports would resurrect.
5. **Secrets**: private backup vs shareable export distinction holds
   across origins — shareable exports exclude credentials, BYOK keys,
   and bridge tokens even when restored from a private backup, and
   restored environment values are flagged for review before use.

## Snapshot compatibility

- Snapshot schema v2 carries `projectId`, schema version, and the
  export kind (personal backup vs shareable — EVIDENCE-MODEL.md).
- v1 snapshots import into v2 (UUID assigned on import; importing the
  same v1 snapshot twice creates two projects or prompts — never
  silently overwrites an existing UUID project).
- v2 snapshots are rejected by v1 builds via the existing
  unsupported-version gate.
- Versions stay independent:

```text
Project snapshot schema: v2
Handoff contract:        v1 (+ v1.1 additive fields)
Result contract:         v1 (+ v1.1 additive fields)
Bridge protocol:         v1
```

A persistence migration must not force external agents to update
their contracts.

## M2 acceptance gates (G1–G10)

Measured by observable outcomes, not feature presence:

| Gate | Acceptance requirement |
| --- | --- |
| **G1 — Repository binding** | Connect, disconnect, reconnect; identify correct repository, branch, revision. |
| **G2 — Connected handoff** | Approved spec reaches an external agent without breaking manual workflows. |
| **G3 — Result ingestion** | Detect and validate results automatically; no duplicate application or partial-file corruption. |
| **G4 — Evidence integrity** | Reject/quarantine stale, mismatched, superseded runs; distinguish reported from observed evidence. |
| **G5 — Actual changes** | Display real repository changes, distinguished from agent-reported files. |
| **G6 — Testing** | Real local preview when available; verification outcomes represented accurately with labels. |
| **G7 — Persistence** | Migrate v1 projects without data loss; portable export/import retained; survive failed migrations. |
| **G8 — Mobile** | Documented usability pass, all six stages at ~390 px, no page-level horizontal overflow, primary actions reachable, toasts clear of approval actions. |
| **G9 — Release evidence** | External release metadata associated with a specific implementation revision. |
| **G10 — Regression safety** | Standalone mode fully usable with no bridge, no provider key, no external service. |

### Mandatory dogfood (three workflows, ≥2 agents)

| Scenario | Proves |
| --- | --- |
| Feature in bikinpakeai itself | Iterative self-development |
| Feature in an unrelated repository | Template/repository independence |
| Failed/partial run, then correction | Recovery, supersession, honest gating |

Capture per workflow: handoff artifact, execution identity
(`runId`/`baseCommit`/`headCommit`), result artifact, actual diff
summary, verification evidence with labels, screenshots, and recovery
behavior where applicable. A failed run handled correctly counts as
much as a successful one.

## Sequencing (from Astra 6.3 review, M2 GO)

0. PR #7 regression closure — **done** (merged `c473d76`).
1. PR #8 this RFC — bridge, evidence model, schema v2.
2. PR #9 `feat/local-bridge-readonly` — read-only vertical slice,
   tested against the shipped standalone artifact.
3. PR #10 `feat/project-store-v2` — UUID + IndexedDB migration.
4. PR #11 `feat/watch-result-and-review-diff` — connected result loop.
5. Then preview/Testing, mobile pass, release metadata. BYOK → M3.

Bridge first as an experiment, persistence second as infrastructure,
then productionize the bridge. Target M2 outcome: 90–92/100 product
score, demonstrated across independent repositories.
