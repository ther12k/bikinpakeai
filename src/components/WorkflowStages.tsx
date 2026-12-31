import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Boxes,
  Braces,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleAlert,
  CircleCheck,
  ClipboardCheck,
  Copy,
  Code2,
  ExternalLink,
  FileCode2,
  FileText,
  Folder,
  GitBranch,
  FolderGit2 as Github,
  Globe2,
  Layers2,
  ListChecks,
  LoaderCircle,
  Pencil,
  Play,
  RefreshCw,
  Rocket,
  Settings2,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
  Upload,
} from 'lucide-react'
import {
  initialScreens,
  nowTime,
  readStoredValue,
  useStored,
  type DesignSettings,
  type ProjectTemplate,
  type Screen,
  type ScreenKind,
} from '../model'
import { BrowserChrome, IconButton, Modal, SelectField } from './UI'
import {
  activeExportedRun,
  buildHandoffForExport,
  exportedRunRecordOf,
  renderHandoffMarkdown,
  specIdentityOf,
  validateHandoff,
  HANDOFF_FILENAME,
  HANDOFF_MARKDOWN_FILENAME,
  RESULT_FILENAME,
  type ExportedRunRecord,
} from '../handoff-contract'
import { selectExportedRun, shortRunId, type ExportedRunHistory } from '../run-contract'
import type { BoardTask, ProjectPlan } from '../planning'
import { ExportOrderGuard } from '../clipboard'
import { projectKey } from '../storage-keys'
import {
  applyResultImport,
  applyResultImportAfterRead,
  currentResult,
  implTaskId,
  establishedTaskDone,
  implementationCompletion,
  resultExpiryMessage,
  resultScopeOf,
  runBadge,
  runBindingLabel,
  type AppliedResult,
  type CompletionSource,
  type ImportedResult,
  type ResultImportContext,
} from '../result-import'
import type {
  RequiredCheckId,
  RequiredCheckMatrix,
} from '../required-checks'
import { ScreenPreview } from './ClinicPreview'
import { StarterPreviewSession } from './StarterPreview'
import { starterCopyFor } from '../design-starters'
import { BridgePanel, type BridgeConnection } from './BridgePanel'
import { previewEvidence, validatePreviewUrl } from '../preview-probe'
import {
  exportReleaseMetadata,
  isRecordedRelease,
  releaseLabel,
  type Release,
} from '../release-metadata'
import {
  correlateRevision,
  environmentFromLabel,
  reconcileDeployment,
  type DeploymentConnection,
  type DeploymentObservation,
  type DeploymentReconciliation,
  type DeploymentScope,
} from '../deployment-evidence'
import type { VercelObservationBundle } from '../vercel-observation'
import { STACK_OFFERS, STACK_OFFERS_VERIFIED_AT } from '../stack-offers'
import {
  confirmExecution, isExecutionConfirmed, newRunId, normalizeSteps,
  resolvePlanTasksModel, EXECUTION_STEPS,
  type ExecutionConfirmation, type ExecutionDispatchConsent, type ExecutionRequest, type ExecutionStep,
} from '../routing'

export type { Release }

