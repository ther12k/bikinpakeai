import { describe, expect, test } from 'bun:test'
import {
  capturePublishRequest,
  createPublishOwner,
  invalidatePublishOwner,
  setupPublishOwner,
  createReleaseRecord,
  currentRecordedRelease,
  decideRecordRelease,
  exportReleaseMetadata,
  isRecordedRelease,
  nextReleaseVersion,
  releaseLabel,
  validateReleaseMetadata,
  type Release,
} from '../src/release-metadata'
import { resultId, type RepoState } from '../src/bridge-evidence'
import { isValidStoredEntry } from '../src/project-snapshot'
import type { PreviewProbe } from '../src/preview-probe'
import type { ImportedResult } from '../src/result-import'

const HEAD = 'a'.repeat(40)
const result = {
  ctxId: 'ctx-12345678',
  agent: { name: 'Pi' },
  status: 'completed',
  commit: { sha: HEAD, branch: 'main' },
  changedFiles: [],
  importedAt: '2026-12-15T00:00:00.000Z',
} as unknown as ImportedResult
const probe: PreviewProbe = {
  url: 'http://127.0.0.1:5173/',
  finalUrl: 'http://127.0.0.1:5173/',
  reachable: true,
  status: 200,
  title: 'App',
  contentType: 'text/html',
  redirects: 0,
  latencyMs: 5,
  checkedAt: '2026-12-15T00:00:00.000Z',
  repoHead: HEAD,
  branch: 'main',
  dirty: false,
}
const recorded = () =>
  createReleaseRecord({
    version: 'v0.4.1',
    env: 'Production',
    project: 'Demo',
    branch: 'main',
    result,
    evidenceLabel: 'Repo matched',
    repoMatchRequired: true,
    previewProbe: probe,
    repoHead: HEAD,
    now: new Date('2026-12-15T01:00:00.000Z'),
  })

describe('release metadata record', () => {
  test('binds commit, ctx, label, preview, timestamp', () => {
    const r = recorded()
    expect(isRecordedRelease(r)).toBe(true)
    expect(releaseLabel(r)).toBe('Repo matched')
    expect(r.metadata).toMatchObject({
      source: 'evidence',
      project: 'Demo',
      ctxId: 'ctx-12345678',
      commit: { sha: HEAD, branch: 'main' },
      agent: 'Pi',
      resultStatus: 'completed',
      evidenceLabel: 'Repo matched',
      repoMatchRequired: true,
      recordedAt: '2026-12-15T01:00:00.000Z',
      preview: {
        label: 'Preview reachable',
        status: 200,
        repoHead: HEAD,
      },
    })
  })
  test('manual record: no result, not probed, label stays honest', () => {
    const r = createReleaseRecord({
      version: 'v0.4.1',
      env: 'Staging',
      project: 'Demo',
      branch: 'main',
      result: null,
      evidenceLabel: 'Simulated',
      repoMatchRequired: false,
      previewProbe: null,
      repoHead: null,
    })
    expect(r.metadata).toMatchObject({
      ctxId: null,
      commit: null,
      evidenceLabel: 'Simulated',
      preview: { label: 'Not probed', status: null },
    })
  })
  test('offline probe recorded as Preview offline, never reachable', () => {
    const r = createReleaseRecord({
      version: 'v0.4.1',
      env: 'Production',
      project: 'Demo',
      branch: 'main',
      result,
      evidenceLabel: 'Agent reported',
      repoMatchRequired: false,
      previewProbe: { ...probe, reachable: false, status: 500 },
      repoHead: HEAD,
    })
    expect(r.metadata?.preview.label).toBe('Preview offline')
  })
  test('legacy/sample rows stay Simulated and export separately', () => {
    const legacy: Release = { version: 'v0.4.0', env: 'Production', date: 'Today' }
    expect(isRecordedRelease(legacy)).toBe(false)
    expect(releaseLabel(legacy)).toBe('Simulated')
    const out = exportReleaseMetadata('Demo', [recorded(), legacy])
    expect(out.schema).toBe('bikinpakeai-release-metadata.v1')
    expect(out.releases).toHaveLength(1)
    expect(out.releases[0].commit?.sha).toBe(HEAD)
    expect(out.simulated).toEqual([{ ...legacy, label: 'Simulated' }])
  })
})

