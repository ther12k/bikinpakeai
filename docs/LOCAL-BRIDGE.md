# Local bridge RFC (M2)

Status: **Slices 1–3 implemented (PR #9, PR #11, PR #12); explicit handoff write (M3 PR #18), locally verified runner (M3 PR #19), GitHub read-only observation (M3 PR #20), deployment evidence contract (M4 PR #22), and Vercel read-only deployment observation (M4 PR #23) implemented** — `bridge/bridge.ts` (bun, loopback HTTP, pairing code, read-only git state, result-file watching, observed diff, optional `--workspace <dist/index.html>` serving). Handoff write (`--allow-handoff-write`) and the verification runner (`--verify-command '<json argv>'`, repeatable) are separate operator-authorized capabilities, off by default; pairing grants neither. Written for M2
"Repository-Connected Single-Player Workspace" after the M1 baseline was
frozen (PR #7). Companion docs: [EVIDENCE-MODEL.md](EVIDENCE-MODEL.md),
[PROJECT-SCHEMA-V2.md](PROJECT-SCHEMA-V2.md).

## Why a bridge

M1 proved the loop with manual file transport: export `handoff.md` +
`bikinpakeai-handoff.v3.json` (v1 before PR #16), an external agent
implements, the user imports `bikinpakeai-result.v3.json` (legacy v1
still read). The remaining friction is exactly
that transport, plus the fact that the workspace cannot observe the
repository itself — everything it knows about a run is *reported* by the
agent (see EVIDENCE-MODEL.md).

The bridge is a small local companion process that connects one
bikinpakeai project to one user-owned git repository. The agent stays
external (Pi, Claude Code, Codex, OpenCode). The repository stays
user-owned. **The workspace remains fully usable without the bridge** —
manual export/import is a permanent supported path, not a fallback to be
removed.

## Non-goals

- No built-in/autonomous coding agent.
- No cloud account, auth service, collaboration, or team permissions.
- No proprietary hosting or deployment orchestration.
- No terminal emulation, no general-purpose git client.
- No BYOK/LLM integration (deferred to M3).
- The bridge is **not a remotely controllable shell**. There is no
  arbitrary-command endpoint, ever. Any future verification execution is
  a narrow, user-approved, allowlisted operation designed separately.

## Distribution model (decide before building)

bikinpakeai ships as a standalone single-file HTML artifact. A browser
opening a `file://` artifact has a different origin, storage partition,
and connection behavior than an app served from `http://localhost`.
Before committing to the bridge architecture, the read-only slice
(PR #9) must be tested against the **actual shipped standalone
artifact**, not only Vite dev mode, and must answer:

1. Can the standalone artifact open a loopback WebSocket/HTTP connection
   to the bridge from its real origin?
2. If the supported model becomes "bridge also serves the workspace on
   localhost", how do existing `localStorage` projects (keyed by the
   old origin) remain accessible? (Snapshot export/import is the
   migration path of last resort; IndexedDB schema v2 must not assume
   the origin never changes.)
3. What origin value does pairing validate for each supported model?

**Fail-closed default for `file://`:** a standalone artifact opened
from disk typically has an opaque origin (`Origin: null`) that cannot
be distinguished from any other local file or sandboxed frame. Origin
validation therefore cannot establish workspace identity for `file://`,
so **pairing from an opaque origin is refused by default**. The demo/
manual mode remains fully usable; bridge pairing requires a workspace
served from a known loopback origin (e.g. the bridge itself serving
the workspace on `http://127.0.0.1:<port>`), unless PR #9 proves a
pairing ceremony that binds the token to the specific artifact without
relying on `Origin` — in which case that proof, not convenience,
changes this default. Restoring existing projects into the
localhost-served workspace (snapshot export/import, schema v2
migration) is a prerequisite gate for that distribution model, tested
before pairing ships (see PROJECT-SCHEMA-V2.md cross-origin restore).

The RFC assumes the bridge is started as e.g. `bunx bikinpakeai-bridge`
(or an equivalent single binary) from the repository directory or with
an explicit `--repo <path>`. Packaging is an implementation detail of
PR #9; the security contract below is not.

## Trust boundaries

| Boundary | Rule |
| --- | --- |
| Network | Loopback only (`127.0.0.1` / `::1`). Never bind `0.0.0.0`. |
| Pairing | Explicit user pairing: bridge prints/shows a one-time pairing code (or the user confirms in the bridge terminal); workspace exchanges it for a session token. Token is per-bridge-process, stored only in memory/session storage, never in project snapshots or exports. |
| Origin | Validate the browser `Origin` header against the supported distribution model(s); reject unknown **and opaque (`null`) origins** even with a token — `file://` pairing is fail-closed by default (above). |
| Repository scope | Exactly one bound repository per bridge process, chosen by the user at startup or pairing. All file access is confined to that repository root (canonicalized, symlink escapes rejected). |
| Filesystem | No unrestricted filesystem API. Reads are limited to: git metadata, working-tree status/diff summaries, the result file, and explicitly allowlisted paths. |
| Execution | No arbitrary command execution endpoint. No automatic trust of commands found in task/result files. No automatic dependency installation. |
| Writes | Read-only by default. The one write capability (PR #18) is separately authorized by the operator at startup (`--allow-handoff-write`); pairing never grants it. It writes only `handoff.md` + `bikinpakeai-handoff.v3.json` at the bound repo root, only on an explicit confirmed request bound to the previewed existing-file digests, content must validate as a digest-consistent v3 handoff whose markdown is exactly its render, symlinked/non-regular destinations are refused, each file lands by atomic rename — atomic per file only, not as a pair: creation is atomic create-only (link) and overwrite is atomic conditional replace (Linux renameat2 EXCHANGE: the displaced file must prove previewed identity+digest or it is exchanged back; where that primitive is unavailable overwrite is refused and directed to manual download). A file counts as landed the instant its commit syscall succeeds (temp cleanup is separate), rollback touches only destinations still carrying this write's landed identity+digest, and a mid-write failure reports landed/rolled-back/needs-manual-recovery explicitly. The request is bound to the previewed repository identity + HEAD, re-observed by the bridge at write time. The bridge never commits, pushes, executes, or modifies source files. Manual copy/download remains permanent. |
| State honesty | Connected / disconnected / stale are distinct, visible states. A disconnected bridge must never leave "Live"-looking UI behind. |

## Vertical slices

### Slice 1 — read-only connection (PR #9)

```text
Start bridge → pair → bind repo → show branch → show HEAD
             → show working-tree change summary → disconnect
```

- Bridge reports: repo root name, current branch, HEAD commit,
  dirty/clean, changed-file summary (paths + status, not full diffs
  yet).
- Workspace Development stage shows this as independently observed
  repository state (evidence label: see EVIDENCE-MODEL.md).
- Disconnect (either side) returns the workspace to manual mode with
  no data loss; reconnect re-pairs or resumes with a fresh token.
- Done when: Development can display observed repo state with no manual
  import, tested against the shipped standalone artifact.

### Slice 2 — result watching + diff review (PR #11, implemented except handoff write)

- Bridge watches for `bikinpakeai-result.v3.json` (preferred) and
  legacy `bikinpakeai-result.v1.json` (and its v1.1
  successor) in the repo root; on change it notifies the workspace.
  The workspace validates the contract and execution identity
  (`ctxId`, `runId`, `baseCommit`, `headCommit` — see
  EVIDENCE-MODEL.md) and shows **"New result available — review"**.
  A detected result is never silently applied over an accepted run.
- Watcher must tolerate: partially written JSON (debounce + parse
  retry), atomic rename replacement, duplicate fs events, repeated
  imports of the same run, results for older specs, multiple runs of
  the same spec, branch switches mid-run, missing/inconsistent commit
  references, uncommitted changes, bridge disconnect/reconnect.
- Workspace shows actual git changes (observed) next to agent-reported
  changed files. Since PR #17 the comparison gates evidence: Repo
  matched requires the reported set to equal the observed run diff
  (`/api/repo/commit-diff?sha=<head>&base=<base|none>`; legacy v1
  omits `base` for the single-commit diff), and a mismatch is shown
  with the differing paths instead of earning the label.
- Handoff write (PR #18, implemented as a separate capability):
  workspace may ask the bridge to write `handoff.md` /
  `bikinpakeai-handoff.v3.json` into the bound repo root — named
  files only, preview of destination + existing digests first,
  overwrite only with the previewed digests (a change since preview
  conflicts with 409), atomic rename per file. Without
  `--allow-handoff-write` the endpoint refuses (403) even paired.
  Handoff files are transport, like the result file: excluded from
  dirty/changed-files/diff so writing one cannot dirty the evidence
  pin.
- Selected-command locally verified runner (PR #19, separate capability; one selected command only, other required checks not established): the operator
  allowlists exact argv commands at startup
  (`--verify-command '["bun","test","tests/"]'`, repeatable, max 8)
  and explicitly acknowledges trusted-code-only execution with
  `--allow-verify-trusted-repo`. Commands run as ordinary host
  processes with the bridge user's filesystem/network privileges:
  allowlist + env scrub are not isolation or sandboxing, and no
  such claim is made; untrusted repository code must not use this.
  The paired workspace selects one by id only — it can never supply a
  command, argv, shell string, cwd, or environment, and commands from
  handoff/result/task files are never executed. Runs spawn argv
  directly (no shell) in the bound repo, stdin closed, scrubbed
  environment (no inherited secrets), 120 s timeout, 64 KiB output
  cap, process-group kill on timeout/cancel/disconnect, one at a
  time. The repo must be clean at the expected head before the run;
  drift during the run makes the outcome unknown, never passed.
  Leader exit alone does not finish a run: the whole process group
  must be verified dead (bounded TERM→KILL cleanup) before the
  record is minted and the single slot released; leftover
  descendants that had to be killed make the outcome unknown.
  Outcomes distinguish passed / failed / interrupted (cancel, timeout,
  signal) / unknown (drift, spawn failure). The bridge-minted record
  binds command + runId/ctxId/spec+handoff digests + repo/head and is
  session evidence only: never persisted, imported, or exported, so
  an agent-written result cannot earn Locally verified. The label
  holds only while the accepted v3 result, active export, and current
  clean repo observation all still match; any drift or disconnect
  downgrades it. Manual verification remains permanent.
- GitHub read-only observation (PR #20, separate capability): the
  operator binds an explicit repository at startup
  (`--github-repo owner/name`) and supplies a read-only token via
  the `BIKINPAKEAI_GITHUB_TOKEN` environment variable only — never
  a CLI arg (ps-visible), never sent to the workspace, never
  logged, never persisted in snapshots/exports/IndexedDB. The
  paired workspace can only trigger an observation; it supplies no
  repository, commit, or token. The bridge issues fixed GET-only
  requests to `api.github.com` (repository, exact local HEAD
  commit, its pull requests, check-runs, combined status),
  refuses redirects, caps responses at 1 MiB under one 10 s
  deadline, and echoes only HTTP status on error. A parseable
  local `origin` remote naming a different repository refuses the
  observation before any request; HEAD drift during it refuses to
  mint evidence. The observation is session-only and downgrades
  when local HEAD moves or it ages past 15 minutes. Disconnect =
  restart the bridge without the flags; revoke the token at
  GitHub. Manual/offline operation remains permanent.
- Vercel read-only deployment observation (PR #23, separate
  capability): the operator binds an explicit project at startup
  (`--vercel-project <idOrName>`, plus `--vercel-team
  <teamIdOrSlug>` for team projects; absent team means the token
  owner's personal account, stated explicitly) and supplies a token
  via the `BIKINPAKEAI_VERCEL_TOKEN` environment variable only —
  capture-then-delete, never a CLI arg, never sent to the
  workspace, never logged, never persisted in
  snapshots/exports/IndexedDB, and scrubbed from every child
  process (git + verification allowlist environments). The paired
  workspace can only trigger an observation (`confirmed` only; any
  project/team/token field is refused); it supplies no binding.
  The bridge issues fixed GET-only requests to `api.vercel.com`
  (`/v9/projects/<bound>` for identity + the
  `targets.production` current-production pointer, and
  `/v7/deployments?projectId=<resolved>&limit=20`, team-scoped
  when bound), refuses redirects, caps responses at 1 MiB under
  one 10 s deadline, and echoes only HTTP status on error (429
  adds a bounded Retry-After; 401/403 reads as revoked/insufficient
  and invalidates prior evidence to stale). Project/team identity
  mismatch refuses to mint evidence. Mapping
  (`src/vercel-observation.ts`) feeds the PR #22 contract: current
  serving is ONLY the provider-established `targets.production`
  pointer when ready/production — the latest ready deployment is
  never inferred serving, and without a pointer serving is
  unknown; non-pointer production is not-serving only when a
  pointer was established; preview (target null/`preview`) is
  never production; source revision counts only when the
  deployment's provider `gitSource` matches the project's linked
  Git repository identity (`project.link` type + repoId) with a
  consistent full SHA — deployment `meta` is caller-settable, so a
  meta-only SHA is unverified (correlation unknown, never exact
  delivery), as are missing/short/conflicting values; ready is not
  application health; pagination beyond the fetched page is
  truncated *history* (current pointer unaffected), while missing
  pointer/identity/revision provenance is incomplete *current*
  evidence — neither ever reads as success. The Deploy stage
  shows production-pointer vs latest-preview rows with per-row
  revision correlation and flags preview-exact/production-different
  discrepancies; the external link is the validated inspector or
  deployment URL only. Observations are session-only: disconnect,
  re-pair, revocation, or a failed re-observation makes them stale
  history, and age past the PR #22 TTL downgrades them. There is
  no deploy/promote/mutation path at all. **Real-project gate
  unproven in this PR's environment** (no Vercel credentials were
  available and none were requested or stored): acceptance was
  demonstrated with mock/fixture payloads through the real bridge
  endpoint; an operator with a user-controlled test project should
  still run preview-exact → production-different →
  production-exact → superseded/rollback → disconnect/revoke
  against it before treating the connector as field-proven.
  Manual/offline operation remains permanent.
- Implementation notes (PR #11): the bridge watches the repo root
  (`fs.watch`, debounced, version counter on repo state) and every
  state poll recomputes result-file metadata (size/mtime/sha256), so
  missed fs events still surface. The result file is the only
  allowlisted file read: exact name at the repo root, `O_NOFOLLOW`
  (symlinks refused), regular file only, 2 MB cap. It is excluded
  from dirty/changed-files/diff — it is transport, not source — and
  reported separately. Observed diff is git numstat (working tree vs
  HEAD, and per-commit via a validated hex sha), display file list
  capped at 200 with totals over all files, plus the complete path
  set (computed before the cap, itself capped at 10,000) and the
  resolved diff identity (`commit`, `baseCommit`, `baseKind`:
  range / empty-tree for explicit null base / single-commit) so the
  workspace verifies the full reported set exactly and rejects a
  diff describing another commit/base. A detected result is fetched once
  per content identity, validated like manual import, quarantined
  with reasons on failure, and applied only on explicit user accept;
  re-detecting the accepted run's exact content does not re-prompt.

### Slice 3 — localhost preview (PR #12, implemented)

- User-selected local preview URL (e.g. `http://127.0.0.1:5173`) shown
  in Testing with honest connected/offline/unavailable states and an
  open-in-browser fallback when embedding is blocked.
- The bridge does not start dev servers in M2; it may only check
  reachability of the user-provided URL. Starting processes is a
  separate, explicitly approved design.
- Implementation notes (PR #12): `POST /api/preview/probe` requires the
  paired token plus explicit user confirmation of the exact URL. Guard
  (`src/preview-probe.ts`): http(s) loopback host literal + explicit
  port, no credentials/fragment, bridge's own port refused. One GET, no
  forwarded headers/body, 3 s timeout, redirects manual and
  same-origin only (max 3), one shared 3 s deadline, response read
  bounded to 64 KB for `<title>` — the body is never returned. The
  probe pins repo HEAD/branch/dirty at probe time, is bound to the
  exact normalized URL (editing hides the old result), and its label
  ceiling is "Preview reachable" (final 2xx) — transport only, never
  Locally verified. Testing does not auto-embed the live preview
  (an iframe load would escape the bridge redirect policy); it shows
  text status plus explicit Open in browser. The URL is stored per
  project on-device only and never exported in snapshots.

## Protocol sketch (bridge protocol v1)

Versioned independently of snapshot/handoff/result schemas:

```text
Project snapshot schema: v2   (PROJECT-SCHEMA-V2.md)
Handoff contract:        v1 → v1.1 additive (EVIDENCE-MODEL.md)
Result contract:         v1 → v1.1 additive
Bridge protocol:         v1
```

Messages (JSON over loopback WebSocket, or HTTP + SSE — PR #9 decides;
semantics fixed here):

| Message | Direction | Payload |
| --- | --- | --- |
| `pair` | workspace → bridge | pairing code → session token |
| `repo.state` | bridge → workspace | branch, HEAD, dirty, changed-file summary |
| `result.available` | bridge → workspace | result file metadata (mtime, size); content fetched on user review |
| `result.fetch` | workspace → bridge | returns result file content for validation in-workspace |
| `handoff.write` | workspace → bridge | named handoff files to write into repo root |
| `preview.status` | bridge → workspace | reachability of user-selected preview URL |
| `disconnect` | either | clean teardown; token invalidated |

Validation of result/handoff content happens in the workspace with the
same validators as manual import. The bridge transports bytes; it does
not confer trust.

## Failure behavior

- Bridge absent/down: workspace is in manual mode; no error spam, one
  clear disconnected state.
- Repo moved/deleted/branch switched: state becomes stale, labeled as
  such; previously accepted evidence keeps its recorded revision.
- Token/origin mismatch: connection refused, no partial data.
- Partial/corrupt result file: quarantined with a visible reason,
  never half-applied (same atomicity rules as manual import).

## Open questions for PR #9

1. WebSocket vs HTTP+SSE given the standalone-artifact origin.
2. Pairing UX: code entry vs terminal confirm vs both.
3. Does the bridge serve the workspace HTML (origin change + storage
   migration) or only talk to the standalone artifact?
4. Windows path/symlink canonicalization specifics.


## Spec assistant capability (bridge custody)

Off by default. `--spec-assistant-account <label>` +
`BIKINPAKEAI_OPENAI_API_KEY` (env only, capture-then-delete)
enables `POST /api/spec-assistant/preview` + `/propose` + `/cancel` for the paired
workspace: exact previewed context only, one-time terminal approval code bound to context digest/account/session, fixed provider
endpoint/model/prompt/schema in the bridge, one in-flight,
duplicate requestIds refused, per-process cap + rate limit,
metadata-only logging, proposals advisory only. No add-key UI
exists; manual planning is permanent. See
`docs/BYOK-SPEC-ASSISTANT.md` section 9.