type Common = { project: string; template?: ProjectTemplate; notify: (text: string) => void }
export const taskNames = [
  'Set up project and dependencies',
  'Build the public clinic screens',
  'Implement patient dashboard',
  'Implement admin dashboard',
  'Set up the service layer',
  'Connect appointment services',
  'Connect patient and treatment records',
  'Configure local data storage',
  'Connect frontend and data services',
  'Verify the end-to-end booking flow',
]
export const blankTaskNames = [
  'Set up project and dependencies',
  'Build the approved screens',
  'Add shared layout and navigation',
  'Check responsive layouts',
  'Set up the service layer',
  'Handle user input',
  'Handle empty and error states',
  'Configure local data storage',
  'Connect frontend and data services',
  'Verify the main user flows',
]
const clinicArtifactContent: Record<string, string> = {
  'frontend/':
    'Application screens\n\n  Landing / Home\n  Book Appointment\n  Booking Success\n  Login / Register\n  Patient Dashboard\n  Admin Dashboard\n  Patient Details\n  Treatment Record',
  'services/':
    'Service layer\n\n  appointments.ts   Booking and scheduling\n  patients.ts       Patient directory\n  treatments.ts     Treatment history\n  storage.ts        Local persistence',
  'schema.sql':
    'Schema overview\n\npatients\n  id, full_name, email, created_at\n\nappointments\n  id, patient_id, service, date, time, status\n\ntreatments\n  id, patient_id, notes, recorded_at',
  'README.md':
    '# Klinik Gigi\n\nA frontend prototype for a modern dental clinic.\n\n## Preview\nExplore the patient booking flow, admin dashboard,\nand treatment records in the Design workspace.\n\n## Storage\nPrototype data is saved on this device.',
  'api-spec.yaml':
    'openapi: 3.1.0\ninfo:\n  title: Klinik Gigi service contract\n  version: 0.3.0\nresources:\n  - appointments\n  - patients\n  - treatments\nmode: local-prototype',
}
export function DevelopmentWorkspace({
  project,
  template = 'clinic',
  tasks,
  taskSources,
  onToggleTask,
  simulatedCount,
  running,
  run,
  branch,
  notify,
  boardTasks,
  plan,
  screens,
  settings,
  importedResult,
  bridge,
  handoffCtx,
  handoffRun,
  agent,
  setAgent,
  stack,
  setStack,
  downloadExport,
  copyExport,
  writeExportedHandoff,
  onImportResult,
}: Common & {
  agent: string
  setAgent: React.Dispatch<React.SetStateAction<string>>
  stack: string[]
  setStack: React.Dispatch<React.SetStateAction<string[]>>
  importedResult: ImportedResult | null
  bridge: BridgeConnection
  handoffCtx: string
  handoffRun: ExportedRunHistory | null
  downloadExport: (run: ExportedRunRecord, previewBinding: ExportedRunRecord | null, consent: ExecutionDispatchConsent, connected: boolean, deliver: () => void) => Promise<boolean>
  copyExport: (run: ExportedRunRecord, previewBinding: ExportedRunRecord | null, consent: ExecutionDispatchConsent, text: string) => Promise<'recorded' | 'superseded' | 'unsaved' | 'not-dispatched' | 'denied' | 'binding-changed'>
  writeExportedHandoff: (run: ExportedRunRecord, previewBinding: ExportedRunRecord | null, consent: ExecutionDispatchConsent, input: Parameters<BridgeConnection['writeHandoff']>[0]) => ReturnType<BridgeConnection['writeHandoff']>
  onImportResult: (applied: AppliedResult) => Promise<boolean> | boolean
  tasks: boolean[]
  taskSources: CompletionSource[]
  onToggleTask: (index: number) => void
  simulatedCount: number
  running: boolean
  run: () => void
  branch: string
  boardTasks: BoardTask[]
  plan: ProjectPlan
  screens: Screen[]
  settings: DesignSettings
}) {
  const [tab, setTab] = useState('Implementation')
  const [artifact, setArtifact] = useState<string | null>(null)
  const [stackOpen, setStackOpen] = useState(false)
  const [importError, setImportError] = useState('')
  const [writePreview, setWritePreview] = useState<{
    run: ExportedRunRecord
    previewBinding: ExportedRunRecord | null
    repoId: string
    repoName: string
    repoHead: string
    markdown: string
    json: string
    confirmationFingerprint: string
    expectedExisting: Record<string, string | null>
    existing: { name: string; exists: boolean; sha256: string | null; refused?: string }[]
  } | null>(null)
  const [writeError, setWriteError] = useState('')
  const [execModel, setExecModel] = useState('')
  const [execSteps, setExecSteps] = useState<ExecutionStep[]>([...EXECUTION_STEPS])
  const [execConfirmation, setExecConfirmation] = useState<ExecutionConfirmation | null>(null)
  const [execSession] = useState(() => `sess-${Math.random().toString(36).slice(2, 10)}`)
  const [reservedRunId, setReservedRunId] = useState(() => newRunId())
  const resultInput = useRef<HTMLInputElement>(null)
  const completion = implementationCompletion(tasks, taskSources)
  const count = completion.established
  const implementationTasks = template === 'clinic' ? taskNames : blankTaskNames
  // Spec identity only (ctx + digest): rendering never builds a full
  // handoff or mints a runId that would be discarded (Dot PR #16 P3).
  const specInput = {
    project, template, agent, branch, stack, plan, boardTasks,
    // Exported done = established provenance only: simulated or
    // unrecorded items export as not done (Astra PR #54 P2).
    implementationTasks: implementationTasks.map((name, i) => ({
      name, done: establishedTaskDone(tasks, taskSources)[i] ?? false,
    })),
    screens, settings,
  }
  const currentSpec = specIdentityOf(specInput)
  // A newer export of the same spec supersedes the accepted result at
  // use time: it becomes history, not evidence for the new run (P1).
  const execRequest: ExecutionRequest = {
    project,
    runId: execConfirmation?.runId ?? reservedRunId,
    sessionId: execSession,
    harness: agent,
    model: agent === 'Luna' ? 'Luna' : execModel.trim(),
    scope: `${boardTasks.length} board tasks + ${implementationTasks.length} implementation tasks · status ${boardTasks.map((t)=>t.status).join(',')}/${establishedTaskDone(tasks, taskSources).map((t)=>t?'1':'0').join('')} · ${currentSpec.ctxId} · spec ${currentSpec.specDigest} · branch ${branch} · repo ${bridge.repo ? `${bridge.repo.repoId}@${bridge.repo.head}` : 'disconnected'}`,
    steps: normalizeSteps(execSteps),
    costRisk: agent === 'Luna'
      ? 'Luna worker usage may cost money; no deploy is authorized.'
      : 'Your own harness/model costs and permissions apply; no deploy is authorized.',
  }
  const activeRun = activeExportedRun(handoffRun, currentSpec.ctxId, currentSpec.specDigest)
  const resultScope = resultScopeOf(project, boardTasks.map(({ id }) => id), implementationTasks.length)
  const accepted = currentResult(importedResult, currentSpec.ctxId, handoffRun, currentSpec.specDigest, resultScope)
  const resultExpired = importedResult !== null && accepted === null
  const execConfirmed = isExecutionConfirmed(execConfirmation, execRequest) && !(execConfirmation && accepted?.schemaVersion === 3 && accepted.run.runId === execConfirmation.runId)
  const expiryMessage = resultExpiryMessage(
    importedResult, currentSpec.ctxId, handoffRun, currentSpec.specDigest, resultScope,
  )
  const badge =
    bridge.label.label === 'Repo matched' && !resultExpired
      ? {
          label: `Repo matched${bridge.label.binding === 'partial' ? ' · partial binding' : ''} · ${importedResult?.agent.name}`,
          simulated: false,
        }
      : resultExpired && importedResult
        ? {
            label: `Expired history · ${importedResult.agent.name}`,
            simulated: false,
          }
        : runBadge(importedResult)
  const taskStatuses = Object.fromEntries(
    (accepted?.tasks ?? []).map((t) => [t.id, t.status]),
  )
  const artifactContent = template === 'clinic' ? clinicArtifactContent : {
    'frontend/': 'Application screens\n\nSee the Design workspace for the current screen list.',
    'services/': 'Service layer\n\nSimulated local app logic. No live service is connected.',
    'schema.sql': 'Schema overview\n\nNo database schema is defined in this browser-only workspace.',
    'README.md': `# ${project}\n\nAn interactive local prototype. Open Design to preview the project screens.`,
    'api-spec.yaml': 'No external API is configured for this prototype.',
  }
  // Latest import-relevant state, refreshed every render, so async
  // completions (result file read, clipboard copy) can recheck
  // project/spec/run AFTER the await against current values instead
  // of the closure snapshot (Dot PR #16 P2). Unmount (project/stage
  // switch) invalidates pending completions entirely.
  const latestImport = useRef({ project, specInput, boardTasks, tasks })
  latestImport.current = { project, specInput, boardTasks, tasks }
  const mounted = useRef(true)
  const liveExecution = useRef({ confirmation: execConfirmation, request: execRequest })
  useLayoutEffect(() => {
    liveExecution.current = { confirmation: execConfirmed ? execConfirmation : null, request: execRequest }
  })
  const consentFor = (fingerprint: string): ExecutionDispatchConsent => ({ fingerprint, read: () => liveExecution.current })
  const revokeExecution = () => {
    // A queued lock callback can run before React commits the next render.
    liveExecution.current.confirmation = null
    setExecConfirmation(null)
    setWritePreview(null)
  }
  // Export ordering: each export action begins a new generation for
  // this workspace owner; a delayed copy finishing after a newer
  // export must not overwrite that export's run record (Dot P2).
  const exportGuard = useRef(new ExportOrderGuard())
  useEffect(() => { if (!execConfirmed) { setWritePreview(null); if (execConfirmation) setExecConfirmation(null) } }, [execConfirmed, execConfirmation])
  // Acceptance boundary: consent ends when its run's result is
  // accepted/imported. Further copy/download/write needs a new
  // confirmation, which mints a fresh run ID (never same ID, new digest).
  useEffect(() => {
    if (execConfirmation && accepted?.schemaVersion === 3 && accepted.run.runId === execConfirmation.runId) {
      setExecConfirmation(null); setWritePreview(null); setReservedRunId(newRunId())
    }
  }, [accepted, execConfirmation])
  useLayoutEffect(() => {
    mounted.current = true
    const guard = exportGuard.current
    return () => {
      mounted.current = false
      liveExecution.current.confirmation = null
      guard.invalidate()
    }
  }, [project])
  const validatedHandoff = () => {
    // Companion exports (copy / .md / .json) of an unchanged binding
    // reuse the outstanding stored run — same runId + handoffDigest —
    // instead of minting conflicting runs (Gemini P3). Re-export after
    // a result for the stored run was accepted mints a fresh run.
    const handoff = buildHandoffForExport(
      {
        project,
        template,
        agent,
        branch,
        stack,
        plan,
        boardTasks,
        implementationTasks: implementationTasks.map((name, i) => ({
          name,
          done: establishedTaskDone(tasks, taskSources)[i] ?? false,
        })),
        screens,
        settings,
        // Bridge-observed identity when connected; explicit nulls in
        // the handoff when not (unknown/new repo is stated, not omitted).
        runId: execRequest.runId,
        exportedAt: execConfirmation ? new Date(execConfirmation.confirmedAt) : undefined,
        execution: execConfirmation && execConfirmed ? { model: execConfirmation.model, steps: [...execConfirmation.steps], confirmationFingerprint: execConfirmation.fingerprint } : undefined,
        repositoryId: bridge.repo?.repoId ?? null,
        baseCommit: bridge.repo?.head ?? null,
      },
      activeRun,
      accepted?.schemaVersion === 3 ? accepted.run.runId : null,
    )
    // Gate both downloads on the contract: e.g. a board task id colliding
    // with a generated impl-* id would make the result file ambiguous.
    if (execConfirmed && (handoff.run.runId !== execRequest.runId || handoff.run.specDigest !== currentSpec.specDigest || !execConfirmation?.scope.includes(currentSpec.specDigest))) {
      notify('Handoff run does not match the confirmed run — re-confirm before dispatch; nothing was dispatched.')
      return null
    }
    const validation = validateHandoff(handoff)
    if (!validation.ok) {
      notify(`Cannot export handoff: ${validation.errors.join('; ')}`)
      return null
    }
    return handoff
  }
  // The persisted record includes repositoryId + baseCommit observed
  // at export, so import/repo matching can check against them (P2).
  const copyPrompt = async () => {
    if (!execConfirmed || !execConfirmation) { notify('Confirm Design → Testing execution first — nothing was dispatched.'); return }
    const handoff = validatedHandoff()
    if (!handoff) return
    const owner = project
    const generation = exportGuard.current.begin(owner)
    const outcome = await copyExport(exportedRunRecordOf(handoff), activeRun, consentFor(execConfirmation.fingerprint), renderHandoffMarkdown(handoff))
    if (!mounted.current) return
    if (outcome === 'binding-changed') {
      notify('Handoff not copied: its binding changed, was accepted, or could not be checked. Re-confirm before retrying.')
    } else if (outcome === 'not-dispatched') {
      notify('Handoff not copied: its export reservation could not be saved. Check browser storage before retrying.')
    } else if (outcome === 'unsaved') {
      notify('Clipboard export could not be confirmed. Do not use this prompt; release stays blocked until a fresh export is recorded.')
    } else if (outcome === 'superseded' || (outcome === 'recorded' && (
      !exportGuard.current.isCurrent(generation, owner) || latestImport.current.project !== owner ||
      specIdentityOf(latestImport.current.specInput).specDigest !== handoff.run.specDigest
    ))) {
      notify(
        'Copy finished after the export context changed. Check the active run before using this prompt.',
      )
    } else if (outcome === 'recorded') {
      notify(
        `Copied agent prompt (${handoff.ctxId}, ${shortRunId(handoff.run.runId)}) — paste it into ${agent}`,
      )
    } else {
      notify('Clipboard unavailable — download handoff.md instead')
    }
  }
  const exportHandoff = async (format: 'markdown' | 'json') => {
    if (!execConfirmed || !execConfirmation) { notify('Confirm Design → Testing execution first — nothing was dispatched.'); return }
    const handoff = validatedHandoff()
    if (!handoff) return
    // A download supersedes any copy still awaiting the clipboard.
    exportGuard.current.begin(project)
    const isJson = format === 'json'
    const blob = new Blob(
      [isJson ? JSON.stringify(handoff, null, 2) : renderHandoffMarkdown(handoff)],
      { type: isJson ? 'application/json' : 'text/markdown' },
    )
    const filename = isJson ? HANDOFF_FILENAME : HANDOFF_MARKDOWN_FILENAME
    const saved = await downloadExport(exportedRunRecordOf(handoff), activeRun, consentFor(execConfirmation.fingerprint), bridge.isConnected(), () => {
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = filename
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    })
    if (mounted.current) notify(saved
      ? `Exported ${filename} (${handoff.ctxId}, ${shortRunId(handoff.run.runId)})`
      : 'Handoff not downloaded: its binding changed, was accepted, or could not be saved. Re-confirm before retrying.')
  }
  // Explicit handoff write (PR #18): preview first (destination +
  // existing digests), write only on the confirm click. The bridge
  // capability is operator-authorized; manual download stays above.
  const prepareWrite = () => {
    if (!execConfirmed || !execConfirmation) { setWriteError('Confirm Design → Testing execution first — nothing was dispatched.'); return }
    setWriteError('')
    if (!bridge.repo?.capabilities?.handoffWrite) {
      setWriteError('Handoff write is not enabled on this bridge — restart it with --allow-handoff-write, or download the handoff instead.')
      return
    }
    const handoff = validatedHandoff()
    if (!handoff) return
    const existing = bridge.repo.handoffFiles ?? []
    const expectedExisting: Record<string, string | null> = {}
    for (const name of [HANDOFF_MARKDOWN_FILENAME, HANDOFF_FILENAME]) {
      const meta = existing.find((f) => f.name === name)
      expectedExisting[name] = meta?.exists ? meta.sha256 : null
    }
    setWritePreview({
      run: exportedRunRecordOf(handoff),
      // Use the binding the handoff was built against, not a newer
      // persisted binding that may not have reached this tab yet.
      previewBinding: activeRun,
      repoId: bridge.repo.repoId,
      repoName: bridge.repo.repoName,
      repoHead: bridge.repo.head,
      markdown: renderHandoffMarkdown(handoff),
      json: JSON.stringify(handoff, null, 2),
      confirmationFingerprint: execConfirmation.fingerprint,
      expectedExisting,
      existing: existing.map((f) => ({
        name: f.name, exists: f.exists, sha256: f.sha256, refused: f.refused,
      })),
    })
  }
  const confirmWrite = async () => {
    const preview = writePreview
    if (!preview) return
    const stale =
      !execConfirmed ||
      execConfirmation?.fingerprint !== preview.confirmationFingerprint ||
      !mounted.current ||
      latestImport.current.project !== project ||
      specIdentityOf(latestImport.current.specInput).specDigest !== preview.run.specDigest ||
      bridge.repo?.repoId !== preview.repoId ||
      bridge.repo?.head !== preview.repoHead ||
      !bridge.repo?.capabilities?.handoffWrite ||
      [HANDOFF_MARKDOWN_FILENAME, HANDOFF_FILENAME].some((name) => {
        const meta = bridge.repo?.handoffFiles?.find((f) => f.name === name)
        return (meta?.exists ? meta.sha256 : null) !== preview.expectedExisting[name]
      })
    if (stale) {
      setWritePreview(null)
      setWriteError('Write preview is stale (spec, repository, or existing handoff files changed) — preview again before writing.')
      return
    }
    exportGuard.current.begin(project)
    const result = await writeExportedHandoff(preview.run, preview.previewBinding, consentFor(preview.confirmationFingerprint), {
      markdown: preview.markdown,
      json: preview.json,
      expectedExisting: preview.expectedExisting,
      expectedRepoId: preview.repoId,
      expectedHead: preview.repoHead,
    })
    if (!mounted.current) return
    setWritePreview((current) => current === preview ? null : current)
    if (!result.ok) {
      setWriteError(result.error ?? 'Handoff write failed — nothing was confirmed written; download instead.')
      return
    }
    setWriteError('')
    notify(`Wrote ${HANDOFF_MARKDOWN_FILENAME} + ${HANDOFF_FILENAME} to ${preview.repoName} (${preview.run.ctxId}, ${shortRunId(preview.run.runId)})`)
  }
  const importContextOf = (
    state: typeof latestImport.current,
  ): ResultImportContext => {
    const spec = specIdentityOf(state.specInput)
    const history = readStoredValue<ExportedRunHistory | null>(projectKey('handoff-run', state.project), null)
    return {
      projectName: state.project,
      ctxId: spec.ctxId,
      specDigest: spec.specDigest,
      exportedRun: selectExportedRun(history, spec.ctxId, spec.specDigest).run,
    }
  }
  const importResult = async (file: File) => {
    if (file.size > 2 * 1024 * 1024) {
      setImportError('Result file is larger than 2 MB — trim verification output and re-import.')
      notify('Result import rejected — nothing changed')
      return
    }
    // Snapshot BEFORE the await; applyResultImportAfterRead rechecks
    // project/spec/run after it, before any mutation.
    const snapshot = importContextOf(latestImport.current)
    const applied = await applyResultImportAfterRead({
      readText: () => file.text(),
      snapshot,
      currentContext: () =>
        mounted.current ? importContextOf(latestImport.current) : null,
      apply: (text, context) =>
        applyResultImport({
          text,
          // Bind to the CURRENT spec hash only. The stored exported ctx
          // may predate a plan change (same task ids, new content) —
          // accepting it would let a stale result pass the new plan.
          expectedCtxId: context.ctxId,
          expectedSpecDigest: context.specDigest,
          exportedRun: context.exportedRun,
          projectName: context.projectName,
          boardTaskIds: latestImport.current.boardTasks.map((t) => t.id),
          implementation: latestImport.current.tasks,
        }),
    })
    if (!mounted.current) return
    if (!applied.ok) {
      setImportError(applied.errors.join(' '))
      notify('Result import rejected — nothing changed')
      return
    }
    const saved = await onImportResult(applied.value)
    if (!saved) {
      setImportError('Imported result could not be saved. Retry after resolving storage issues.')
      return
    }
    setImportError('')
    notify(
      `Imported agent-reported result from ${applied.value.result.agent.name} (${applied.value.result.ctxId})`,
    )
  }
  return (
    <div className="workspace-grid development-grid">
      <aside className="panel repo-panel">
        <div className="panel-heading">
          <Github size={16} />
          <h2>Agent & repository</h2>
        </div>
        <div className="workflow-padding">
          <div className="section-eyebrow">CODING AGENT</div>
          <div className="agent-options">
            {(
              [
                ['Pi', SquareTerminal],
                ['Claude Code', Sparkles],
                ['Codex', Boxes],
                ['OpenCode', Code2],
                ['Luna', Sparkles],
                ['ZCode', Code2],
                ['Custom MCP', Boxes],
              ] as const
            ).map(([name, Icon]) => (
              <button
                key={name}
                className={name === agent ? 'selected' : ''}
                onClick={() => { if (name !== agent) revokeExecution(); setAgent(name) }}
              >
                <Icon size={16} />
                {name}
                <i className="radio-dot" />
              </button>
            ))}
          </div>
          <div className="section-eyebrow section-gap">REPOSITORY</div>
          <div className="repo-link">
            <Github size={16} />
            <strong>Repository not observed</strong>
          </div>
          <p className="handoff-note">Suggested slug only: studio/{project.toLowerCase().replace(/\s/g, '-')} — not a connected repository.</p>
          <div className="repo-branch">
            <GitBranch size={14} />
            {branch}
          </div>
          <div className="section-eyebrow section-gap">MODEL ROUTING</div>
          <p className="handoff-note">
            Plan → Tasks detail: our model — {resolvePlanTasksModel(true).label},
            GLM fallback only if Sol is unavailable and always labeled
            (no silent swap; generation wiring lands with the MCP PR,
            manual planning stays default until then). Design → Testing: your own harness + model,
            or Luna.
          </p>
          {agent !== 'Luna' && (
            <label className="handoff-note">
              Your model for {agent}
              <input
                value={execModel}
                onChange={(e) => {
                  if (e.target.value.trim() !== execRequest.model) revokeExecution()
                  setExecModel(e.target.value)
                }}
                placeholder="e.g. your-model-name"
                aria-label="Your execution model"
                style={{ width: '100%', marginTop: 4 }}
              />
            </label>
          )}
          <div className="section-eyebrow section-gap">CONFIRM EXECUTION</div>
          <p className="handoff-note" role="status">
            Scope: {execRequest.scope}. Harness/model: {execRequest.harness}
            {execRequest.model ? ` · ${execRequest.model}` : ' · (enter your model)'}.
            Steps: {execRequest.steps.join(' → ') || 'none'}. {execRequest.costRisk}
            {' '}Cancel dispatches nothing; changing scope, harness, model or
            steps requires re-confirmation.
          </p>
          <div>
            {EXECUTION_STEPS.map((step) => (
              <label key={step} className="handoff-note" style={{ display: 'block' }}>
                <input
                  type="checkbox"
                  checked={execSteps.includes(step)}
                  onChange={(e) => {
                    const checked = e.target.checked
                    revokeExecution()
                    setExecSteps((prev) => checked ? [...prev, step] : prev.filter((x) => x !== step))
                  }}
                />{' '}{step}
              </label>
            ))}
          </div>
          {execConfirmed ? (
            <>
              <p className="handoff-note">Confirmed for this project, run and session.</p>
              <button type="button" className="secondary-btn full-width" onClick={() => { revokeExecution(); notify('Confirmation cancelled — future dispatch blocked until you confirm again; prior exports are not revoked.') }}>
                Cancel confirmation
              </button>
            </>
          ) : (
            <button
              type="button"
              className="secondary-btn full-width"
              disabled={!execRequest.model || execSteps.length === 0}
              onClick={() => { try { const runId = newRunId(); setReservedRunId(runId); setExecConfirmation(confirmExecution({ ...execRequest, runId })); notify('Execution confirmed for Design → Testing.') } catch (e) { notify(e instanceof Error ? e.message : 'Cannot confirm execution') } }}
            >
              Confirm Design → Testing with {execRequest.harness}
            </button>
          )}
          <div className="section-eyebrow section-gap">AGENT HANDOFF</div>
          <p className="handoff-note">
            Export the approved plan, tasks, and design for {agent}. The agent
            replies with <code>{RESULT_FILENAME}</code> echoing the run
            binding. Results from older handoffs are history; export a fresh
            handoff for the current plan.
          </p>
          <button
            type="button"
            className="secondary-btn full-width"
            disabled={!execConfirmed}
            onClick={() => void copyPrompt()}
          >
            <Copy size={13} />
            Copy agent prompt
          </button>
          <button
            type="button"
            className="secondary-btn full-width"
            disabled={!execConfirmed}
            onClick={() => exportHandoff('markdown')}
          >
            <FileText size={13} />
            Download handoff.md
          </button>
          <button
            type="button"
            className="secondary-btn full-width"
            disabled={!execConfirmed}
            onClick={() => exportHandoff('json')}
          >
            <Braces size={13} />
            Download {HANDOFF_FILENAME}
          </button>
          <button
            type="button"
            className="secondary-btn full-width"
            disabled={!execConfirmed || !bridge.repo?.capabilities?.handoffWrite || bridge.busy}
            onClick={prepareWrite}
          >
            <Upload size={13} />
            Write handoff to repository…
          </button>
          {!bridge.repo?.capabilities?.handoffWrite && (
            <p className="handoff-note">
              Repository write needs the bridge started with{' '}
              <code>--allow-handoff-write</code>; copy/download above
              always work.
            </p>
          )}
          {writePreview && (
            <div className="handoff-note" role="alert">
              <strong>Write handoff to {writePreview.repoName}?</strong>{' '}
              Destination: repository root · {writePreview.run.ctxId} ·{' '}
              {shortRunId(writePreview.run.runId)} · digest{' '}
              {writePreview.run.handoffDigest.slice(0, 19)}…
              {writePreview.existing.map((f) => (
                <span key={f.name}>
                  <br />
                  <code>{f.name}</code>:{' '}
                  {f.refused
                    ? f.refused
                    : f.exists
                      ? `exists (sha ${f.sha256?.slice(0, 8)}) — will be overwritten`
                      : 'does not exist — will be created'}
                </span>
              ))}
              <br />
              Nothing else is written and nothing is executed.
              <button
                type="button"
                className="secondary-btn full-width"
                disabled={
                  bridge.busy ||
                  writePreview.existing.some((f) => f.refused)
                }
                onClick={() => void confirmWrite()}
              >
                {writePreview.existing.some((f) => f.refused)
                  ? 'Resolve refused file first'
                  : writePreview.existing.some((f) => f.exists)
                    ? 'Confirm overwrite'
                    : 'Confirm write'}
              </button>
              <button
                type="button"
                className="secondary-btn full-width"
                onClick={() => setWritePreview(null)}
              >
                Cancel
              </button>
            </div>
          )}
          {writeError && (
            <p className="handoff-note import-error" role="alert">
              {writeError}
            </p>
          )}
          <button
            type="button"
            className="secondary-btn full-width"
            onClick={() => resultInput.current?.click()}
          >
            <Upload size={13} />
            Import {RESULT_FILENAME}
          </button>
          <input
            ref={resultInput}
            type="file"
            accept="application/json,.json"
            aria-label="Import run result JSON file"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void importResult(file)
            }}
          />
          {importedResult ? (
            <p className="handoff-note" role="status">
              {resultExpired ? 'Expired result (history)' : 'Agent-reported result attached'}: {importedResult.agent.name} ·{' '}
              {importedResult.status} · {importedResult.ctxId} ·{' '}
              {resultExpired ? 'history only' : runBindingLabel(importedResult, activeRun)}
              {importedResult.commit
                ? ` · commit ${importedResult.commit.sha.slice(0, 7)}`
                : ' · no commit'}
            </p>
          ) : (
            <p className="handoff-note">
              No agent-reported result attached yet — activity, changes, and artifacts
              below are simulated.
            </p>
          )}
          {expiryMessage && (
            <p className="handoff-note import-error" role="alert">
              {expiryMessage}
            </p>
          )}
          {activeRun &&
            !accepted &&
            !expiryMessage && (
              <p className="handoff-note import-error" role="alert">
                Run {shortRunId(activeRun.runId)} is exported but no
                result answers it yet — Development, Testing, and
                readiness wait for its result; manual checks and
                simulation cannot pass this run.
              </p>
            )}
          {!activeRun && handoffCtx && handoffCtx !== currentSpec.ctxId && (
            <p className="handoff-note import-error" role="status">
              Spec changed since the last handoff export ({handoffCtx}) —
              export a fresh handoff; results for the old spec are rejected.
            </p>
          )}
          {importError && (
            <p className="handoff-note import-error" role="alert">
              {importError}
            </p>
          )}
          <BridgePanel bridge={bridge} importedResult={accepted} notify={notify} />
          <div className="section-eyebrow section-gap">TECH STACK</div>
          <dl className="stack-list">
            {stack.map((s, i) => (
              <div key={i}>
                <dt>{['Frontend', 'Services', 'Database', 'Styling'][i]}</dt>
                <dd>{s}</dd>
              </div>
            ))}
          </dl>
          <button
            className="secondary-btn full-width"
            onClick={() => setStackOpen(true)}
          >
            <Settings2 size={13} />
            Manage stack
          </button>
        </div>
      </aside>
      <section className="panel implementation-panel">
        <div className="work-tabs">
          {['Implementation', 'Changes', 'Artifacts'].map((t) => (
            <button
              className={t === tab ? 'active' : ''}
              key={t}
              onClick={() => setTab(t)}
            >
              {t}
              {t === 'Changes' && (
                <span>{importedResult ? importedResult.changedFiles.length : count}</span>
              )}
              {t === 'Artifacts' && (
                <span>{importedResult ? importedResult.artifacts.length : 5}</span>
              )}
            </button>
          ))}
        </div>
        <div className="workflow-padding scroll-pane">
          {tab === 'Implementation' ? (
            <>
              <div className="section-title-row">
                <h3>Implementation plan</h3>
                <span>
                  {count} / {tasks.length} established
                </span>
              </div>
              <div className="progress-track">
                <i style={{ width: `${count * 10}%` }} />
              </div>
              <p className="handoff-note" role="status">
                {completion.agentReported} agent-reported ·{' '}
                {completion.manuallyAttested} manually attested
                {completion.unestablished.length
                  ? ` · ${completion.unestablished.length} checked without recorded provenance (not established)`
                  : ''}
                {simulatedCount > 0
                  ? ` · simulated progress ${simulatedCount}/${tasks.length} (display only, not evidence)`
                  : ''}
                . Simulation never completes implementation items.
              </p>
              {[
                ['Frontend', 0, 4],
                ['Service layer', 4, 8],
                ['Integration', 8, 10],
              ].map(([label, start, end], n) => {
                const from = Number(start)
                const to = Number(end)
                const done = tasks
                  .slice(from, to)
                  .every(
                    (checked, i) =>
                      checked &&
                      (taskSources[from + i] === 'agent' ||
                        taskSources[from + i] === 'manual'),
                  )
                const active = !done && (from === 0 || tasks[from - 1])
                return (
                  <div
                    className={`implementation-phase ${active ? 'current' : ''}`}
                    key={label}
                  >
                    <div className="phase-heading">
                      {done ? (
                        <CheckCircle2 size={18} className="green-text" />
                      ) : active ? (
                        <CircleDotIndicator />
                      ) : (
                        <Circle size={17} className="muted" />
                      )}
                      <h3>
                        {n + 1}. {label}
                      </h3>
                      <span
                        className={`small-tag ${done ? 'green' : active ? 'purple' : 'gray'}`}
                      >
                        {done ? 'Complete' : active ? 'In progress' : 'Pending'}
                      </span>
                    </div>
                    <p>
                      {
                        [
                          'Build the approved screens and responsive components.',
                          template === 'clinic' ? 'Connect the clinic data and application logic.' : 'Connect local data and application logic.',
                          template === 'clinic' ? 'Connect each part and verify the patient journey.' : 'Connect each part and verify the main user flows.',
                        ][n]
                      }
                    </p>
                    <div className="phase-tasks">
                      {implementationTasks.slice(from, to).map((task, i) => (
                        <label key={task}>
                          <input
                            type="checkbox"
                            checked={tasks[from + i]}
                            onChange={() => onToggleTask(from + i)}
                          />
                          {task}
                          {taskStatuses[implTaskId(from + i)] && (
                            <span className="small-tag purple">
                              agent: {taskStatuses[implTaskId(from + i)]}
                            </span>
                          )}
                          {tasks[from + i] &&
                            taskSources[from + i] === 'manual' && (
                              <span className="small-tag gray">
                                manually attested
                              </span>
                            )}
                          {tasks[from + i] &&
                            taskSources[from + i] === 'simulated' && (
                              <span className="small-tag amber">
                                simulated — not established
                              </span>
                            )}
                          {tasks[from + i] &&
                            !taskSources[from + i] && (
                              <span className="small-tag amber">
                                provenance not recorded — re-attest
                              </span>
                            )}
                        </label>
                      ))}
                    </div>
                  </div>
                )
              })}
            </>
          ) : tab === 'Changes' ? (
            <>
              <div className="section-title-row">
                <h3>Workspace changes</h3>
                <span className={`small-tag ${badge.simulated ? 'amber' : 'green'}`}>
                  {badge.label}
                </span>
              </div>
              {importedResult?.commit && (
                <p className="handoff-note">
                  Commit {importedResult.commit.sha}
                  {importedResult.commit.branch
                    ? ` on ${importedResult.commit.branch}`
                    : ''}
                </p>
              )}
              <div className="change-list">
                {importedResult
                  ? importedResult.changedFiles.map((f) => (
                      <div key={f.path}>
                        <span
                          className={`small-tag ${f.change === 'deleted' ? 'red' : 'green'}`}
                        >
                          {f.change}
                        </span>
                        <div>
                          <strong>{f.path}</strong>
                          <small>From {importedResult.agent.name} run</small>
                        </div>
                      </div>
                    ))
                  : implementationTasks
                      .filter((_, i) => tasks[i] && taskSources[i] === 'simulated')
                      .map((t, i) => (
                        <div key={t}>
                          <span className="small-tag green">Added</span>
                          <div>
                            <strong>{t}</strong>
                            <small>
                              Simulated change #{String(i + 1).padStart(3, '0')} · {agent}
                            </small>
                          </div>
                        </div>
                      ))}
              </div>
            </>
          ) : (
            <>
              <div className="section-title-row">
                <h3>Project artifacts</h3>
                <span className={`small-tag ${badge.simulated ? 'amber' : 'green'}`}>
                  {badge.label}
                </span>
              </div>
              {importedResult ? (
                importedResult.artifacts.length ? (
                  importedResult.artifacts.map((a, i) => (
                    <div className="artifact-detail-row" key={`${a.name}-${a.path ?? i}`}>
                      <FileText size={17} />
                      <span>
                        {a.name}
                        {a.path ? ` — ${a.path}` : ''}
                        {a.description ? ` · ${a.description}` : ''}
                      </span>
                    </div>
                  ))
                ) : (
                  <p className="handoff-note">The imported run reported no artifacts.</p>
                )
              ) : (
                Object.keys(artifactContent).map((f) => (
                <button
                  className="artifact-detail-row"
                  key={f}
                  onClick={() => setArtifact(f)}
                >
                  {f.endsWith('/') ? (
                    <Folder size={17} />
                  ) : (
                    <FileText size={17} />
                  )}
                    <span>{f}</span>
                    <ChevronRight size={14} />
                  </button>
                ))
              )}
            </>
          )}
        </div>
      </section>
      <aside className="panel activity-panel">
        <div className="panel-heading">
          <Activity size={16} />
          <h2>Agent activity</h2>
          <span className={`small-tag ${badge.simulated ? 'amber' : 'green'}`}>
            {badge.label}
          </span>
        </div>
        <div className="workflow-padding">
          <div className="activity-feed">
            {importedResult && (
              <>
                <div>
                  <i />
                  <span>
                    {importedResult.agent.name}: {importedResult.summary}
                  </span>
                </div>
                {importedResult.notes.map((n, i) => (
                  <div key={`${i}-${n}`}>
                    <i />
                    <span>{n}</span>
                  </div>
                ))}
              </>
            )}
            {!importedResult && implementationTasks
              .map((t, i) =>
                i < simulatedCount ? (
                  <div key={t}>
                    <i />
                    <time>14:{String(20 + i).padStart(2, '0')}</time>
                    <span>Simulated: {t}</span>
                  </div>
                ) : null,
              )
              .filter(Boolean)
              .slice(-5)}
            {running && (
              <div>
                <LoaderCircle size={12} className="spin" />
                <span>Simulating next task (not evidence)...</span>
              </div>
            )}
          </div>
          <div className="section-eyebrow section-gap">
            PROJECT ARTIFACTS{badge.simulated ? ' · SIMULATED' : ' · REAL RUN'}
          </div>
          <div className="artifact-list">
            {importedResult
              ? importedResult.artifacts.map((a, i) => (
                  <div key={`${a.name}-${i}`} className="artifact-static-row">
                    <FileText size={14} />
                    <span>{a.path ?? a.name}</span>
                  </div>
                ))
              : Object.keys(artifactContent).map((f) => (
              <button key={f} onClick={() => setArtifact(f)}>
                {f.endsWith('/') ? (
                  <Folder size={14} />
                ) : (
                  <FileCode2 size={14} />
                )}
                <span>{f}</span>
                <ArrowUpRight size={11} />
              </button>
            ))}
          </div>
        </div>
        <div className="panel-bottom-action">
          <button
            className="secondary-btn full-width"
            disabled={running || count === tasks.length || Boolean(importedResult)}
            onClick={run}
          >
            {running ? (
              <LoaderCircle size={14} className="spin" />
            ) : count === tasks.length ? (
              <Check size={14} />
            ) : (
              <Play size={14} />
            )}
            {running
              ? 'Simulating (not evidence)...'
              : count === tasks.length
                ? 'Implementation established'
                : importedResult
                  ? 'Simulation cannot complete an imported result'
                  : 'Run simulation (not evidence)'}
          </button>
        </div>
      </aside>
      {artifact && (
        <Modal
          title={artifact}
          subtitle="Project artifact preview"
          onClose={() => setArtifact(null)}
        >
          <pre className="code-preview">{artifactContent[artifact]}</pre>
        </Modal>
      )}
      {stackOpen && (
        <Modal
          title="Project technology stack"
          subtitle="Choose the technologies documented in this prototype."
          onClose={() => setStackOpen(false)}
        >
          <form
            className="modal-form"
            onSubmit={(e) => {
              e.preventDefault()
              setStackOpen(false)
              notify('Technology stack updated')
            }}
          >
            {[
              ['Frontend', ['React + Vite', 'Next.js', 'Vue']],
              ['Services', ['Local services', 'Node.js', 'Python', 'Hono + Bun']],
              ['Database', ['Browser storage', 'PostgreSQL', 'SQLite', 'SQLite (bun:sqlite)']],
              ['Styling', ['Tailwind CSS', 'CSS modules', 'Styled components']],
            ].map(([label, options], i) => (
              <SelectField
                key={String(label)}
                label={String(label)}
                value={stack[i]}
                options={options as string[]}
                onChange={(v) =>
                  setStack((old) => old.map((s, j) => (i === j ? v : s)))
                }
              />
            ))}
            <div className="modal-actions">
              <button className="primary-btn">Save stack</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  )
}
function CircleDotIndicator() {
  return (
    <span className="phase-indicator">
      <i />
    </span>
  )
}

