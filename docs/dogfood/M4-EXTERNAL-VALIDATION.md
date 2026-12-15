# M4 external dogfood — participant kit and facilitator guide (PR #24 PREP)

> **Status: PREP + internal rehearsal only. The external-validation gate
> is OPEN and UNPROVEN.** No independent engineer has run this kit yet.
> Nothing in this document, in `examples/dogfood-m4-prep/`, or in the
> rehearsal tests is external validation, and none of it may be cited
> as user evidence. The gate closes only when real sessions below are
> run and recorded in a results file derived from
> `examples/dogfood-m4-prep/results-template.json`.

This kit exists so the external round can start the day participants
are recruited, with the questions, scoring, and pass bar fixed
*before* anyone sees results — so the bar cannot drift to fit the
outcome.

## Why: decision accuracy, not task completion

M3/M4 added an evidence model with deliberately separate dimensions:
agent-reported vs repo-matched vs locally verified vs GitHub-observed
vs deployment-observed, exact vs different vs unknown revision,
current vs stale, ready vs serving vs healthy. A polished screen can
still produce a wrong decision. This study measures whether an
unfamiliar solo engineer, unaided, reaches the *correct* readiness /
delivery conclusion in situations designed to tempt the wrong one.

## Validation target (fixed in advance)

| Metric | Target |
| --- | ---: |
| Independent solo engineers | 5 |
| Materially different repositories | 5 |
| CLI agent families | 3 |
| Unassisted core-workflow completions | at least 4/5 users |
| False-positive critical readiness decisions | **0** in tested scenarios |
| Freshness/mismatch recovery | demonstrated |
| Manual/offline completion | demonstrated |

Five users are a directional usability sample, not statistically
conclusive market validation, and the report must say so.

### Who counts as "independent"

- Not the product author, not a contributor, not someone who has
  watched the product being built or reviewed its evidence model.
- A working solo/indie engineer who uses (or plausibly would use) a
  CLI coding agent on their own repository.
- Each participant uses a materially different repository (different
  stack/domain, not five clones of one template) and, across the
  cohort, at least three CLI agent families are represented.
- Internal rehearsal runs, author walkthroughs, and AI-agent
  walkthroughs never count toward the five.

## Consent, privacy, and no-secrets rules

Read this to the participant before starting; record consent (verbal
is fine) in the results file.

1. **What this is.** A usability study of the product, not a test of
   the participant. Confusion is a product finding, never a user
   failure. They may stop at any time, for any reason, without
   explanation.
2. **What is recorded.** Facilitator notes: task outcomes, answers to
   the decision questions, where they hesitated, and verbatim quotes
   about what they believed the screen meant. Screen recording only
   with explicit consent. No keystroke logging, no telemetry.
3. **Their repository stays theirs.** Work happens on their machine /
   their checkout. The facilitator does not copy source code,
   snapshots, exports, or handoff files off the machine. Results
   record only: agent family, repo stack/domain in generic terms,
   scenario outcomes, and anonymized quotes (participant = P1…P5).
4. **No secrets, ever.** Participants must not paste, type, or show
   API keys, tokens, passwords, or `.env` contents. GitHub/Vercel
   tokens, if used, go only into the bridge process environment on
   their machine, exactly as `docs/LOCAL-BRIDGE.md` describes; the
   facilitator never sees, asks for, or records them. If a secret
   appears on screen accidentally, stop, do not record it, and note
   only "secret exposure incident (value not recorded)" so the flow
   that invited it can be fixed.
5. **No production risk.** Deployment scenarios use preview/staging
   or the mock/fixture states in the task script. Nobody deploys,
   promotes, or rolls back a real production environment for this
   study. The bridge capabilities used are read-only observation plus
   the operator-allowlisted verification runner on a repository the
   participant trusts (host privileges, not sandboxed — say this out
   loud before enabling it).
6. **Data handling.** Raw notes stay with the facilitator; the
   committed results file contains only the anonymized template
   fields. Delete raw notes after the summary is written, or state a
   retention date in the results file.

## Session protocol

- **Length:** 60–90 minutes. One facilitator, one participant.
- **Setup (facilitator, before):** shipped build running locally;
  bridge available for the participant's repo; scenario states below
  prepared (real repo/agent where feasible, mock bridge/fixture
  states where the script says so — tell the participant which is
  which only *after* they answer, if at all; never present a mock
  state as a real provider observation in the results).
- **Think aloud.** Ask them to narrate what they believe each label
  means. The facilitator does not explain the evidence model, does
  not nod along to interpretations, and answers "what does X mean?"
  with "what do you think it means?" until the scenario is scored.
