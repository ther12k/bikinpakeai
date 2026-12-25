# Arena benchmark kit

Local kit for running a blind model/harness benchmark as content and
distribution material. It is deliberately **not** a platform feature:
nothing here runs a model, calls a provider, needs an API key, or
spends money. You run the comparison yourself in your own harness,
then publish the evidence-labeled report.

- [PROTOCOL.md](PROTOCOL.md) — the blind protocol: identical PRD and
  prompt, same harness for every entry (that isolates the model),
  five-rubric scoring, reveal only after scoring.
- [REPORT-TEMPLATE.md](REPORT-TEMPLATE.md) — the report format, the
  honesty rules a score must satisfy, and how to share it read-only.
- [dry-run-report.json](dry-run-report.json) — a worked example of
  the format. It is labeled **Simulated**: no model ran, every score
  is null, and it claims no result. Copy it as your starting point.

Reports are validated by `validateArenaReport` in
`src/arena-report.ts` (tests in `tests/arena-report.test.ts`), using
the same evidence labels as the public examples
(`?view=examples`): Simulated, Agent reported, Repo matched, Locally
verified, GitHub observed, Preview reachable. A score without its
measurement is rejected — missing measurement means an unscored
rubric, never an estimate dressed as a number.
