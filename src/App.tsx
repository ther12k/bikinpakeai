import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  CircleCheck,
  CloudCheck,
  Code2,
  Download,
  TriangleAlert,
  Upload,
  FlaskConical,
  Folder,
  GitBranch,
  LoaderCircle,
  MessageSquareText,
  Kanban,
  GitFork,
  PanelsTopLeft,
  Plus,
  Rocket,
  Settings2,
  Settings,
  Share2,
  ShieldCheck,
  X,
} from 'lucide-react'
import {
  createInitialDesignSettings,
  createInitialScreens,
  clearStoredSessionState,
  getStoredSessionState,
  makeId,
  nowTime,
  persistSharedEvidence,
  persistSharedEvidenceBatch,
  readPersistedValue,
  readSharedEvidence,
  readStoredValue,
  setStoredWriteListener,
  stages,
  themes,
  updateStoredValue,
  useStored,
  type DesignSettings,
  type Note,
  type ProjectTemplate,
  type Screen,
  type ScreenKind,
} from './model'
import {
  AvatarImage,
  BrandMark,
  Dropdown,
  IconButton,
  MenuItem,
  Modal,
  Tooth,
} from './components/UI'
import {
  completedStages,
  deployReadiness,
  normalizePreflightByEnv,
  preflightChecksForEnv,
  type PreflightByEnv,
} from './stage-readiness'
import {
  applyDesignStarter,
  getDesignStarter,
  starterCopyFor,
  type StarterApplyMode,
  type StarterId,
} from './design-starters'
import {
  capturePublishRequest,
  createPublishOwner,
  createReleaseRecord,
  currentRecordedRelease,
  setupPublishOwner,
  decideRecordRelease,
  nextReleaseVersion,
  type PublishRequest,
} from './release-metadata'
import {
  answersExportedRun,
  bindStrictOnExport,
  evidenceGateRequired,
  expectedBindingFromPin,
  expectedBindingFromRecord,
  resultId,
  type StrictEvidence,
} from './bridge-evidence'
import { useBridgeConnection, type BridgeConnection, type BridgeHandoffWriteOutcome } from './components/BridgePanel'
import { writeClipboardText } from './clipboard'
import { parseProjectKey, projectKey } from './storage-keys'
import { applyImportToPersisted, applyResultImport, buildTestsDone, currentResult, effectiveTaskSources, implementationCompletion, mergeTaskSourceToggle, resultAttestationKey, resultExpiryMessage, resultScopeOf, type AppliedResult, type ImportedResult, type ManualCheckAttestationRecord, type TaskSourceRecord } from './result-import'
import { manualAttestationsFor, mergeManualCheckAttestation, type RequiredCheckId } from './required-checks'
import { activeExportedRun, specIdentityOf } from './handoff-contract'
import { canonicalJson, exportGenerationPosition, generateRunId, hasHandoffWriteHold, isExportGeneration, nextExportGeneration, recordExportedRun, selectExportedRun, type ExportedRunHistory, type ExportedRunRecord, type HandoffWriteHold } from './run-contract'
import { acceptanceRevisionStillCurrent, captureAcceptanceRevision, normalizePlanIdentity, preflightAttestationUpdate, resultIdentityStillCurrent, type AcceptanceRevision } from './evidence-commit'
import {
  composeProjectSnapshot,
  exportableSessionState,
  assertStoredSchemaVersion,
  migrateStoredProject,
  snapshotOverwritesProject,
  SnapshotError,
} from './project-snapshot'
import {
  getBrowserStore,
  migrateV1Projects,
  parseAnySnapshot,
  recordFromV1,
  importV1CrossStore,
  importV2CrossStore,
  markPendingSync,
  reconcileStoreToCache,
  serializeSnapshotV2,
  syncProjectToStore,
  type ExportKind,
} from './project-store'
import { ScreenPreview } from './components/ClinicPreview'
import { StarterPreviewSession } from './components/StarterPreview'
import { CreateProjectPage } from './components/CreateProjectPage'
import { PublicExampleRouteView } from './components/PublicExamples'
import { readPublicExampleRoute } from './public-examples'
import { DesignWorkspace } from './components/DesignWorkspace'
import { PlanningWorkspace } from './components/PlanningWorkspace'
import { TaskWorkspace } from './components/TaskWorkspace'
import {
  acceptanceCriteria,
  acknowledgeTaskSource,
  createInitialPlan,
  planFingerprint,
  reconcilePlanTasks,
  type BoardTask,
  type ProjectPlan,
} from './planning'
import {
  DeployWorkspace,
  DevelopmentWorkspace,
  TestingWorkspace,
  initialReleases,
  blankTaskNames,
  taskNames,
} from './components/WorkflowStages'
import {
  AddScreenDialog,
  NameDialog,
  PreferencesDialog,
  PreviewBanner,
  ShareDialog,
  StylesDialog,
  readSharedPreview,
  type Preferences,
  type SharedPreview,
} from './components/WorkspaceDialogs'

const stageIcons = [GitFork, Kanban, PanelsTopLeft, Code2, FlaskConical, Rocket]
const versions = ['v0.1', 'v0.1.1', 'v0.2', 'v0.3', 'v0.4', 'v0.4.0']
type DialogName =
  | 'share'
  | 'styles'
  | 'screen'
  | 'preferences'
  | 'branch'
  | 'notes'
  | 'publish'
  | 'preview'
  | null

const sampleProject = 'Klinik Gigi'
const createProjectView = 'new-project'
const initialAgent = 'Claude Code'
const initialStack = ['React + Vite', 'Local services', 'Browser storage', 'Tailwind CSS']

function legacyProjects() {
  // The original sample did not write a project list until another project was added.
  // Keep the sample visible when that browser already saved something in it.
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith('studio-v1:')) continue
      const unprefixed = key.slice('studio-v1:'.length)
      if (
        parseProjectKey(unprefixed)?.project === sampleProject ||
        unprefixed.endsWith(`-${sampleProject}`)
      ) {
        return [sampleProject]
      }
    }
    if (localStorage.getItem('studio-v1:active-project') === JSON.stringify(sampleProject)) {
      return [sampleProject]
    }
  } catch {
    // The workspace can also run without browser storage.
  }
  return []
}

function isCreateProjectPage() {
  return new URLSearchParams(window.location.search).get('view') === createProjectView
}

export default function App() {
  // Public examples / share snapshots are read-only and login-free:
  // they render instead of the workspace, so the project store never
  // boots on those routes. Copying into a workspace is the only
  // write, and it creates a new local project
  // (see copyExampleToWorkspace).
  const [publicRoute] = useState(() =>
    readPublicExampleRoute(window.location.search, window.location.hash),
  )
  if (publicRoute) return <PublicExampleRouteView route={publicRoute} />
  return <WorkspaceApp />
}

function WorkspaceApp() {
  const [shared] = useState(readSharedPreview)
  // Project store v2 boot (PR #10): migrate v1 -> IndexedDB, hydrate
  // store-only projects into the sync cache, THEN mount the shell.
  // No useStored consumer may run before hydration (Gemini P2):
  // projects/active/templates read on first mount would freeze the
  // pre-hydration cache in state/sessionStore, hiding store-only
  // projects until a second reload and risking stale overwrites.
  // Failure leaves local data fully usable and is surfaced.
  const [storeReady, setStoreReady] = useState(false)
  const [storeNotice, setStoreNotice] = useState('')
  useEffect(() => {
    let cancelled = false
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const syncSoon = (key: string, phase: 'intent' | 'persist-failed') => {
      const parsed = parseProjectKey(key)
      const name =
        parsed?.project ??
        (() => {
          try {
            return JSON.parse(localStorage.getItem('studio-v1:active-project') ?? '""')
          } catch { return '' }
        })()
      if (!name) return
      if (phase === 'persist-failed') {
        if (!cancelled)
          setStoreNotice('An edit could not be written to browser storage (it may be full); it is kept in this session only. Export a private backup to be safe.')
        return
      }
      // Durable pending intent first, synchronously (the setter
      // journals before writing the cache): a reload inside the
      // debounce window must commit this edit cache -> IDB at boot,
      // never let hydration overwrite it. If the intent write fails,
      // rethrow so the setter aborts the cache write (Dot P2).
      try {
        markPendingSync(localStorage, name)
      } catch (error) {
        if (!cancelled)
          setStoreNotice('Could not journal a pending edit (storage may be full); the change is kept in this session only and was not written to the local cache. Export a private backup to be safe.')
        throw error
      }
      clearTimeout(timers.get(name))
      timers.set(name, setTimeout(() => {
        let template: ProjectTemplate = 'clinic'
        try {
          const templates = JSON.parse(localStorage.getItem('studio-v1:project-templates') ?? '{}')
          template = templates[name] === 'blank' ? 'blank' : 'clinic'
        } catch { /* default */ }
        syncProjectToStore(localStorage, name, template).catch(() => {
          if (!cancelled)
            setStoreNotice('Saving to the project store failed (storage may be full). Export a private backup to be safe.')
        })
      }, 400))
    }
    ;(async () => {
      try {
        const store = getBrowserStore()
        const report = await migrateV1Projects(localStorage, store)
        const reconciled = await reconcileStoreToCache(localStorage, store)
        const envReview = reconciled.envReview
        if (cancelled) return
        const notices: string[] = []
        if (report.migrated.length)
          notices.push(`Migrated ${report.migrated.length} project(s) to the v2 store (UUID + IndexedDB). Local v1 data is retained.`)
        if (report.quarantined.length)
          notices.push(`Migration quarantined ${report.quarantined.length} corrupt entr${report.quarantined.length === 1 ? 'y' : 'ies'} (${report.quarantined.map((q) => `${q.project}/${q.key}`).join(', ')}); originals retained locally.`)
        if (reconciled.recovered.length)
          notices.push(`Recovered pending edit(s) for ${reconciled.recovered.join(', ')} into the project store.`)
        if (reconciled.conflicts.length)
          notices.push(`Pending edit(s) conflicted with a newer project store version; kept both — pending copy saved as ${reconciled.conflicts.join(', ')}.`)
        if (reconciled.failed.length)
          notices.push(`Project store could not write the local cache for ${reconciled.failed.map((f) => f.name).join(', ')} (storage may be full); data is safe in IndexedDB and will retry next open.`)
        if (envReview)
          notices.push('Restored environment values are flagged for review before use.')
        if (notices.length) setStoreNotice(notices.join(' '))
      } catch {
        if (!cancelled)
          setStoreNotice('Project store (IndexedDB) unavailable; local data remains usable and export still works.')
      } finally {
        if (!cancelled) {
          setStoredWriteListener(syncSoon)
          setStoreReady(true)
        }
      }
    })()
    return () => { cancelled = true; setStoredWriteListener(null) }
  }, [])
  if (shared && shared.screens.length) return <SharedView data={shared} />
  if (!storeReady)
    return (
      <div className="shared-view">
        <div className="shared-footer">
          <BrandMark size={18} />
          <span>Opening project store…</span>
        </div>
      </div>
    )
  return <AppShell storeNotice={storeNotice} setStoreNotice={setStoreNotice} />
}

