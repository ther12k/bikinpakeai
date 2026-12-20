# Vercel operator runbook — worked MOCK record (not an executed run)

Status: **worked MOCK record only** — a filled-in template review,
not an executed end-to-end rehearsal. Every value below is
fabricated and labeled MOCK. This is not operator evidence, does not
close the Vercel gate, and must never be quoted as a live run. The
real sequence and evidence template live in
[VERCEL-OPERATOR-EVIDENCE.md](./VERCEL-OPERATOR-EVIDENCE.md); that
gate stays OPEN until an operator runs it on a project they own
with their own read-only token and the operator's approval. No
credential was requested, stored, or used for this dry-run.

## Dry-run record (all values MOCK)

- operator: MOCK-operator / date: MOCK-2026-12-20 / project: MOCK-project
- accepted SHA: `0000000000000000000000000000000000000000` (MOCK)
- preview: id `dpl_MOCKpreview`, state READY, source revision MOCK,
  correlation rendered `unknown` (meta-only SHA never reads exact)
- production pointer: id `dpl_MOCKproduction`, state READY, source
  revision MOCK, correlation `unknown`; preview≠production rows
  shown separately, no single green verdict
- negative checks are fixture expectations, not a live project:
  meta-only SHA → unverified; disconnect/revocation → stale/unknown,
  never success; age >15 min → stale. Executed offline evidence for
  the observation logic (not the operator sequence):
  `bun test tests/vercel-observation.test.ts` — 22 pass, covering
  explicit project identity, production-pointer correlation
  exact/different/unknown, preview never counts as production,
  missing/conflicting revision metadata, and identity-mismatch
  refusal. It does not exercise a real bridge, token, or Vercel
  API.
- screenshots: none — MOCK run produces no screenshots; the real
  run requires Deploy stage desktop + mobile captures.
- token revoked at: n/a — no token existed in this dry-run.

## What this rehearsal proves, and what it does not

Proves: the evidence template can be filled without inventing a
health claim, and the observation logic passes its offline tests.
The operator sequence itself has not been executed.
Does not prove: any real Vercel project state, correlation against
a real accepted revision, or operator readiness. Blank or MOCK
fields in a real record = gate OPEN.
