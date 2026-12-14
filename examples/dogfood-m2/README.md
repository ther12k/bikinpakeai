# M2 dogfood gate — 2026-12-15

Executed with the shipped single-file artifact (`dist/index.html` built from
main `d7ffcbc`) served by the local bridge, driven in Chromium. Three
scenarios, two agent identities (Pi, Muse):

| Scenario | Agent | Evidence | Result |
| --- | --- | --- | --- |
| S1 own repo (`ther12k/bikinpakeai` @ `d7ffcbc`) bound via bridge, result watched + accepted | Pi | **Repo matched**, reported files match observed diff | PASS |
| S2 other local git repo, feature commit, result watched + accepted | Muse | **Repo matched**, `app.txt +1 −0` observed = reported | PASS |
| S3 failed run (status `failed`, verification `failed`) accepted, then corrected run | Pi | Testing shows failed verification, Deploy **Not ready to deploy**; corrected result accepted → **Repo matched** | PASS |

Notes, honestly:

- S1's result reports the merge commit itself, so the observed commit diff is
  empty (merge commit); reported `changedFiles` is therefore empty and matches.
- S3's Deploy block also reflects incomplete Design preflight; the failed
  verification itself is shown in Testing (`Agent reported · Pi`, failed row)
  and a failed/partial result cannot be release-ready (PR #7 regression).
- S2/S3 used a throwaway local repo; its commit SHAs are recorded in
  `results.json` but are not pushed anywhere.
- Screenshots (desktop) were captured per scenario during the run and reviewed
  visually; they are not committed to keep the repo lean.

Artifacts here: the three handoffs, the four result files (S3 has failed +
corrected), and `results.json` with per-scenario pass/head/ctxId.
