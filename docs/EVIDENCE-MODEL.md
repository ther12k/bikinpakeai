# Evidence model RFC (M2)

Status: **Labels + pinning/downgrade (PR #9), result watching + observed diff (PR #11), and run contract v3 binding (PR #16), locally verified runner (PR #19), GitHub read-only observation (PR #20), deployment evidence contract (PR #22), and Vercel read-only deployment observation (PR #23) implemented** — Simulated / Agent reported / Repo matched / Locally verified (PR #12 preview probe remains transport-only, below). Companion docs:
[LOCAL-BRIDGE.md](LOCAL-BRIDGE.md),
[PROJECT-SCHEMA-V2.md](PROJECT-SCHEMA-V2.md),
[HANDOFF-CONTRACT.md](HANDOFF-CONTRACT.md).

## The problem: reported ≠ verified

M1 made simulation honest: mock surfaces are labeled **Simulated**, and
an imported result is labeled as a real run. But a valid result file
only proves an agent *reported* success. It does not prove the required
checks ran, the command was meaningful (`echo ok` passes), the reported
commit exists, or the changed files match the repository.

M2's job is to make the chain of accountability observable:

> Approved intent → structured handoff → implementation → evidence →
> release.

## Evidence labels

Every run/verification surface uses exactly one of these labels. The
label is part of the data model, not just badge text, so readiness
logic can depend on it.

| Label | Meaning | Earned by |
| --- | --- | --- |
| **Simulated** | Demonstration data | Built-in sample/mock state |
| **Agent reported** | Valid imported result, not independently checked | Manual import or bridge-detected result that passes contract validation |
| **Repo matched** | Local repository state independently matches the reported revision/changes | Bridge observes HEAD/branch/changed files consistent with `headCommit` and reported files |
| **Locally verified** | A selected operator-allowlisted command independently executed against the relevant revision; other required checks are not established by that one command | User-approved selected-command verification run on the matched revision |

Rules:

- The M1 "Real run" badge becomes **Agent reported** when this model
  lands; it must not be presented as verification.
- Labels only move up with new independent evidence; a newer run starts
  at its own label, it does not inherit the previous run's.
- Readiness/deploy gating states which label it requires. Default M2:
  release-ready requires at least **Repo matched** when a bridge is
  connected; manual-only mode may accept **Agent reported** but must
  say so explicitly in the preflight list.
- Partial/failed overall status never becomes release-ready regardless
  of verification rows (closed in PR #7; keep as regression).

### Label downgrade and connection pinning

**Repo matched** is an observation at a moment, not a permanent
property of a run. A match record pins: project UUID, `runId`,
repository identity (canonical root + remote fingerprint when
available), branch, observed HEAD, working-tree state (clean, or the
exact changed-file set), and observation time. The label is current
only while that pin still describes the connected repository.

- Bridge disconnect, repository switch, branch switch, HEAD movement,
  or a working-tree change that alters the matched file set
  **downgrades the displayed label to Agent reported** (with "repo
  match stale — reconnect to re-check" shown). The historical match
  record stops being current evidence (see the latest-slot limit below).
- Release readiness re-evaluates the pin at gate time: a run matched
  against an old HEAD does not satisfy a Repo-matched gate for a newer
  HEAD, and vice versa. Reconnecting and re-observing the same
  HEAD/tree restores Repo matched without re-importing the result.
- Manual mode is never independent evidence: without a bridge
  observation, the ceiling is **Agent reported**, however the result
  arrived. Typing a commit SHA or URL into the workspace does not
  raise the label.
- **Locally verified** similarly pins the revision checks ran against;
  if HEAD moves, verification is stale for the new revision.

Acceptance tests (G4): connect → report result → match → disconnect
(label downgrades, readiness blocks) → reconnect same HEAD (label
restores) → move HEAD (gate blocks for both old-run/new-HEAD and
new-run/old-HEAD pairings) → dirty the matched file set (downgrade).

## Execution identity

`ctxId` identifies the approved specification. It does not identify an
execution: the same spec can be run twice, fail then pass, and a late
result from run A must not supersede run B. **Run contract v3
(PR #16, HANDOFF-CONTRACT.md) implements this binding**: each new run
mints a unique `runId` with `specDigest`/`handoffDigest` (SHA-256 over
canonical JSON) and an explicit `baseCommit` (bridge-observed HEAD or
null); companion exports of an unchanged outstanding run reuse its
identity, and the result echoes them plus `headCommit`. Import checks the
spec digest always and the exact exported run when known, so a stale
or replayed result cannot satisfy the current run. Currency is also
checked at use time: exporting a newer run of the same spec
supersedes the accepted result and its pin immediately (displaced, not
evidence and not archived — latest-slot limit below), a legacy v1 result cannot satisfy an active v3 run, and
with an active run but no result yet, manual checks cannot pass Development/Testing/readiness
(simulation never passes them, with or without an active run).
Repo matching for v3 requires `headCommit` to match observed HEAD,
explicit present-or-null base/head, and rejects
`baseCommit == headCommit` with claimed changes on a clean tree as
contradictory. When the export record is known, the recorded
`baseCommit` (including explicit null) and observed `repositoryId`
must also match before Repo matched is earned; when repository
identity was not recorded at export, the match is labeled **partial
run binding** (observed HEAD/tree only), never full.
Reported-vs-observed changed files are part of the match (PR #17
S1b): the bridge-observed run diff (`baseCommit..headCommit` for v3,
empty tree for an explicit null base, the single commit diff for
legacy v1 — for a merge commit that is the **first-parent diff**,
what the merge changed on its mainline, never `git show`'s empty
merge diff; PR #21) must list exactly the result's reported `changedFiles`
(result transport files excluded) before Repo matched is earned — a
deliberately mismatched file list is blocked with the differing
paths named, and an unavailable observed diff fails closed. The
bridge returns the complete observed path set computed before its
display cap, so a truncated display list still verifies exactly;
without that set (old bridge / over cap) verification degrades to
visible-subset + count only — a same-count visible mismatch blocks,
the match is partial, no pin is earned, and a strict release is
held. Full binding requires complete path verification. A recheck
proving a path mismatch revokes the pin (evidence returns to Agent
reported); a count-only/unavailable recheck downgrades the stored
claim to partial. Strict release recording re-verifies the reported
files completely against a fresh bracketed snapshot (repo → diff →
repo observations must agree, diff identity exact incl. explicit
null base = empty-tree diff). Evidence pins (pinVersion 2) record
the run binding, repository identity, binding completeness,
provenance (`run-v3` vs `legacy-v1`), result schema version, and
path verification; legacy v1 results keep
matching under the old rules with legacy provenance when no v3 run is
active — missing identity is never fabricated. The earlier v1.1 sketch below
is superseded by v3 (there is no contract v2; 2 is the snapshot
schema):

| Field | In | Purpose |
| --- | --- | --- |
| `projectId` | handoff + result | Stable workspace identity (UUID, schema v2) |
| `ctxId` | handoff + result | Approved specification (existing) |
| `runId` | result (echoed in workspace run record) | One execution attempt; generated by agent or bridge, unique per attempt |
| `baseCommit` | handoff (when repo known) + result | Repository revision execution started from |
| `headCommit` | result | Revision containing the reported outcome |
| `startedAt` / `finishedAt` | result | Ordering and staleness display (ISO 8601, strict) |

Compatibility: v1 files without these fields remain importable and are
labeled **Agent reported** with identity shown as incomplete. v1.1
validators reject malformed values for fields that are present.
A future contract v2 may strengthen `ctxId` beyond the 32-bit FNV
fingerprint (canonicalized digest); v1 compatibility is preserved and
`ctxId` is never a security boundary.

Also address positional `impl-01` identifiers before supporting
checklist reordering or long-lived run histories: implementation items
get stable ids in schema v2, with `impl-01…` kept as display order.

## Run lifecycle

```text
detected/imported → validated → (repo matched?) → reviewed by user
                  → accepted | rejected | superseded | expired
```

- **Validated**: contract shape, `ctxId` matches current spec,
  `projectId` matches, task ids known. Failure = quarantine with
  reason, zero state change (M1 atomicity rules).
- **Expired**: spec, branch, stack, or design changed after the run
  (M1 behavior, keep). Expired runs block readiness; simulation cannot
  clear them.
- **Superseded**: a newer accepted run for the same spec replaces an
  older one as current evidence. Arrival order never silently
  overwrites an accepted run — the user reviews "New result
  available" first. (Retention limit below: the replaced run is not
  archived.)
- **Accepted**: user action (or explicit auto-accept setting, off by
  default) that makes the run the workspace's current evidence.

**Current implementation (honest limit):** there is no run-history
archive yet. Each project keeps a single latest imported-result slot
(schema v2 `runs` store, one value keyed by project id, overwritten
on each save); a superseded/expired older run is displaced, not
retained or labeled in a history list. Release records, by contrast,
are a real retained list. A multi-run archive is future work; until
it ships, do not claim run history.

## Verification evidence

- Required checks are defined by the workspace, independently of
  whatever list the agent reported: **build, typecheck, unit tests,
  and UI tests** (`src/required-checks.ts`). Each must be established
  independently — one passing command establishes only its own check
  (a unit-test command never establishes the build or the UI tests),
  and unknown-scope commands (`npm test`, `bun run check`) establish
  nothing. Missing/skipped checks are shown as **missing — not
  established**, never omitted or upgraded by a neighbouring pass.
  A failed row beats a passed row for the same check and cannot be
  attested over; a failed unclassified row blocks readiness.
- Completion sources stay separate: **agent-reported** (imported
  result), **manually attested** (the user's own explicit claim,
  bound to the exact spec + result it was made against), and
  **simulated** (display only). Simulation never checks
  implementation items, never establishes a required check, and a
  simulation-only project gets no affirmative release preflight.
  Checked items with no recorded provenance (legacy state) establish
  nothing until re-attested. Implementation provenance is bound to
  the spec + result it was recorded against — a previous run's claims
  never establish unreported items in a new run — and shareable
  snapshots strip manual attestations so a recipient re-attests
  explicitly instead of inheriting "manually attested by you".
- Each verification row records: name, command (as reported), status,
  output excerpt, evidence label, and the revision it applies to.
- **Locally verified** (shown in the UI as "Selected command locally
  verified") covers only the one selected command that ran against
  the matched revision through a user-approved, allowlisted mechanism.
  It does not establish that every required check (typecheck, unit
  tests, build) ran; missing required checks stay missing.
  Commands from result/task files are never executed automatically.
  PR #12's bridge HTTP probe of the user-confirmed loopback preview
  URL is transport-only: it proves something answered, not that the
  app serves the matched revision, so its ceiling is "Preview
  reachable" (final 2xx required) and it never raises the run label
  or release gate. **Locally verified** (PR #19) is earned only by a
  bridge-minted record from an operator-allowlisted argv command run
  in the bound repo, bound to runId/ctx/digests + repo/head, session
  evidence only (never persisted/imported/exported); drift or
  disconnect downgrades it, and failed/interrupted/unknown outcomes
  are shown as such, never as verified. Qualification is
  repository-bound: the live checkout must be the repository recorded
  at export — another checkout at the same commit never qualifies,
  and an export that recorded no repository identity cannot qualify
  until re-exported while the bridge is connected.
- **Strict evidence lifecycle**: once bridge mode binds a v3
  execution (ctx + runId + spec/handoff digests), disconnecting and
  re-importing the identical result JSON offline does not relax the
  gate — import timestamps and agent-claimed fields are not part of
  the execution identity, so editing the result cannot relax it
  either. Only an explicit return to manual mode, or a new run the
  operator actually exported locally (the result answers that export
  record exactly), leaves strict mode — a merely different imported
  claim with no export anchor stays strict, as does losing/resetting
  the accepted result (plan change) — strict is latched until an
  allowed transition. Manual preflight attestations
  are scoped per environment (Staging never attests Production;
  legacy unscoped attestations count for no environment), and
  Development/Testing stage completion is derived from current
  evidence: exporting a new run clears their persisted approvals and
  checkmarks until that run's result establishes them again.
- **GitHub observed** (PR #20) is remote provenance, an independent
  dimension — not a rung above Locally verified and not deployment
  proof. It states only that GitHub reported the operator-bound
  repository, the exact local HEAD commit, its PRs, and CI state
  (pending/success/failure/cancelled/unknown/missing) at the
  observation time. Missing checks never count as passed; a
  different commit, a mismatched local remote, or an observation
  older than 15 minutes is stale/wrong-repository, never current
  evidence. The GitHub token lives only in the bridge process
  environment/memory and never enters snapshots, exports,
  IndexedDB, logs, or the workspace.
- **Regression closure (PR #21)**: malformed or inconsistent GitHub
  counts (`total_count` missing/non-numeric/negative/fractional/
  changing between pages/smaller than the runs returned, a
  non-array `check_runs`, duplicate check-run ids across pages from
  pagination shift, a combined-status payload that is present but
  not an object — null/scalar/array is invalid, never absent — a
  legacy status state/count disagreement, or a workspace summary
  whose state/counts/visible checks disagree)
  classify **incomplete/unknown, never success**. Residual limit:
  a pagination shift that swaps in a different run with no duplicate
  id and no total change is indistinguishable from a stable set;
  the observation is GitHub-reported state at `observedAt`, not a
  snapshot proof. Verification and
  GitHub capabilities combined still keep credentials out of every
  child process: verification children and git subprocesses run with
  scrubbed allowlist environments, asserted directly against the
  effective child environment with synthetic secrets. Disconnect
  invalidates the bridge token terminally (re-pairing requires a
  bridge restart) and a new pairing starts with no session evidence;
  snapshot restore downgrades a stored pin to partial/historical
  until a live recheck re-earns it, and session evidence
  (verification, GitHub observation) is never in a snapshot, so
  restore cannot resurrect it as fresh. Superseded-run expiry holds
  across arbitrarily long run histories (only the active exported
  run binds), and a pending-sync edit chain longer than the
  20-entry superseded list still settles as one sequential edit
  (stable chain identity), not a false conflict. Multi-agent,
  multi-repository dogfood evidence lives in `examples/dogfood-m3/`
  with honest execution labels.

## Privacy: snapshots and environment data

Current exports can include global legacy keys (`environment-vars`,
`treatment-notes`, `tech-stack`). Before snapshots are encouraged for
sharing:

- Audit what `environment-vars` values can contain; treat them as
  potentially sensitive.
- Exclude credentials and any future BYOK keys from portable exports —
  unconditionally, not behind a toggle that defaults on.
- Separate project data from global preferences in schema v2 exports.
- Distinguish **personal backup** (everything, warned) from
  **shareable project export** (project-scoped, secrets excluded), and
  label the file accordingly.
- Bridge session tokens never enter snapshots, exports, or run records.

## Release evidence (Deploy)

Deploy becomes a release-evidence room, not a hosting platform. A
release record associates: repository revision (`headCommit`), PR URL,
release tag, deployment URL, environment, verification summary with
labels, release notes, and current-vs-outdated state relative to the
accepted run. A manually entered URL alone never claims a successful
production deployment; the record shows who/what reported it.

### Deployment evidence contract (M4 PR #22)

Provider-neutral architecture before any deployment connector
(Vercel read-only observation is PR #23). `src/deployment-evidence.ts`
defines a `DeploymentObservation` — explicit scope (provider +
project + target; the workspace binds an intended scope and
out-of-scope observations are excluded, an environment label alone
is not provenance), observing connection session, deployment id,
environment (preview / staging / production / custom name),
`DeploymentState` (queued / building / ready / failed / cancelled /
unknown), provider-reported source revision (full SHA or explicitly
null), provider-established serving state, serving reason (rollback
is only ever provider-reported, never inferred from an older SHA),
optional merge/squash lineage, safe https URL, and `observedAt` —
plus strict validation (malformed observations are rejected whole
and counted, never partially trusted; a preview kind wearing a
production name is rejected, not normalized).

`reconcileDeployment` keeps the dimensions separate and coexisting:
ready-to-release (preflight input, never derived from deployment
evidence — requiring release-observed before authorizing a first
release would be circular), release record (local metadata),
deployment observation, revision correlation (exact only for
identical full-length SHAs; short/prefix/missing is unknown; a
merge/squash commit is a different revision whose lineage is a
separate evidence-requiring dimension, never silently exact),
environment match (preview is never production), current serving
(provider-established only; ready does not imply serving), freshness
(only the live connection session, observed at/after it connected,
within TTL — prior-session/pre-reconnect records and disconnects are
stale history, unknown connection establishes nothing), and
application health (always
unknown — ready is not health). `acceptedRevisionDelivered` is true
only for a fresh, ready, currently-serving deployment in the
intended environment whose revision correlates exact. Observations
reduce to the latest record per scoped deployment before selection,
so a newer superseded/not-serving record revokes a historical
current claim inside its TTL; equal-time contradictions and tied
multiple serving claims are unknown, never delivery. A target-level
serving watermark (latest current-claim time per scope+environment
from full history) displaces older current claims: once serving was
observed to move, the displaced claim stays non-delivering even if
the successor stops serving, until explicitly re-observed current
(e.g. observed rollback). Equal-time tied current claims at the
watermark carry their conflict through reduction: one side later
stopping does not prove the other serves — only a later explicit
current observation resolves the tie. Stale/conflicted/displaced serving rows
read "Unknown — last reported …", never raw current. The Deploy
stage renders these as separate rows with no global verdict color.
Regression fixtures for the eight scenarios (exact intended,
different SHA, preview-as-production, missing revision, superseded
success, rollback, stale after disconnect, merge/squash identity)
live in `tests/fixtures/deployment-evidence.ts`.

### Vercel read-only observation (M4 PR #23)

The first deployment connector maps Vercel into the contract above
(`src/vercel-observation.ts`, bridge-side capability off by default;
see LOCAL-BRIDGE.md). The current-production pointer is only the
provider's `targets.production`; without it serving is unknown and
the latest ready deployment proves nothing about serving. Revision
provenance requires a deployment `gitSource` matching the project's
linked repository identity; caller-settable `meta` SHA alone is
unverified and never establishes exact delivery. Preview
and production are shown side by side with independent revision
correlation (exact/different/unknown), so "accepted revision in
preview, another revision in production" is a visible discrepancy,
not a green badge. Rate limits, revocation, malformed/incomplete
payloads, and missing revision metadata all read unknown/incomplete,
never success; disconnect/re-pair/revocation/age make observations
stale. No mutations, no promotion, no health claim. This PR was
verified with mock/fixture payloads only — no real Vercel project
credentials were available, requested, or stored — so the
real-project acceptance sequence remains an explicitly unproven
operator gate, not a claimed result.

### External dogfood prep (M4 PR #24) — gate OPEN

Whether an unfamiliar engineer reads the dimensions above correctly
is unproven. PR #24 ships the participant kit, facilitator guide,
decision-accuracy rubric, and results template
(`docs/dogfood/M4-EXTERNAL-VALIDATION.md`,
`examples/dogfood-m4-prep/`) with the target fixed in advance
(5 independent engineers / 5 repositories / 3 agent families,
≥4/5 unassisted, 0 false-positive critical decisions), plus an
internal rehearsal of the eight scenarios against the shipped
evidence functions and a desktop+mobile readability check. The
rehearsal found and fixed one misleading surface (a simulated
release record whose detail claimed "recorded by you"). **This is
prep, not external validation: the M4 G8 gate stays OPEN until real
independent sessions are run and recorded.**
