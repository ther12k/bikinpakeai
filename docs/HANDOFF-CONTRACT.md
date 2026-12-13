# Handoff contract v1

bikinpakeai is spec-first and agent-agnostic: Planning, Tasks, and Design
produce an approved spec, and an external coding agent (Pi, Claude Code,
Codex, or OpenCode) implements it in a real repository. The Development
stage exports the handoff; the agent replies with a result file that
Development/Testing import (M1 Task 4).

## Files

| File | Direction | Purpose |
| --- | --- | --- |
| `handoff.md` | bikinpakeai → agent | Human/agent-readable prompt: plan, tasks, design, instructions. |
| `bikinpakeai-handoff.v1.json` | bikinpakeai → agent | Machine contract with stable task ids. |
| `bikinpakeai-result.v1.json` | agent → bikinpakeai | What was actually done, with verification evidence. |

Working examples live in [`examples/`](../examples/).

## `bikinpakeai-handoff.v1.json`

```jsonc
{
  "kind": "bikinpakeai-handoff",   // exact
  "schemaVersion": 1,              // exact
  "ctxId": "ctx-781a12a1",         // content hash of the spec below
  "exportedAt": "2026-12-14T00:00:00.000Z",
  "project": { "id": "klinik-gigi", "name": "Klinik Gigi", "template": "clinic" },
  "agent": { "preferred": "Pi", "supported": ["Pi", "Claude Code", "Codex", "OpenCode"] },
  "repository": {
    "suggestedSlug": "studio/klinik-gigi",
    "branch": "main",
    "stack": { "Frontend": "React + Vite", "Services": "Local services",
               "Database": "Browser storage", "Styling": "Tailwind CSS" }
  },
  "plan": { "overview": "…", "acceptanceCriteria": ["…"] },
  "tasks": [                        // board tasks, ids are stable
    { "id": "task-1", "title": "…", "description": "…", "status": "todo",
      "priority": "High", "area": "Development", "assignee": "agent",
      "acceptance": ["…"], "source": "Book an appointment" }
  ],
  "implementation": [               // Development checklist, ids impl-01…
    { "id": "impl-01", "title": "…", "description": "", "status": "done", "acceptance": [] }
  ],
  "design": {
    "settings": { "accent": "#7250d5", "typography": "Editorial", "headline": "Expert care." },
    "screens": [{ "id": "home", "name": "Landing / Home", "kind": "home" }]
  },
  "instructions": ["…"],            // numbered steps for the agent
  "result": { "filename": "bikinpakeai-result.v1.json", "contract": "…" }
}
```

`ctxId` is a hash of the project/plan/tasks/design content (not the export
time): re-exporting an unchanged spec yields the same id, and any spec
change yields a new one. A result file must echo the `ctxId` it answers.

## `bikinpakeai-result.v1.json`

The agent writes this in the repository root when done (or when blocked).

```jsonc
{
  "kind": "bikinpakeai-result",    // exact
  "schemaVersion": 1,              // exact
  "ctxId": "ctx-781a12a1",         // must match the handoff
  "project": { "name": "Klinik Gigi" },
  "agent": { "name": "Pi" },
  "status": "completed",           // completed | partial | failed
  "summary": "Booking flow implemented and verified.",
  "tasks": [                       // one entry per task id worked on
    { "id": "task-1", "status": "done", "notes": "…" }
    // status: done | in-progress | blocked | skipped; ids must not repeat
  ],
  "changedFiles": [
    { "path": "src/booking.tsx", "change": "added" }  // added | modified | deleted
  ],
  "commit": { "sha": "0123456789abcdef…", "branch": "feat/booking" }, // or null
  "verification": [                // commands actually run, real outcomes
    { "command": "bun test tests/", "status": "passed", "output": "…" }
    // status: passed | failed | skipped
  ],
  "artifacts": [{ "name": "booking screenshot", "path": "shots/booking.png" }],
  "notes": ["No backend changes."]
}
```

Rules for agents:

1. Report against the handoff's task ids (`tasks[].id`, `impl-NN`).
2. Never claim a task or check passed without running it; use
   `partial`/`failed` and `blocked` honestly.
3. `commit.sha` is 7–40 hex chars, or `commit` is `null` when uncommitted.
4. Validation is strict (`src/handoff-contract.ts`): wrong `kind` or
   `schemaVersion`, missing fields, bad enum values, or duplicate task ids
   are rejected with field-level errors. Unknown extra fields are ignored
   so v1 readers tolerate additive extensions.
