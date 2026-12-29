// Public read-only examples + share snapshots.
//
// Honesty contract: bundled examples are walkthrough data. Their
// evidence entries are labeled Simulated unless a claim is directly
// observable in this repository's own history (one GitHub observed
// entry, scoped to what it proves). Higher labels (Agent reported,
// Repo matched, Locally verified, Preview reachable) are defined in
// the legend but are NOT claimed for fictional projects — each entry
// states its basis and limitation so a reader can tell demonstration
// from verification. See docs/EVIDENCE-MODEL.md for the run labels.
//
// A share link carries the whole example snapshot in the URL fragment
// (base64url JSON), so it opens without login or a backend and cannot
// mutate the source: decoding validates strictly and returns a
// deep-frozen copy. Copying into your own workspace is the only write
// path, and it creates a brand-new local project.

import { stages, type Stage } from './model'
import { planFingerprint, type BoardTask, type ProjectPlan } from './planning'
import { STORAGE_PREFIX, projectKey } from './storage-keys'

export const EVIDENCE_LABELS = [
  'Simulated',
  'Agent reported',
  'Repo matched',
  'Locally verified',
  'GitHub observed',
  'Preview reachable',
] as const
export type EvidenceLabel = (typeof EVIDENCE_LABELS)[number]

/** What each label means and what earns it. Shown as the legend so an
 * unclaimed label is visibly unclaimed, never implied. */
export const EVIDENCE_LABEL_MEANING: Record<EvidenceLabel, string> = {
  Simulated: 'Demonstration data bundled with the app; nothing ran.',
  'Agent reported':
    'A valid imported agent result that nobody independently checked yet.',
  'Repo matched':
    'A connected local repository was observed to match the reported revision and changed files.',
  'Locally verified':
    'A selected command was independently executed against the matched revision; other required checks are not established.',
  'GitHub observed':
    'Read-only GitHub state (for example a merged pull request) was observed directly.',
  'Preview reachable':
    'A deployed preview URL was probed and actually responded.',
}

export type ExampleEvidence = {
  label: EvidenceLabel
  claim: string
  basis: string
  limitation: string
}

export type ExampleStage = {
  stage: Stage
  goal: string
  items: string[]
  evidence: ExampleEvidence[]
}

export type PublicExample = {
  slug: string
  title: string
  audience: string
  summary: string
  accent: string
  stages: ExampleStage[]
}

const simulated = (claim: string, limitation: string): ExampleEvidence => ({
  label: 'Simulated',
  claim,
  basis: 'Walkthrough data bundled in src/public-examples.ts; no run, repo, or deployment stands behind it.',
  limitation,
})

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>))
      deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

