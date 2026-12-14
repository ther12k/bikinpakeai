import { describe, expect, test } from 'bun:test'
import {
  canRecordRelease,
  createReleaseRecord,
  exportReleaseMetadata,
  isRecordedRelease,
  releaseLabel,
  type Release,
} from '../src/release-metadata'
import { isValidStoredEntry } from '../src/project-snapshot'
import type { PreviewProbe } from '../src/preview-probe'
import type { ImportedResult } from '../src/result-import'

const HEAD = 'a'.repeat(40)
const result = {
  ctxId: 'ctx-12345678',
  agent: { name: 'Pi' },
  status: 'completed',
  commit: { sha: HEAD, branch: 'main' },
} as ImportedResult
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
        url: 'http://127.0.0.1:5173/',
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
      preview: { label: 'Not probed', url: null, status: null },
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

describe('release record gate', () => {
  test('strict records only on Repo matched; manual always allowed', () => {
    expect(canRecordRelease({ repoMatchRequired: true, evidenceLabel: 'Repo matched' })).toBe(true)
    expect(canRecordRelease({ repoMatchRequired: true, evidenceLabel: 'Agent reported' })).toBe(false)
    expect(canRecordRelease({ repoMatchRequired: true, evidenceLabel: 'Simulated' })).toBe(false)
    expect(canRecordRelease({ repoMatchRequired: false, evidenceLabel: 'Agent reported' })).toBe(true)
    expect(canRecordRelease({ repoMatchRequired: false, evidenceLabel: 'Simulated' })).toBe(true)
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
  })
})