type DownloadHandoff = (project: string, run: ExportedRunRecord, connected: boolean, deliver: () => void) => Promise<boolean>
type ExportSettlement = 'recorded' | 'superseded' | 'unsaved'
type ClipboardExportOutcome = ExportSettlement | 'not-dispatched' | 'denied'
type ReserveHandoffExport = (project: string, run: ExportedRunRecord, repositoryId: string | null) =>
  ((connected: boolean, written: boolean) => ExportSettlement) | null

const writeHoldsKey = (project: string) => projectKey('handoff-write-holds', project)
const unconfirmedWriteMessage = 'Repository handoff write not confirmed. Release stays blocked until the outcome is confirmed or a fresh write succeeds for this spec and repository.'
const unconfirmedCopyMessage = 'Clipboard export not confirmed. Release stays blocked until its binding is saved or a fresh export succeeds for this spec.'
const withEvidenceLock = <T,>(project: string, operation: () => T): Promise<T | null> =>
  navigator.locks?.request(projectKey('handoff-evidence-lock', project), operation) ?? Promise.resolve(null)

function AppShell({
  storeNotice,
  setStoreNotice,
}: {
  storeNotice: string
  setStoreNotice: (notice: string) => void
}) {
  const [fallbackProjects] = useState(legacyProjects)
  const [projects, setProjects] = useStored('projects', fallbackProjects)
  const [activeProject, setProject] = useStored('active-project', '')
  const [templates, setTemplates] = useStored<Record<string, ProjectTemplate>>('project-templates', {})
  const [creating, setCreating] = useState(isCreateProjectPage)
  const exportHistoryKey = (owner: string) => projectKey('handoff-run', owner)
  const recordSuccess = (owner: string, run: ExportedRunRecord, generation: number, connected: boolean): ExportSettlement => {
    const historyKey = exportHistoryKey(owner)
    const history = readSharedEvidence<ExportedRunHistory | null>(historyKey, null)
    if (!history) return 'unsaved'
    const position = exportGenerationPosition(history.value, run, generation)
    if (position === 'superseded') return position
    const promote = position === 'latest'
    const result = readStoredValue<ImportedResult | null>(projectKey('imported-result', owner), null)
    if (connected && !persistSharedEvidence<StrictEvidence>(projectKey('evidence-strict', owner), null, (strict) =>
      bindStrictOnExport({ strict, connected, project: owner, result, run, historical: !promote }),
    )) return 'unsaved'
    if (!persistSharedEvidence<ExportedRunHistory | null>(historyKey, null,
      recordExportedRun(history.value, { ...run, exportGeneration: generation }, promote),
    )) return 'unsaved'
    if (result?.ctxId === run.ctxId && !answersExportedRun(result, run))
      persistSharedEvidence<number[]>(projectKey('approved-v2', owner), [], (old) => old.filter((stage) => stage !== 3 && stage !== 4))
    if (promote) updateStoredValue(projectKey('handoff-ctx', owner), '', run.ctxId)
    return 'recorded'
  }
  const clearExportHolds = (owner: string, run: ExportedRunRecord, generation: number, written: boolean, attemptId?: string, recoverable?: Set<string>) =>
    persistSharedEvidence<HandoffWriteHold[]>(writeHoldsKey(owner), [], (holds) => {
      const remaining = holds.filter((entry) => entry.attemptId !== attemptId && (!written || !(
        recoverable?.has(entry.attemptId) ||
        (entry.repositoryId === null && entry.ctxId === run.ctxId && entry.specDigest === run.specDigest && (entry.exportGeneration ?? 0) <= generation)
      )))
      return remaining.length === holds.length ? holds : remaining
    })
  const downloadHandoff: DownloadHandoff = async (owner, run, connected, deliver) => Boolean(await withEvidenceLock(owner, () => {
    const history = readSharedEvidence<ExportedRunHistory | null>(exportHistoryKey(owner), null)
    const holds = readSharedEvidence<HandoffWriteHold[]>(writeHoldsKey(owner), [])
    if (!history || !holds) return false
    const generation = nextExportGeneration(history.value, holds.value)
    if (!isExportGeneration(generation) || recordSuccess(owner, run, generation, connected) !== 'recorded') return false
    deliver()
    if (holds.value.some((hold) => hold.repositoryId === null)) clearExportHolds(owner, run, generation, true)
    return true
  }))
  const reserveHandoffExport: ReserveHandoffExport = (owner, run, repositoryId) => {
    const key = writeHoldsKey(owner)
    const persisted = readSharedEvidence<HandoffWriteHold[]>(key, [])
    const history = readSharedEvidence<ExportedRunHistory | null>(exportHistoryKey(owner), null)
    if (!persisted || !history) return null
    const holds = persisted.value
    const generation = nextExportGeneration(history.value, holds)
    if (!isExportGeneration(generation)) return null
    const recoverable = new Set(holds.filter((hold) =>
      repositoryId !== null && hold.ctxId === run.ctxId && hold.specDigest === run.specDigest && hold.repositoryId === repositoryId,
    ).map((hold) => hold.attemptId))
    const attemptId = generateRunId()
    const hold = { attemptId, ctxId: run.ctxId, specDigest: run.specDigest, repositoryId, exportGeneration: generation }
    if (!persistSharedEvidence<HandoffWriteHold[]>(key, [], [...holds, hold])) return null
    return (connected, written) => {
      const status = written ? recordSuccess(owner, run, generation, connected) : 'recorded'
      if (status === 'unsaved' || !clearExportHolds(owner, run, generation, written, attemptId, recoverable)) return 'unsaved'
      return status
    }
  }
  const project = projects.includes(activeProject) ? activeProject : projects[0]
  // Version gate BEFORE the workspace renders: an unsupported-version
  // project must never become editable or exportable as v1. v0 state is
  // stamped schemaVersion 1 here (lossless, shape unchanged).
  // Read-only check during render (Gemini M1T2 P2): no storage write in
  // useMemo. The v0 -> v1 stamp itself happens in the effect below.
  const versionError = useMemo(() => {
    if (!project) return ''
    try {
      assertStoredSchemaVersion(localStorage, project)
      return ''
    } catch (error) {
      return error instanceof SnapshotError
        ? error.message
        : 'This project could not be opened.'
    }
  }, [project])

  useEffect(() => {
    if (!project || versionError) return
    try {
      migrateStoredProject(localStorage, project)
    } catch {
      // Gate already reported; stamping is best-effort here.
    }
  }, [project, versionError])

  useEffect(() => {
    const onPopState = () => setCreating(isCreateProjectPage())
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  const openCreatePage = () => {
    const url = new URL(window.location.href)
    url.searchParams.set('view', createProjectView)
    window.history.pushState({ fromWorkspace: true }, '', url)
    setCreating(true)
  }
  const showWorkspace = () => {
    const url = new URL(window.location.href)
    if (url.searchParams.get('view') === createProjectView) {
      url.searchParams.delete('view')
      window.history.replaceState(null, '', url)
    }
    setCreating(false)
  }
  const notice = storeNotice ? (
    <div className="store-notice" role="status">
      <span>{storeNotice}</span>
      <button aria-label="Dismiss store notice" onClick={() => setStoreNotice('')}>
        <X size={13} />
      </button>
    </div>
  ) : null
  if (creating || !project) {
    return (
      <>
      {notice}
      <CreateProjectPage
        projects={projects}
        onCancel={project ? () => {
          if (window.history.state?.fromWorkspace) window.history.back()
          else showWorkspace()
        } : undefined}
        onCreate={(name, template) => {
          setTemplates((old) => ({ ...old, [name]: template }))
          setProjects((old) => [...old, name])
          setProject(name)
          showWorkspace()
        }}
      />
      </>
    )
  }
  if (versionError) {
    return (
      <div className="shared-view">
        <div className="shared-footer">
          <BrandMark size={18} />
          <span>{versionError}</span>
        </div>
        <div className="shared-footer">
          {projects
            .filter((name) => name !== project)
            .map((name) => (
              <button key={name} onClick={() => setProject(name)}>
                Open {name}
              </button>
            ))}
          <button onClick={openCreatePage}>Create or import a project</button>
        </div>
      </div>
    )
  }
  return (
    <>
    {notice}
    <Workspace
      key={project}
      project={project}
      projects={projects}
      template={templates?.[project] === 'blank' ? 'blank' : 'clinic'}
      switchProject={setProject}
      openCreatePage={openCreatePage}
      downloadHandoff={downloadHandoff}
      reserveHandoffExport={reserveHandoffExport}
    />
    </>
  )
}
function SharedView({ data }: { data: SharedPreview }) {
  const [id, setId] = useState(data.current)
  const screen = data.screens.find((s) => s.id === id) || data.screens[0]
  const starterCopy = starterCopyFor(data.screens, screen)
  return (
    <div className="shared-view">
      <PreviewBanner project={data.project} />
      <StarterPreviewSession>
        <ScreenPreview
          key={id}
          template={data.template}
          project={data.project}
          settings={data.settings}
          screen={screen}
          starterCopyId={starterCopy?.[0].id}
          navigate={(kind) =>
            setId((data.screens.find((s) => s.kind === kind) || screen).id)
          }
        />
      </StarterPreviewSession>
      <div className="shared-footer">
        <BrandMark size={18} />
        <span>
          Prototype by <strong>bikinpakeai</strong>
        </span>
        <select
          aria-label="Preview screen"
          value={id}
          onChange={(e) => setId(e.target.value)}
        >
          {data.screens.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </div>
    </div>
  )
}

function Workspace({
  project,
  projects,
  template,
  switchProject,
  openCreatePage,
  downloadHandoff,
  reserveHandoffExport,
}: {
  project: string
  projects: string[]
  template: ProjectTemplate
  switchProject: (name: string) => void
  openCreatePage: () => void
  downloadHandoff: DownloadHandoff
  reserveHandoffExport: ReserveHandoffExport
}) {
  const isSample = template === 'clinic'
  const implementationTaskNames = isSample ? taskNames : blankTaskNames
  const initialTasks = implementationTaskNames.map((_, index) => isSample && index < 5)
  const initialTaskSources: TaskSourceRecord = {
    ctxId: '', resultKey: null, sources: initialTasks.map((done) => done ? 'simulated' : null),
  }
  const [stage, setStage] = useStored(projectKey('stage-v2', project), 0)
  const [approved, setApproved] = useStored<number[]>(
    projectKey('approved-v2', project),
    [],
  )
  const [rawPlan, setPlan] = useStored<ProjectPlan>(
    projectKey('product-plan', project),
    createInitialPlan(project, template),
  )
  const plan: ProjectPlan = {
    ...rawPlan,
    criteria: rawPlan.criteria ?? (isSample ? [...acceptanceCriteria] : []),
  }
  const [boardTasks, setBoardTasks] = useStored<BoardTask[]>(
    projectKey('task-board', project),
    [],
  )
  const [generatedFingerprint, setGeneratedFingerprint] = useStored(
    projectKey('task-plan-version', project),
    '',
  )
  const [generating, setGenerating] = useState(false)
  const hasBoard = Boolean(generatedFingerprint)
  const currentPlanFingerprint = planFingerprint(plan)
  const boardStale = hasBoard && generatedFingerprint !== currentPlanFingerprint
  const pendingTaskReviews = boardTasks.filter((task) => task.sourceReview).length
  const [staleStages, setStaleStages] = useStored<number[]>(projectKey('plan-stage-review', project), [])
  const [previewRevision, setPreviewRevision] = useState(0)
  const [screens, setScreens] = useStored<Screen[]>(
    projectKey('screens', project),
    createInitialScreens(template),
  )
  const [current, setCurrent] = useStored(projectKey('screen', project), isSample ? 'home' : '')
  const [settings, setSettings] = useStored<DesignSettings>(
    projectKey('design', project),
    createInitialDesignSettings(template),
  )
  const [preferences, setPreferences] = useStored<Preferences>('preferences', {
    name: 'Alex Morgan',
    grid: true,
    reduceMotion: false,
  })
  const [branches, setBranches] = useStored(projectKey('branches', project), ['main'])
  const [branch, setBranch] = useStored(projectKey('branch', project), 'main')
  const [snapshots, setSnapshots] = useStored<
    Record<string, { settings: DesignSettings; screens: Screen[] }>
  >(projectKey('branch-snapshots', project), {})
  const [notes, setNotes] = useStored<Note[]>(projectKey('notes', project), [])
  const [dialog, setDialog] = useState<DialogName>(null)
  const [toast, setToast] = useState('')
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [storedTasks] = useStored(
    projectKey('tasks', project),
    initialTasks,
  )
  // Normalize against the authoritative checklist: a short legacy
  // stored array must not shrink the completion denominator — missing
  // entries are unestablished (Astra PR #54 P1).
  const tasks = implementationTaskNames.map((_, i) => Boolean(storedTasks[i]))
  // Completion provenance per implementation item (P1.2), bound to the
  // spec + result it was recorded against: agent-reported and manually
  // attested items establish completion only under that binding;
  // simulated or unrecorded-provenance checks never do.
  const [taskSourceRecord, setTaskSourceRecord] =
    useStored<TaskSourceRecord | null>(projectKey('task-sources', project), initialTaskSources)
  // Simulated implementation progress: display only, never written
  // into tasks/taskSources, never readiness evidence.
  const [simulatedImplCount, setSimulatedImplCount] = useState(0)
  const [building, setBuilding] = useState(false)
  // M1 Task 4: real run result imported in Development (null = none yet,
  // every Dev/Testing surface stays labeled Simulated).
  const [importedResult, setImportedResult] = useStored<ImportedResult | null>(
    projectKey('imported-result', project),
    null,
  )
  const [handoffCtx, setHandoffCtx] = useStored(projectKey('handoff-ctx', project), '')
  // A v3 result must answer the newest recorded export for its spec,
  // even after exporting another spec and returning to this one.
  const [handoffRun] = useStored<ExportedRunHistory | null>(
    projectKey('handoff-run', project),
    null,
  )
  const [writeHolds] = useStored<HandoffWriteHold[]>(writeHoldsKey(project), [])
  // Lifted from DevelopmentWorkspace so the Workspace can compute the
  // current spec ctx and expire an imported result after any spec
  // change (branch/stack/design/plan), not just at import time.
  const [agent, setAgent] = useStored('coding-agent', initialAgent)
  const [stack, setStack] = useStored('tech-stack', initialStack)
  const [results, setResults] = useStored<(boolean | null)[]>(
    projectKey('tests', project),
    isSample ? [true, true, true, true, false, null, null, null] : Array<boolean | null>(8).fill(null),
  )
  const [testing, setTesting] = useState(false)
  const [fixed, setFixed] = useStored(projectKey('test-fix', project), false)
  const [environment, setEnvironment] = useStored(
    projectKey('environment', project),
    'Production',
  )
  const releaseKey = projectKey('releases', project)
  const releaseDefaults = isSample ? initialReleases : []
  const [releases] = useStored(releaseKey, releaseDefaults)
  // Manual preflight attestations are scoped per environment: Staging
  // attestations must not leak into Production (and switching back
  // restores Staging's own). Legacy unscoped arrays normalize to no
  // environment (fail closed).
  const preflightKey = projectKey('preflight', project)
  const [storedPreflight, setStoredPreflight] = useStored<unknown>(
    preflightKey,
    // No seeded attestations in any template/environment: manual
    // checks start unset until the operator attests (Dot PR #55 P2).
    {},
  )
  const preflightByEnv: PreflightByEnv = normalizePreflightByEnv(storedPreflight)
  const checks = preflightChecksForEnv(preflightByEnv, environment)
  const setChecks = (index: number, checked: boolean) => {
    const renderedEnvironment = environment
    const update = () => {
      const persistedEnvironment = readPersistedValue<string>(projectKey('environment', project), 'Production')
      const persistedPlan = readPersistedValue<unknown>(projectKey('product-plan', project), createInitialPlan(project, template))
      const preflight = readPersistedValue<unknown>(preflightKey, {})
      if (!persistedEnvironment || !persistedPlan || !preflight) return false
      const next = preflightAttestationUpdate({
        renderedEnvironment,
        renderedPlan: plan,
        persistedEnvironment: persistedEnvironment.value,
        persistedPlan: persistedPlan.value,
        defaultCriteria: isSample ? [...acceptanceCriteria] : [],
        currentByEnvironment: normalizePreflightByEnv(preflight.value),
        environment: renderedEnvironment,
        index,
        checked,
      })
      if (!next) return false
      return persistSharedEvidence<unknown>(preflightKey, {}, next)
    }
    void (async () => {
      const saved = navigator.locks ? await withEvidenceLock(project, update) : update()
      if (!saved) notify('Preflight attestation could not be saved.')
    })()
  }
  // Explicit manual attestation of required checks the agent did not
  // establish, bound to the exact spec + imported result (P1.1).
  const [manualCheckRecord, setManualCheckRecord] =
    useStored<ManualCheckAttestationRecord | null>(
      projectKey('manual-check-attestations', project),
      null,
    )
  const [publishing, setPublishing] = useState(false)
  // Identity captured at the Publish click; completion records exactly
  // this or aborts on drift (Dot PR14 P2).
  const publishRequest = useRef<PublishRequest | null>(null)
  const publishOwner = useRef(createPublishOwner(project))
  // Project switch remounts Workspace (key=project): invalidate the
  // owner + request on unmount so an in-flight publish continuation
  // (timer fired, refresh awaited) cannot persist for the old project.
  // StrictMode-safe: setup installs a fresh owner each time, cleanup
  // invalidates only that setup's owner.
  useEffect(() => {
    const cleanup = setupPublishOwner(publishOwner, project)
    return () => {
      cleanup()
      if (publishRequest.current?.owner?.cancelled)
        publishRequest.current = null
    }
  }, [project])
  const liveRef = useRef({ project, environment, branch, currentCtxId: '', importedResult, resultExpired: false, activeRunId: null as string | null, deployReady: false, evidenceCurrent: (): boolean => false, repoMatchRequired: false, bridge: null as ReturnType<typeof useBridgeConnection> | null })
  const [published, setPublished] = useStored(projectKey('published', project), false)
  const [previewKind, setPreviewKind] = useState<ScreenKind>('home')
  const releaseScreen = isSample
    ? screens.find((s) => s.kind === previewKind) ?? screens[0]
    : screens.find((s) => s.id === current) ?? screens[0]
  const [saveLabel, setSaveLabel] = useState('All changes saved')
  const saveSignature = JSON.stringify([
    settings,
    screens,
    notes,
    tasks,
    results,
    plan,
    boardTasks,
  ])
  const previousSave = useRef(saveSignature)
  const activeStage = Math.max(0, Math.min(stages.length - 1, stage))
  const StageIcon = stageIcons[activeStage]
  // Spec identity only (ctxId + specDigest): rendering never builds a
  // full handoff or mints a discarded runId (Dot PR #16 P3). Only an
  // actual export persists its run (handoffRun).
  const currentSpec = specIdentityOf({
    project,
    template,
    agent,
    branch,
    stack,
    plan,
    boardTasks,
    // Status is excluded from spec identity; identity input carries
    // done:false so no raw checkbox can leak into an exported claim.
    // The exported handoff derives done from established provenance
    // in DevelopmentWorkspace.
    implementationTasks: implementationTaskNames.map(
      (name) => ({ name, done: false }),
    ),
    screens,
    settings,
  })
  const currentCtxId = currentSpec.ctxId
  const writeHeld = hasHandoffWriteHold(writeHolds, currentCtxId, currentSpec.specDigest)
  const exportHoldMessage = hasHandoffWriteHold(writeHolds.filter((hold) => hold.repositoryId !== null), currentCtxId, currentSpec.specDigest)
    ? unconfirmedWriteMessage : unconfirmedCopyMessage
  const isWriteHeldNow = () => {
    const holds = readSharedEvidence<HandoffWriteHold[]>(writeHoldsKey(project), [])
    return !holds || hasHandoffWriteHold(holds.value, currentCtxId, currentSpec.specDigest)
  }
  // The active exported run for this spec. Exporting run B of the same
  // spec supersedes accepted result A at USE time: A stays as history
  // but Build/Testing/readiness/pin are held until B's result is
  // accepted, and a legacy v1 result cannot satisfy B (Dot P1).
  const storedRun = activeExportedRun(handoffRun, currentCtxId, currentSpec.specDigest)
  const boardTaskIds = boardTasks.map(({ id }) => id)
  const resultScope = resultScopeOf(project, boardTaskIds, implementationTaskNames.length)
  const currentImportedResult = currentResult(importedResult, currentCtxId, handoffRun, currentSpec.specDigest, resultScope)
  const resultExpired = importedResult !== null && currentImportedResult === null
  const expiryMessage = resultExpiryMessage(importedResult, currentCtxId, handoffRun, currentSpec.specDigest, resultScope)
  // Active v3 run with no matching result yet holds Build/Testing/
  // readiness: manual checklist + simulation only count when no run
  // is active (Dot PR #16 P2 — resultExpired(null) is false, so expiry
  // alone let the first export pass on simulation).
  const taskSources = effectiveTaskSources(
    taskSourceRecord,
    currentCtxId,
    resultAttestationKey(currentImportedResult),
    new Set(
      (currentImportedResult?.tasks ?? [])
        .filter((t) => t.status === 'done')
        .map((t) => t.id),
    ),
  )
  const implCompletion = implementationCompletion(
    tasks,
    taskSources,
    implementationTaskNames.length,
  )
  const manualCheckAttestations = manualAttestationsFor(
    manualCheckRecord,
    currentCtxId,
    resultAttestationKey(currentImportedResult),
  )
  const stageEvidence = buildTestsDone({
    imported: importedResult,
    currentCtxId,
    currentSpecDigest: currentSpec.specDigest,
    scope: resultScope,
    exportedRun: handoffRun,
    implementationComplete: implCompletion.complete,
    manualCheckAttestations,
  })
  const requiredChecks = stageEvidence.requiredChecks
  const awaitingRunResult = stageEvidence.awaitingActiveRunResult
  const awaitingMessage = expiryMessage ?? (storedRun
    ? `Run ${storedRun.runId.slice(0, 12)} is exported but no result answers it yet — import its result in Development. Manual checks and simulation cannot pass this run.`
    : null)
  const buildDone = !writeHeld && !staleStages.includes(3) && stageEvidence.buildDone
  const testsDone = !writeHeld && !staleStages.includes(4) && stageEvidence.testsDone
  const currentRelease = !writeHeld && currentImportedResult ? currentRecordedRelease(releases, {
    env: environment,
    branch,
    ctxId: currentCtxId,
    runId: storedRun?.runId ?? (currentImportedResult?.schemaVersion === 3 ? currentImportedResult.run.runId : null),
    commitSha: currentImportedResult.commit?.sha ?? null,
  }) : null
  const releaseCurrent = Boolean(currentRelease) && !staleStages.includes(5)
  const doneStages = completedStages({
    approved,
    buildDone,
    testsDone,
    releaseCurrent,
    staleStages,
  })
  const acceptanceRevisions = useRef(new WeakMap<AppliedResult, AcceptanceRevision>())
  const captureResultRevision = () => {
    const read = (base: string, initial: unknown) => readSharedEvidence(projectKey(base, project), initial)?.value
    return captureAcceptanceRevision({ workspace: {
      ctxId: currentCtxId,
      specDigest: currentSpec.specDigest,
      branch: readPersistedValue(projectKey('branch', project), 'main')?.value,
      plan: normalizePlanIdentity(readPersistedValue(projectKey('product-plan', project), createInitialPlan(project, template))?.value, { criteria: isSample ? [...acceptanceCriteria] : [] }),
      board: readPersistedValue(projectKey('task-board', project), [])?.value,
      screens: readPersistedValue(projectKey('screens', project), createInitialScreens(template))?.value,
      design: readPersistedValue(projectKey('design', project), createInitialDesignSettings(template))?.value,
      tasks: read('tasks', initialTasks),
      sources: read('task-sources', initialTaskSources),
      stale: readPersistedValue<number[]>(projectKey('plan-stage-review', project), [])?.value,
    }, result: read('imported-result', null) })
  }
  const acceptResult = async (applied: AppliedResult): Promise<boolean> => {
    // Manual file import validates in DevelopmentWorkspace, not this
    // bridge validator. Its callback is immediate; establish revision here
    // before waiting for the lock. Bridge previews already carry the
    // earlier validation-time revision and must not be refreshed here.
    if (!acceptanceRevisions.current.has(applied))
      acceptanceRevisions.current.set(applied, captureResultRevision())
    // Locked persisted RMW (Astra PR56 round11 P1): only reported
    // statuses apply onto persisted checklist/provenance, so a
    // withdrawal in another tab during import is never resurrected
    // by this tab's stale rendered state.
    const update = () => {
      const latestRun = readSharedEvidence<ExportedRunHistory | null>(projectKey('handoff-run', project), null)
      const latestTasks = readSharedEvidence<boolean[]>(projectKey('tasks', project), initialTasks)
      const latestResult = readSharedEvidence<ImportedResult | null>(projectKey('imported-result', project), null)
      if (!latestRun || !latestTasks || !latestResult) return false
      const expectedRevision = acceptanceRevisions.current.get(applied)
      if (!expectedRevision || !acceptanceRevisionStillCurrent(expectedRevision, { workspace: {
        ctxId: currentCtxId,
        specDigest: currentSpec.specDigest,
        branch: readPersistedValue(projectKey('branch', project), 'main')?.value,
        plan: normalizePlanIdentity(readPersistedValue(projectKey('product-plan', project), createInitialPlan(project, template))?.value, { criteria: isSample ? [...acceptanceCriteria] : [] }),
        board: readPersistedValue(projectKey('task-board', project), [])?.value,
        screens: readPersistedValue(projectKey('screens', project), createInitialScreens(template))?.value,
        design: readPersistedValue(projectKey('design', project), createInitialDesignSettings(template))?.value,
        tasks: latestTasks.value,
        sources: readSharedEvidence<TaskSourceRecord | null>(projectKey('task-sources', project), initialTaskSources)?.value,
        stale: readPersistedValue<number[]>(projectKey('plan-stage-review', project), [])?.value,
      }, result: latestResult.value })) return false
      // `selectExportedRun` validates the exact active spec binding across
      // latest + priorSpecs. Do not require the match to be top-level: a
      // second valid spec export may promote another run while this one
      // remains active in history.
      const stillCurrent = resultIdentityStillCurrent({
        appliedResult: applied.result,
        persistedHistory: latestRun.value,
      })
      if (!stillCurrent) return false
      const persistedTasks = latestTasks
      const persistedRecord = readSharedEvidence<TaskSourceRecord | null>(projectKey('task-sources', project), initialTaskSources)
      if (!persistedTasks || !persistedRecord) return false
      const merged = applyImportToPersisted({
        persistedTasks: persistedTasks.value,
        persistedRecord: persistedRecord.value,
        result: applied.result,
        taskStatuses: applied.taskStatuses,
        count: applied.implementation.length,
      })
      return persistSharedEvidenceBatch([
        () => persistSharedEvidence(projectKey('tasks', project), initialTasks, merged.tasks),
        () => persistSharedEvidence(projectKey('task-sources', project), initialTaskSources, merged.record),
        () => persistSharedEvidence(projectKey('imported-result', project), null, applied.result),
      ], [projectKey('tasks', project), projectKey('task-sources', project), projectKey('imported-result', project)])
    }
    const saved = navigator.locks ? await withEvidenceLock(project, update) : update()
    if (!saved) { notify('Imported result could not be saved.'); return false }
    setSimulatedImplCount(0)
    setStaleStages((old) => old.filter((s) => s !== 3 && s !== 4))
    return true
  }
  // Cross-tab attestation toggles are locked persisted
  // read-modify-writes (Astra PR56 P1, like preflight): only the
  // toggled item changes on the persisted record, so a stale tab
  // checking item 2 / UI can never resurrect item 1 / unit that
  // another tab withdrew.
  const toggleTask = (index: number) => {
    const next = !tasks[index]
    const resultKey = resultAttestationKey(currentImportedResult)
    const agentDone = new Set(
      (currentImportedResult?.tasks ?? []).filter((t) => t.status === 'done').map((t) => t.id),
    )
    const update = () => {
      const latest = readSharedEvidence<ImportedResult | null>(projectKey('imported-result', project), null)
      const persistedPlan = readPersistedValue<unknown>(projectKey('product-plan', project), createInitialPlan(project, template))
      const persistedBranch = readPersistedValue<string>(projectKey('branch', project), 'main')
      if (!latest || resultAttestationKey(latest.value) !== resultKey || !persistedPlan || !persistedBranch || canonicalJson(normalizePlanIdentity(persistedPlan.value, { criteria: isSample ? [...acceptanceCriteria] : [] })) !== canonicalJson(normalizePlanIdentity(plan, { criteria: isSample ? [...acceptanceCriteria] : [] })) || persistedBranch.value !== branch) return false
      return persistSharedEvidenceBatch([
      () => persistSharedEvidence<boolean[]>(projectKey('tasks', project), initialTasks, (old) =>
        implementationTaskNames.map((_, i) => i === index ? next : Boolean(old[i]))),
      () => persistSharedEvidence<TaskSourceRecord | null>(projectKey('task-sources', project), initialTaskSources, (old) =>
        mergeTaskSourceToggle(old, currentCtxId, resultKey, index, next, implementationTaskNames.length, agentDone)),
      ], [projectKey('tasks', project), projectKey('task-sources', project)])
    }
    void (async () => {
      const saved = navigator.locks ? await withEvidenceLock(project, update) : update()
      if (!saved) notify('Task attestation could not be saved.')
    })()
  }
  const attestRequiredCheck = (id: RequiredCheckId, attested: boolean) => {
    const resultKey = resultAttestationKey(currentImportedResult)
    const update = () => {
      const latest = readSharedEvidence<ImportedResult | null>(projectKey('imported-result', project), null)
      const persistedPlan = readPersistedValue<unknown>(projectKey('product-plan', project), createInitialPlan(project, template))
      const persistedBranch = readPersistedValue<string>(projectKey('branch', project), 'main')
      if (!latest || resultAttestationKey(latest.value) !== resultKey || !persistedPlan || !persistedBranch || canonicalJson(normalizePlanIdentity(persistedPlan.value, { criteria: isSample ? [...acceptanceCriteria] : [] })) !== canonicalJson(normalizePlanIdentity(plan, { criteria: isSample ? [...acceptanceCriteria] : [] })) || persistedBranch.value !== branch) return false
      return persistSharedEvidence<ManualCheckAttestationRecord | null>(
        projectKey('manual-check-attestations', project), null, (old) =>
          mergeManualCheckAttestation(old, currentCtxId, resultKey, id, attested))
    }
    void (async () => {
      const saved = navigator.locks ? await withEvidenceLock(project, update) : update()
      if (!saved) notify('Check attestation could not be saved.')
    })()
  }
  const bridge = useBridgeConnection(project, importedResult, {
    // Bridge-detected results validate exactly like manual import,
    // against the current spec ctx, and apply only on user accept.
    validateResult: (text) => {
      const applied = applyResultImport({
        text,
        expectedCtxId: currentCtxId,
        expectedSpecDigest: currentSpec.specDigest,
        exportedRun: handoffRun,
        projectName: project,
        boardTaskIds,
        implementation: tasks,
      })
      if (applied.ok) acceptanceRevisions.current.set(applied.value, captureResultRevision())
      return applied
    },
    onAcceptResult: acceptResult,
    // A new export (new runId/base/repository) revalidates a pending
    // result too, and downgrades the previous result/pin at use time.
    validationKey: JSON.stringify([currentCtxId, currentSpec.specDigest, handoffRun]),
    currentCtxId,
    currentSpecDigest: currentSpec.specDigest,
    resultScope,
    activeRun: storedRun,
    // Raw recorded export, even while spec drift makes it inactive:
    // strict binding must distinguish outstanding from absent.
    exportedRun: handoffRun,
  })
  const writeExportedHandoff = async (run: ExportedRunRecord, input: Parameters<BridgeConnection['writeHandoff']>[0]) => {
    const writeWithHold = async (): Promise<BridgeHandoffWriteOutcome> => {
      const finish = await withEvidenceLock(project, () => reserveHandoffExport(project, run, input.expectedRepoId))
      if (!finish)
        return { ok: false, outcome: 'not-written', error: 'Cannot write handoff: the release hold could not be saved to browser storage. Nothing was sent.' }
      const outcome = await bridge.writeHandoff(input, run)
      if (!outcome.ok && outcome.outcome === 'unknown') return outcome
      const status = await withEvidenceLock(project, () => finish(true, outcome.ok))
      if (outcome.ok && (!status || status === 'unsaved'))
        return { ok: false, outcome: 'unknown', error: 'Handoff written, but its binding could not be saved. Release stays blocked; check browser storage before retrying.' }
      return outcome
    }
    return navigator.locks?.request(projectKey('handoff-repo-write-lock', project), { ifAvailable: true },
      (lock) => lock ? writeWithHold() : { ok: false as const, outcome: 'not-written' as const, error: 'A repository handoff write is already in progress for this project. Nothing was sent.' },
    ) ?? writeWithHold()
  }
  const copyHandoff = async (run: ExportedRunRecord, text: string): Promise<ClipboardExportOutcome> => {
    const dispatch = await withEvidenceLock(project, () => {
      const finish = reserveHandoffExport(project, run, null)
      if (!finish) return null
      const connected = bridge.isConnected()
      return { finish, connected, copied: writeClipboardText(text) }
    })
    if (!dispatch) return 'not-dispatched'
    const outcome = await dispatch.copied
    if (outcome === 'unknown') return 'unsaved'
    const written = outcome === 'written'
    const settled = await withEvidenceLock(project, () => dispatch.finish(dispatch.connected || bridge.isConnected(), written))
    if (!settled || settled === 'unsaved') return 'unsaved'
    return written ? settled : 'denied'
  }
  const deploy = deployReadiness({
    designApproved: approved.includes(2) && !staleStages.includes(2),
    buildDone,
    testsDone,
    checks,
    unfinishedResultTasks:
      currentImportedResult?.tasks.filter(
        (t) => t.status === 'blocked' || t.status === 'in-progress',
      ).length ?? 0,
    evidence: {
      // Requirement is pinned per run: connected now, or matched before
      // and since disconnected — either way the gate stays strict
      // until the user explicitly returns to manual mode.
      repoMatchRequired: bridge.repoMatchRequired,
      label: bridge.label.label,
    },
  })
  const evidenceCurrent = () => {
    if (!navigator.locks || isWriteHeldNow()) return false
    const preflight = readPersistedValue<unknown>(preflightKey, {})
    const templates = readPersistedValue<Record<string, ProjectTemplate>>('project-templates', {})
    if (!preflight || !templates?.value || typeof templates.value !== 'object' || Array.isArray(templates.value) ||
      (templates.value?.[project] === 'blank' ? 'blank' : 'clinic') !== template ||
      canonicalJson(preflightChecksForEnv(normalizePreflightByEnv(preflight.value), environment)) !== canonicalJson(checks)) return false
    const inputs = [
      [projectKey('approved-v2', project), approved, []],
      [projectKey('plan-stage-review', project), staleStages, []],
      [projectKey('environment', project), environment, 'Production'],
      [projectKey('branch', project), branch, 'main'],
      [projectKey('tasks', project), storedTasks, initialTasks],
      [projectKey('task-sources', project), taskSourceRecord, initialTaskSources],
      [projectKey('manual-check-attestations', project), manualCheckRecord, null],
      [projectKey('product-plan', project), rawPlan, createInitialPlan(project, template)],
      [projectKey('task-board', project), boardTasks, []],
      [projectKey('screens', project), screens, createInitialScreens(template)],
      [projectKey('design', project), settings, createInitialDesignSettings(template)],
      ['coding-agent', agent, initialAgent],
      ['tech-stack', stack, initialStack],
    ] as const
    if (!inputs.every(([key, rendered, initial]) => {
      const persisted = readPersistedValue<unknown>(key, initial)
      return persisted && canonicalJson(persisted.value) === canonicalJson(rendered)
    })) return false
    const history = readSharedEvidence<ExportedRunHistory | null>(projectKey('handoff-run', project), null)
    const result = readSharedEvidence<ImportedResult | null>(projectKey('imported-result', project), null)
    const strict = readSharedEvidence<StrictEvidence>(projectKey('evidence-strict', project), null)
    if (!history || !result || !strict) return false
    const { status, run } = selectExportedRun(history.value, currentCtxId, currentSpec.specDigest)
    if (status === 'inconsistent' || run?.runId !== storedRun?.runId ||
      run?.handoffDigest !== storedRun?.handoffDigest || run?.baseCommit !== storedRun?.baseCommit ||
      run?.repositoryId !== storedRun?.repositoryId) return false
    if (JSON.stringify(result.value) !== JSON.stringify(importedResult)) return false
    const eligible = currentResult(result.value, currentCtxId, history.value, currentSpec.specDigest, resultScope)
    if (result.value && !eligible) return false
    return evidenceGateRequired({ connected: Boolean(bridge.repo), strict: strict.value, project, result: eligible, activeRun: run }) === bridge.repoMatchRequired
  }
  liveRef.current = { project, environment, branch, currentCtxId, importedResult, resultExpired, activeRunId: storedRun?.runId ?? null, deployReady: deploy.ready, evidenceCurrent, repoMatchRequired: bridge.repoMatchRequired, bridge }
  const stageName = stages[activeStage]
  const missingApproval = (target: number) =>
    staleStages.includes(target)
      ? stages.findIndex((_, i) => i >= 2 && i < target && !approved.includes(i))
      : -1
  const priorStage = missingApproval(activeStage)
  const notify = useCallback((message: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current)
    setToast(message)
    toastTimer.current = setTimeout(() => setToast(''), 3400)
  }, [])
  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current)
    },
    [],
  )
  const importInput = useRef<HTMLInputElement>(null)
  const exportProject = async (kind: ExportKind) => {
    // Compose from ACTIVE in-memory state (useStored writes can fail
    // silently), sync it into the v2 store under the project's stable
    // UUID, then export a v2 snapshot: private backup (everything,
    // warned) or shareable (secrets/globals excluded).
    try {
      if (
        kind === 'private-backup' &&
        !window.confirm(
          'Private backup includes environment values and workspace globals. Keep this file private. Continue?',
        )
      ) {
        notify('Export cancelled.')
        return
      }
      const doExport = async () => {
      const snapshot = composeProjectSnapshot(localStorage, project, template, {
        ...exportableSessionState(getStoredSessionState(), project),
        [projectKey('stage-v2', project)]: activeStage,
        [projectKey('approved-v2', project)]: approved,
        [projectKey('product-plan', project)]: plan,
        [projectKey('task-board', project)]: boardTasks,
        [projectKey('task-plan-version', project)]: generatedFingerprint,
        [projectKey('plan-stage-review', project)]: staleStages,
        [projectKey('screens', project)]: screens,
        [projectKey('screen', project)]: current,
        [projectKey('design', project)]: settings,
        [projectKey('branches', project)]: branches,
        [projectKey('branch', project)]: branch,
        [projectKey('branch-snapshots', project)]: snapshots,
        [projectKey('notes', project)]: notes,
        [projectKey('tasks', project)]: tasks,
        [projectKey('task-sources', project)]: taskSourceRecord,
        [projectKey('manual-check-attestations', project)]: manualCheckRecord,
        [projectKey('tests', project)]: results,
        [projectKey('test-fix', project)]: fixed,
        [projectKey('environment', project)]: environment,
        [projectKey('releases', project)]: releases,
        [projectKey('preflight', project)]: preflightByEnv,
        [projectKey('published', project)]: published,
        [projectKey('imported-result', project)]: importedResult,
        [projectKey('handoff-ctx', project)]: handoffCtx,
        [projectKey('handoff-run', project)]: handoffRun,
      })
      // Evidence is exported from durable shared storage, never this tab's
      // potentially stale render/session snapshot. The lock makes the read,
      // store write and backup creation one evidence operation.
      const exportDefaults: Record<string, unknown> = {
        tasks: initialTasks,
        'task-sources': initialTaskSources,
        'manual-check-attestations': null,
        'imported-result': null,
        'handoff-ctx': '',
        'handoff-run': null,
        preflight: {},
        'handoff-write-holds': [],
        'evidence-strict': null,
        releases: releaseDefaults,
        environment: 'Production',
      }
      for (const base of Object.keys(exportDefaults)) {
        const key = projectKey(base, project)
        const persisted = readPersistedValue<unknown>(key, exportDefaults[base])
        if (!persisted) throw new SnapshotError(`Could not read persisted ${base} evidence.`)
        snapshot.state[key] = persisted.value
      }
      const persistedPlan = readPersistedValue<unknown>(projectKey('product-plan', project), createInitialPlan(project, template))
      const persistedEnvironment = readPersistedValue<string>(projectKey('environment', project), 'Production')
      if (!persistedPlan || !persistedEnvironment || canonicalJson(normalizePlanIdentity(persistedPlan.value, { criteria: isSample ? [...acceptanceCriteria] : [] })) !== canonicalJson(normalizePlanIdentity(plan, { criteria: isSample ? [...acceptanceCriteria] : [] })) || persistedEnvironment.value !== environment) {
        throw new SnapshotError('Workspace changed in another tab. Reload before exporting so the plan and evidence stay coherent.')
      }
      const store = getBrowserStore()
      const registry = await store.registry()
      const record = recordFromV1(snapshot, registry.byName[project])
      const exported = await store.exportRecord(record, kind)
      const text = serializeSnapshotV2(exported)
      const blob = new Blob([text], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${project.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project'}.${kind}.bikinpakeai.json`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      notify(`Exported ${project} (${kind}, schema v2)`)
      return true
      }
      const saved = await withEvidenceLock(project, doExport)
      if (!saved) throw new SnapshotError('Evidence is busy or could not be locked; retry export.')
    } catch (error) {
      notify(
        error instanceof SnapshotError
          ? `Export failed: ${error.message}`
          : 'Export failed: could not compose the snapshot.',
      )
    }
  }
  const importProject = async (file: File) => {
    try {
      if (file.size > 5 * 1024 * 1024)
        throw new SnapshotError('Snapshot file is larger than 5 MB and cannot be imported.')
      const parsed = parseAnySnapshot(await file.text())
      const store = getBrowserStore()
      if (parsed.version === 1) {
        const snapshot = parsed.snapshot
        if (
          snapshotOverwritesProject(localStorage, snapshot) &&
          !window.confirm(
            `Importing will replace the existing "${snapshot.project.name}" project in this browser. Continue?`,
          )
        ) {
          notify('Import cancelled.')
          return
        }
        await importV1CrossStore(localStorage, store, snapshot)
      } else {
        let outcome = await importV2CrossStore(localStorage, store, parsed.snapshot)
        if (outcome.status === 'overlap') {
          const replace = window.confirm(
            `"${outcome.existing.name}" already exists here. OK = replace it, Cancel = choose keep-both/skip.`,
          )
          if (replace) {
            outcome = await importV2CrossStore(localStorage, store, parsed.snapshot, 'replace')
          } else if (
            window.confirm('Keep both projects (imported copy gets a new name)? Cancel = skip import.')
          ) {
            outcome = await importV2CrossStore(localStorage, store, parsed.snapshot, 'keep-both')
          } else {
            notify('Import skipped.')
            return
          }
        }
        if (outcome.status === 'skipped' || outcome.status === 'overlap') {
          notify('Import skipped.')
          return
        }
        const record = await store.load(outcome.projectId)
        if (!record) throw new SnapshotError('Imported project could not be read back.')
        if (record.envReviewRequired)
          window.alert('Imported environment values are flagged for review before use.')
      }
      clearStoredSessionState()
      window.location.reload()
    } catch (error) {
      notify(
        error instanceof SnapshotError
          ? `Import failed: ${error.message}`
          : 'Import failed: could not read that file.',
      )
    }
  }
  useEffect(() => {
    document.title = `${stageName} workspace · ${project} | bikinpakeai`
  }, [project, stageName])
  useEffect(() => {
    if (!generating) return
    const timer = setTimeout(() => {
      const next = reconcilePlanTasks(plan, generatedFingerprint, boardTasks, project, template)
      setBoardTasks(next)
      setGeneratedFingerprint(currentPlanFingerprint)
      setGenerating(false)
      const pending = next.filter((task) => task.sourceReview).length
      notify(pending ? 'Linked tasks need review before approval' : 'Task board is up to date')
    }, 1350)
    return () => clearTimeout(timer)
  }, [
    generating,
    plan,
    boardTasks,
    project,
    currentPlanFingerprint,
    generatedFingerprint,
    template,
    setBoardTasks,
    setGeneratedFingerprint,
    notify,
  ])
  useEffect(() => {
    if (previousSave.current === saveSignature) return
    previousSave.current = saveSignature
    setSaveLabel('Saving changes...')
    const t = setTimeout(() => setSaveLabel('All changes saved'), 600)
    return () => clearTimeout(t)
  }, [saveSignature])
  useEffect(() => {
    if (!building) return
    // Simulation advances its own display counter only. It must never
    // check implementation items, clear stale stages, or otherwise
    // promote itself into readiness evidence (P1.2) — including when
    // an imported result left items unreported.
    if (simulatedImplCount >= tasks.length) {
      setBuilding(false)
      return
    }
    const t = setTimeout(
      () => setSimulatedImplCount((n) => Math.min(tasks.length, n + 1)),
      420,
    )
    return () => clearTimeout(t)
  }, [building, simulatedImplCount, tasks.length])
  useEffect(() => {
    if (!testing) return
    const t = setTimeout(() => {
      setResults(Array.from({ length: 8 }, (_, i) => i !== 4 || fixed))
      setTesting(false)
      // Simulated rows are display only: they never clear stale
      // Testing or establish a required check (P1.1/P1.2).
    }, 1100)
    return () => clearTimeout(t)
  }, [testing, fixed, setResults])
  useEffect(() => {
    if (!publishing) return
    const request = publishRequest.current
    const t = setTimeout(() => {
      void (async () => {
        // Strict records need a fresh bridge snapshot, not a cached
        // label: repo observation bracketed around the observed run
        // diff fetch (repo -> diff -> repo must agree), so the diff
        // is provably observed against the recorded snapshot and the
        // reported files re-verify completely (PR #17 S1b). Manual
        // records need no bridge.
        const snapshot =
          request?.repoMatchRequired && request.result
            ? await liveRef.current.bridge?.fetchStrictSnapshot(
                request.result,
              ) ?? null
            : null
        const freshRepo = request?.repoMatchRequired
          ? snapshot?.repo ?? null
          : liveRef.current.bridge?.repo ?? null
        const freshDiff = snapshot?.diff ?? null
        await withEvidenceLock(project, () => {
          const live = liveRef.current
          const tokenCurrent = publishRequest.current === request
          const decision = request && tokenCurrent
            ? decideRecordRelease({
                request,
                current: {
                  project: live.project,
                  env: live.environment,
                  branch: live.branch,
                  ctxId: live.currentCtxId,
                  resultId:
                    live.importedResult && !live.resultExpired
                      ? resultId(live.importedResult)
                      : null,
                  deployReady: live.deployReady && live.evidenceCurrent(),
                  repoMatchRequired: live.repoMatchRequired,
                  activeRunId: live.activeRunId,
                },
                freshRepo,
                freshDiff,
              })
            : { ok: false as const, reason: 'publish request was superseded' }
          publishRequest.current = null
          setPublishing(false)
          if (!decision.ok || !request || publishOwner.current.cancelled) {
            notify(`Release not recorded: ${decision.ok ? 'publish cancelled by project switch' : decision.reason}.`)
            return
          }
          if (!persistSharedEvidence(releaseKey, releaseDefaults, (old) => [
            createReleaseRecord({
              version: nextReleaseVersion(old),
              env: request.env,
              project: request.project,
              branch: request.branch,
              result: request.result,
              evidenceLabel: decision.evidenceLabel,
              repoMatchRequired: request.repoMatchRequired,
              previewProbe: request.previewProbe,
              repoHead: freshRepo?.head ?? null,
            }),
            ...old,
          ])) {
            notify('Release not recorded: release metadata could not be saved.')
            return
          }
          setPublished(true)
          setStaleStages((old) => old.filter((step) => step !== 5))
          setApproved((a) => [...new Set([...a, 5])])
          notify('Release recorded locally with its evidence metadata')
        })
      })()
    }, 1600)
    return () => clearTimeout(t)
    // Timer binds to the click-captured request only; renders with new
    // bridge/environment objects must not restart or retarget it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publishing])
  const navigateStage = (n: number) => {
    if (n >= 2 && (!hasBoard || boardStale || pendingTaskReviews > 0 || !approved.includes(1))) {
      setStage(1)
      setDialog(null)
      notify(
        !hasBoard
          ? 'Generate a task board from your plan before starting design'
          : boardStale
            ? 'Sync your latest plan changes before continuing to design'
            : pendingTaskReviews
              ? 'Review the affected tasks before continuing to design'
              : 'Review and approve your task board to start design',
      )
      return
    }
    setStage(n)
    setDialog(null)
  }
  const updatePlan = (next: ProjectPlan) => {
    if (planFingerprint(next) === currentPlanFingerprint) return
    setPlan(next)
    setApproved([])
    // A result/handoff for the old plan must not pass the new one —
    // including via a simulated verification run clearing stale stage 4.
    setImportedResult(null)
    setTaskSourceRecord(null)
    setManualCheckRecord(null)
    setSimulatedImplCount(0)
    setHandoffCtx('')
    // Preflight attestations were for the old plan, in every env —
    // cleared whether or not a task board exists yet.
    setStoredPreflight({})
    if (hasBoard) {
      setStaleStages([2, 3, 4, 5])
      setBuilding(false)
      setTesting(false)
      setPublishing(false)
      setFixed(false)
    }
  }
  const reviewSource = (id: string) => {
    if (boardStale || generating) return
    setBoardTasks((old) => old.map((task) => task.id === id ? acknowledgeTaskSource(task) : task))
  }
  const checkPriorApproval = (target: number) => {
    const prior = missingApproval(target)
    if (prior < 0) return true
    navigateStage(prior)
    notify(`Approve ${stages[prior]} for the updated plan first`)
    return false
  }
  const runImplementation = () => {
    if (building || !checkPriorApproval(3)) return
    if (importedResult) {
      // An imported result is agent evidence; simulation must never
      // fill in the items it left unreported (P1.2).
      notify(
        'Simulation cannot complete an imported result. Import a newer result, or manually attest the remaining items in Development.',
      )
      return
    }
    setSimulatedImplCount(0)
    setBuilding(true)
  }
  const runVerification = (repair = false) => {
    if (testing || !checkPriorApproval(4)) return
    if (repair) setFixed(true)
    setTesting(true)
  }
  const switchBranch = (name: string) => {
    if (name === branch) return
    setSnapshots((s) => ({ ...s, [branch]: { settings, screens } }))
    if (snapshots[name]) {
      setSettings(snapshots[name].settings)
      setScreens(snapshots[name].screens)
      setCurrent(snapshots[name].screens[0]?.id ?? '')
    }
    setBranch(name)
    notify(`Switched to ${name}`)
  }
  const addScreen = (name: string, kind: ScreenKind) => {
    const id = `${kind}-${makeId()}`
    setScreens((s) => [...s, { id, name, kind }])
    setCurrent(id)
    setStage(2)
    notify(`Screen added: ${name}`)
  }
  const applyStarter = (starterId: StarterId, mode: StarterApplyMode) => {
    const result = applyDesignStarter(screens, starterId, mode)
    if (mode === 'replace') setPreviewRevision((previous) => previous + 1)
    setScreens(result.screens)
    if (result.settings) setSettings(result.settings)
    setCurrent(result.firstScreenId)
    setStage(2)
    const starter = getDesignStarter(starterId)
    notify(
      mode === 'replace'
        ? `Screens replaced with the ${starter?.name} starter`
        : `${starter?.name} starter added — ${starter?.screens.length} screens copied in`,
    )
  }
  const handleRequest = (text: string) => {
    const lower = text.toLowerCase()
    if (activeStage === 2) {
      const color = themes.find((t, i) =>
        new RegExp(
          `\\b(${t.name}|${['purple', 'blue', 'green', 'orange'][i]})\\b`,
          'i',
        ).test(text),
      )
      if (color) {
        setSettings((s) => ({ ...s, accent: color.value }))
        return `I've applied the ${color.name.toLowerCase()} palette to your project screens.`
      }
      if (/modern (type|font)|sans.serif/.test(lower)) {
        setSettings((s) => ({ ...s, typography: 'Modern' }))
        return 'The headline typography is now modern sans serif. You can compare both styles in Project styles.'
      }
      if (/editorial|serif/.test(lower)) {
        setSettings((s) => ({ ...s, typography: 'Editorial' }))
        return 'Your project now uses an editorial serif accent for headlines.'
      }
      if (/add.*screen|new screen|create.*page/.test(lower)) {
        setDialog('screen')
        return 'Choose a name and a template in the Add a screen dialog. Your new screen will appear in the canvas and screen library.'
      }
      if (/color|colour|font|typography|style/.test(lower)) {
        setDialog('styles')
        return 'I opened Project styles. Choose a color palette and type style, then apply them to all your screens.'
      }
    }
    setNotes((n) => [...n, { id: makeId(), text, time: nowTime() }])
    return `I've saved this ${activeStage === 0 ? 'planning' : 'design'} feedback to your project notes. You can find it under your profile menu, in Review notes.`
  }
  const advance = () => {
    if (activeStage >= 3 && isWriteHeldNow()) {
      notify(exportHoldMessage)
      return
    }
    if (activeStage === 0) {
      setApproved((old) => [...new Set([...old, 0])])
      setStage(1)
      if (!hasBoard || boardStale) setGenerating(true)
      else notify('Product plan approved. Review your task board next.')
      return
    }
    if (activeStage === 1) {
      if (!hasBoard || boardStale) {
        setGenerating(true)
        return
      }
      if (pendingTaskReviews) {
        document.getElementById('linked-task-reviews')?.focus()
        return
      }
      setApproved((old) => [...new Set([...old, 0, 1])])
      setStage(2)
      notify('Task board approved. Your design workspace is ready.')
      return
    }
    if (!checkPriorApproval(activeStage)) return
    if (activeStage === 3 && !buildDone) {
      if (resultExpired || awaitingRunResult) {
        notify(expiryMessage ?? awaitingMessage ?? 'Imported result is expired — export a fresh handoff and import its result.')
        return
      }
      if (stageEvidence.buildDone && staleStages.includes(3)) {
        // Evidence is complete; only the stale-review marker holds the
        // stage. Approving here is the user's review of that evidence.
        setStaleStages((old) => old.filter((step) => step !== 3))
        setApproved((a) => [...new Set([...a, 3])])
        setStage(4)
        notify('Development approved. Testing is ready.')
        return
      }
      if (importedResult) {
        // Partial agent report: simulation must not fill the gap (P1.2).
        notify(
          'The imported result does not establish every implementation item. Import a newer result, or manually attest the remaining items in Development.',
        )
        return
      }
      runImplementation()
      return
    }
    if (activeStage === 4 && !testsDone) {
      if (awaitingRunResult) {
        // Active run, no result yet: simulated checks must not pass it.
        notify(awaitingMessage ?? 'Import the result for the exported run in Development.')
        setStage(3)
        return
      }
      if (stageEvidence.testsDone && staleStages.includes(4)) {
        setStaleStages((old) => old.filter((step) => step !== 4))
        setApproved((a) => [...new Set([...a, 4])])
        setStage(5)
        notify('Testing approved. Deploy preflight is ready.')
        return
      }
      if (importedResult) {
        // Missing/failed required checks: a simulated repair must not
        // clear them; attest manually in Testing or import a result
        // that establishes every required check.
        notify(`${requiredChecks.summary}. Import a newer result in Development, or manually attest missing checks in Testing.`)
        return
      }
      runVerification(!staleStages.includes(4))
      return
    }
    if (activeStage === 5) {
      if (!releaseCurrent && !deploy.ready) {
        if (deploy.firstIncompleteStage !== null) {
          notify(
            `Finish ${stages[deploy.firstIncompleteStage]} before deploying.`,
          )
          setStage(deploy.firstIncompleteStage)
        } else {
          notify('Complete the remaining preflight checks before deploying.')
        }
        return
      }
      setDialog(releaseCurrent ? 'preview' : 'publish')
      return
    }
    if (activeStage === 2) setStaleStages((old) => old.filter((step) => step !== 2))
    setApproved((a) => [...new Set([...a, activeStage])])
    setStage(activeStage + 1)
    notify(`${stageName} approved. ${stages[activeStage + 1]} is ready.`)
  }
  const footerTitle = [
    'A clear plan. A confident next step.',
    generating
      ? 'Turning ideas into action'
      : !hasBoard
        ? 'Every idea deserves a next step'
        : boardStale
          ? 'Plan changes need to be synced'
          : pendingTaskReviews
            ? 'Review the affected tasks'
            : 'Task board ready for design',
    screens.length ? 'Design ready for approval' : 'No designs to review yet',
    buildDone
      ? 'Implementation ready for review'
      : 'Implementation in progress',
    testsDone ? requiredChecks.summary : 'Required checks not established',
    releaseCurrent
      ? 'Release recorded locally'
      : deploy.ready
        ? 'Ready to deploy'
        : deploy.upstreamDone
          ? 'Review the preflight checklist'
          : 'Not ready to deploy',
  ][activeStage]
  const footerDescription = [
    'Review your ideas, then turn the product plan into an actionable task board.',
    generating
      ? 'Breaking down your requirements and connecting the work ahead.'
      : !hasBoard
        ? 'Generate your task breakdown before moving into the design workspace.'
        : boardStale
          ? 'Sync the latest requirements without losing your existing task edits.'
          : pendingTaskReviews
            ? 'Confirm each changed or removed source before approving the handoff to Design.'
            : `${boardTasks.length} tasks, one shared direction. Review the priorities and approve your handoff.`,
    screens.length
      ? `Review your ${screens.length === 1 ? 'screen' : `${screens.length} screens`} before starting development.`
      : 'Add a screen to design your product, or continue without a preview.',
    buildDone
      ? `Every implementation item is established (${implCompletion.agentReported} agent-reported, ${implCompletion.manuallyAttested} manually attested). Continue to the testing workspace.`
      : resultExpired || awaitingRunResult
        ? (expiryMessage ?? awaitingMessage ?? 'Imported result is expired and held as history.')
        : `${implCompletion.established} of ${tasks.length} implementation items established (${implCompletion.agentReported} agent-reported, ${implCompletion.manuallyAttested} manually attested). Simulated progress does not count.`,
    testsDone
      ? `${requiredChecks.summary}. Continue to the deploy preflight.`
      : resultExpired || awaitingRunResult
        ? (expiryMessage ?? awaitingMessage ?? 'Imported result is expired and held as history.')
        : `${requiredChecks.summary}. One passing command establishes only its own check.`, 
    releaseCurrent
      ? `Your ${currentRelease?.env.toLowerCase()} release ${currentRelease?.version} is recorded locally — no hosted deployment observed.`
      : deploy.upstreamDone
        ? 'Review your configuration and publish the current version.'
        : 'Finish the earlier stages first — preflight reflects their real state.',
  ][activeStage]
  const actionLabel = [
    hasBoard && !boardStale ? 'Review task board' : 'Generate tasks & continue',
    generating
      ? 'Generating tasks...'
      : !hasBoard
        ? 'Generate task board'
        : boardStale
          ? 'Sync plan changes'
          : pendingTaskReviews
            ? 'Review linked tasks'
            : 'Approve tasks & start design',
    screens.length ? 'Approve design & continue' : 'Continue without screens',
    building
      ? 'Simulating...'
      : buildDone
        ? 'Continue to testing'
        : stageEvidence.buildDone && staleStages.includes(3)
          ? 'Approve development & continue'
          : importedResult
            ? 'Import updated result'
            : 'Run simulation (not evidence)',
    testing
      ? 'Running simulated checks...'
      : testsDone
        ? 'Approve tests & continue'
        : stageEvidence.testsDone && staleStages.includes(4)
          ? 'Approve tests & continue'
          : importedResult
            ? 'Resolve required checks'
            : 'Run simulated checks (not evidence)',
    publishing
      ? 'Publishing release...'
      : releaseCurrent
        ? 'Open release preview'
        : deploy.ready
          ? `Publish to ${environment.toLowerCase()}`
          : deploy.firstIncompleteStage !== null
            ? `Go to ${stages[deploy.firstIncompleteStage]}`
            : 'Review preflight checks',
  ][activeStage]
  const busy =
    (activeStage === 1 && generating) ||
    (activeStage === 3 && building) ||
    (activeStage === 4 && testing) ||
    (activeStage === 5 && publishing)
  const descriptions = [
    `Connect the ideas, journeys, and possibilities for ${project}.`,
    'Turn your product plan into a clear, connected path to design.',
    `Create and refine the product experience for ${project}.`,
    `Bring the approved design for ${project} to life.`,
    'Verify the key flows and fine-tune every interaction.',
    'Review your release and publish the application preview.',
  ]
  return (
    <div
      className={`app-shell ${!preferences.grid ? 'no-grid' : ''} ${preferences.reduceMotion ? 'reduce-motion' : ''}`}
    >
      <header className="topbar">
        <div className="brand-lockup">
          <BrandMark />
          <span>
            bikinpake<b>ai</b>
          </span>
        </div>
        <span className="header-divider" />
        <div className="project-tools">
          <Dropdown
            label="Switch project"
            className="project-select"
            trigger={
              <>
                {isSample ? <Tooth size={19} /> : <Folder size={18} />}
                <strong>{project}</strong>
                <ChevronDown size={13} />
              </>
            }
          >
            {(close) => (
              <>
                <div className="menu-label">YOUR PROJECTS</div>
                {projects.map((p) => (
                  <MenuItem
                    key={p}
                    icon={Folder}
                    selected={p === project}
                    onClick={() => {
                      switchProject(p)
                      close()
                    }}
                  >
                    {p}
                  </MenuItem>
                ))}
                <div className="menu-divider" />
                <MenuItem
                  icon={Plus}
                  onClick={() => {
                    close()
                    openCreatePage()
                  }}
                >
                  Create project
                </MenuItem>
                <div className="menu-divider" />
                <MenuItem
                  icon={Download}
                  onClick={() => {
                    close()
                    void exportProject('private-backup')
                  }}
                >
                  Export private backup (v2)
                </MenuItem>
                <MenuItem
                  icon={Download}
                  onClick={() => {
                    close()
                    void exportProject('shareable')
                  }}
                >
                  Export shareable project (v2)
                </MenuItem>
                <MenuItem
                  icon={Upload}
                  onClick={() => {
                    close()
                    importInput.current?.click()
                  }}
                >
                  Import project JSON
                </MenuItem>
              </>
            )}
          </Dropdown>
          <input
            ref={importInput}
            type="file"
            accept="application/json,.json"
            aria-label="Import project JSON file"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void importProject(file)
            }}
          />
          <Dropdown
            label="Switch branch"
            className="branch-select"
            trigger={
              <>
                <GitBranch size={14} />
                <span>{branch}</span>
                <span className="branch-version">v0.1.0</span>
                <ChevronDown size={12} />
              </>
            }
          >
            {(close) => (
              <>
                <div className="menu-label">DESIGN BRANCHES</div>
                {branches.map((b) => (
                  <MenuItem
                    key={b}
                    icon={GitBranch}
                    selected={b === branch}
                    onClick={() => {
                      switchBranch(b)
                      close()
                    }}
                  >
                    {b}
                  </MenuItem>
                ))}
                <div className="menu-divider" />
                <MenuItem
                  icon={Plus}
                  onClick={() => {
                    setDialog('branch')
                    close()
                  }}
                >
                  Create branch
                </MenuItem>
              </>
            )}
          </Dropdown>
        </div>
        <div className="header-actions">
          <button className="share-btn" onClick={() => setDialog('share')}>
            <Share2 size={14} />
            <span>Share</span>
          </button>
          <IconButton
            icon={Settings}
            label="Workspace settings"
            className="settings-button"
            size={18}
            onClick={() => setDialog('preferences')}
          />
          <span className="small-header-divider" />
          <Dropdown
            label="Open profile menu"
            align="right"
            className="avatar-button"
            trigger={<AvatarImage name={preferences.name} />}
          >
            {(close) => (
              <>
                <div className="profile-menu-title">
                  <strong>{preferences.name}</strong>
                  <small>Workspace owner</small>
                </div>
                <div className="menu-divider" />
                <MenuItem
                  icon={Settings2}
                  onClick={() => {
                    setDialog('preferences')
                    close()
                  }}
                >
                  Preferences
                </MenuItem>
                <MenuItem
                  icon={MessageSquareText}
                  onClick={() => {
                    setDialog('notes')
                    close()
                  }}
                >
                  Review notes <span className="count-tag">{notes.length}</span>
                </MenuItem>
                <MenuItem
                  icon={BookOpen}
                  onClick={() => {
                    setDialog('styles')
                    close()
                  }}
                >
                  Project styles
                </MenuItem>
              </>
            )}
          </Dropdown>
        </div>
      </header>
      <nav className="stage-nav" aria-label="Project stages">
        <div className="stepper">
          {stages.map((s, i) => (
            <div className="step-group" key={s}>
              <button
                onClick={() => navigateStage(i)}
                aria-current={i === activeStage ? 'step' : undefined}
                title={staleStages.includes(i) ? `${s} needs review for the updated plan` : undefined}
                className={`stage-step ${i === activeStage ? 'active' : ''} ${doneStages.has(i) && i !== activeStage ? 'complete' : ''}`}
              >
                <span className="step-circle">
                  {doneStages.has(i) && i !== activeStage ? (
                    <Check size={11} strokeWidth={2.8} />
                  ) : (
                    i + 1
                  )}
                </span>
                <span>{s}</span>
              </button>
              {i < stages.length - 1 && (
                <i
                  className={`step-connector ${doneStages.has(i) ? 'complete' : ''}`}
                />
              )}
            </div>
          ))}
        </div>
      </nav>
      <main className="workspace-main">
        <div className="workspace-titlebar">
          <div className="stage-title-icon">
            <StageIcon size={22} strokeWidth={1.65} />
          </div>
          <div className="workspace-title">
            <div>
              <h1>
                {stageName}
                {activeStage === 2 ? ' workspace' : ''}
              </h1>
              <span className="version-tag">{versions[activeStage]}</span>
            </div>
            <p>{descriptions[activeStage]}</p>
          </div>
          <div className="save-state">
            <CloudCheck size={15} />
            <span>{saveLabel}</span>
          </div>
        </div>
        {((activeStage === 0 && boardStale) || staleStages.includes(activeStage)) && (
          <div className="plan-sync-notice">
            <span role="status">
              <span className="status-dot" />
              {activeStage === 0
                ? 'Plan changed. Sync and review affected tasks before approving downstream work.'
                : activeStage === 2
                  ? 'Review the existing design against the updated plan before approving it again.'
                  : activeStage === 3
                    ? 'Implementation progress is from the previous plan. Run the simulation again to verify the update.'
                    : activeStage === 4
                      ? 'These results are from the previous plan. Run checks again for the updated plan.'
                      : 'Previous releases remain in history. Verify this revision before recording a new release.'}
            </span>
            {activeStage === 0 && <button onClick={() => navigateStage(1)}>Open Tasks <ArrowRight size={13} /></button>}
          </div>
        )}
        <div className="workspace-body" key={`${project}-${activeStage}`}>
          {activeStage === 0 && (
            <PlanningWorkspace
              project={project}
              plan={plan}
              template={template}
              onChange={updatePlan}
              onTasks={() => {
                setStage(1)
                if (!hasBoard || boardStale) setGenerating(true)
              }}
              taskCount={boardTasks.length}
              screens={screens}
              notify={notify}
              bridge={bridge}
            />
          )}
          {activeStage === 1 && (
            <TaskWorkspace
              project={project}
              tasks={boardTasks}
              onChange={setBoardTasks}
              onGenerate={() => setGenerating(true)}
              onSourceReviewed={reviewSource}
              generating={generating}
              generated={hasBoard}
              stale={boardStale}
              onPlan={() => setStage(0)}
              name={preferences.name}
              notify={notify}
              requirementCount={plan.requirements.length}
            />
          )}
          {activeStage === 2 && (
            <DesignWorkspace
              starterSessionKey={JSON.stringify([branch, previewRevision])}
              project={project}
              template={template}
              screens={screens}
              current={current}
              onSelect={setCurrent}
              settings={settings}
              onAdd={() => setDialog('screen')}
              onStyles={() => setDialog('styles')}
              onRequest={handleRequest}
              onApplyStarter={applyStarter}
            />
          )}
          {activeStage === 3 && (
            <DevelopmentWorkspace
              project={project}
              template={template}
              tasks={tasks}
              taskSources={taskSources}
              onToggleTask={toggleTask}
              simulatedCount={simulatedImplCount}
              running={building}
              run={runImplementation}
              branch={branch}
              notify={notify}
              boardTasks={boardTasks}
              plan={plan}
              screens={screens}
              settings={settings}
              importedResult={importedResult}
              bridge={bridge}
              handoffCtx={handoffCtx}
              handoffRun={handoffRun}
              agent={agent}
              setAgent={setAgent}
              stack={stack}
              setStack={setStack}
              downloadExport={(run, connected, deliver) => downloadHandoff(project, run, connected, deliver)}
              copyExport={copyHandoff}
              writeExportedHandoff={writeExportedHandoff}
              onImportResult={acceptResult}
            />
          )}
          {activeStage === 4 && (
            <TestingWorkspace
              project={project}
              template={template}
              screens={screens}
              settings={settings}
              results={results}
              importedResult={importedResult}
              running={testing}
              run={() => runVerification()}
              fix={() => runVerification(true)}
              onImportNewest={() => setStage(3)}
              resultExpired={resultExpired}
              expiryMessage={expiryMessage}
              awaitingMessage={writeHeld ? exportHoldMessage : awaitingRunResult ? awaitingMessage : null}
              requiredChecks={requiredChecks}
              onAttestCheck={attestRequiredCheck}
              bridge={bridge}
              notify={notify}
            />
          )}
          {activeStage === 5 && (
            <DeployWorkspace
              project={project}
              template={template}
              screens={screens}
              settings={settings}
              branch={branch}
              environment={environment}
              setEnvironment={setEnvironment}
              releases={releases}
              publishing={publishing}
              published={releaseCurrent}
              checks={deploy.effectiveChecks}
              requiredChecks={requiredChecks}
              implementationEstablished={buildDone}
              evidence={{ repoMatchRequired: bridge.repoMatchRequired, label: bridge.label.label, bindingNote: bridge.label.bindingNote }}
              readyToRelease={deploy.ready}
              writeHoldMessage={writeHeld ? exportHoldMessage : null}
              acceptedRevisionSha={currentImportedResult?.commit?.sha ?? null}
              deploymentObservations={bridge.vercelObservation?.observations ?? []}
              deploymentScope={bridge.vercelObservation?.scope ?? null}
              deploymentConnection={bridge.vercelConnection}
              vercelObservation={bridge.vercelObservation}
              canObserveVercel={Boolean(bridge.repo?.capabilities?.vercelReadonly)}
              vercelRunning={bridge.vercelRunning}
              onObserveVercel={() => void bridge.observeVercel()}
              setChecks={setChecks}
              notify={notify}
            />
          )}
        </div>
        <div className={`approval-bar ${busy ? 'working' : ''} ${activeStage === 5 && !releaseCurrent && !deploy.ready ? 'not-ready' : ''}`}>
          <span className="approval-icon">
            {busy ? (
              <LoaderCircle size={22} className="spin" />
            ) : activeStage === 5 && !releaseCurrent && !deploy.ready ? (
              <TriangleAlert size={21} strokeWidth={2} />
            ) : (
              <Check size={23} strokeWidth={2} />
            )}
          </span>
          <div className="approval-copy">
            <h2>{footerTitle}</h2>
            <p>{footerDescription}</p>
          </div>
          <button
            className="primary-btn approval-button"
            disabled={busy || (activeStage >= 3 && writeHeld) || (activeStage === 5 && priorStage < 0 && !releaseCurrent && !deploy.effectiveChecks.every(Boolean))}
            onClick={advance}
          >
            {activeStage === 5 && priorStage < 0 && !releaseCurrent && <Rocket size={14} />}
            {activeStage >= 3 && writeHeld ? 'Handoff write not confirmed' : priorStage < 0 ? actionLabel : `Review ${stages[priorStage]} first`}
            {busy ? (
              <LoaderCircle size={14} className="spin" />
            ) : (
              <ArrowRight size={15} />
            )}
          </button>
        </div>
      </main>
      {dialog === 'share' && (
        <ShareDialog
          data={{ project, screens, current, settings, template }}
          name={preferences.name}
          notify={notify}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'preferences' && (
        <PreferencesDialog
          preferences={preferences}
          onSave={(p) => {
            setPreferences(p)
            notify('Workspace preferences saved')
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'styles' && (
        <StylesDialog
          settings={settings}
          template={template}
          onSave={(s) => {
            setSettings(s)
            notify('Project styles applied to every screen')
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'screen' && (
        <AddScreenDialog
          existing={screens}
          template={template}
          onClose={() => setDialog(null)}
          onAdd={addScreen}
        />
      )}
      {dialog === 'branch' && (
        <NameDialog
          type="branch"
          existing={branches}
          onClose={() => setDialog(null)}
          onSave={(n) => {
            setBranches((b) => [...b, n])
            switchBranch(n)
          }}
        />
      )}
      {dialog === 'notes' && (
        <Modal
          title="Review notes"
          subtitle="Feedback saved from your planning and design conversations."
          onClose={() => setDialog(null)}
        >
          <div className="modal-body">
            {notes.length ? (
              <div className="review-notes">
                {notes.map((n) => (
                  <div key={n.id}>
                    <MessageSquareText size={15} />
                    <div>
                      <small>{n.time}</small>
                      <p>{n.text}</p>
                    </div>
                    <IconButton
                      icon={X}
                      label="Delete note"
                      size={12}
                      onClick={() =>
                        setNotes((a) => a.filter((note) => note.id !== n.id))
                      }
                    />
                  </div>
                ))}
              </div>
            ) : (
              <div className="empty-state">
                <MessageSquareText size={29} />
                <h3>No review notes yet</h3>
                <p>
                  Send feedback to a workspace agent to keep it here for your
                  next review.
                </p>
              </div>
            )}
          </div>
        </Modal>
      )}
      {dialog === 'publish' && (
        <Modal
          title={`Publish to ${environment.toLowerCase()}?`}
          subtitle="Create a release of your current workspace."
          onClose={() => setDialog(null)}
        >
          <div className="modal-body">
            <div className="release-summary">
              <span className="soft-icon">
                <Rocket size={24} />
              </span>
              <div>
                <h3>{project}</h3>
                <p>
                  {branch} <span className="middot">·</span> {screens.length}{' '}
                  application screens
                </p>
              </div>
            </div>
            <div className="release-notice">
              <ShieldCheck size={17} />
              <span>{writeHeld ? exportHoldMessage : 'This frontend prototype creates a local release, not a hosted deployment.'}</span>
            </div>
            <div className="modal-actions">
              <button className="secondary-btn" onClick={() => setDialog(null)}>
                Cancel
              </button>
              <button
                className="primary-btn"
                disabled={!deploy.ready}
                onClick={() => {
                  if (!deploy.ready || !evidenceCurrent()) {
                    notify('Release not recorded: preflight is no longer ready.')
                    return
                  }
                  publishRequest.current = capturePublishRequest({
                    owner: publishOwner.current,
                    project,
                    env: environment,
                    branch,
                    ctxId: currentCtxId,
                    // Only the current run's result may be recorded;
                    // superseded history captures as no result.
                    result: currentImportedResult,
                    evidenceLabel: bridge.label.label,
                    repoMatchRequired: bridge.repoMatchRequired,
                    previewProbe: bridge.previewProbe,
                    deployReady: deploy.ready,
                    activeRunId: storedRun?.runId ?? null,
                    expectedBinding: storedRun
                      ? expectedBindingFromRecord(storedRun)
                      : bridge.pin &&
                          currentImportedResult &&
                          bridge.pin.resultId === resultId(currentImportedResult)
                        ? expectedBindingFromPin(bridge.pin)
                        : undefined,
                  })
                  setDialog(null)
                  setPublishing(true)
                }}
              >
                <Rocket size={14} />
                Publish release
              </button>
            </div>
          </div>
        </Modal>
      )}
      {dialog === 'preview' && (
        <Modal
          wide
          title={`${project} release preview`}
          subtitle={currentRelease ? `${currentRelease.version} / ${currentRelease.env} · recorded locally` : environment}
          onClose={() => setDialog(null)}
        >
          <div className="expanded-canvas">
            <div className="preview-browser">
              {releaseScreen ? (
                <ScreenPreview
                  screen={releaseScreen}
                  template={template}
                  settings={settings}
                  project={project}
                  navigate={setPreviewKind}
                />
              ) : (
                <div className="empty-state">
                  <PanelsTopLeft size={29} />
                  <h3>No screens to preview</h3>
                  <p>Add a screen in Design to preview it here.</p>
                </div>
              )}
            </div>
          </div>
        </Modal>
      )}
      {toast && (
        <div className="toast" role="status">
          <CircleCheck size={16} />
          <span>{toast}</span>
          <button
            aria-label="Dismiss notification"
            onClick={() => setToast('')}
          >
            <X size={13} />
          </button>
        </div>
      )}
    </div>
  )
}