export const testNames = [
  'Book an appointment as a guest',
  'View a patient appointment',
  'Sign in to the admin portal',
  'Manage clinic appointments',
  'Add a treatment record',
  'View patient profile and history',
  'Verify role-based access',
  'Check mobile and tablet layouts',
]
const blankTestNames = [
  'Open the application preview',
  'Navigate between screens',
  'Check keyboard access',
  'Check the main user flow',
  'Validate required input',
  'Check empty states',
  'Check feedback and error states',
  'Check mobile and tablet layouts',
]
export function TestingWorkspace({
  project,
  template = 'clinic',
  screens = [],
  settings,
  results,
  importedResult,
  running,
  run,
  fix,
  onImportNewest,
  resultExpired = false,
  expiryMessage = null,
  awaitingMessage = null,
  requiredChecks,
  onAttestCheck,
  bridge,
}: Common & {
  requiredChecks: RequiredCheckMatrix
  onAttestCheck: (id: RequiredCheckId, attested: boolean) => void
  bridge?: BridgeConnection
  resultExpired?: boolean
  /** Why the accepted result is expired/superseded history, if it is. */
  expiryMessage?: string | null
  /** Active v3 run exported, no result answers it yet: simulation
   * rows below are not evidence for that run (Dot PR #16 P2). */
  awaitingMessage?: string | null
  screens?: Screen[]
  settings: DesignSettings
  results: (boolean | null)[]
  importedResult: ImportedResult | null
  running: boolean
  run: () => void
  fix: () => void
  onImportNewest?: () => void
}) {
  const [kind, setKind] = useState<ScreenKind>('booking')
  const [screenId, setScreenId] = useState('')
  const [tab, setTab] = useState('Test cases')
  const [selected, setSelected] = useState(4)
  const [log, setLog] = useState(false)
  const [replay, setReplay] = useState(false)
  const [refresh, setRefresh] = useState(0)
  // Machine-local preview URL: stored per project on this device only,
  // never exported in snapshots (it describes the user's machine).
  const [previewUrl, setPreviewUrl] = useStored<string>(
    projectKey('preview-url', project),
    'http://127.0.0.1:5173',
  )
  const previewCheck = validatePreviewUrl(previewUrl)
  // A probe result is bound to the exact normalized URL it probed:
  // editing the URL hides the old result immediately.
  const rawProbe = bridge?.previewProbe ?? null
  const probe =
    rawProbe && previewCheck.ok && rawProbe.url === previewCheck.url.toString()
      ? rawProbe
      : null
  const previewState = previewEvidence({
    probe,
    repoHead: bridge?.repo?.head ?? null,
    evidenceLabel: bridge?.label.label ?? 'Simulated',
  })
  const showRealPreview = Boolean(
    probe?.reachable &&
      probe.status !== null &&
      probe.status >= 200 &&
      probe.status < 300,
  )
  const badge =
    resultExpired && importedResult
      ? { label: `Expired history · ${importedResult.agent.name}`, simulated: false }
      : runBadge(importedResult)
  const realRows = importedResult?.verification ?? []
  const selectedRow = Math.min(selected, Math.max(0, realRows.length - 1))
  const failed = importedResult
    ? realRows.filter((v) => v.status === 'failed').length
    : results.filter((r) => r === false).length
  const result = results[selected]
  const isClinic = template === 'clinic'
  const checks = isClinic ? testNames : blankTestNames
  const screen = isClinic
    ? initialScreens.find((s) => s.kind === kind) || initialScreens[1]
    : screens.find((s) => s.id === screenId) || screens[0]
  const replaySteps = isClinic ? [
    { id: 'home', name: 'Open the clinic landing page' },
    { id: 'booking', name: 'Choose an appointment service' },
    { id: 'patient', name: 'Review the patient dashboard' },
    { id: 'success', name: 'Check the appointment confirmation' },
  ] : screens.map((s) => ({ id: s.id, name: `Open ${s.name}` }))
  return (
    <div className="workspace-grid testing-grid">
      <section className="panel test-preview-panel">
        <div className="panel-heading">
          <MonitorIcon />
          <h2>App preview</h2>
          {showRealPreview ? (
            <span className="small-tag green" title={previewState.detail}>
              {previewState.label}
            </span>
          ) : screen && (
            <span className="small-tag amber" title="Local design render, not a running app">
              Simulated preview
            </span>
          )}
          <IconButton
            icon={RefreshCw}
            label="Restart app preview"
            disabled={!screen}
            className="push-right"
            size={14}
            onClick={() => {
              setRefresh((r) => r + 1)
              setKind('booking')
              setScreenId('')
            }}
          />
        </div>
        <div className="preview-probe-controls">
          <label className="bridge-field">
            Localhost preview URL (your dev server — the bridge never starts it)
            <input
              value={previewUrl}
              onChange={(e) => setPreviewUrl(e.target.value)}
              aria-label="Localhost preview URL"
              placeholder="http://127.0.0.1:5173"
            />
          </label>
          <div className="inline-actions">
            <button
              type="button"
              className="secondary-btn small-btn"
              disabled={!bridge?.repo || bridge.busy || !previewCheck.ok}
              onClick={() => void bridge?.probePreview(previewUrl)}
            >
              Probe via bridge
            </button>
            {previewCheck.ok && (
              <a
                className="secondary-btn small-btn"
                href={previewCheck.url.toString()}
                target="_blank"
                rel="noreferrer"
              >
                Open in browser <ExternalLink size={11} />
              </a>
            )}
          </div>
          <p className="handoff-note" role="status">
            {!bridge?.repo
              ? 'Connect the local bridge in Development to probe a real preview. Simulated preview shown below.'
              : !previewCheck.ok
                ? previewCheck.error
                : probe
                  ? `${previewState.label}: ${previewState.detail}${probe.title ? ` Title: “${probe.title}”.` : ''} ${probe.latencyMs} ms. Use Open in browser to view it — the workspace does not auto-embed a live preview.`
                  : rawProbe
                    ? 'URL changed since the last probe — probe again for this URL.'
                    : bridge?.error
                      ? `Probe error: ${bridge.error}`
                      : previewState.detail}
          </p>
        </div>
        <div className="test-canvas">
          <div className="preview-browser">
            <BrowserChrome address="localhost:3000" />
            <div className="preview-scroll">
              {screen ? (
                <ScreenPreview
                  key={`${screen.id}-${refresh}`}
                  template={template}
                  screen={screen}
                  project={project}
                  settings={settings}
                  navigate={setKind}
                />
              ) : <NoPreviewScreens />}
            </div>
          </div>
        </div>
      </section>
      <section className="panel test-cases-panel">
        <div className="work-tabs">
          {['Test cases', 'Issues', 'Replay'].map((t) => (
            <button
              key={t}
              className={t === tab ? 'active' : ''}
              onClick={() => setTab(t)}
            >
              {t}
              {t !== 'Replay' && <span>{t === 'Test cases' ? (importedResult ? realRows.length : checks.length) : failed}</span>}
            </button>
          ))}
        </div>
        <div className="workflow-padding scroll-pane">
          {tab === 'Test cases' ? (
            <>
              <p className="handoff-note" role="status">
                <span className={`small-tag ${badge.simulated ? 'amber' : 'green'}`}>
                  {badge.label}
                </span>{' '}
                {importedResult
                  ? resultExpired
                    ? `Verification from the superseded ${importedResult.agent.name} run (${importedResult.ctxId}) — history only, held until the active run result is accepted.`
                    : `Verification from the imported ${importedResult.agent.name} run (${importedResult.ctxId}).`
                  : 'No agent-reported result imported yet — these checks are simulated. Import a result in Development for agent-reported verification.'}
              </p>
              {bridge?.repo && (
                <p className="handoff-note" role="status">
                  Evidence: <strong>{bridge.label.label}</strong>
                  {bridge.label.label === 'Repo matched' && bridge.label.bindingNote
                    ? ` — ${bridge.label.bindingNote}`
                    : bridge.label.stale
                      ? ' — repo match stale or result superseded'
                      : ''}
                  {bridge.commitDiff && bridge.commitDiff.forSha === importedResult?.commit?.sha
                    ? ` · observed commit diff ${bridge.commitDiff.commit.slice(0, 7)}: ${bridge.commitDiff.diff.totalFiles} file(s), +${bridge.commitDiff.diff.additions} −${bridge.commitDiff.diff.deletions}`
                    : bridge.repo.diff && bridge.repo.diff.totalFiles > 0
                      ? ` · observed working-tree diff: ${bridge.repo.diff.totalFiles} file(s), +${bridge.repo.diff.additions} −${bridge.repo.diff.deletions}`
                      : ''}
                  {bridge.pendingResult?.applied
                    ? ' · new result available for review in Development'
                    : ''}
                </p>
              )}
              {bridge?.verification && (
                <p className="handoff-note" role="status">
                  Local verification:{' '}
                  <strong>
                    {bridge.localVerification.verified
                      ? 'Selected command locally verified'
                      : `not verified — ${bridge.localVerification.reason ?? bridge.verification.outcome}`}
                  </strong>
                  {` · ${bridge.verification.argv.join(' ')} · exit ${bridge.verification.exitCode ?? '—'} at ${bridge.verification.head.slice(0, 7)} (bridge-run, bound to this run)`}
                </p>
              )}
              <div className="required-checks" aria-label="Required checks">
                <p className="handoff-note" role="status">
                  <strong>{requiredChecks.summary}</strong> — each required
                  check must be established independently; one passing
                  command establishes only its own check. Simulated checks
                  establish nothing.
                </p>
                {requiredChecks.checks.map((check) => (
                  <div key={check.id} className="required-check-row">
                    {check.state === 'agent-passed' ? (
                      <CheckCircle2 size={15} className="green-text" />
                    ) : check.state === 'failed' ? (
                      <CircleAlert size={15} className="red-text" />
                    ) : check.state === 'manually-attested' ? (
                      <ClipboardCheck size={15} />
                    ) : (
                      <Circle size={15} className="muted" />
                    )}
                    <span>
                      <strong>{check.label}</strong> — {check.detail}
                    </span>
                    <span
                      className={`small-tag ${
                        check.state === 'agent-passed'
                          ? 'green'
                          : check.state === 'failed'
                            ? 'red'
                            : check.state === 'manually-attested'
                              ? 'gray'
                              : 'amber'
                      }`}
                    >
                      {check.state === 'agent-passed'
                        ? 'agent-reported passed'
                        : check.state === 'manually-attested'
                          ? 'manually attested'
                          : check.state === 'failed'
                            ? 'failed'
                            : check.state === 'skipped'
                              ? 'skipped — not established'
                              : 'missing — not established'}
                    </span>
                    {(check.state === 'missing' ||
                      check.state === 'skipped' ||
                      check.state === 'manually-attested') && (
                      <label>
                        <input
                          type="checkbox"
                          aria-label={`Manually attest ${check.label}`}
                          checked={check.state === 'manually-attested'}
                          disabled={resultExpired || Boolean(awaitingMessage)}
                          onChange={(e) =>
                            onAttestCheck(check.id, e.target.checked)
                          }
                        />{' '}
                        I ran this myself (manual attestation)
                      </label>
                    )}
                  </div>
                ))}
                {requiredChecks.unclassified.length > 0 && (
                  <p className="handoff-note">
                    Reported but establishes no required check (scope
                    unknown):{' '}
                    {requiredChecks.unclassified
                      .map((r) => `${r.command}: ${r.status}`)
                      .join('; ')}
                  </p>
                )}
              </div>
              <div className="test-list">
                {importedResult
                  ? realRows.map((v, i) => (
                      <button
                        key={`${v.command}-${i}`}
                        className={selected === i ? 'selected' : ''}
                        onClick={() => setSelected(i)}
                      >
                        {v.status === 'passed' ? (
                          <CheckCircle2 size={15} className="green-text" />
                        ) : v.status === 'failed' ? (
                          <CircleAlert size={15} className="red-text" />
                        ) : (
                          <Circle size={15} className="muted" />
                        )}
                        <span className="test-id">
                          V-{String(i + 1).padStart(2, '0')}
                        </span>
                        <span>{v.command}</span>
                        <span
                          className={`small-tag ${v.status === 'passed' ? 'green' : v.status === 'failed' ? 'red' : 'gray'}`}
                        >
                          {v.status}
                        </span>
                      </button>
                    ))
                  : checks.map((t, i) => (
                <button
                  key={t}
                  className={selected === i ? 'selected' : ''}
                  onClick={() => setSelected(i)}
                >
                  {results[i] === true ? (
                    <CheckCircle2 size={15} className="green-text" />
                  ) : results[i] === false ? (
                    <CircleAlert size={15} className="red-text" />
                  ) : (
                    <Circle size={15} className="muted" />
                  )}
                  <span className="test-id">
                    TC-{String(i + 1).padStart(2, '0')}
                  </span>
                  <span>{t}</span>
                  <span
                    className={`small-tag ${results[i] === true ? 'green' : results[i] === false ? 'red' : 'gray'}`}
                  >
                    {results[i] === true
                      ? 'Pass'
                      : results[i] === false
                        ? 'Fail'
                        : 'Queued'}
                      </span>
                    </button>
                  ))}
              </div>
            </>
          ) : tab === 'Issues' ? (
            failed ? (
              <div className="issue-overview">
                <CircleAlert size={28} className="red-text" />
                <h3>{failed} issue{failed === 1 ? '' : 's'} need{failed === 1 ? 's' : ''} attention</h3>
                <p>{importedResult
                  ? `Failed verification: ${realRows.filter((v) => v.status === 'failed').map((v) => v.command).join('; ')}`
                  : isClinic
                    ? 'Simulated: a treatment date is missing when a new record is saved.'
                    : 'The simulated required-input check failed.'}</p>
                <button
                  className="secondary-btn"
                  onClick={() => {
                    setSelected(4)
                    setTab('Test cases')
                  }}
                >
                  Inspect test case <ArrowRight size={13} />
                </button>
              </div>
            ) : (
              <div className="issue-overview">
                <ShieldCheck size={32} className="green-text" />
                <h3>No open issues</h3>
                <p>{importedResult
                  ? requiredChecks.summary
                  : !isClinic && results.includes(null)
                    ? 'Run the simulated checks to see simulated results. Required checks still need agent-reported or manually attested evidence.'
                    : 'All simulated test cases are passing — simulation establishes no required check.'}</p>
              </div>
            )
          ) : (
            <div className="replay-panel">
              <div className="section-eyebrow">BROWSER REPLAY</div>
              <h3>{isClinic ? 'Appointment booking flow' : 'Project screen walkthrough'}</h3>
              <p>{replaySteps.length
                ? isClinic ? 'Review the recorded steps in the preview.' : 'Select a screen to open it in the preview.'
                : 'Add a screen in Design to start a walkthrough.'}</p>
              {replaySteps.map(({ id, name }, i) => (
                <button
                  key={id}
                  onClick={() => {
                    if (isClinic) setKind(id as ScreenKind)
                    else setScreenId(id)
                    setReplay(true)
                  }}
                >
                  <Play size={12} />
                  {isClinic && <time>00:0{i * 2}</time>}
                  {name}
                </button>
              ))}
              {replay && (
                <small>Selected step is shown in the app preview.</small>
              )}
            </div>
          )}
          {tab === 'Test cases' && importedResult && realRows[selectedRow] && (
            <div className={`test-detail ${realRows[selectedRow].status === 'failed' ? 'error' : ''}`}>
              <div className="section-title-row">
                <h3>Verification detail</h3>
                <span className="small-tag green">{badge.label}</span>
              </div>
              <strong>{realRows[selectedRow].command}</strong>
              <p>{realRows[selectedRow].output || `Status: ${realRows[selectedRow].status} (no output recorded).`}</p>
            </div>
          )}
          {tab === 'Test cases' && !importedResult && (
            <div className={`test-detail ${result === false ? 'error' : ''}`}>
              <div className="section-title-row">
                <h3>
                  {result === false ? (
                    <CircleAlert size={15} />
                  ) : (
                    <ClipboardCheck size={15} />
                  )}
                  {result === false ? 'Issue details' : 'Test details'}
                </h3>
                <span
                  className={`small-tag ${result === false ? 'red' : 'gray'}`}
                >
                  {result === false
                    ? 'High priority'
                    : result === null
                      ? 'Not run'
                      : 'Simulated pass'}
                </span>
              </div>
              <strong>
                TC-{String(selected + 1).padStart(2, '0')} ·{' '}
                {checks[selected]}
              </strong>
              <p>
                {result === false
                  ? isClinic
                    ? 'The treatment date is required even when a date is selected. Apply the field-mapping fix and run the checks again.'
                    : 'The simulated validation did not pass. Apply the suggested fix and run the checks again.'
                  : result === true
                    ? 'Simulated only: the prototype shows the expected interface and state changes. This establishes no required check.'
                    : 'This check is ready to run with the next test suite.'}
              </p>
              <div className="inline-actions">
                <button
                  className="secondary-btn small-btn"
                  onClick={() => setTab('Replay')}
                >
                  <Play size={11} />
                  Browser replay
                </button>
                <button
                  className="secondary-btn small-btn"
                  onClick={() => setLog(true)}
                >
                  <FileText size={11} />
                  View log
                </button>
              </div>
            </div>
          )}
        </div>
        <div className="panel-bottom-action flex-actions">
          {!importedResult && (
            <button className="secondary-btn" disabled={running} onClick={run}>
              <RefreshCw size={13} className={running ? 'spin' : ''} />
              Run simulated checks
            </button>
          )}
          {failed > 0 && !importedResult && (
            <button className="secondary-btn" disabled={running} onClick={fix}>
              <Sparkles size={13} />
              {running ? 'Working...' : 'Apply suggested fix'}
            </button>
          )}
          {awaitingMessage && !resultExpired && (
            <p className="handoff-note import-error" role="alert">
              {awaitingMessage}
            </p>
          )}
          {importedResult && resultExpired && (
            <p className="handoff-note import-error" role="alert">
              {expiryMessage ??
                `This result (${importedResult.ctxId}) is expired — it cannot pass Testing. Export a fresh handoff in Development and import the newest result.`}
            </p>
          )}
          {importedResult && (failed > 0 || resultExpired) && (
            <button className="secondary-btn" onClick={onImportNewest}>
              <Upload size={13} />
              Fix in your agent, then import the newest result in Development
            </button>
          )}
        </div>
      </section>
      {log && (
        <Modal
          title={`Test log: TC-${String(selected + 1).padStart(2, '0')}`}
          subtitle={checks[selected]}
          onClose={() => setLog(false)}
        >
          <pre className="code-preview">{`[14:32:00] Test environment initialized\n[14:32:01] Opened the target screen\n[14:32:02] Executed the user flow\n${result === false ? `[14:32:03] Validation: ${isClinic ? 'treatment_date is required' : 'required input check failed'}\n[14:32:03] Result: FAILED` : result === null ? '[pending] Awaiting the next run' : '[14:32:03] Assertions passed\n[14:32:03] Result: PASSED'}`}</pre>
        </Modal>
      )}
    </div>
  )
}
function NoPreviewScreens() {
  return (
    <div className="empty-state">
      <h3>No screens to preview</h3>
      <p>Add a screen in the Design workspace first.</p>
    </div>
  )
}
function MonitorIcon() {
  return <SquareTerminal size={16} />
}

