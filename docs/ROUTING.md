# Model routing + execution confirmation

Canonical decision (Rizky, 2026-12-16):

- **Plan → Tasks detail** (PRD + detailed task breakdown): our model —
  **Sol primary, GLM fallback**. Fallback is always labeled
  (`GLM (fallback — Sol unavailable)`); there is no silent swap.
  See `resolvePlanTasksModel` in `src/routing.ts`. Honest status:
  this PR lands the resolver + labels + gate; the generation call
  itself is wired in PR B (MCP Plan→Tasks tool), manual planning
  remains the default until then — no claim of a live Sol/GLM call.
- **Design → Development → Testing**: execution by the user's own
  harness + model (Claude Code / Codex / Pi / OpenCode / ZCode /
  custom MCP client) or Luna. bikinpakeai is the spec/evidence
  control plane; the harness executes. User model is labeled honestly.
- **Confirmation gate**: before any Design→Test dispatch (copy prompt,
  download handoff, write handoff to repository), the user explicitly
  confirms scope, harness/model, steps and cost/risk. Confirmation is
  bound to project + run + session (`executionFingerprint`).
  Cancel/decline = zero dispatch. Changing scope, harness, model,
  steps, project, run or session invalidates the confirmation and
  requires re-confirmation, including a write preview prepared
  before the change (preview is bound to the confirmation
  fingerprint and rechecked before the bridge call). The confirmed
  model/steps/fingerprint are carried in the handoff payload
  (`agent.model/steps/confirmationFingerprint`, inside
  handoffDigest). Guard: `dispatchConfirmed` in
  `src/routing.ts`, tested in `tests/routing.test.ts`).

HOLDs unchanged: real-provider enablement needs disposable-key smoke
+ operator approval; G8 external validation remains OPEN; no add-key
UI; manual planning remains the default.

Repeat copy/download/write under one confirmation are alternate
formats of the SAME run (same runId/digest); a new confirmation
mints a fresh run. Companion JSON with a different runId/digest
must be ignored as stale (stated in handoff instructions).