export const PUBLIC_EXAMPLES: readonly PublicExample[] = deepFreeze([
  {
    slug: 'klinik-gigi-booking',
    title: 'Klinik Gigi — appointment booking',
    audience: 'A small dental clinic that takes bookings by phone today.',
    summary:
      'Patients pick a treatment and time, get a confirmation, and staff manage the day from one schedule. This is the same domain as the built-in Klinik Gigi sample, walked through all six stages.',
    accent: '#7250d5',
    stages: [
      {
        stage: 'Planning',
        goal: 'Agree what “booked” means before any screen exists.',
        items: [
          'Patients can book without creating an account first',
          'One dentist cannot be double-booked for overlapping treatments',
          'Staff see today’s schedule and can reschedule with a reason',
        ],
        evidence: [
          simulated(
            'Requirements and flows are written as a demonstration plan.',
            'No clinic validated these requirements; earning more means a real stakeholder approving the plan in the workspace.',
          ),
        ],
      },
      {
        stage: 'Tasks',
        goal: 'Break the plan into reviewable board tasks.',
        items: [
          'Booking form with treatment, date, and time selection',
          'Availability check that rejects overlapping appointments',
          'Staff schedule view with reschedule and cancel actions',
        ],
        evidence: [
          simulated(
            'The board is a deterministic breakdown of the demo plan.',
            'No agent picked these tasks up; an imported valid result would be labeled Agent reported, not verified.',
          ),
        ],
      },
      {
        stage: 'Design',
        goal: 'Eight connected screens share one visual language.',
        items: [
          'Landing, booking, and booking-success screens for patients',
          'Login, patient dashboard, and treatment record screens',
          'Admin dashboard and patient detail screens for staff',
        ],
        evidence: [
          simulated(
            'Screens are the built-in sample design, rendered locally.',
            'No usability session ran; design approval here is a walkthrough step, not user evidence.',
          ),
        ],
      },
      {
        stage: 'Development',
        goal: 'Hand the approved spec to your own coding agent.',
        items: [
          'Export a structured handoff bound to the approved spec',
          'Agent implements in your repo with your harness and model',
          'Import the result file back for review before accepting',
        ],
        evidence: [
          simulated(
            'Implementation progress in this example is demonstration state.',
            'Repo matched would require the local bridge observing your repo at the reported revision; nothing was observed here.',
          ),
        ],
      },
      {
        stage: 'Testing',
        goal: 'Check the booking flow end to end, including failures.',
        items: [
          'Overlapping booking is rejected with a clear message',
          'Confirmation shows treatment, dentist, date, and time',
          'Reschedule keeps the original booking history visible',
        ],
        evidence: [
          simulated(
            'Test rows are illustrative outcomes, not executed checks.',
            'Locally verified would require independently running the required checks against the matched revision.',
          ),
        ],
      },
      {
        stage: 'Deploy',
        goal: 'Release only when the evidence label is strong enough.',
        items: [
          'Preflight lists which evidence label the release requires',
          'Release record is kept separate from deployment observation',
          'Rollback path is written down before publishing',
        ],
        evidence: [
          simulated(
            'No clinic site was deployed for this example.',
            'Preview reachable would require probing a real deployed URL; no URL is claimed here.',
          ),
        ],
      },
    ],
  },
  {
    slug: 'warung-stok-kasir',
    title: 'Warung — stock and cashier notebook',
    audience: 'A neighbourhood shop replacing a paper stock book.',
    summary:
      'The owner records stock in and out, sells from a simple cashier screen, and sees what is running low before the weekend rush.',
    accent: '#487c68',
    stages: [
      {
        stage: 'Planning',
        goal: 'Keep the first version smaller than the paper book it replaces.',
        items: [
          'Products have a name, price, and current stock count',
          'Every sale reduces stock and is kept in a daily ledger',
          'Low-stock list is visible without opening a report',
        ],
        evidence: [
          simulated(
            'Scope is a fictional but realistic first slice.',
            'No shop owner was interviewed; treat priorities as a starting hypothesis.',
          ),
        ],
      },
      {
        stage: 'Tasks',
        goal: 'Order work so the ledger is trustworthy from day one.',
        items: [
          'Product list with add, edit, and archive actions',
          'Cashier screen that cannot sell more than current stock',
          'Daily ledger with totals and a low-stock section',
        ],
        evidence: [
          simulated(
            'Tasks are generated from the demo plan for illustration.',
            'Task completion in a real project still needs an imported result plus independent checks.',
          ),
        ],
      },
      {
        stage: 'Design',
        goal: 'Big touch targets for a phone on the counter.',
        items: [
          'Cashier screen with search and one-tap quantity',
          'Stock screen grouped by shelf category',
          'Ledger screen readable at arm’s length',
        ],
        evidence: [
          simulated(
            'Screen descriptions stand in for a design pass.',
            'No device testing happened; copy this example to sketch the screens yourself.',
          ),
        ],
      },
      {
        stage: 'Development',
        goal: 'Local-first data, no account needed to start.',
        items: [
          'Stock and ledger stored on the device first',
          'Sale is one atomic update: stock down, ledger entry written',
          'Export a backup file the owner can keep anywhere',
        ],
        evidence: [
          simulated(
            'Architecture notes are guidance, not implemented code.',
            'Agent reported would only mean an agent claimed it built this; Repo matched needs bridge observation.',
          ),
        ],
      },
      {
        stage: 'Testing',
        goal: 'Protect the two numbers the owner trusts: stock and cash.',
        items: [
          'Selling the last item leaves stock at zero, never negative',
          'Ledger total equals the sum of the day’s sales',
          'Restoring a backup reproduces stock and ledger exactly',
        ],
        evidence: [
          simulated(
            'Acceptance checks are written, not run.',
            'Locally verified is earned by executing checks, not by listing them.',
          ),
        ],
      },
      {
        stage: 'Deploy',
        goal: 'Ship to the owner’s phone before any public launch.',
        items: [
          'Installable build with offline start',
          'Backup reminder before each update',
          'Update notes in plain language for the owner',
        ],
        evidence: [
          simulated(
            'Nothing was published to a store or hosting provider.',
            'Preview reachable is not claimed; there is no live link behind this example.',
          ),
        ],
      },
    ],
  },
  {
    slug: 'dogfood-bikinpakeai',
    title: 'Dogfood — bikinpakeai itself',
    audience: 'Solo engineers evaluating the workspace on a real repo.',
    summary:
      'The workspace is developed with its own six-stage loop: plan, board, design, handoff to a coding agent, evidence-gated testing, and release records. This example separates what is observable in the repo from what is still demonstration.',
    accent: '#3778bd',
    stages: [
      {
        stage: 'Planning',
        goal: 'Write the spec and evidence rules before building.',
        items: [
          'Evidence labels distinguish reported from verified work',
          'Handoff and result contracts bind a run to an exact spec',
          'External validation stays an open gate until real sessions run',
        ],
        evidence: [
          simulated(
            'This summary paraphrases the repo docs for the walkthrough.',
            'Reading docs is not validation; G8 remains open with 0 participants until sessions complete.',
          ),
        ],
      },
      {
        stage: 'Tasks',
        goal: 'Slice work into pull requests a reviewer can gate.',
        items: [
          'One canonical PR per slice, anti-duplicate',
          'Review gate requires two independent verdicts at 95+',
          'Exact-head CI must be green before merge',
        ],
        evidence: [
          simulated(
            'The process description is illustrative.',
            'A task board alone proves nothing about code quality; verdicts bind to exact heads.',
          ),
        ],
      },
      {
        stage: 'Design',
        goal: 'Keep every stage surface honest about its evidence.',
        items: [
          'Simulated surfaces are labeled Simulated in the UI',
          'Readiness states which evidence label it requires',
          'Release record and deployment observation can disagree on screen',
        ],
        evidence: [
          simulated(
            'Design intent is summarized, not user-tested here.',
            'Visual approval in this example is not a usability result.',
          ),
        ],
      },
      {
        stage: 'Development',
        goal: 'Merge only what reviewers and CI actually saw.',
        items: [
          'PR #40 (stack deploy offers) merged into main',
          'Main at d7a00fd when this example was written',
          'Deploy and publish remain separate human gates',
        ],
        evidence: [
          {
            label: 'GitHub observed',
            claim: 'Pull request #40 is merged; main history contains merge commit d7a00fd.',
            basis: 'Observable in this repository’s own git history (git log on main).',
            limitation:
              'A merge proves the change landed, not that it is correct, deployed, or used by anyone.',
          },
        ],
      },
      {
        stage: 'Testing',
        goal: 'CI runs typecheck, unit tests, build, and browser e2e.',
        items: [
          'bun run check for TypeScript',
          'bun test tests/ for unit and contract regressions',
          'Playwright e2e against the packaged single-file build',
        ],
        evidence: [
          simulated(
            'Commands are listed so you can run them; this page ran none.',
            'Locally verified would require executing them against a stated revision and recording the outcome.',
          ),
        ],
      },
      {
        stage: 'Deploy',
        goal: 'No silent deploy: publishing is an explicit operator gate.',
        items: [
          'Static build can be served read-only by the operator',
          'Preview observation is read-only and separately labeled',
          'Public examples open from the shipped build without login',
        ],
        evidence: [
          simulated(
            'This example does not claim a live deployment.',
            'Preview reachable is earned only by probing a deployed URL that responds; none is asserted here.',
          ),
        ],
      },
    ],
  },
])