describe('release record flow decision', () => {
  const repo = (over: Partial<RepoState> = {}): RepoState => ({
    repoName: 'demo', repoId: 'repo-1', branch: 'main', head: HEAD,
    dirty: false, changedFiles: [], observedAt: '2026-12-15T00:00:00.000Z', ...over,
  })
  const request = (over = {}) =>
    capturePublishRequest({
      project: 'Demo', env: 'Production', branch: 'main', ctxId: 'ctx-12345678',
      result, evidenceLabel: 'Repo matched', repoMatchRequired: true,
      previewProbe: probe, deployReady: true, ...over,
    })
  // Result reports no changed files; the fresh observed run diff is
  // empty to match (PR #17 S1b).
  const emptyDiff = {
    files: [], totalFiles: 0, additions: 0, deletions: 0, truncated: false,
  }
  const current = {
    project: 'Demo', env: 'Production', branch: 'main',
    ctxId: 'ctx-12345678', resultId: resultId(result),
    deployReady: true, repoMatchRequired: true,
  }
  test('strict records only on fresh matching observation', () => {
    expect(decideRecordRelease({ request: request(), current, freshRepo: repo(), freshDiff: emptyDiff }))
      .toEqual({ ok: true, evidenceLabel: 'Repo matched' })
    // Cached label is not enough: no fresh observation, dirty, HEAD moved.
    expect(decideRecordRelease({ request: request(), current, freshRepo: null, freshDiff: null }).ok).toBe(false)
    expect(decideRecordRelease({ request: request(), current, freshRepo: repo({ dirty: true, changedFiles: [{ path: 'x', status: 'modified' }] }), freshDiff: emptyDiff }).ok).toBe(false)
    expect(decideRecordRelease({ request: request(), current, freshRepo: repo({ head: 'b'.repeat(40) }), freshDiff: emptyDiff }).ok).toBe(false)
    // PR #17 S1b: fresh observed diff must re-verify reported files;
    // unavailable (null) or mismatched diff fails closed.
    expect(decideRecordRelease({ request: request(), current, freshRepo: repo(), freshDiff: null }).ok).toBe(false)
    expect(decideRecordRelease({
      request: request(), current, freshRepo: repo(),
      freshDiff: {
        files: [{ path: 'src/other.ts', additions: 1, deletions: 0, binary: false }],
        totalFiles: 1, additions: 1, deletions: 0, truncated: false,
      },
    }).ok).toBe(false)
  })
  test('strict release held on count-only evidence; complete path set under truncated display records', () => {
    // Result reports two files; fresh diff display is truncated.
    const twoFiles = {
      ...result,
      changedFiles: [
        { path: 'src/a.ts', change: 'modified' },
        { path: 'src/b.ts', change: 'added' },
      ],
    } as unknown as ImportedResult
    const req = request({ result: twoFiles })
    const cur = { ...current, resultId: resultId(twoFiles) }
    const visible = [{ path: 'src/a.ts', additions: 1, deletions: 0, binary: false }]
    // Count-only (visible subset + count agree, no complete set):
    // partial match, but strict release is HELD (Dot PR #17 P2).
    const held = decideRecordRelease({
      request: req, current: cur, freshRepo: repo(),
      freshDiff: {
        files: visible, totalFiles: 2, additions: 2, deletions: 0,
        truncated: true,
      },
    })
    expect(held.ok).toBe(false)
    if (!held.ok) expect(held.reason).toContain('count-only')
    // Same-count visible mismatch fails the fresh match outright.
    expect(decideRecordRelease({
      request: req, current: cur, freshRepo: repo(),
      freshDiff: {
        files: [{ path: 'src/evil.ts', additions: 1, deletions: 0, binary: false }],
        totalFiles: 2, additions: 2, deletions: 0, truncated: true,
      },
    }).ok).toBe(false)
    // Truncated display WITH complete path set: fully re-verified.
    expect(decideRecordRelease({
      request: req, current: cur, freshRepo: repo(),
      freshDiff: {
        files: visible, paths: ['src/a.ts', 'src/b.ts'],
        totalFiles: 2, additions: 2, deletions: 0, truncated: true,
      },
    })).toEqual({ ok: true, evidenceLabel: 'Repo matched' })
  })
  test('identity drift since click aborts', () => {
    for (const drift of [
      { env: 'Staging' }, { branch: 'feat/x' }, { ctxId: 'ctx-87654321' },
      { resultId: 'run-other' }, { project: 'Other' },
    ])
      expect(decideRecordRelease({ request: request(), current: { ...current, ...drift }, freshRepo: repo(), freshDiff: emptyDiff }).ok).toBe(false)
    expect(decideRecordRelease({ request: request({ deployReady: false }), current, freshRepo: repo(), freshDiff: emptyDiff }).ok).toBe(false)
  })
  test('fresh observation must match recorded repository; newer run aborts', () => {
    const bound = request({
      activeRunId: 'run-a',
      expectedBinding: { repositoryId: 'repo-1', baseCommit: null },
    })
    expect(decideRecordRelease({
      request: bound,
      current: { ...current, activeRunId: 'run-a' },
      freshRepo: repo(),
      freshDiff: emptyDiff,
    }).ok).toBe(true)
    // Same HEAD in a different repository is not the exported repo.
    expect(decideRecordRelease({
      request: bound,
      current: { ...current, activeRunId: 'run-a' },
      freshRepo: repo({ repoId: 'repo-2' }),
      freshDiff: emptyDiff,
    }).ok).toBe(false)
    // Exporting run B during the publish await supersedes the capture.
    expect(decideRecordRelease({
      request: bound,
      current: { ...current, activeRunId: 'run-b' },
      freshRepo: repo(),
      freshDiff: emptyDiff,
    }).ok).toBe(false)
  })
  test('manual request records without bridge', () => {
    const manual = capturePublishRequest({
      project: 'Demo', env: 'Staging', branch: 'main', ctxId: 'ctx-12345678',
      result: null, evidenceLabel: 'Simulated', repoMatchRequired: false,
      previewProbe: null, deployReady: true,
    })
    expect(decideRecordRelease({
      request: manual,
      current: { ...current, env: 'Staging', resultId: null, repoMatchRequired: false },
      freshRepo: null,
      freshDiff: null,
    })).toEqual({ ok: true, evidenceLabel: 'Simulated' })
  })
  test('post-await gate drift aborts: preflight lost, manual-to-strict', () => {
    expect(decideRecordRelease({ request: request(), current: { ...current, deployReady: false }, freshRepo: repo(), freshDiff: emptyDiff }).ok).toBe(false)
    const manual = capturePublishRequest({
      project: 'Demo', env: 'Production', branch: 'main', ctxId: 'ctx-12345678',
      result, evidenceLabel: 'Agent reported', repoMatchRequired: false,
      previewProbe: null, deployReady: true,
    })
    // Bridge connected during refresh: strict now required, abort.
    expect(decideRecordRelease({ request: manual, current, freshRepo: repo(), freshDiff: emptyDiff }).ok).toBe(false)
  })
  test('expired run dropped at click records Simulated and round-trips', () => {
    const req = capturePublishRequest({
      project: 'Demo', env: 'Production', branch: 'main', ctxId: 'ctx-87654321',
      result: null, evidenceLabel: 'Agent reported', repoMatchRequired: false,
      previewProbe: probe, deployReady: true,
    })
    expect(req.evidenceLabel).toBe('Simulated')
    const r = createReleaseRecord({
      version: 'v0.4.1', env: req.env, project: req.project, branch: req.branch,
      result: req.result, evidenceLabel: req.evidenceLabel,
      repoMatchRequired: req.repoMatchRequired, previewProbe: req.previewProbe,
      repoHead: HEAD,
    })
    expect(r.metadata?.evidenceLabel).toBe('Simulated')
    expect(validateReleaseMetadata(r.metadata)).toBe(true)
    expect(isValidStoredEntry('releases', [r])).toBe(true)
  })
  test('project switch during delayed refresh cancels old owner record', () => {
    const ownerA = createPublishOwner('Demo')
    const reqA = capturePublishRequest({
      owner: ownerA,
      project: 'Demo', env: 'Production', branch: 'main', ctxId: 'ctx-12345678',
      result, evidenceLabel: 'Repo matched', repoMatchRequired: true,
      previewProbe: probe, deployReady: true,
    })
    // Switch to project B remounts Workspace: A unmount invalidates.
    invalidatePublishOwner(ownerA)
    const ownerB = createPublishOwner('Other')
    expect(ownerB.cancelled).toBe(false)
    // Delayed A continuation must not persist release/approval for A.
    expect(decideRecordRelease({ request: reqA, current, freshRepo: repo(), freshDiff: emptyDiff }).ok).toBe(false)
    // B's own request is unaffected.
    const reqB = capturePublishRequest({
      owner: ownerB,
      project: 'Other', env: 'Production', branch: 'main', ctxId: 'ctx-12345678',
      result, evidenceLabel: 'Repo matched', repoMatchRequired: true,
      previewProbe: probe, deployReady: true,
    })
    expect(decideRecordRelease({
      request: reqB,
      current: { ...current, project: 'Other' },
      freshRepo: repo(),
      freshDiff: emptyDiff,
    }).ok).toBe(true)
  })
  test('StrictMode setup/cleanup/setup: fresh owner, old request stays cancelled', () => {
    const holder = { current: createPublishOwner('Demo') }
    const cleanup1 = setupPublishOwner(holder, 'Demo')
    const owner1 = holder.current
    const req1 = capturePublishRequest({
      owner: owner1,
      project: 'Demo', env: 'Production', branch: 'main', ctxId: 'ctx-12345678',
      result, evidenceLabel: 'Repo matched', repoMatchRequired: true,
      previewProbe: probe, deployReady: true,
    })
    cleanup1() // StrictMode simulated unmount
    const cleanup2 = setupPublishOwner(holder, 'Demo') // replay setup
    expect(holder.current).not.toBe(owner1)
    expect(holder.current.cancelled).toBe(false)
    // Request captured under first setup remains cancelled.
    expect(decideRecordRelease({ request: req1, current, freshRepo: repo(), freshDiff: emptyDiff }).ok).toBe(false)
    // Publish after replay uses fresh owner and records.
    const req2 = capturePublishRequest({
      owner: holder.current,
      project: 'Demo', env: 'Production', branch: 'main', ctxId: 'ctx-12345678',
      result, evidenceLabel: 'Repo matched', repoMatchRequired: true,
      previewProbe: probe, deployReady: true,
    })
    expect(decideRecordRelease({ request: req2, current, freshRepo: repo(), freshDiff: emptyDiff }).ok).toBe(true)
    cleanup2() // real unmount
    expect(decideRecordRelease({ request: req2, current, freshRepo: repo(), freshDiff: emptyDiff }).ok).toBe(false)
  })
  test('version allocation never collides with imported history', () => {
    expect(nextReleaseVersion([])).toBe('v0.4.1')
    expect(nextReleaseVersion([
      { version: 'v0.4.9', env: 'Production', date: 'x' },
      { version: 'v0.4.2', env: 'Staging', date: 'x' },
    ])).toBe('v0.4.10')
  })
})

