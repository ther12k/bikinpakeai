# Arena blind benchmark protocol

Goal: compare models (or, in a separate run, harnesses) on identical
work, scored blind, with evidence a reader can check. This is the
format behind bikinpakeai arena content; it fixes the usual failure
modes of "model A vs model B" videos: different prompts, different
harnesses confounding the model, no rubric, token prices quoted
instead of actual usage cost, and no bug/FPS measurement.

## Setup (before any run)

1. **One PRD, byte-identical.** Write the PRD once (the bikinpakeai
   Planning stage is a good source). Record its SHA-256 digest in the
   report as `prdDigest`. Every entry gets the same file.
2. **One prompt, byte-identical.** The instruction referencing the PRD
   is identical for every entry; record `promptDigest`. No per-model
   prompt tuning — if you tune, that is a different benchmark and the
   report must say so.
3. **Same harness for every entry.** To isolate the model, run every
   model in the same harness, same version, same settings (effort
   level, tool access, time/token budget). Record it as `harness`.
   Comparing harness A + model X against harness B + model Y measures
   the pair, not the model — label it that way or do not publish a
   model ranking. The report validator rejects entries whose harness
   differs from the report harness.
4. **Fresh, identical starting state.** Same empty repo/template,
   same dependency versions, same machine class. No entry sees
   another entry's output.
5. **Budget declared up front.** Same wall-clock and token budget per
   entry. A run that hits the budget is scored as-is and the report
   says it hit the budget.
6. **Blind ids assigned by someone/something that does not score.**
   Entries are "Entry A", "Entry B", … The scorer does not know which
   model produced which entry until every rubric score is locked.

## Scoring rubric (weights fixed)

| Rubric | Weight | What earns the score |
| --- | ---: | --- |
| Build/test pass | 30% | Clean install + build + the PRD's acceptance tests, run by the scorer, not reported by the model. |
| Real bugs found | 25% | Bugs the scorer reproduces against the PRD, counted (`bugCount`), each with a repro note. Style nits are not bugs. |
| FPS/latency | 15% | Measured on the same device/scene/workload; the measurement note names device, scene, and method. |
| Tokens + actual cost | 15% | Actual tokens in/out from the harness/provider usage record and actual cost paid — never list price per token alone. |
| Code structure | 15% | Scorer reads the diff: module boundaries, dead code, whether the next change is easy. Basis must cite files. |

Rules:

- **Score only what you measured.** No measurement, no score: leave
  it null and the weighted total stays unscored. The validator
  enforces this for token/cost (needs actual tokens + cost) and bugs
  (needs a count), and every score needs a measurement note.
- **Evidence labels per rubric** use the public-example labels:
  scorer-ran checks are Locally verified; harness-reported usage is
  Agent reported until matched against the provider record; a merged
  PR is GitHub observed and proves merge, not quality.
- **n=1 is directional.** One run per entry cannot rank models; the
  report renders that caveat automatically. Prefer 3 runs and report
  the median plus spread when budget allows.
- **No cherry-picking.** Every started run is in the report,
  including crashes and budget timeouts. Restarting a run because
  the output looked bad invalidates the comparison.
- **Reveal after scoring.** Model names are filled in only after all
  scores are locked (`revealAfterScoring`). If the scorer knew, the
  report is not blind and must not claim to be.

## Publishing

Publish the rendered report (see REPORT-TEMPLATE.md) together with:
the PRD, the prompt, each entry's repo/diff, raw build/test logs,
the bug repro notes, and the usage/cost records. Split-screen video
is presentation; the report is the evidence. State who paid for the
runs and any model/harness sponsorship.
