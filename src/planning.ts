import { makeId, type ProjectTemplate } from './model'
import { STORAGE_PREFIX, legacyProjectKey, projectKey } from './storage-keys'

export type Priority = 'High' | 'Medium' | 'Low'
export type BranchId =
  | 'appointments'
  | 'patients'
  | 'clinic'
  | 'records'
  | 'experience'
  | 'features'
  | 'data'
  | 'operations'
export type PlanRequirement = {
  id: string
  text: string
  priority: Priority
  branch: BranchId
  note: string
}
export type PlanFlow = {
  id: string
  name: string
  steps: string
  branch: BranchId
}
export type ProjectPlan = {
  overview: string
  requirements: PlanRequirement[]
  flows: PlanFlow[]
  scope: boolean[]
  criteria: string[]
}

type PlanBranch = {
  id: BranchId
  name: string
  color: string
  soft: string
  description: string
}

export const planBranches: PlanBranch[] = [
  {
    id: 'patients',
    name: 'Patient experience',
    color: '#6c8bba',
    soft: '#edf3fb',
    description: 'A welcoming, connected patient journey.',
  },
  {
    id: 'appointments',
    name: 'Appointments',
    color: '#8b6ac2',
    soft: '#f2ecfb',
    description: 'Simple booking, from service to confirmation.',
  },
  {
    id: 'records',
    name: 'Care & records',
    color: '#c58f63',
    soft: '#fbf1e8',
    description: 'The right information for thoughtful care.',
  },
  {
    id: 'clinic',
    name: 'Clinic operations',
    color: '#689b87',
    soft: '#ecf5f0',
    description: 'A calmer way to run the clinic.',
  },
]
const blankPlanBranches: PlanBranch[] = [
  { ...planBranches[0], id: 'experience', name: 'User experience', description: 'How people use the product.' },
  { ...planBranches[1], id: 'features', name: 'Core features', description: 'What the product should do.' },
  { ...planBranches[2], id: 'data', name: 'Data & content', description: 'What the product needs to store or show.' },
  { ...planBranches[3], id: 'operations', name: 'Operations', description: 'How the product is managed.' },
]
export const planBranchesFor = (template: ProjectTemplate) =>
  template === 'clinic' ? planBranches : blankPlanBranches

export const scopeNames = [
  'Patient appointment booking',
  'Patient & treatment records',
  'Clinic schedule management',
  'Basic reporting & analytics',
]

export function approvedPlanIntent(plan: ProjectPlan) {
  return {
    requirements: plan.requirements.map(({ id, text, priority, branch, note }) => ({
      id, text, priority, branch, note,
    })),
    flows: plan.flows.map(({ id, name, steps, branch }) => ({ id, name, steps, branch })),
    scope: plan.scope.map((included, index) => ({
      name: scopeNames[index] ?? `Scope item ${index + 1}`,
      included,
    })),
  }
}

export const acceptanceCriteria = [
  'Patients can book without logging in.',
  'Bookings have a clear confirmation.',
  'Staff can view and update appointments.',
  'Dentists can add treatment records.',
  'Access is based on the user role.',
]
export function inferBranch(text: string): BranchId {
  if (/manage.*appointment/i.test(text)) return 'clinic'
  if (/booking|appointment|reminder|reschedul/i.test(text))
    return 'appointments'
  if (/treatment|dental history|clinical|dentist workspace/i.test(text))
    return 'records'
  if (/staff|role|clinic|schedule|admin|report/i.test(text)) return 'clinic'
  return 'patients'
}

export function initialPlan(project: string): ProjectPlan {
  const read = <T>(key: string, fallback: T): T => {
    try {
      // Canonical key first, legacy `<key>-<project>` seed as fallback.
      const raw =
        localStorage.getItem(`${STORAGE_PREFIX}${projectKey(key, project)}`) ??
        localStorage.getItem(`${STORAGE_PREFIX}${legacyProjectKey(key, project)}`)
      return raw ? (JSON.parse(raw) as T) : fallback
    } catch {
      return fallback
    }
  }
  const requirements = read('requirements', [
    { text: 'Online appointment booking', priority: 'High' },
    { text: 'Booking confirmation & reminders', priority: 'High' },
    { text: 'Patient registration & profiles', priority: 'High' },
    { text: 'Patient dashboard', priority: 'High' },
    { text: 'Treatment records & dental history', priority: 'High' },
    { text: 'Dentist workspace', priority: 'Medium' },
    { text: 'Clinic schedule & availability', priority: 'High' },
    { text: 'Staff roles & permissions', priority: 'Medium' },
  ])
  const flows = read('flows', [
    {
      name: 'Book an appointment',
      steps: 'Explore services > Pick a time > Enter details > Confirm booking',
    },
    {
      name: 'Manage appointments',
      steps: 'Open clinic dashboard > Review schedule > Update appointment',
    },
    {
      name: 'Record a treatment',
      steps:
        'Find a patient > Review history > Add treatment note > Save record',
    },
  ])
  return {
    overview: read(
      'overview',
      `A thoughtful digital home for ${project}. Help patients book with confidence, give dentists the context they need, and make everyday clinic operations feel effortless.`,
    ),
    requirements: requirements.map((r, i) => ({
      id: `req-${i + 1}`,
      text: r.text,
      priority: (['High', 'Medium', 'Low'].includes(r.priority)
        ? r.priority
        : 'Medium') as Priority,
      branch: inferBranch(r.text),
      note: '',
    })),
    flows: flows.map((f, i) => ({
      ...f,
      id: `flow-${i + 1}`,
      branch: inferBranch(f.name),
    })),
    scope: read('scope', [true, true, true, false]),
    criteria: read('criteria', acceptanceCriteria),
  }
}

