# G8 recruit pack — external validation (gate OPEN, 0 participants)

Status: **recruiting material only. Participants run: 0.** Nothing here
is user evidence; the gate in `M4-EXTERNAL-VALIDATION.md` stays OPEN
until 5 independent solo engineers complete the fixed kit and the
complete assessable matrix is recorded. Do not cite outreach,
replies, or scheduled sessions as validation.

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