export function getPublicExample(slug: string): PublicExample | null {
  return PUBLIC_EXAMPLES.find((example) => example.slug === slug) ?? null
}

/** Labels actually earned by an example's evidence entries. */
export function earnedEvidenceLabels(example: PublicExample): EvidenceLabel[] {
  const earned = new Set<EvidenceLabel>()
  for (const stage of example.stages)
    for (const entry of stage.evidence) earned.add(entry.label)
  return EVIDENCE_LABELS.filter((label) => earned.has(label))
}

// --- share snapshot encode/decode -------------------------------------------

export const SHARE_KIND = 'bikinbisa-example-share'
const MAX_SHARE_CHARS = 64 * 1024

export class ShareError extends Error {}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(encoded: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded))
    throw new ShareError('Share link payload is not valid base64url.')
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/')
  const rest = padded.length % 4
  if (rest === 1) throw new ShareError('Share link payload is truncated.')
  let binary: string
  try {
    binary = atob(rest ? padded + '='.repeat(4 - rest) : padded)
  } catch {
    throw new ShareError('Share link payload could not be decoded.')
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(
      Uint8Array.from(binary, (c) => c.charCodeAt(0)),
    )
  } catch {
    throw new ShareError('Share link payload is not valid UTF-8.')
  }
}