export const initialReleases: Release[] = [
  { version: 'v0.4.0', env: 'Production', date: 'Today' },
  { version: 'v0.3.0', env: 'Staging', date: '2 hours ago' },
  { version: 'v0.2.0', env: 'Staging', date: 'Yesterday' },
  { version: 'v0.1.0', env: 'Local', date: '2 days ago' },
]
/** Deployment evidence dimensions (M4 PR #22): each row is its own
 * claim. There is deliberately no single stage-level verdict color —
 * ready-to-release, a release record, and an observed deployment are
 * different facts and must be able to disagree on screen. */
function DeploymentEvidencePanel({
  reconciliation,
  vercel = null,
  canObserveVercel = false,
  vercelRunning = false,
  onObserveVercel,
}: {
  reconciliation: DeploymentReconciliation
  /** Vercel bundle (PR #23) for preview-vs-production discrepancy
   * rows; reconciliation above remains the PR #22 verdict. */
  vercel?: VercelObservationBundle | null
  canObserveVercel?: boolean
  vercelRunning?: boolean
  onObserveVercel?: () => void
}) {
  const r = reconciliation
  const obs = r.observation
  const rows: { label: string; value: string; tone: string; detail: string }[] = [
    {
      label: 'Ready to release',
      value: r.readyToRelease ? 'Yes — preflight gate' : 'No — preflight gate',
      tone: r.readyToRelease ? 'purple' : 'amber',
      detail: 'A release decision. It does not mean a deployment was observed.',
    },
    {
      label: 'Release record',
      value:
        r.releaseRecord.kind === 'recorded'
          ? `Recorded ${r.releaseRecord.version ?? ''}`.trim()
          : r.releaseRecord.kind === 'simulated'
            ? `Simulated ${r.releaseRecord.version ?? ''}`.trim()
            : 'None recorded',
      tone: r.releaseRecord.kind === 'recorded' ? 'purple' : 'amber',
      // A simulated record must not read as user-recorded (PR #24
      // internal rehearsal finding): the value said "Simulated"
      // while this detail claimed "recorded by you".
      detail:
        r.releaseRecord.kind === 'simulated'
          ? 'Simulated sample metadata — not recorded by you, and not provider evidence.'
          : r.releaseRecord.kind === 'recorded'
            ? 'Local metadata recorded by you — not provider evidence.'
            : 'No release recorded yet — a record would be local metadata, not provider evidence.',
    },
    {
      label: 'Deployment observed',
      value: obs
        ? `${obs.scope.provider}/${obs.scope.project} · ${obs.state} · ${obs.environment.name}`
        : 'Not observed',
      tone: obs ? 'purple' : 'amber',
      detail: obs
        ? `Deployment ${obs.deploymentId} in ${obs.scope.provider} project ${obs.scope.project} target ${obs.scope.target}, observed ${obs.observedAt}.`
        : r.intendedScope
          ? `Bound to ${r.intendedScope.provider} project ${r.intendedScope.project} target ${r.intendedScope.target}; nothing observed there yet.`
          : 'No provider project/target is bound yet — an environment label alone is not provenance.',
    },
    {
      label: 'Revision correlation',
      value:
        r.correlation === 'exact'
          ? 'Exact accepted revision'
          : r.correlation === 'different'
            ? 'Different revision'
            : 'Unknown',
      tone:
        r.correlation === 'exact'
          ? 'purple'
          : r.correlation === 'different'
            ? 'red'
            : 'amber',
      detail: `Accepted ${r.acceptedRevisionSha?.slice(0, 7) ?? 'unknown'} vs deployed ${obs?.sourceRevision.sha?.slice(0, 7) ?? 'unknown'}${r.lineage !== 'none' ? ` · lineage ${r.lineage}` : ''}.`,
    },
    {
      label: 'Environment',
      value: obs
        ? `${obs.environment.name} (${r.environmentMatch})`
        : `Intended: ${r.intendedEnvironment.name}`,
      tone: r.environmentMatch === 'intended' ? 'purple' : 'amber',
      detail: 'Preview evidence is never production evidence.',
    },
    {
      label: 'Currently serving',
      // Stale/conflicted/displaced rows must not display raw
      // "current" affirmatively (Dot PR #22 round 2).
      value: !obs
        ? 'Unknown'
        : r.observationConflicted || r.servingDisplaced || r.freshness !== 'current'
          ? `Unknown — last reported ${obs.serving}`
          : obs.serving,
      tone:
        obs?.serving === 'current' &&
        !r.observationConflicted &&
        !r.servingDisplaced &&
        r.freshness === 'current'
          ? 'purple'
          : 'amber',
      detail: 'Only what the provider establishes; ready alone does not prove serving.',
    },
    {
      label: 'Observation freshness',
      value: r.freshness,
      tone: r.freshness === 'current' ? 'purple' : 'amber',
      detail: 'Disconnect or age makes an observation historical, not current.',
    },
    {
      label: 'Application health',
      value: 'Unknown',
      tone: 'amber',
      detail: 'Provider-reported ready is not application health.',
    },
    {
      label: 'Accepted revision delivered',
      value: r.acceptedRevisionDelivered ? 'Yes — observed exact' : 'Not established',
      tone: r.acceptedRevisionDelivered ? 'green' : 'amber',
      detail: r.headline,
    },
  ]
  // Preview vs production discrepancy (PR #23): the newest preview
  // and the provider-established production pointer side by side,
  // each correlated against the accepted revision on its own. A
  // preview matching the accepted revision while production serves
  // another is exactly the discrepancy this stage must surface.
  const describeDeployment = (o: DeploymentObservation | undefined) =>
    o
      ? `${o.deploymentId} · ${o.state} · rev ${o.sourceRevision.sha?.slice(0, 7) ?? 'unknown'} · correlation ${correlateRevision(r.acceptedRevisionSha, o.sourceRevision.sha)}`
      : 'none observed'
  const latestPreview = vercel?.observations.find(
    (o) => o.environment.kind === 'preview',
  )
  const productionPointer = vercel?.currentProductionDeploymentId
    ? vercel.observations.find(
        (o) => o.deploymentId === vercel.currentProductionDeploymentId,
      )
    : undefined
  const previewExactProductionDifferent =
    latestPreview &&
    correlateRevision(r.acceptedRevisionSha, latestPreview.sourceRevision.sha) ===
      'exact' &&
    (!productionPointer ||
      correlateRevision(
        r.acceptedRevisionSha,
        productionPointer.sourceRevision.sha,
      ) !== 'exact')
  return (
    <section className="panel deployment-evidence-panel">
      <div className="panel-heading">
        <ShieldCheck size={15} />
        <h2>Deployment evidence</h2>
        <span className="small-tag amber" title={vercel ? 'Vercel read-only observation via the local bridge; no mutations, ready is not health' : 'Provider-neutral contract; no deployment provider connected yet'}>
          {obs ? obs.scope.provider : r.intendedScope ? r.intendedScope.provider : 'No provider'}
        </span>
      </div>
      <div className="deployment-dimensions">
        {rows.map((row) => (
          <div key={row.label} className="deployment-dimension">
            <span>{row.label}</span>
            <strong>
              <span className={`small-tag ${row.tone}`}>{row.value}</span>
            </strong>
            <small>{row.detail}</small>
          </div>
        ))}
      </div>
      {vercel && (
        <div className="deployment-dimensions">
          <div className="deployment-dimension">
            <span>Production pointer</span>
            <strong>
              <span className={`small-tag ${productionPointer ? 'purple' : 'amber'}`}>
                {vercel.productionPointer === 'provider-established'
                  ? describeDeployment(productionPointer)
                  : 'Unknown — provider did not establish one'}
              </span>
            </strong>
            <small>
              Only the provider targets.production pointer counts as
              currently serving; the latest ready deployment is never
              inferred to be serving.
            </small>
          </div>
          <div className="deployment-dimension">
            <span>Latest preview</span>
            <strong>
              <span className={`small-tag ${latestPreview ? 'purple' : 'amber'}`}>
                {describeDeployment(latestPreview)}
              </span>
            </strong>
            <small>Preview evidence is never production evidence.</small>
          </div>
          {previewExactProductionDifferent && (
            <p className="handoff-note deployment-note" role="alert">
              Discrepancy: the accepted revision is in preview, but
              production is not observed serving it.
            </p>
          )}
          {vercel.currentEvidenceIncomplete && (
            <p className="handoff-note deployment-note" role="status">
              Current deployment evidence incomplete — pointer,
              identity, or revision provenance not established is
              unknown, never success.
            </p>
          )}
          {vercel.historyTruncated && !vercel.currentEvidenceIncomplete && (
            <p className="handoff-note deployment-note" role="status">
              Deployment history truncated — older deployments were
              not observed; the current pointer above is unaffected.
            </p>
          )}
          {vercel.notes.map((note) => (
            <p key={note} className="handoff-note deployment-note">
              {note}
            </p>
          ))}
          {obs?.url && (
            <p className="handoff-note deployment-note">
              <a href={obs.url} target="_blank" rel="noreferrer noopener">
                Open deployment in Vercel
              </a>
            </p>
          )}
        </div>
      )}
      {r.notes.map((note) => (
        <p key={note} className="handoff-note deployment-note">
          {note}
        </p>
      ))}
      {canObserveVercel && onObserveVercel && (
        <div className="workflow-padding">
          <button
            type="button"
            className="secondary-btn full-width"
            disabled={vercelRunning}
            onClick={onObserveVercel}
          >
            {vercelRunning
              ? 'Observing Vercel…'
              : 'Observe Vercel deployments (read-only)'}
          </button>
          <p className="handoff-note">
            Read-only via the local bridge operator binding. No
            deploy, promotion, or mutation; ready is not application
            health.
          </p>
        </div>
      )}
    </section>
  )
}

