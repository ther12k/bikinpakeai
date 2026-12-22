# Vercel operator evidence — runbook (gate OPEN, unproven)

Status: **prep only**. No credentials were requested, stored, or used
to write this. The real-project sequence (M4 PR #23) stays an
explicitly unproven operator gate until an operator runs it on a
project they own and records the evidence below. Mock/fixture
results never count as this gate.

## Preconditions (operator-owned)
- A Vercel project the operator controls, linked to a Git repo whose
  identity the operator can state independently (owner/name).
- A read-only-scoped token created by the operator for this run,
  passed only via `BIKINPAKEAI_VERCEL_TOKEN` env to the bridge
  process; never pasted into the workspace, snapshot, export, issue,
  or chat. Revoke it after the run.
- Bridge started with explicit `--vercel-project <idOrName>` (and
  `--vercel-team` when applicable); capability off by default.

## Sequence to record (exact values, timestamps WIB)
1. Accepted revision SHA in bikinpakeai before observing.
2. Preview deployment: id, state, source revision, correlation
   (exact/different/unknown) as rendered.
3. Production pointer (`targets.production`): deployment id, state,
   source revision, correlation; preview≠production discrepancy if any.
4. Negative checks: meta-only SHA reads unverified; disconnect or
   token revocation makes the observation stale/unknown, never success;
   age >15 min reads stale.
5. Screenshot Deploy stage desktop + mobile showing separate rows,
   no single green verdict, no health claim.

## Stop conditions
Any credential prompt inside the workspace, any mutation/promotion
affordance, or correlation claiming exact from `meta` alone = stop,
record as FAIL, do not retry with broader token scope.

## Mock dry-run (rehearsal only, not this gate)
`bun examples/vercel-dryrun/run.ts` rehearses six named branches against
in-memory fixtures (exact, different, meta-only-unknown, stale,
preview-matches/production-differs, disconnect), labeled
`[MOCK dry-run]`, no network or credentials, and runs in CI's verify
job. Each branch pins the expected deployment id, environment, and
source SHA (meta-only pins `sha: null`). Passing it proves the
mapping/reconciliation path only; the operator gate below remains
OPEN until a live run is recorded.

## Evidence record template
`operator / date / project / accepted SHA / preview id+sha+correlation /
production id+sha+correlation / negative checks pass-fail / screenshots /
token revoked at` — fill only from the live run; blank = gate OPEN.
