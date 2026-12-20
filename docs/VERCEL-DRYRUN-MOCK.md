# Vercel operator runbook — dry-run with MOCK evidence

Status: **MOCK dry-run only**. Every value below is fabricated for
rehearsal and labeled MOCK. This is not operator evidence, does not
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
- negative checks rehearsed against fixtures, not a live project:
  meta-only SHA → unverified; disconnect/revocation → stale/unknown,
  never success; age >15 min → stale. The corresponding unit
  coverage is `tests/vercel-observation.test.ts`.
- screenshots: none — MOCK run produces no screenshots; the real
  run requires Deploy stage desktop + mobile captures.
- token revoked at: n/a — no token existed in this dry-run.

## What this rehearsal proves, and what it does not

Proves: the runbook sequence is followable end to end and the
evidence template can be filled without inventing a health claim.
Does not prove: any real Vercel project state, correlation against
a real accepted revision, or operator readiness. Blank or MOCK
fields in a real record = gate OPEN.
