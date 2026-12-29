# bikinpakeai MCP — BYO harness + model

Local stdio MCP server: `bun mcp/server.ts` (script: `bun run mcp`).
Single-owner trusted-local only (shared setups out of scope). Bind it to one project root; token is optional for compatible local harnesses, not a way to make sharing safe:

```sh
BIKINPAKEAI_MCP_ROOT=/path/to/project BIKINPAKEAI_MCP_TOKEN=<local-secret> bun run mcp
```

Token mode is only for harnesses that explicitly send `params.token` on `initialize`; stock MCP clients do not send that custom field, so their examples below are tokenless single-owner stdio (omit `BIKINPAKEAI_MCP_TOKEN`). The server
is least-privilege: read-only status/handoff/result/evidence, routing
label, and confirmation recording. It never dispatches, spends,
deploys, or writes outside the bound root (append-only audit log
`.bikinpakeai-mcp-audit.jsonl`, tool name + ok only, no secrets).
Path/symlink escapes from the bound root are refused.

## Routing (canonical, Rizky 2026-12-16)
- Plan → Tasks detail: our model, Sol primary / GLM fallback labeled
  (`plan_tasks_route`). No live generation call by this server;
  manual planning remains default — no claim otherwise.
- Design → Development → Testing: user's own harness + model or
  Luna. MCP `execution_confirm` is **advisory only**: a harness
  assertion (even with a reusable code) is not exact operator
  approval and not a consent/dispatch gate. Real consent is the app
  confirmation gate / trusted operator UI. It records
  `confirmed=true`
  with scope/harness/model/steps/cost-risk; decline/cancel clears
  confirmation, zero dispatch. Any change invalidates the fingerprint
  (`execution_status` false) and requires re-confirmation.
- Evidence labels stay separate: result = Agent reported; MCP read
  does not establish Locally verified / GitHub observed / deployment.
- Handoff/result binding is the canonical app/CLI/MCP decision
  (`classifyPair`): `current` only when the result answers the present
  handoff (v3 run binding / v1 ctx+project); `stale` is historical and
  never reported as the current status, `unpaired` lacks a counterpart,
  `invalid` failed validation or was refused.

## BYO harness examples
Tested: stdio JSON-RPC smoke in `tests/mcp.test.ts`. Other MCP clients are expected to work via the same command + env but are not individually verified:
- Claude Code: `claude mcp add bikinpakeai -- bun /path/bikinpakeai/mcp/server.ts`
- Codex: add `[mcp_servers.bikinpakeai]` command `bun`, args
  `["/path/bikinpakeai/mcp/server.ts"]`, env root in config (tokenless single-owner).
- Pi / OpenCode / ZCode / custom: stdio MCP, command `bun`,
  args `["mcp/server.ts"]`, cwd = bikinpakeai checkout, env root as above, tokenless.
Harness executes; bikinpakeai is the spec/evidence control plane.
Result contract + evidence gates are identical for every harness;
the user model is labeled honestly in confirmation/handoff.

HOLDs: real-provider enablement (disposable-key smoke + operator
approval), G8 external validation OPEN. No add-key UI.

Scope: trusted-local only. The bound project directory and its lifetime are operator-controlled; MCP does not defend against a hostile local process/user with write access to that directory or the server env.

All MCP confirmation fields are harness-reported (`harnessReportedConfirmed`); operator consent is `unknown-not-established-by-mcp` in every read. Shared/multi-user setups are out of scope: containment assumes one trusted local operator owns root, env and audit file.
