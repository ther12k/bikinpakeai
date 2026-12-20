# Vercel runbook dry-run (MOCK ONLY)

`bun examples/vercel-dryrun/run.ts` rehearses the operator runbook
sequence in `docs/VERCEL-OPERATOR-EVIDENCE.md` against in-memory
fixture payloads: exact / different / meta-only-unknown / stale /
preview-matches-production-differs / disconnect.
No network, no credentials, no real project.

This is rehearsal evidence only. It does **not** close or advance
the real-project operator gate, which stays OPEN until an operator
runs the runbook live on a project they own and records it.