const offerStatus = {
  recommended: { label: 'Recommended', style: 'green' },
  conditional: { label: 'Conditional', style: 'purple' },
  excluded: { label: 'Excluded', style: 'gray' },
} as const

function StackOffersPanel() {
  return (
    <section className="panel stack-offers-panel" aria-label="Free stack & deploy offers">
      <div className="panel-heading">
        <Boxes size={15} aria-hidden="true" />
        <h2>Free stack &amp; deploy offers</h2>
      </div>
      <div className="workflow-padding">
        <p className="stack-offers-note">
          Limits verified <time dateTime={STACK_OFFERS_VERIFIED_AT}>{STACK_OFFERS_VERIFIED_AT}</time>.
          {' '}Plans and terms can change; re-verify before deploying.
        </p>
        <ul className="stack-offers-list" role="list">
          {STACK_OFFERS.map((offer) => {
            const status = offerStatus[offer.status]
            return (
              <li key={offer.id} className="stack-offer-card" data-status={offer.status}>
                <div className="stack-offer-heading">
                  <h3>{offer.name}</h3>
                  <span className={`small-tag ${status.style}`}>{status.label}</span>
                </div>
                <p><strong>{offer.stack}</strong></p>
                <p>{offer.bestFor}</p>
                <ul className="stack-offer-limits">
                  {offer.limits.map((limit) => <li key={limit}>{limit}</li>)}
                </ul>
                <dl className="stack-offer-details">
                  <dt>Eligibility</dt>
                  <dd>{offer.eligibility}</dd>
                  <dt>Commercial</dt>
                  <dd>{offer.commercial}</dd>
                  <dt>Sleep</dt>
                  <dd>{offer.sleep}</dd>
                  <dt>Persistence</dt>
                  <dd>{offer.persistence}</dd>
                  <dt>Backup</dt>
                  <dd>{offer.backup}</dd>
                  <dt>Card</dt>
                  <dd>{offer.card}</dd>
                </dl>
                <p><strong>Official sources</strong> (open in a new tab)</p>
                <ul role="list">
                  {offer.sources.map((source) => {
                    const { hostname, pathname } = new URL(source)
                    const page = pathname.split('/').filter(Boolean).at(-1)
                    const label = offer.sources.length > 1 && page ? `${hostname} · ${page}` : hostname
                    return (
                      <li key={source}>
                        <a href={source} target="_blank" rel="noreferrer">{label}</a>
                      </li>
                    )
                  })}
                </ul>
              </li>
            )
          })}
        </ul>
      </div>
    </section>
  )
}