export function createInitialPlan(
  project: string,
  template: ProjectTemplate,
): ProjectPlan {
  if (template === 'clinic') return initialPlan(project)
  return { overview: '', requirements: [], flows: [], scope: [], criteria: [] }
}

export type TaskStatus = 'backlog' | 'todo' | 'progress' | 'done'
export type TaskArea = 'Design' | 'Research' | 'Development' | 'Quality'
export type TaskAssignee = 'you' | 'agent' | 'unassigned'
type SourceSnapshot = { label: string; details: string }
export type TaskSourceReview =
  | { kind: 'changed'; before: SourceSnapshot; next: SourceSnapshot }
  | { kind: 'removed'; before: SourceSnapshot; next?: never }
export type BoardTask = {
  id: string
  number: number
  title: string
  description: string
  status: TaskStatus
  priority: Priority
  area: TaskArea
  assignee: TaskAssignee
  source?: { id: string; label: string }
  sourceReview?: TaskSourceReview
  checklist: { id: string; text: string; done: boolean }[]
}
export const boardColumns: {
  id: TaskStatus
  label: string
  color: string
  description: string
}[] = [
  {
    id: 'backlog',
    label: 'Backlog',
    color: '#a59bac',
    description: 'Ideas for a little later',
  },
  {
    id: 'todo',
    label: 'To do',
    color: '#9270ca',
    description: 'Ready for a fresh start',
  },
  {
    id: 'progress',
    label: 'In progress',
    color: '#d1a165',
    description: 'A little closer, every day',
  },
  {
    id: 'done',
    label: 'Done',
    color: '#75a88c',
    description: 'Good things, delivered',
  },
]
export const planFingerprint = (plan: ProjectPlan) => JSON.stringify(plan)
export const taskCode = (project: string, task: BoardTask) =>
  `${project
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 3)
    .toUpperCase()}-${String(task.number).padStart(3, '0')}`
export function generatePlanTasks(
  plan: ProjectPlan,
  existing: BoardTask[],
  project: string,
  template: ProjectTemplate = 'clinic',
  skippedSources: ReadonlySet<string> = new Set(),
): BoardTask[] {
  let nextNumber = Math.max(0, ...existing.map((t) => t.number)) + 1
  const candidates: Omit<BoardTask, 'id' | 'number'>[] = [
    {
      title: 'Define the MVP scope',
      description: template === 'blank' && !plan.overview
        ? 'Document the product goals and decide what belongs in the first version.'
        : plan.overview,
      status: template === 'blank' && !plan.overview ? 'todo' : 'done',
      priority: 'High',
      area: 'Research',
      assignee: 'you',
      source: { id: 'plan:scope', label: 'Product overview & scope' },
      checklist: [
        {
          id: 'scope',
          text: 'Document the product goals and initial scope',
          done: template === 'clinic' || Boolean(plan.overview),
        },
      ],
    },
    {
      title: 'Review the task breakdown',
      description: `Review the generated tasks for ${project}, clarify priorities, and approve the handoff to Design.`,
      status: 'progress',
      priority: 'High',
      area: 'Research',
      assignee: 'you',
      source: { id: 'plan:review', label: 'Planning handoff' },
      checklist: [
        {
          id: 'review',
          text: 'Review task priorities and ownership',
          done: false,
        },
        { id: 'handoff', text: 'Approve the board for design', done: false },
      ],
    },
    ...plan.requirements.map((r) => ({
      title: requirementTaskTitle(r.text, template),
      description: `${r.text}. ${r.note || 'Create a clear, accessible experience that supports the approved product requirements.'}`,
      status: (r.priority === 'High' &&
      (template === 'blank' || plan.scope[
        r.branch === 'appointments' ? 0 : r.branch === 'clinic' ? 2 : 1
      ])
        ? 'todo'
        : 'backlog') as TaskStatus,
      priority: r.priority,
      area: 'Design' as TaskArea,
      assignee: 'agent' as TaskAssignee,
      source: { id: `requirement:${r.id}`, label: r.text },
      checklist: [
        {
          id: 'desktop',
          text: 'Define the primary screen and interaction states',
          done: false,
        },
        {
          id: 'responsive',
          text: 'Consider mobile and keyboard access',
          done: false,
        },
      ],
    })),
    ...plan.flows.map((f) => ({
      title: `Map the ${f.name.toLowerCase()} journey`,
      description: f.steps
        .split('>')
        .map((s) => s.trim())
        .join(' > '),
      status: 'backlog' as TaskStatus,
      priority: 'Medium' as Priority,
      area: 'Research' as TaskArea,
      assignee: 'unassigned' as TaskAssignee,
      source: { id: `flow:${f.id}`, label: f.name },
      checklist: f.steps
        .split('>')
        .filter((s) => s.trim())
        .map((s, i) => ({ id: `step-${i}`, text: s.trim(), done: false })),
    })),
  ]
  const known = new Set(
    existing.flatMap((t) => (t.source ? [t.source.id] : [])),
  )
  // Incremental generation leaves reviewed tasks, custom edits, and card order untouched.
  return [
    ...existing,
    ...candidates
      .filter((c) => !c.source || (!known.has(c.source.id) && !skippedSources.has(c.source.id)))
      .map((c) => ({ ...c, id: makeId(), number: nextNumber++ })),
  ]
}
const branchName = (id: BranchId) =>
  [...planBranches, ...blankPlanBranches].find((branch) => branch.id === id)?.name ?? id

