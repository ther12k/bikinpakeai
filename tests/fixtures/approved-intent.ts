import type { HandoffInput, HandoffV3, ResultV3 } from '../../src/handoff-contract'
import type { ProjectPlan } from '../../src/planning'

export const approvedPlan: ProjectPlan = {
  overview: 'A clinic booking workspace.',
  criteria: ['Patients can confirm a booking.'],
  requirements: [{
    id: 'req-book', text: 'Book a visit', priority: 'High', branch: 'appointments', note: 'Allow guest booking.',
  }],
  flows: [{
    id: 'flow-book', name: 'Book a visit', branch: 'appointments', steps: 'Pick a slot, then confirm.',
  }],
  scope: [true, false, false, false],
}

export const approvedIntentInput: HandoffInput = {
  project: 'Booking desktop',
  template: 'clinic',
  agent: 'Codex',
  branch: 'main',
  stack: ['React + Vite'],
  plan: approvedPlan,
  boardTasks: [],
  implementationTasks: [{ name: 'Build the booking form', done: false }],
  screens: [],
  settings: { accent: '#7250d5', typography: 'Editorial', headline: 'Clinic' },
  exportedAt: new Date('2026-12-25T00:00:00.000Z'),
  runId: 'run-00000000-0000-4000-8000-000000000030',
}

export function resultForHandoff(handoff: HandoffV3): ResultV3 {
  const { runId, specDigest, handoffDigest, baseCommit } = handoff.run
  return {
    kind: 'bikinpakeai-result', schemaVersion: 3,
    ctxId: handoff.ctxId,
    run: { runId, specDigest, handoffDigest, baseCommit, headCommit: null },
    project: { name: handoff.project.name }, agent: { name: 'Codex' },
    status: 'completed', summary: 'All handoff work reported done.',
    tasks: [...handoff.tasks, ...handoff.implementation].map(({ id }) => ({ id, status: 'done' })),
    changedFiles: [], commit: null,
    verification: ['bun run build', 'bunx tsc --noEmit', 'bun test tests/', 'bun run e2e']
      .map((command) => ({ command, status: 'passed' })),
    artifacts: [], notes: [],
  }
}
