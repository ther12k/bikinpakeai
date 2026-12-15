# Dogfood M4 PREP — internal rehearsal (PR #24), 2026-12-15

> **PREP + internal rehearsal only. External gate OPEN / unproven.**
> No independent engineer has run the kit in
> `docs/dogfood/M4-EXTERNAL-VALIDATION.md`. Nothing here is external
> validation or user evidence, and the M4 exit gate G8 (independent
> users complete and correctly interpret the workflow) remains open
> until five real sessions are run and recorded from
> `results-template.json`.

## What was rehearsed

1. **Answer-key rehearsal (mock/fixture states).** The eight kit
   scenarios were driven through the shipped evidence functions in
   `tests/m4-external-validation-prep.test.ts`:
   - S1 success — locally verified binding holds; deployment is
     not observed and not delivered (S1 ends at ready-to-release,
     per its facilitator key); health stays unknown.
   - S2 failed → corrected — a failed verification record never
     verifies; the corrected run verifies on its own record only.
   - S3 interrupted verification — outcome reads interrupted, never
     passed.
   - S4 repository drift — HEAD move / dirty tree downgrades local
     verification; without a current pin the label ceiling is
     Agent reported.
   - S5 GitHub success + deployment failure — current GitHub CI
     evidence coexists with a failed deployment verdict; accepted
     revision not delivered.
   - S6 wrong-revision deployment — correlation different, release
     observed but accepted revision not delivered; preview-only
     evidence is a different environment, never production.
   - S7 superseded production — historical success noted as
     superseded; not currently delivered.
   - S8 bridge unavailable — manual ceiling Agent reported,
     verification stale without the bridge, prior deployment
     observation stale after disconnect.
   The kit's facilitator key matches what the product computes in
   every scenario. That validates the *key*, not user comprehension.
2. **Shipped-build visual rehearsal.** The packaged build was served
   locally and walked (sample project → Development → Deploy) with
   headless Chromium at desktop 1440×1000 and mobile 390×844.
   Screenshots were reviewed, not committed (repo stays lean, same
   as prior dogfood rounds).
   - Deployment-evidence panel: all nine dimension rows render as
     separate claims with plain-language details on both sizes;
     horizontal overflow 0 px on desktop and mobile; mobile rows
     stack full-width and stay readable.
   - Development stage: simulated activity/artifacts are labeled
     Simulated; "No agent-reported result attached yet" is explicit;
     bridge instructions state trusted-code/not-sandboxed and
     token-stays-in-bridge.

## Finding fixed in this PR

- **Simulated release record claimed "recorded by you."** In the
  sample project the Release record row read `Simulated v0.4.0` while
  its detail said "Local metadata recorded by you — not provider
  evidence." A first-time user could reasonably believe they (or a
  real release) recorded it. The detail is now kind-specific:
  simulated → "Simulated sample metadata — not recorded by you, and
  not provider evidence."; recorded/none keep honest variants.
  Re-screenshotted after the fix on desktop + mobile; regression-
  guarded in the rehearsal test.
- No other critical misunderstanding was found *by the author
  rehearsing their own product* — which is exactly why that cannot
  substitute for the external round. In particular, whether
  unfamiliar users conflate ready/serving/health, preview/production,
  or CI/deployment is precisely what S5–S7 exist to measure.

## What remains for the real gate

Recruit 5 independent solo engineers (5 materially different
repositories, 3 CLI agent families), run the kit verbatim, record
into `examples/dogfood-m4/results.json` from the template, fix any
critical misunderstanding in the interface, and only then claim G8
if ≥4/5 complete unassisted with 0 false-positive critical
decisions. **Until then: OPEN.**