export function DeployWorkspace({
  project,
  template = 'clinic',
  screens = [],
  settings,
  branch,
  environment,
  setEnvironment,
  releases,
  publishing,
  published,
  checks,
  setChecks,
  requiredChecks,
  implementationEstablished = false,
  evidence,
  readyToRelease = false,
  writeHoldMessage = null,
  acceptedRevisionSha = null,
  deploymentObservations = [],
  deploymentScope = null,
  deploymentConnection = { state: 'unknown', sessionId: null, connectedAt: null },
  vercelObservation = null,
  canObserveVercel = false,
  vercelRunning = false,
  onObserveVercel,
  notify,
}: Common & {
  evidence?: { repoMatchRequired: boolean; label: string; bindingNote?: string | null }
  screens?: Screen[]
  settings: DesignSettings
  branch: string
  environment: string
  setEnvironment: (v: string) => void
  releases: Release[]
  publishing: boolean
  published: boolean
  checks: boolean[]
  setChecks: (index: number, checked: boolean) => void
  requiredChecks?: RequiredCheckMatrix
  implementationEstablished?: boolean
  /** Preflight gate result; deployment evidence never feeds it. */
  readyToRelease?: boolean
  writeHoldMessage?: string | null
  acceptedRevisionSha?: string | null
  /** Provider observations (PR #23 connector); empty until then. */
  deploymentObservations?: unknown[]
  /** Explicit provider project/target binding; null = unbound. */
  deploymentScope?: DeploymentScope | null
  deploymentConnection?: DeploymentConnection
  vercelObservation?: VercelObservationBundle | null
  canObserveVercel?: boolean
  vercelRunning?: boolean
  onObserveVercel?: () => void
}) {
  const isClinic = template === 'clinic'
  const [vars, setVars] = useStored(isClinic ? 'environment-vars' : projectKey('environment-vars', project), [
    { key: 'APP_NAME', value: project },
    ...(isClinic ? [{
      key: 'APP_URL',
      value: `https://${project.toLowerCase().replace(/\s/g, '')}.app`,
    }] : []),
    { key: 'NODE_ENV', value: 'production' },
  ])
  const [editing, setEditing] = useState(false)
  const [draftVars, setDraftVars] = useState(vars)
  const [release, setRelease] = useState<Release | null>(null)
  const [expand, setExpand] = useState(false)
  const latestRelease = releases[0]
  const deploymentReconciliation = reconcileDeployment({
    readyToRelease,
    releaseRecord: latestRelease
      ? {
          kind: isRecordedRelease(latestRelease) ? 'recorded' : 'simulated',
          version: latestRelease.version,
          environment: latestRelease.env,
          revisionSha: isRecordedRelease(latestRelease)
            ? latestRelease.metadata.commit?.sha ?? null
            : null,
        }
      : { kind: 'none', version: null, environment: null, revisionSha: null },
    // Current accepted revision only (Dot PR #22 P2): never fall
    // back to an old release record — that revision may no longer
    // be accepted, and the record is a separate dimension.
    acceptedRevisionSha,
    intendedEnvironment: environmentFromLabel(environment),
    intendedScope: deploymentScope,
    observations: deploymentObservations,
    connection: deploymentConnection,
  })
  const logs = publishing
    ? [
        'Preparing local release...',
        'Checking workspace configuration...',
        'Packaging preview screens...',
      ]
    : published
      ? [
          'Release preparation complete',
          'Application screens validated',
          'Configuration saved',
          'Release recorded locally — no hosted deployment',
        ]
      : [
          'Workspace connected',
          implementationEstablished
            ? 'Implementation established (agent-reported or manually attested)'
            : 'Implementation not established yet',
          requiredChecks?.summary ?? 'Required checks not established',
          'Awaiting release approval',
        ]
  const [screenId, setScreenId] = useState('')
  const previewScreens = isClinic && !screens.some((s) => s.starter) ? initialScreens : screens
  const screen = previewScreens.find((s) => s.id === screenId) ?? previewScreens[0]
  const starterCopy = screen ? starterCopyFor(previewScreens, screen) : undefined
  const starterScreenVisit = useMemo(() => ({}), [screen?.id, screen?.variant, branch, project])
  const preview = screen ? (
    <>
      {previewScreens !== initialScreens && previewScreens.length > 1 && (
        <select aria-label="Preview screen" value={screen.id} onChange={(e) => setScreenId(e.target.value)}>
          {previewScreens.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      )}
      <ScreenPreview
        template={template}
        screen={screen}
        project={project}
        settings={settings}
        navigate={(kind) => {
          setScreenId(previewScreens.find((s) => s.kind === kind)?.id ?? screen.id)
        }}
        starterCopyId={starterCopy?.[0].id}
        starterScreenVisit={starterScreenVisit}
        navigateVariant={(variant) => {
          const sibling = starterCopy?.find((s) => s.variant === variant)
          if (sibling) setScreenId(sibling.id)
        }}
      />
    </>
  ) : <NoPreviewScreens />
  return (
    <div className="workspace-grid deploy-grid">
      <div className="deploy-column">
        <section className="panel">
          <div className="panel-heading">
            <Globe2 size={15} />
            <h2>Environment</h2>
          </div>
          <div className="workflow-padding">
            <div className="environment-select">
              <i className="status-dot" />
              <select
                aria-label="Deployment environment"
                value={environment}
                onChange={(e) => setEnvironment(e.target.value)}
              >
                <option>Production</option>
                <option>Staging</option>
              </select>
              <ChevronDown size={13} />
            </div>
          </div>
        </section>
        <section className="panel">
          <div className="panel-heading">
            <GitBranch size={15} />
            <h2>Repository</h2>
          </div>
          <div className="workflow-padding">
            <div className="repo-link">
              <Github size={16} />
              <strong>Repository not observed</strong>
            </div>
            <div className="repo-branch">
              <GitBranch size={13} />
              {branch}
            </div>
          </div>
        </section>
        <section className="panel checklist-panel">
          <div className="panel-heading">
            <ListChecks size={15} />
            <h2>Preflight checklist</h2>
          </div>
          <div className="workflow-padding scope-list">
            {[
              'Implementation established (agent-reported or manually attested)',
              'Required checks established (build, typecheck, unit, UI)',
              'Environment configured',
              'Local storage initialized',
              'Release settings reviewed',
            ].map((s, i) => (
              <label key={s}>
                <input
                  type="checkbox"
                  checked={checks[i]}
                  disabled={i < 2}
                  title={
                    i < 2
                      ? 'Derived from Development / Testing state'
                      : undefined
                  }
                  onChange={(event) => setChecks(i, event.target.checked)}
                />
                {s}
              </label>
            ))}
            <p className="handoff-note" role="status">
              Manual attestations below are scoped to {environment} only —
              attesting here does not attest the other environment, and
              switching back restores this environment's own attestations.
            </p>
            {requiredChecks && (
              <p className="handoff-note" role="status">
                {requiredChecks.summary}
                {requiredChecks.unestablished.length
                  ? ' — missing or unestablished checks stay unchecked above; one passing command establishes only its own check.'
                  : '.'}{' '}
                Simulated progress and simulated checks never satisfy
                preflight.
              </p>
            )}
            {writeHoldMessage && <p className="handoff-note import-error" role="alert">{writeHoldMessage}</p>}
            {evidence?.repoMatchRequired && evidence.label !== 'Repo matched' && (
              <p className="handoff-note import-error" role="alert">
                Release gate blocked: bridge evidence is {evidence.label},
                not Repo matched. Reconnect the bridge on a clean tree at
                the reported commit, or explicitly return to manual mode
                in Development.
              </p>
            )}
            {evidence?.label === 'Repo matched' && evidence.bindingNote && (
              <p className="handoff-note" role="status">
                Evidence: Repo matched — {evidence.bindingNote}.
              </p>
            )}
            {evidence && !evidence.repoMatchRequired && (
              <p className="handoff-note">
                Evidence mode: manual — Agent reported is accepted.
              </p>
            )}
          </div>
        </section>
      </div>
      <div className="deploy-column">
        <StarterPreviewSession sessionKey={JSON.stringify([project, branch])}>
          <section className="panel deploy-preview">
            <div className="panel-heading">
              <h2>Deployment preview</h2>
              <IconButton
                icon={ExternalLink}
                label="Open deployment preview"
                disabled={!screen}
                size={14}
                className="push-right"
                onClick={() => setExpand(true)}
              />
            </div>
            <div className="deploy-preview-bed">
              <div className="preview-browser">
                <BrowserChrome />
                {preview}
              </div>
            </div>
          </section>
          {expand && (
            <Modal
              wide
              title="Deployment preview"
              subtitle={`${project} / ${environment}`}
              onClose={() => setExpand(false)}
            >
              <div className="expanded-canvas">
                <div className="preview-browser">
                  <BrowserChrome />
                  {preview}
                </div>
              </div>
            </Modal>
          )}
        </StarterPreviewSession>
        <section className="panel deploy-log">
          <div className="panel-heading">
            <SquareTerminal size={15} />
            <h2>Deployment log</h2>
            <span className="small-tag amber" title="Simulated log; provider observation is in Deployment evidence below">
              Simulated
            </span>
          </div>
          <div className="workflow-padding">
            {logs.map((l, i) => (
              <div className="log-line" key={l}>
                <Check size={12} />
                <time>
                  {published ? nowTime() : `14:${36 + Math.floor(i / 2)}`}
                </time>
                <span>{l}</span>
              </div>
            ))}
          </div>
        </section>
        <DeploymentEvidencePanel
          reconciliation={deploymentReconciliation}
          vercel={vercelObservation}
          canObserveVercel={canObserveVercel}
          vercelRunning={vercelRunning}
          onObserveVercel={onObserveVercel}
        />
      </div>
      <div className="deploy-column">
        <section className="panel">
          <div className="panel-heading">
            <Braces size={15} />
            <h2>Environment variables</h2>
            <IconButton
              icon={Pencil}
              label="Edit environment variables"
              size={13}
              className="push-right"
              onClick={() => {
                setDraftVars(vars.map((v) => ({ ...v })))
                setEditing(true)
              }}
            />
          </div>
          <div className="env-table">
            {vars.map((v) => (
              <div key={v.key}>
                <code>{v.key}</code>
                <span title={v.value}>{v.value}</span>
              </div>
            ))}
          </div>
        </section>
        <section className="panel release-panel">
          <div className="panel-heading">
            <Layers2 size={15} />
            <h2>Release history</h2>
            <button
              type="button"
              className="secondary-btn push-right"
              disabled={!releases.length}
              onClick={() => {
                const blob = new Blob(
                  [JSON.stringify(exportReleaseMetadata(project, releases), null, 2)],
                  { type: 'application/json' },
                )
                const url = URL.createObjectURL(blob)
                const link = document.createElement('a')
                link.href = url
                link.download = 'bikinpakeai-releases.v1.json'
                link.click()
                setTimeout(() => URL.revokeObjectURL(url), 1000)
                notify('Exported release metadata JSON')
              }}
            >
              Export metadata
            </button>
          </div>
          <p className="handoff-note">
            Recorded releases bind commit, ctx, evidence label, and preview
            status at record time. This is local metadata, not a hosted
            deployment; provider observation (when the bridge operator
            bound Vercel read-only) is separate evidence above.
          </p>
          {!releases.length && <p className="dp-empty">No releases yet.</p>}
          <div className="release-list">
            {releases.map((r, i) => (
              <button key={`${i}-${r.version}`} onClick={() => setRelease(r)}>
                <CircleCheck size={14} />
                <strong>{r.version}</strong>
                <span
                  className={`small-tag ${r.env === 'Production' ? 'green' : 'purple'}`}
                >
                  {r.env}
                </span>
                <span
                  className={`small-tag ${releaseLabel(r) === 'Repo matched' ? 'green' : releaseLabel(r) === 'Agent reported' ? 'purple' : 'amber'}`}
                  title={
                    isRecordedRelease(r)
                      ? 'Historical evidence claim from record time — not re-observed'
                      : 'Sample or legacy release — no evidence metadata'
                  }
                >
                  {releaseLabel(r)}
                </span>
                <small>{r.date}</small>
              </button>
            ))}
          </div>
        </section>
      </div>
      <StackOffersPanel />
      {editing && (
        <Modal
          title="Environment variables"
          subtitle="Configuration values for this local prototype. Do not enter production secrets."
          onClose={() => setEditing(false)}
        >
          <form
            className="modal-form"
            onSubmit={(e) => {
              e.preventDefault()
              setVars(draftVars)
              setEditing(false)
              notify('Environment configuration saved')
            }}
          >
            {draftVars.map((v, i) => (
              <label key={i} className="field">
                <span>{v.key}</span>
                <input
                  required
                  value={v.value}
                  onChange={(e) =>
                    setDraftVars((old) =>
                      old.map((x, n) =>
                        n === i ? { ...x, value: e.target.value } : x,
                      ),
                    )
                  }
                />
              </label>
            ))}
            <div className="modal-actions">
              <button className="primary-btn">Save variables</button>
            </div>
          </form>
        </Modal>
      )}
      {release && (
        <Modal
          title={`Release ${release.version}`}
          subtitle={`${release.env} environment · ${release.date}`}
          onClose={() => setRelease(null)}
        >
          <div className="release-details">
            <span className="soft-icon green-icon">
              <Rocket size={24} />
            </span>
            <h3>Release snapshot</h3>
            <p>
              {isClinic
                ? 'This release contains the clinic screens, booking journey, and workspace configuration.'
                : 'This release contains the project screens and workspace configuration.'}
            </p>
            <div className="review-details">
              <div>
                <span>Branch</span>
                <strong>{isRecordedRelease(release) ? release.metadata.branch : branch}</strong>
              </div>
              <div>
                <span>Environment</span>
                <strong>{release.env}</strong>
              </div>
              <div>
                <span>Version</span>
                <strong>{release.version}</strong>
              </div>
              <div>
                <span>Evidence</span>
                <strong>{releaseLabel(release)}</strong>
              </div>
              {isRecordedRelease(release) && (
                <>
                  <div>
                    <span>Commit</span>
                    <strong>{release.metadata.commit?.sha.slice(0, 12) ?? '—'}</strong>
                  </div>
                  <div>
                    <span>Context</span>
                    <strong>{release.metadata.ctxId ?? 'manual'}</strong>
                  </div>
                  <div>
                    <span>Agent</span>
                    <strong>{release.metadata.agent ?? '—'}</strong>
                  </div>
                  <div>
                    <span>Preview</span>
                    <strong>
                      {release.metadata.preview.label}
                      {release.metadata.preview.status
                        ? ` · HTTP ${release.metadata.preview.status}`
                        : ''}
                    </strong>
                  </div>
                  <div>
                    <span>Recorded</span>
                    <strong>{release.metadata.recordedAt}</strong>
                  </div>
                </>
              )}
            </div>
            {isRecordedRelease(release) ? (
              <p className="handoff-note">
                Historical claim recorded at {release.metadata.recordedAt} —
                not re-observed by this workspace.
              </p>
            ) : (
              <p className="handoff-note">
                Sample or legacy release — no evidence metadata was recorded.
              </p>
            )}
          </div>
        </Modal>
      )}
    </div>
  )
}
