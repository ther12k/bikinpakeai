# Dogfood v2 — evidence closure (S1b/S3b), 2026-12-15

Executed with the shipped single-file artifact (`dist/index.html` built
from this branch) served by the local bridge, driven in Chromium
against a throwaway local git repository. Closes the two M2 evidence
limitations (Astra S1b/S3b); the same scenarios are permanent
regression fixtures in `tests/evidence-closure.test.ts`.

| Scenario | Evidence | Result |
| --- | --- | --- |
| S1b non-empty diff: handoff exported with bridge connected (base + repository recorded), result reports `app.txt` + `feature.txt` | **Repo matched**, full run binding, "Reported changed files match the observed run diff" (2 files) | PASS |
| S1b deliberate mismatch: same run/commit, invented `src/evil.ts` in `changedFiles` | **Agent reported** — "reported changed files differ from observed run diff — only reported: src/evil.ts"; restoring the correct result re-earns Repo matched | PASS |
| S1b drift: new commit after the match | Evidence downgrades to **Agent reported** (stale) | PASS |
| S3b failed alone: Design approved, build checklist complete, all manual preflight checks ticked, failed run repo-matched | Preflight `[✓, ✗ UI test cases, ✓, ✓, ✓]`, Deploy **Not ready to deploy** — the failed verification is the only blocker | PASS |
| S3b corrected run (new export) | **Repo matched**, Deploy **Ready to deploy** | PASS |
| S3b late stale success: newer run failed, then the corrected run's success file replayed | Result file **quarantined** (runId mismatch), Deploy stays **Not ready to deploy** | PASS |
| Manual workflow: disconnect bridge, explicit return to manual | Manual mode accepted in Deploy | PASS |

Notes, honestly:

- Additional CLI agent family: a real `codex exec` run was attempted
  against the S1b handoff but could not run in this environment
  (`ERROR: Missing environment variable: CCS_API_KEY`). **Every
  dogfood-v2 result file is script-written with agent identity
  `Codex`** (S1b and S3b alike) — identity exercised, not a real
  Codex execution; `results.json` records this per scenario as
  `agentExecution`. Pi and Muse were the M2 families.
  Codex/OpenCode identity validation is also covered in
  `tests/evidence-closure.test.ts`.
- S1b exposed a real bug, fixed in this PR: reported-vs-observed
  `changedFiles` comparison was display-only, so a mismatched result
  still earned Repo matched. The observed run diff
  (`baseCommit..headCommit`) now gates pinning and strict release
  recording.
- The throwaway repo's commit SHAs are recorded in `results.json` but
  are not pushed anywhere.
- Screenshots (desktop + mobile Deploy) were captured per scenario
  during the run and reviewed visually; they are not committed to
  keep the repo lean.

Artifacts here: the four handoffs, the six result files (S1b matched +
mismatch; S3b failed + corrected + newer failure + stale success),
and `results.json` with per-scenario pass/head/ctxId. All artifacts
are replay-guarded by `tests/evidence-closure.test.ts`.