/**
 * A share snapshot is only ever a bundled public example, byte-for-byte
 * in content. Shape validation alone cannot authenticate evidence
 * labels — base64url is an encoding, not a signature — so a payload
 * whose content differs from the canonical bundled example (for
 * example a Simulated entry relabeled "Locally verified") is rejected
 * outright instead of being displayed as earned evidence.
 */
function canonicalExample(example: PublicExample): PublicExample {
  const canonical = getPublicExample(example.slug)
  if (!canonical || JSON.stringify(canonical) !== JSON.stringify(example))
    throw new ShareError(
      'Share snapshot does not match a bundled public example; refusing to display unverified sender-claimed evidence.',
    )
  return canonical
}

export function encodeExampleShare(example: PublicExample): string {
  // Validate through the same strict path a recipient will use, so we
  // never mint a link our own decoder would reject.
  const snapshot = canonicalExample(
    validateExample(JSON.parse(JSON.stringify(example))),
  )
  return toBase64Url(
    JSON.stringify({ v: 1, kind: SHARE_KIND, example: snapshot }),
  )
}

export function decodeExampleShare(encoded: string): PublicExample {
  if (!encoded || encoded.length > MAX_SHARE_CHARS)
    throw new ShareError('Share link payload is missing or too large.')
  let data: unknown
  try {
    data = JSON.parse(fromBase64Url(encoded))
  } catch (error) {
    if (error instanceof ShareError) throw error
    throw new ShareError('Share link payload is not valid JSON.')
  }
  if (!isRecord(data) || !exactKeys(data, ['v', 'kind', 'example']))
    throw new ShareError('Share link payload has an unexpected shape.')
  if (data.v !== 1 || data.kind !== SHARE_KIND)
    throw new ShareError('Unsupported share link version.')
  return canonicalExample(validateExample(data.example))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function exactKeys(record: Record<string, unknown>, keys: string[]): boolean {
  const actual = Object.keys(record).sort()
  const expected = [...keys].sort()
  return (
    actual.length === expected.length &&
    actual.every((key, i) => key === expected[i])
  )
}

function boundedString(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new ShareError(`Share example field "${field}" is invalid.`)
  return value
}

/** Strict structural validation shared by encode and decode. Returns a
 * fresh object containing only known fields — a crafted payload cannot
 * smuggle extra state into the read-only view or a copied project. */
export function validateExample(value: unknown): PublicExample {
  if (
    !isRecord(value) ||
    !exactKeys(value, ['slug', 'title', 'audience', 'summary', 'accent', 'stages'])
  )
    throw new ShareError('Share example has an unexpected shape.')
  const slug = boundedString(value.slug, 'slug', 64)
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))
    throw new ShareError('Share example slug is invalid.')
  const accent = boundedString(value.accent, 'accent', 7)
  if (!/^#[a-f0-9]{6}$/i.test(accent))
    throw new ShareError('Share example accent is invalid.')
  if (!Array.isArray(value.stages) || value.stages.length !== stages.length)
    throw new ShareError('Share example must contain exactly six stages.')
  const validatedStages = value.stages.map((raw, index) => {
    if (
      !isRecord(raw) ||
      !exactKeys(raw, ['stage', 'goal', 'items', 'evidence']) ||
      raw.stage !== stages[index]
    )
      throw new ShareError(
        `Share example stage ${index + 1} must be "${stages[index]}".`,
      )
    if (
      !Array.isArray(raw.items) ||
      raw.items.length < 1 ||
      raw.items.length > 8
    )
      throw new ShareError(`Share example stage "${raw.stage}" needs 1-8 items.`)
    if (
      !Array.isArray(raw.evidence) ||
      raw.evidence.length < 1 ||
      raw.evidence.length > 4
    )
      throw new ShareError(
        `Share example stage "${raw.stage}" needs 1-4 evidence entries.`,
      )
    return {
      stage: stages[index],
      goal: boundedString(raw.goal, 'goal', 240),
      items: raw.items.map((item) => boundedString(item, 'item', 240)),
      evidence: raw.evidence.map((entry) => {
        if (
          !isRecord(entry) ||
          !exactKeys(entry, ['label', 'claim', 'basis', 'limitation']) ||
          !(EVIDENCE_LABELS as readonly string[]).includes(entry.label as string)
        )
          throw new ShareError('Share example evidence entry is invalid.')
        return {
          label: entry.label as EvidenceLabel,
          claim: boundedString(entry.claim, 'claim', 320),
          basis: boundedString(entry.basis, 'basis', 320),
          limitation: boundedString(entry.limitation, 'limitation', 320),
        }
      }),
    }
  })
  return {
    slug,
    title: boundedString(value.title, 'title', 90),
    audience: boundedString(value.audience, 'audience', 240),
    summary: boundedString(value.summary, 'summary', 600),
    accent,
    stages: validatedStages,
  }
}