describe('release metadata snapshot validation', () => {
  test('complete metadata valid, partial metadata rejected, legacy valid', () => {
    expect(isValidStoredEntry('releases', [recorded()])).toBe(true)
    expect(
      isValidStoredEntry('releases', [
        { version: 'v1', env: 'Production', date: 'Today' },
      ]),
    ).toBe(true)
    const partial = recorded()
    // @ts-expect-error deliberately corrupt metadata
    partial.metadata = { source: 'evidence', evidenceLabel: 'Repo matched' }
    expect(isValidStoredEntry('releases', [partial])).toBe(false)
    const badLabel = recorded()
    // @ts-expect-error deliberately corrupt label
    badLabel.metadata.evidenceLabel = 'Locally verified'
    expect(isValidStoredEntry('releases', [badLabel])).toBe(false)
    // Cross-field: Repo matched without commit/ctx is rejected.
    const noCommit = recorded()
    noCommit.metadata!.commit = null
    expect(validateReleaseMetadata(noCommit.metadata)).toBe(false)
    const noCtx = recorded()
    noCtx.metadata!.ctxId = null
    expect(validateReleaseMetadata(noCtx.metadata)).toBe(false)
    // Preview label without status/timestamp, and raw URL, rejected.
    const barePreview = recorded()
    // @ts-expect-error deliberately incomplete preview
    barePreview.metadata!.preview = { label: 'Preview reachable' }
    expect(validateReleaseMetadata(barePreview.metadata)).toBe(false)
    const withUrl = recorded()
    // @ts-expect-error raw URL must never be stored
    withUrl.metadata!.preview.url = 'http://127.0.0.1:5173/'
    expect(validateReleaseMetadata(withUrl.metadata)).toBe(false)
    expect(JSON.stringify(exportReleaseMetadata('Demo', [recorded()]))).not.toContain('127.0.0.1')
  })
})

