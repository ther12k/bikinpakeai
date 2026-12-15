# Dogfood M3 — multi-agent, multi-repository (PR #21), 2026-12-15

Closes Astra's M3 gate G9 (multi-agent, multi-repository dogfood
under the M3 workflow) with documented, replay-guarded artifacts.
M2 dogfood (`examples/dogfood-m2/`) exercised Pi + Muse under
the v1 workflow; dogfood-v2 (`examples/dogfood-v2/`) closed S1b/S3b
with script-written Codex-identity results, honestly labeled. This
round exercises the M3 workflow end to end — v3 run binding,
bridge locally-verified runner, GitHub read-only observation — with
two real agent executions on two materially different repositories.

| Scenario | Agent family | Repository | Evidence | Result |
| --- | --- | --- | --- | --- |
| notes-ts | Muse (subagent session implementing PR #21) | Throwaway TypeScript/Bun library | Handoff v3 → implementation commit → result v3 echoing run binding → bridge verification record **passed**, bound to run/head, clean tree | PASS |
| wordcount-py | Codex (`codex exec`, gpt-6.2-sol via CCS) | Throwaway Python library | Handoff v3 → Codex implementation + tests → result v3 → bridge verification record **passed**, bound to run/head | PASS |
| GitHub observation | — (bridge connector) | `ther12k/bikinpakeai` @ `4a0ae76` (main) | Real `observeGithub` against api.github.com: CI **success** 1/1, PR #20 closed, branch `main`, local remote matched | PASS |

Notes, honestly:

- **No external users — operator-assisted, internal-only.** Both
  agents are the project's own tooling, run by the operator on
  throwaway local repositories; this is workflow evidence, not
  market validation. External dogfood remains an M4 gate.
- Codex's sandbox had a read-only `.git`: it implemented and
  verified the change but could not commit, and its result file
  recorded that blocker (and was not fully contract-shaped). The
  operator created the commit from Codex's unchanged working tree
  and completed the result file to the v3 shape; the result notes
  say so. Pi (killed after ~8 minutes, no changes) and OpenCode
  (420 s timeout, no changes) were attempted on the same handoff
  before Codex.
- The first wordcount-py verification run returned
  **unknown/drift** — correctly: the test invocation created
  `__pycache__` and dirtied the tree mid-run. Re-running with
  `python3 -B` (no bytecode) passed. The gate was not relaxed.
- Verification records committed here are historical copies for
  replay/documentation. Live "Locally verified" evidence is
  session-only and is never imported from files like these.
- The GitHub token was supplied via the
  `BIKINPAKEAI_GITHUB_TOKEN` environment variable only and appears
  in no artifact. "GitHub observed" is remote provenance for that
  commit at that time — not deployment proof.
- Throwaway repositories' commits are recorded in `results.json`
  but are not pushed anywhere. Screenshots (desktop + mobile) of
  the shipped build were captured and reviewed for this PR; they
  are not committed, to keep the repo lean.

Artifacts: both handoffs, both results, both verification records,
`github-observation.json`, and `results.json` with per-scenario
pass/head/execution labels. All are replay-guarded by
`tests/m3-regression-closure.test.ts`.