// --- routes ------------------------------------------------------------------

export type PublicExampleRoute =
  | { kind: 'gallery' }
  | { kind: 'example'; example: PublicExample; source: 'static' | 'share' }
  | { kind: 'invalid'; reason: string }

/** Parse ?view=examples | ?view=example&example=<slug> | ?view=share#<payload>.
 * Returns null for ordinary workspace URLs. */
export function readPublicExampleRoute(
  search: string,
  hash: string,
): PublicExampleRoute | null {
  const params = new URLSearchParams(search)
  const view = params.get('view')
  if (view === 'examples') return { kind: 'gallery' }
  if (view === 'example') {
    const example = getPublicExample(params.get('example') ?? '')
    return example
      ? { kind: 'example', example, source: 'static' }
      : { kind: 'invalid', reason: 'That public example does not exist.' }
  }
  if (view === 'share') {
    try {
      return {
        kind: 'example',
        example: decodeExampleShare(hash.replace(/^#/, '')),
        source: 'share',
      }
    } catch (error) {
      return {
        kind: 'invalid',
        reason:
          error instanceof ShareError
            ? error.message
            : 'That share link could not be opened.',
      }
    }
  }
  return null
}

export function exampleRouteUrl(base: string, slug: string): string {
  const url = new URL(base)
  url.search = `?view=example&example=${encodeURIComponent(slug)}`
  url.hash = ''
  return url.toString()
}

export function exampleShareUrl(base: string, example: PublicExample): string {
  const url = new URL(base)
  url.search = '?view=share'
  url.hash = encodeExampleShare(example)
  return url.toString()
}

// --- copy into your own workspace -------------------------------------------

export type ExampleCopyStorage = Pick<Storage, 'getItem' | 'setItem'> &
  Partial<Pick<Storage, 'removeItem'>>

function readRegistry<T>(storage: ExampleCopyStorage, key: string, fallback: T): T {
  const raw = storage.getItem(`${STORAGE_PREFIX}${key}`)
  if (raw === null) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    // Never overwrite a registry we cannot read: the user's existing
    // projects may still be recoverable from it.
    throw new Error(
      `Existing "${key}" data in this browser is unreadable; copy stopped without changing anything.`,
    )
  }
}

export function uniqueCopyName(title: string, existing: string[]): string {
  const taken = new Set(existing.map((name) => name.trim().toLowerCase()))
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? ' (copy)' : ` (copy ${n})`
    const name = `${title.slice(0, 50 - suffix.length).trimEnd()}${suffix}`
    if (!taken.has(name.toLowerCase())) return name
  }
}

/**
 * Create a brand-new local project seeded from a public example. The
 * example object is never mutated (it is frozen; every seeded value
 * is freshly constructed), and evidence honesty travels with the
 * copy: the plan overview and a note state that example evidence was
 * demonstration data, so copied tasks never inherit a fake verdict.
 * Project keys are written before the registry; on failure the
 * partial keys are removed best-effort and the registry is untouched.
 */