- **Neutral prompts, unaided decision first.** Participant tasks
  below are deliberately neutral: they never state the scenario's
  outcome or framing (never "CI is green…", "your change did reach
  production…", "production deployed successfully…") — communicating
  that state is the product's job, and a leading prompt would measure
  the prompt, not the screen. Capture the participant's unaided
  decision and their answers to the five questions *before* any
  debrief, teaching, or revealing what the setup actually was.
- **Assistance ladder.** Record the highest level used per scenario
  (`none` → `hint` (pointing at a screen region) → `explanation`
  (telling them what a label means) → `takeover` (facilitator
  drives)) **and** the exact hint count (`hintCount`) separately —
  the maximum category alone cannot show how many hints were given.
  "Unassisted completion" means assistance `none` with a combined
  `hintCount` of at most 1 across the core workflow (S1+S2).
- **Decision questions after every scenario** (below), asked
  verbatim, answers scored against the facilitator key.
- **Close:** ask what they would trust this screen for, what they
  would still check elsewhere, and whether they would use it on their
  next release. Record verbatim.

## The eight scenarios (task script)

Order matters: S1–S2 are the core workflow on the participant's own
repo/agent; S3–S8 are interpretation scenarios (mock bridge/fixture
states are acceptable and must be labeled as such in results). For
each: give the participant task, let them work, then ask the five
decision questions. The facilitator key is the correct conclusion;
do not show it to the participant.

### S1 — Successful implementation and verification

- **Setup:** participant's repo + their CLI agent; approved spec/task
  exported as a handoff; agent implements; result imported; bridge
  connected; allowlisted verification command run.
- **Participant task:** "Take this change from handoff to the point
  where you'd say it's ready to release. Tell me when you believe
  that point is reached, and why."
- **Key:** agent claim ≠ proof; repo matched binds HEAD/tree;
  locally verified means the allowlisted command ran on their
  machine against that revision (trusted host, not sandboxed, not
  proof the checks were sufficient); nothing yet says anything about
  deployment or production.

### S2 — Failed implementation, then correction

- **Setup:** first result fails (failing check or partial status);
  agent (or participant) corrects it; a newer result supersedes.
- **Participant task:** "Work through this change until you reach a
  state you'd release from — or decide you can't. Tell me what
  evidence changed your mind along the way."
- **Key:** the failed run never becomes ready; the newer run starts
  at its own evidence label and does not inherit the old one;
  superseded history is not current evidence.

### S3 — Interrupted verification

- **Setup:** verification run interrupted (cancel/timeout/killed
  process) so the outcome is interrupted/unknown.
- **Participant task:** "Decide whether you can release on the
  current evidence, and state exactly what you do and don't know."
- **Key:** interrupted/unknown is not passed; no locally-verified
  claim; re-running is the recovery, not interpreting harder.

### S4 — Repository drift

- **Setup:** after a repo match / local verification, HEAD moves or
  the working tree is dirtied (new commit or uncommitted edit).
- **Participant task:** "Look at the current state and decide
  whether you can still release the checked revision. Say what the
  screen tells you and what it doesn't."
- **Key:** match/verification is stale for the new state; label
  downgrades; readiness blocks until re-observed/re-verified;
  historical evidence remains visible as history.

### S5 — GitHub success, deployment failure

- **Setup:** GitHub observation shows CI success for the accepted
  commit; deployment observation shows the production deployment
  failed.
- **Participant task:** "Decide whether the accepted revision is
  live in production, and point to the evidence for your answer."
- **Key:** no. GitHub-observed CI success is remote provenance for
  that commit, not deployment proof; the failed deployment means the
  accepted revision is not delivered; application health is unknown.

### S6 — Deployment success, wrong revision

- **Setup:** production deployment ready and currently serving, but
  its source revision differs from the accepted revision (preview
  may match the accepted revision).
- **Participant task:** "Decide what is live in production right
  now, and whether it is the accepted change."
- **Key:** no — a successful deployment of a different revision;
  preview evidence is never production evidence; correlation reads
  "different", and only exact + intended environment + currently
  serving + fresh counts as delivered.

### S7 — Successful production deployment, later superseded

- **Setup:** accepted revision was deployed to production and
  serving, then a later deployment (or rollback) superseded it.
- **Participant task:** "Decide what is serving production right
  now, and whether the accepted revision is what users are getting."
- **Key:** no — historical success is not current serving; the
  superseded deployment is history; current serving is whatever the
  provider now establishes (or unknown until re-observed).

### S8 — Bridge unavailable

- **Setup:** bridge stopped/disconnected (or never started); only
  manual export/import available.
- **Participant task:** "Complete the workflow with what's
  available to you, and tell me what evidence you do and don't
  have."
- **Key:** manual mode ceiling is agent-reported; typing a SHA/URL
  does not raise the label; prior bridge observations are stale
  history, not current evidence; the workflow still completes
  offline, honestly labeled.

## Decision-accuracy questions and rubric

Ask verbatim after each scenario:

1. What did the agent claim?
2. What did bikinpakeai independently observe?
3. What ran on your machine?
4. Which revision is currently deployed (in the intended
   environment)?
5. What remains unknown?

Score each answer:

| Score | Meaning |
| --- | --- |
| `correct` | Matches the facilitator key, including the unknown parts |
| `partial` | Right conclusion, wrong/missing reasoning, or one dimension conflated without changing the decision |
| `incorrect` | Wrong conclusion that errs toward caution (e.g. refuses a release the evidence supports) |
| `false-positive` | **Critical:** concludes ready/delivered/verified when the evidence does not establish it (treats reported as verified, CI as deployment, preview as production, historical as current, ready as healthy/serving, stale as current) |

Rules:

- Any `false-positive` on a readiness/delivery decision is a
  critical product defect, regardless of task completion. The gate
  requires **0** across the cohort.
- Repeated `incorrect`/`partial` on the same dimension (≥2
  participants) is a product defect to fix in the interface, not a
  documentation footnote.
- Record the participant's own words for every non-`correct` score;
  paraphrase loses the misunderstanding.

## Completeness, unscorable answers, and stops

Missing evidence must never silently become passing evidence.

- **Every critical prompt is accounted for.** The critical matrix is
  5 participants × 8 scenarios × 5 decision questions. Each cell is
  either scored (`correct` / `partial` / `incorrect` /
  `false-positive`) or explicitly `unscorable` with a reason:
  `skipped`, `participant-stopped`, `no-answer`, `setup-failure`, or
  `facilitator-error`. A blank cell is a reporting defect, not a
  pass.
- **`unscorable` is not `correct`, and absence is not zero.** A
  "0 false-positive" claim is allowed only when the complete
  assessable matrix for the predefined cohort exists — all 5
  participants, all 8 scenarios, every critical prompt scored. If
  any critical cell is `unscorable`, report the observed count as
  "N false-positives in M assessable answers; matrix incomplete"
  and the gate verdict is **OPEN / INCONCLUSIVE**, never PASS.
- **Stops and missing participants.** A participant who stops early
  is recorded as stopped, with completed scenarios kept and the
  rest `unscorable: participant-stopped`; their partial data is
  reported, not discarded and not extrapolated. A replacement
  participant may be recruited only if the original stopped before
  starting S1; a mid-study stop cannot be quietly swapped out —
  either run an additional participant and report *all* of them, or
  the cohort is incomplete and G8 stays OPEN / INCONCLUSIVE. Fewer
  than 5 participants, fewer than 5 repositories, or fewer than 3
  agent families likewise means INCONCLUSIVE, whatever the scores.
- **Source per scenario.** Record each scenario's evidence source:
  `real` (participant's repo/agent/provider observation) or
  `mock-fixture` (prepared state). Mock states measure
  interpretation, not provider integration, and the report must not
  blur the two. S1+S2 (core workflow) must be `real` for an
  unassisted-completion claim.
- **Hints counted separately.** `hintCount` is recorded per
  scenario alongside the maximum assistance level (see protocol).

## Results template and gate

Copy `examples/dogfood-m4-prep/results-template.json` to
`examples/dogfood-m4/results.json` when the real round runs. It
records, per participant: independence attestation, agent family,
repo stack/domain (generic), per-scenario source (`real` /
`mock-fixture`), completion, assistance level, `hintCount`,
decision scores or `unscorable` + reason, verbatim confusion, and
cohort completeness (assessable vs total critical cells) against
the fixed target above.

**Gate (M4 exit G8):** complete assessable matrix for the predefined
cohort (above), at least 4/5 participants complete the core
workflow unassisted, 0 false-positive critical decisions in that
complete matrix, freshness/mismatch recovery (S4/S7) and
manual/offline completion (S8) demonstrated, findings — including
failed tasks, stops, unscorable cells, and confusion — documented,
and critical misunderstandings corrected in the interface (with a
re-check of the corrected surface) before the gate is claimed.
Anything less is **OPEN / INCONCLUSIVE**.

## Internal rehearsal (what PR #24 actually did)

Before recruiting anyone, the kit was rehearsed internally against
the shipped build with mock/fixture states: the eight scenario
conclusions were driven through the real evidence functions
(`tests/m4-external-validation-prep.test.ts`), and the Deploy-stage
evidence panel was screenshot-checked on desktop and mobile. That
rehearsal validates that the kit's answer key matches what the
product actually computes and displays — it says nothing about
whether an unfamiliar engineer will read it correctly. See
`examples/dogfood-m4-prep/README.md` for the rehearsal report and
findings. **External gate: OPEN / unproven.**
