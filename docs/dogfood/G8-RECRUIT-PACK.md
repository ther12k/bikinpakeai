# G8 recruit pack — external validation (gate OPEN, 0 participants)

Status: **recruiting material only. Participants run: 0.** Nothing here
is user evidence; the gate in `M4-EXTERNAL-VALIDATION.md` stays OPEN
until 5 independent solo engineers complete the fixed kit and the
complete assessable matrix is recorded. Do not cite outreach,
replies, or scheduled sessions as validation.

## Public examples opener (demo material, not evidence)

Arena demo material: `docs/arena/` holds the blind benchmark
protocol and a Simulated dry-run report (no model ran, no result
claimed). Use it to show how bikinpakeai labels evidence; do not
present it as a benchmark result or as G8 evidence.


Three read-only public examples ship in the build and open without
login — use them as the 2-minute opener before screening, so a
candidate sees the whole loop before committing an hour:

- Gallery: `?view=examples` on the shipped build / local preview
  (for example `http://localhost:4173/?view=examples` for the
  packaged build). No public deployment is claimed by this pack;
  deploy/publish is a separate operator gate, so share the route on
  whatever origin you actually serve, never an invented live URL.
- Direct examples: `?view=example&example=klinik-gigi-booking`,
  `?view=example&example=warung-stok-kasir`,
  `?view=example&example=dogfood-bikinpakeai`.
- A share link (`?view=share#…`, copied from an example page)
  carries the snapshot in the link itself and opens read-only; the
  recipient can copy it into their own browser workspace as a new
  local project. The source example cannot be edited from the link.

Opener script (2 minutes, then stop talking):

1. Open the dogfood example. Walk the six stage tabs top to bottom.
2. Point at the evidence chip on each stage: Simulated means
   demonstration data; the one GitHub observed entry proves a merge
   landed, nothing more. Labels not earned say "not claimed".
3. Ask: "Where would your repo's evidence sit today — reported,
   matched, or verified?" Capture the unaided answer; it is
   screening signal, not a session result.
4. Offer "Copy to my workspace" only as a take-home; the study
   itself still runs on the participant's own repo and agent.

Viewing, sharing, or copying an example is not participation and
must not be counted in the tracker below. Outreach itself is not
sent by this pack — sending remains a human decision per candidate.

## Who to recruit (fixed criteria, from the kit)
- 5 independent solo/indie engineers, not author/contributors and
  not people who watched the product being built.
- 5 materially different repositories (stack/domain), their own
  checkout, their own CLI coding agent.
- At least 3 CLI agent families across the cohort.
- 60–90 minutes, think-aloud, may stop anytime; no secrets shown,
  no production deploy/promote/rollback during the study.

## Outreach message (copy, fill bracketed fields)
> Hi [name] — I'm validating bikinpakeai, a local spec/evidence
> workspace for people who already use CLI coding agents
> (Claude Code / Codex / Pi / OpenCode / similar). Would you do a
> 60–90 minute usability session on your own repo with your own
> agent? It's a test of the product, not of you; you can stop
> anytime. The study team does not collect your code, snapshots,
> or secrets — only consented anonymized task outcomes and quotes
> (you'd be "P1"–"P5"). Note your own CLI agent may send code/prompt
> context to its configured provider under your settings; only
> bring a repo you're allowed to use that way. No production
> changes. [Compensation /
> thanks, if any.] Happy to work around your schedule: [times].

Send only to people who plausibly fit the criteria; record only
counts (contacted / replied / scheduled / completed) in the tracker
below — names/contact details stay out of the repo.

## Screening (ask before scheduling)
1. Do you use a CLI coding agent on your own repository? Which one?
2. Have you contributed to bikinpakeai or watched it being built?
   (Yes = not independent for this gate.)
3. Can you bring a repo you can safely run locally for an hour?
4. Any secrets/production constraints we must design around?
5. Are you allowed to use this repo with your agent's configured
   provider (which may receive code/prompt context)? If not, pick
   a repo that is allowed — the study cannot promise otherwise.

## Tracker (counts only, update as recruiting progresses)
| Stage | Count |
| --- | ---: |
| Contacted | 0 |
| Replied | 0 |
| Screened eligible | 0 |
| Scheduled | 0 |
| Completed sessions | 0 |

## Session day checklist
- Consent script + no-secrets rules from `M4-EXTERNAL-VALIDATION.md`
  read aloud; consent recorded in the results file.
- Shipped build + bridge ready; S1/S2 on participant's real
  repo/agent; S3–S8 mock/fixture states labeled in results.
- Unaided decision captured before any debrief; assistance level
  and `hintCount` recorded per scenario.
- Results copied from `examples/dogfood-m4-prep/results-template.json`;
  incomplete matrix = OPEN/INCONCLUSIVE, never PASS.
