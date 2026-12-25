# Arena report template

A report is one JSON object, kind `bikinpakeai-arena-report`,
version 1. Start from [dry-run-report.json](dry-run-report.json),
replace the placeholders with real measurements, flip `status` to
`completed`, and validate before publishing:

- `validateArenaReport(report)` in `src/arena-report.ts` throws
  `ArenaReportError` with the exact field that breaks a rule.
- `renderArenaReportMarkdown(report)` renders the read-only
  Markdown you share (blog post, repo file, or alongside a
  public-example share link `?view=share#…` — the share link shows
  the walkthrough, the arena report shows the benchmark evidence).

## Fields

- `status`: `simulated` for a dry-run/format demo (every rubric
  Simulated, every score null, no token/cost/bug counts — the
  validator rejects anything else), `completed` for a real run.
- `prdDigest`, `promptDigest`: lowercase hex digests of the exact
  PRD and prompt every entry received.
- `harness`: the one harness + version + settings every entry ran
  in. Each entry repeats it; a mismatch is rejected.
- `blindScoring`, `revealAfterScoring`: both must be true for a
  completed report.
- `runsPerEntry`: honest run count; 1 renders an n=1 caveat.
- `entries[]`: `blindId`, `model` (null until reveal; required for
  completed), actual `tokensIn`/`tokensOut`/`costUsd`, counted
  `bugCount`, and the five rubric entries. Each rubric entry carries
  `score` (0-100 or null), evidence `label`, `basis`, `limitation`,
  and `measurement`. A non-null score requires a measurement; a
  token/cost score additionally requires the actual counts and cost;
  a bug score requires the count. Simulated entries never carry
  scores.

## Honesty checklist before publishing

- [ ] PRD/prompt digests match the files you publish.
- [ ] Same harness/settings/budget for every entry, stated.
- [ ] Scorer was blind until scores were locked.
- [ ] Every started run included; n stated; no silent restarts.
- [ ] Costs are actuals from usage records, not list prices.
- [ ] FPS/latency note names device, scene, and method.
- [ ] Bugs counted with repro notes; nits kept out of the count.
- [ ] Sponsorship / who paid is stated.
