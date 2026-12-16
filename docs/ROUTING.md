# Model routing + execution confirmation

Canonical decision (Rizky, 2026-12-16):

- **Plan → Tasks detail** (PRD + detailed task breakdown): our model —
  **Sol primary, GLM fallback**. Fallback is always labeled
  (`GLM (fallback — Sol unavailable)`); there is no silent swap.
  See `resolvePlanTasksModel` in `src/routing.ts`.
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
  requires re-confirmation (`dispatchConfirmed` guard in
  `src/routing.ts`, tested in `tests/routing.test.ts`).

HOLDs unchanged: real-provider enablement needs disposable-key smoke
+ operator approval; G8 external validation remains OPEN; no add-key
UI; manual planning remains the default.