describe('currentRecordedRelease currency (Astra P1)', () => {
  const staging = () => createReleaseRecord({ version: 'v0.4.2', env: 'Staging', project: 'Demo', branch: 'main', result, evidenceLabel: 'Repo matched', repoMatchRequired: true, previewProbe: probe, repoHead: HEAD, now: new Date('2026-12-15T02:00:00.000Z') })
  test('staging record never implies production; matching identity is current', () => {
    const releases = [staging()]
    expect(currentRecordedRelease(releases, { env: 'Production', branch: 'main', ctxId: result.ctxId })).toBeNull()
    expect(currentRecordedRelease(releases, { env: 'Staging', branch: 'main', ctxId: result.ctxId })?.version).toBe('v0.4.2')
  })
  test('branch or spec drift and legacy rows are history only', () => {
    const releases = [staging(), { version: 'v0.4.1', env: 'Staging', date: '2026-12-14' }]
    expect(currentRecordedRelease(releases, { env: 'Staging', branch: 'feature', ctxId: result.ctxId })).toBeNull()
    expect(currentRecordedRelease(releases, { env: 'Staging', branch: 'main', ctxId: 'ctx-other' })).toBeNull()
    expect(currentRecordedRelease([releases[1]], { env: 'Staging', branch: 'main', ctxId: result.ctxId })).toBeNull()
  })
})

