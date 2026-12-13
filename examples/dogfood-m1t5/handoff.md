# Handoff: bikinpakeai (ctx-63e562bf)

Exported 2026-12-13T23:09:35.323Z from bikinpakeai. Preferred agent: Claude Code (supported: Pi, Claude Code, Codex, OpenCode).

## Repository
- Suggested slug: `studio/bikinpakeai`, branch `main`
- Frontend: React + Vite
- Services: Local services
- Database: Browser storage
- Styling: Tailwind CSS

## Plan
Dogfood M1 Task 5: add a Copy agent prompt button in Development that copies the handoff.md content to the clipboard, so the spec can be pasted straight into Pi / Claude Code / Codex / OpenCode without downloading a file first. Show a toast on success and on clipboard failure.

Acceptance criteria:
- (none)

## Tasks
- [x] `1bzrj8st` Define the MVP scope
  Dogfood M1 Task 5: add a Copy agent prompt button in Development that copies the handoff.md content to the clipboard, so the spec can be pasted straight into Pi / Claude Code / Codex / OpenCode without downloading a file first. Show a toast on success and on clipboard failure.
  Acceptance: Document the product goals and initial scope
- [ ] `nzueqkzy` Review the task breakdown
  Review the generated tasks for bikinpakeai, clarify priorities, and approve the handoff to Design.
  Acceptance: Review task priorities and ownership; Approve the board for design

## Implementation checklist
- [ ] `impl-01` Set up project and dependencies
- [ ] `impl-02` Build the approved screens
- [ ] `impl-03` Add shared layout and navigation
- [ ] `impl-04` Check responsive layouts
- [ ] `impl-05` Set up the service layer
- [ ] `impl-06` Handle user input
- [ ] `impl-07` Handle empty and error states
- [ ] `impl-08` Configure local data storage
- [ ] `impl-09` Connect frontend and data services
- [ ] `impl-10` Verify the main user flows

## Design
- Accent #7250d5, typography Modern, headline ""

## Instructions
1. You are implementing "bikinpakeai" from a bikinpakeai handoff (ctx-63e562bf).
2. Read bikinpakeai-handoff.v1.json for the machine-readable task list; task ids are stable — report results against them.
3. Implement the tasks in order, keeping changes scoped to the approved plan and design screens.
4. Run the project verification (typecheck, tests, build) and record every command with its real result.
5. Write bikinpakeai-result.v1.json in the repository root with kind "bikinpakeai-result", schemaVersion 1, and ctxId "ctx-63e562bf".
6. In the result file, list each task id with status done/in-progress/blocked/skipped, every changed file, the commit sha (or null if uncommitted), verification commands with passed/failed/skipped, artifacts, and notes.
7. Never claim a task or check passed without having run it; report partial/failed honestly.

Machine contract: `bikinpakeai-handoff.v1.json`. Reply with `bikinpakeai-result.v1.json` (see docs/HANDOFF-CONTRACT.md).
