# Handoff: Klinik Gigi (ctx-781a12a1)

Exported 2026-12-14T00:00:00.000Z from bikinpakeai. Preferred agent: Pi (supported: Pi, Claude Code, Codex, OpenCode).

## Repository
- Suggested slug: `studio/klinik-gigi`, branch `main`
- Frontend: React + Vite
- Services: Local services
- Database: Browser storage
- Styling: Tailwind CSS

## Plan
A thoughtful digital home for Klinik Gigi.

Acceptance criteria:
- Patients can book in under two minutes

## Tasks
- [ ] `task-1` Build booking flow
  Service, schedule, details, confirm.
  Acceptance: Booking form validates input

## Implementation checklist
- [x] `impl-01` Set up project and dependencies
- [ ] `impl-02` Build the public clinic screens

## Design
- Accent #7250d5, typography Editorial, headline "Expert care."
- Screen `home`: Landing / Home (home)
- Screen `booking`: Book Appointment (booking)

## Instructions
1. You are implementing "Klinik Gigi" from a bikinpakeai handoff (ctx-781a12a1).
2. Read bikinpakeai-handoff.v1.json for the machine-readable task list; task ids are stable — report results against them.
3. Implement the tasks in order, keeping changes scoped to the approved plan and design screens.
4. Run the project verification (typecheck, tests, build) and record every command with its real result.
5. Write bikinpakeai-result.v1.json in the repository root with kind "bikinpakeai-result", schemaVersion 1, and ctxId "ctx-781a12a1".
6. In the result file, list each task id with status done/in-progress/blocked/skipped, every changed file, the commit sha (or null if uncommitted), verification commands with passed/failed/skipped, artifacts, and notes.
7. Never claim a task or check passed without having run it; report partial/failed honestly.

Machine contract: `bikinpakeai-handoff.v1.json`. Reply with `bikinpakeai-result.v1.json` (see docs/HANDOFF-CONTRACT.md).