function planSources(plan: ProjectPlan): Map<string, SourceSnapshot> {
  return new Map<string, SourceSnapshot>([
    ['plan:scope', {
      label: 'Product overview & scope',
      details: [
        plan.overview,
        ...scopeNames.filter((_, i) => plan.scope[i]),
        ...(plan.criteria ?? []),
      ].filter(Boolean).join('\n'),
    }],
    ...plan.requirements.map((requirement): [string, SourceSnapshot] => [
      `requirement:${requirement.id}`,
      {
        label: requirement.text,
        details: [
          `${requirement.priority} priority`,
          `Area: ${branchName(requirement.branch)}`,
          requirement.note,
        ].filter(Boolean).join('\n'),
      },
    ]),
    ...plan.flows.map((flow): [string, SourceSnapshot] => [
      `flow:${flow.id}`,
      { label: flow.name, details: `Area: ${branchName(flow.branch)}\n${flow.steps}` },
    ]),
  ])
}

function previousSources(fingerprint: string) {
  try {
    return planSources(JSON.parse(fingerprint) as ProjectPlan)
  } catch {
    return new Map<string, SourceSnapshot>()
  }
}

export function reconcilePlanTasks(
  plan: ProjectPlan,
  syncedPlan: string,
  existing: BoardTask[],
  project: string,
  template: ProjectTemplate,
): BoardTask[] {
  const previous = previousSources(syncedPlan)
  const current = planSources(plan)
  const reviewed = existing.map((task): BoardTask => {
    const source = task.source
    if (!source || source.id === 'plan:review') return task
    const prior = previous.get(source.id)
    const next = current.get(source.id)
    const before = task.sourceReview?.before ?? (prior?.label === source.label ? prior : {
      label: source.label,
      details: '',
    })
    if (!next) {
      return task.sourceReview?.kind === 'removed' ? task : {
        ...task,
        sourceReview: { kind: 'removed', before },
      }
    }
    if (task.sourceReview?.kind !== 'removed' &&
      (task.sourceReview?.next?.label ?? source.label) === next.label &&
      (task.sourceReview?.next?.details ?? prior?.details ?? next.details) === next.details
    ) return task
    return { ...task, sourceReview: { kind: 'changed', before, next } }
  })
  // Do not bring back a task deliberately removed from a previously synced board.
  return generatePlanTasks(plan, reviewed, project, template, new Set(previous.keys()))
}

export function acknowledgeTaskSource(task: BoardTask): BoardTask {
  const { sourceReview, ...rest } = task
  if (!sourceReview) return task
  return {
    ...rest,
    source: sourceReview.kind === 'removed' || !task.source
      ? undefined
      : { ...task.source, label: sourceReview.next.label },
  }
}

function requirementTaskTitle(text: string, template: ProjectTemplate) {
  const fallback = `Design ${text.charAt(0).toLowerCase()}${text.slice(1)}`
  if (template === 'blank') return fallback
  const names: [RegExp, string][] = [
    [
      /online appointment|booking.*patient/i,
      'Design the appointment booking flow',
    ],
    [/confirmation|reminder/i, 'Create booking confirmation & reminders'],
    [/registration|profile/i, 'Design patient registration & profiles'],
    [/patient dashboard/i, 'Build the patient dashboard experience'],
    [/treatment|dental history/i, 'Design treatment records & history'],
    [/dentist workspace/i, 'Shape the dentist workspace'],
    [/schedule|availability/i, 'Design clinic scheduling & availability'],
    [/staff|roles|permissions/i, 'Define staff access & permissions'],
  ]
  return names.find(([pattern]) => pattern.test(text))?.[1] || fallback
}