describe('same-spec renewal supersedes release currency (Dot PR51 P2)', () => {
  test('new runId or revision makes prior record historical', () => {
    const v3result = { ...result, schemaVersion: 3, run: { runId: 'run-aaa' } } as unknown as ImportedResult
    const rec = createReleaseRecord({ version: 'v0.4.3', env: 'Production', project: 'Demo', branch: 'main', result: v3result, evidenceLabel: 'Repo matched', repoMatchRequired: true, previewProbe: probe, repoHead: HEAD, now: new Date('2026-12-15T03:00:00.000Z') })
    expect(rec.metadata?.runId).toBe('run-aaa')
    expect(currentRecordedRelease([rec], { env: 'Production', branch: 'main', ctxId: result.ctxId, runId: 'run-aaa', commitSha: HEAD })).not.toBeNull()
    expect(currentRecordedRelease([rec], { env: 'Production', branch: 'main', ctxId: result.ctxId, runId: 'run-bbb', commitSha: HEAD })).toBeNull()
    expect(currentRecordedRelease([rec], { env: 'Production', branch: 'main', ctxId: result.ctxId, runId: 'run-aaa', commitSha: 'b'.repeat(40) })).toBeNull()
  })
})

test('committed record is historical after same-run uncommitted result (Dot delta P2)', () => {
  const v3result = { ...result, schemaVersion: 3, run: { runId: 'run-aaa' } } as unknown as ImportedResult
  const rec = createReleaseRecord({ version: 'v0.4.4', env: 'Production', project: 'Demo', branch: 'main', result: v3result, evidenceLabel: 'Repo matched', repoMatchRequired: true, previewProbe: probe, repoHead: HEAD, now: new Date('2026-12-15T04:00:00.000Z') })
  expect(currentRecordedRelease([rec], { env: 'Production', branch: 'main', ctxId: result.ctxId, runId: 'run-aaa', commitSha: null })).toBeNull()
})
