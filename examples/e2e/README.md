# E2E scenario (Plan → Deploy)

One repeatable browser scenario through all six stages against the shipped
single-file artifact, with the local bridge bound to a throwaway git repo:

Planning → Tasks → Design → Development (bridge pair + handoff write) →
worker fixture commit + result v3 accept (**Repo matched**) → locally
verified runner → Testing → Deploy preflight (no publish).

Fully offline: the worker fixture is inline in `run.mjs` (originally written
by gpt-6-luna via CCS from a gpt-6.2-sol design, 2026-12-15). No API key,
no network beyond loopback.

## Run

```sh
bun install
bun run build
bun run e2e
```

Needs a Chromium build for `playwright-core` (devDependency). If none is
installed yet: `bunx playwright-core install chromium` (one-time download;
the scenario itself never downloads). Exit code is nonzero if any stage
assertion fails.

Screenshots (desktop + mobile per stage), `report.json`, handoff/result
JSON, and local test output land in `examples/e2e/output/` (gitignored).

## Overrides

| Env | Default |
| --- | --- |
| `E2E_REPO` | repo root (two levels up from `run.mjs`) |
| `E2E_OUTPUT_DIR` | `examples/e2e/output` |
| `E2E_PORT` | OS-assigned free port |
| `E2E_CHROMIUM_PATH` | playwright-core lookup, then `~/.cache/ms-playwright` |
| `E2E_SKIP_SHOTS=1` | screenshots on |

CI: the `e2e` job in `.github/workflows/ci.yml` is manual
(`workflow_dispatch`) so the default verify job stays fast; it installs
Chromium, builds, runs this scenario, and uploads `examples/e2e/output`
as an artifact.