export function copyExampleToWorkspace(
  storage: ExampleCopyStorage,
  example: PublicExample,
): { name: string } {
  const projects = readRegistry<string[]>(storage, 'projects', [])
  if (!Array.isArray(projects) || projects.some((p) => typeof p !== 'string'))
    throw new Error('Existing project list in this browser is unreadable; copy stopped without changing anything.')
  const templates = readRegistry<Record<string, string>>(
    storage,
    'project-templates',
    {},
  )
  if (!isRecord(templates))
    throw new Error('Existing project templates in this browser are unreadable; copy stopped without changing anything.')

  const name = uniqueCopyName(example.title, projects)
  const stageItems = (stage: Stage) =>
    example.stages.find((entry) => entry.stage === stage)?.items ?? []
  const plan: ProjectPlan = {
    overview: `${example.summary}\n\nCopied from the public example "${example.title}" (${example.slug}). Example evidence was demonstration data (${earnedEvidenceLabels(example).join(', ')}); it is not verification for this copy.`,
    requirements: stageItems('Planning').map((text, i) => ({
      id: `req-${i + 1}`,
      text,
      priority: 'High' as const,
      branch: 'features' as const,
      note: 'From public example — validate with your own users.',
    })),
    flows: stageItems('Design').map((text, i) => ({
      id: `flow-${i + 1}`,
      name: text.slice(0, 80),
      steps: text,
      branch: 'experience' as const,
    })),
    scope: [],
    criteria: [...stageItems('Testing')],
  }
  const board: BoardTask[] = stageItems('Tasks').map((title, i) => ({
    id: `example-task-${i + 1}`,
    number: i + 1,
    title,
    description: `Copied from public example "${example.title}". Re-scope before approving.`,
    status: 'todo',
    priority: 'Medium',
    area: 'Development',
    assignee: 'unassigned',
    checklist: [],
  }))
  const screens = stageItems('Design').map((text, i) => ({
    id: `example-screen-${i + 1}`,
    name: text.slice(0, 36),
    kind: 'custom' as const,
  }))

  const entries: Array<[string, unknown]> = [
    [projectKey('product-plan', name), plan],
    [projectKey('task-board', name), board],
    [projectKey('task-plan-version', name), planFingerprint(plan)],
    [projectKey('screens', name), screens],
    [projectKey('screen', name), screens[0]?.id ?? ''],
    [
      projectKey('design', name),
      { accent: example.accent, typography: 'Modern', headline: example.title.slice(0, 35) },
    ],
    [
      projectKey('notes', name),
      [
        {
          id: 'example-copy-note',
          text: `Copied from public read-only example "${example.title}". Evidence labels in the example (${earnedEvidenceLabels(example).join(', ')}) describe the demonstration, not this project.`,
          time: '',
        },
      ],
    ],
    [projectKey('stage-v2', name), 0],
    [projectKey('approved-v2', name), []],
  ]
  const writes: Array<[string, string]> = [
    ...entries.map(
      ([key, value]) =>
        [`${STORAGE_PREFIX}${key}`, JSON.stringify(value)] as [string, string],
    ),
    [
      `${STORAGE_PREFIX}project-templates`,
      JSON.stringify({ ...templates, [name]: 'blank' }),
    ],
    [`${STORAGE_PREFIX}projects`, JSON.stringify([...projects, name])],
    [`${STORAGE_PREFIX}active-project`, JSON.stringify(name)],
  ]
  // Journal the exact previous raw value of every touched key —
  // registry keys included — before writing anything. A failure at
  // any write (for example quota on the final active-project write,
  // after projects/templates already landed) restores the precise
  // pre-copy state instead of leaving a ghost project registered
  // with its seeds deleted.
  const journal = new Map<string, string | null>()
  for (const [key] of writes)
    if (!journal.has(key)) journal.set(key, storage.getItem(key))
  try {
    for (const [key, value] of writes) storage.setItem(key, value)
  } catch (error) {
    for (const [key, previous] of journal) {
      try {
        if (previous === null) storage.removeItem?.(key)
        else storage.setItem(key, previous)
      } catch {
        /* best-effort rollback */
      }
    }
    throw error
  }
  return { name }
}
