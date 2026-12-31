import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildHandoff } from '../src/handoff-contract'
import { applyResultImport } from '../src/result-import'
import { approvedIntentInput, resultForHandoff } from './fixtures/approved-intent'

async function rpc(root: string, token: string, msgs: unknown[]) {
  const proc = Bun.spawn(['bun', 'mcp/server.ts'], { cwd: join(import.meta.dir, '..'), env: { ...process.env, BIKINPAKEAI_MCP_ROOT: root, BIKINPAKEAI_MCP_TOKEN: token }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
  for (const m of msgs) proc.stdin.write(JSON.stringify(m) + '\n')
  await proc.stdin.end()
  const out = await new Response(proc.stdout).text()
  await proc.exited
  return out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
}
const req = { project: 'p', runId: 'run-1', sessionId: 's1', harness: 'Codex', model: 'user-model', scope: 'design-test', steps: ['Design', 'Development', 'Testing'], costRisk: 'user account' }

describe('mcp server', () => {
  test('auth, tools, confirm gate, routing, audit, evidence labels', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bpa-mcp-'))
    const bad = await rpc(root, 'secret', [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { token: 'wrong' } }, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'project_status', arguments: {} } }])
    expect(bad[0].error.message).toContain('unauthorized')
    expect(bad[1].error.message).toContain('unauthorized')
    const ok = await rpc(root, 'secret', [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { token: 'secret' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'plan_tasks_route', arguments: { solAvailable: false } } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'execution_confirm', arguments: { confirmed: false, ...req } } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'execution_confirm', arguments: { confirmed: true, ...req } } },
      { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'execution_status', arguments: { ...req, scope: 'changed' } } },
      { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'evidence_read', arguments: {} } },
      { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'execution_confirm', arguments: { confirmed: true, ...req } } },
      { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'execution_confirm', arguments: { confirmed: true, ...req, steps: ['Deploy'] } } },
      { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'execution_status', arguments: req } },
      { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'project_status', arguments: {} } },
      { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'evidence_read', arguments: {} } },
    ])
    const text = (i: number) => JSON.parse(ok[i].result.content[0].text)
    expect(ok[1].result.tools.map((t: { name: string }) => t.name)).toContain('execution_confirm')
    expect(text(2).label).toContain('GLM (fallback')
    expect(text(3)).toMatchObject({ harnessReportedConfirmed: false, operatorConsent: 'unknown-not-established-by-mcp', dispatched: false })
    expect(text(4)).toMatchObject({ harnessReportedConfirmed: true, operatorConsent: 'unknown-not-established-by-mcp', dispatched: false, model: 'user-model' })
    expect(text(5).harnessReportedConfirmed).toBe(false); expect(text(5).operatorConsent).toContain('unknown') // changed scope = re-confirm
    expect(text(6).locallyVerified).toContain('not established')
    expect(JSON.parse(ok[7].result.content[0].text).consent).toContain('advisory')
    expect(ok[8].error.message).toContain('steps')
    expect(text(9).harnessReportedConfirmed).toBe(true) // invalid attempts left state unchanged
    // Positive advisory record: present, but operator consent stays
    // unknown and no unqualified confirmed field leaks (Dot PR #29 P3).
    for (const i of [10, 11]) {
      expect(text(i)).toMatchObject({ advisoryRecordPresent: true, operatorConsent: 'unknown-not-established-by-mcp' })
      expect(text(i)).not.toHaveProperty('executionConfirmed')
      expect(text(i)).not.toHaveProperty('confirmed')
    }
    const audit = readFileSync(join(root, '.bikinpakeai-mcp-audit.jsonl'), 'utf8')
    expect(audit).toContain('execution_confirm')
    expect(audit).not.toContain('secret')
  })
  test('result read validates and labels agent-reported', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bpa-mcp-'))
    writeFileSync(join(root, 'bikinpakeai-result.v1.json'), '{"bogus":true}')
    const ok = await rpc(root, '', [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'result_read', arguments: {} } },
    ])
    const body = JSON.parse(ok[1].result.content[0].text)
    expect(body).toMatchObject({ present: true, valid: false, label: null, binding: 'invalid' })
  })
})

describe('mcp robustness', () => {
  test('non-object frame does not kill server; empty artifact present-invalid', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bpa-mcp-'))
    writeFileSync(join(root, 'bikinpakeai-result.v1.json'), '')
    const ok = await rpc(root, '', [null, 'x', { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, { jsonrpc: '2.0', id: 2, method: 'ping' }, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'project_status', arguments: {} } }])
    expect(ok).toHaveLength(3)
    expect(JSON.parse(ok[2].result.content[0].text).result).toBe('present-empty-invalid')
  })
})

describe('mcp protocol hardening', () => {
  test('id-less tools/call is a notification: no response, no state change; malformed handoff structured', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bpa-mcp-'))
    writeFileSync(join(root, 'bikinpakeai-handoff.v1.json'), '{truncated')
    const ok = await rpc(root, '', [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', method: 'tools/call', params: { name: 'execution_confirm', arguments: { confirmed: true, ...req } } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'project_status', arguments: {} } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'handoff_read', arguments: {} } },
    ])
    expect(ok).toHaveLength(3)
    expect(JSON.parse(ok[1].result.content[0].text).advisoryRecordPresent).toBe(false)
    expect(JSON.parse(ok[2].result.content[0].text)).toMatchObject({ present: true, valid: false })
  })
})

describe('mcp transport selection v3-first (shared with bridge)', () => {
  const call = async (root: string, name: string) => {
    const ok = await rpc(root, '', [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: {} } },
    ])
    return JSON.parse(ok[1].result.content[0].text)
  }
  test('v3 wins over legacy v1; empty v3 fails closed, never v1 fallback', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bpa-mcp-'))
    writeFileSync(join(root, 'bikinpakeai-result.v1.json'), '{"legacy":true}')
    writeFileSync(join(root, 'bikinpakeai-result.v3.json'), '{"current":true}')
    expect(await call(root, 'result_read')).toMatchObject({ present: true, valid: false, file: 'bikinpakeai-result.v3.json' })
    expect((await call(root, 'project_status')).resultFile).toBe('bikinpakeai-result.v3.json')
    writeFileSync(join(root, 'bikinpakeai-result.v3.json'), '')
    expect((await call(root, 'project_status')).result).toBe('present-empty-invalid')
    expect((await call(root, 'evidence_read')).resultFile).toBe('bikinpakeai-result.v3.json')
  })
  test('valid v3 result wins over valid v1: status/content from v3 (Dot PR #31 P3)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bpa-mcp-'))
    const v3 = readFileSync(join(import.meta.dir, '..', 'examples', 'bikinpakeai-result.v3.json'), 'utf8')
    const v1 = readFileSync(join(import.meta.dir, '..', 'examples', 'bikinpakeai-result.v1.json'), 'utf8')
    writeFileSync(join(root, 'bikinpakeai-result.v1.json'), v1)
    writeFileSync(join(root, 'bikinpakeai-result.v3.json'), v3)
    const read = await call(root, 'result_read')
    expect(read).toMatchObject({ present: true, valid: true, file: 'bikinpakeai-result.v3.json', errors: [] })
    expect(read.result.schemaVersion).toBe(3)
    expect(read.result.ctxId).toBe(JSON.parse(v3).ctxId)
    expect(read.result.ctxId).not.toBe(JSON.parse(v1).ctxId)
    expect(read.result.run.runId).toBe(JSON.parse(v3).run.runId)
    expect(await call(root, 'project_status')).toMatchObject({ result: 'present (agent-reported, unpaired)', resultFile: 'bikinpakeai-result.v3.json' })
    expect(await call(root, 'evidence_read')).toMatchObject({ binding: 'unpaired', agentReported: 'unpaired', historicalAgentReported: JSON.parse(v3).status })
  })
  test('valid v3 handoff wins over valid v1: content/status from v3 (Dot PR #32 P3)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bpa-mcp-'))
    const v3 = readFileSync(join(import.meta.dir, '..', 'examples', 'bikinpakeai-handoff.v3.json'), 'utf8')
    const v1 = readFileSync(join(import.meta.dir, '..', 'examples', 'bikinpakeai-handoff.v1.json'), 'utf8')
    writeFileSync(join(root, 'bikinpakeai-handoff.v1.json'), v1)
    writeFileSync(join(root, 'bikinpakeai-handoff.v3.json'), v3)
    const read = await call(root, 'handoff_read')
    expect(read).toMatchObject({ present: true, valid: true, file: 'bikinpakeai-handoff.v3.json', errors: [] })
    expect(read.handoff.schemaVersion).toBe(3)
    expect(read.handoff.ctxId).toBe(JSON.parse(v3).ctxId)
    expect(read.handoff.ctxId).not.toBe(JSON.parse(v1).ctxId)
    expect(read.handoff.run.runId).toBe(JSON.parse(v3).run.runId)
    expect(await call(root, 'project_status')).toMatchObject({ handoff: 'present', handoffFile: 'bikinpakeai-handoff.v3.json' })
  })
  test('legacy v1 read only when v3 absent (result + handoff)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bpa-mcp-'))
    writeFileSync(join(root, 'bikinpakeai-result.v1.json'), '{"legacy":true}')
    writeFileSync(join(root, 'bikinpakeai-handoff.v1.json'), '{truncated')
    expect(await call(root, 'result_read')).toMatchObject({ present: true, file: 'bikinpakeai-result.v1.json' })
    expect(await call(root, 'handoff_read')).toMatchObject({ present: true, valid: false, file: 'bikinpakeai-handoff.v1.json' })
  })
})

describe('mcp dangling v3 link fails closed', () => {
  test('broken v3 symlink + stale v1: refused v3, no legacy fallback', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bpa-mcp-'))
    writeFileSync(join(root, 'bikinpakeai-result.v1.json'), '{"legacy":true}')
    symlinkSync(join(root, 'gone.json'), join(root, 'bikinpakeai-result.v3.json'))
    const ok = await rpc(root, '', [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'result_read', arguments: {} } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'project_status', arguments: {} } },
    ])
    expect(JSON.parse(ok[1].result.content[0].text)).toMatchObject({ present: true, valid: false, file: 'bikinpakeai-result.v3.json' })
    expect(JSON.parse(ok[2].result.content[0].text)).toMatchObject({ result: 'present-refused', resultFile: 'bikinpakeai-result.v3.json' })
  })
})

describe('mcp pair binding (Astra P2)', () => {
  const call = async (root: string, name: string) => {
    const ok = await rpc(root, '', [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: {} } },
    ])
    return JSON.parse(ok[1].result.content[0].text)
  }
  test('stale result never current; matching pair is current', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bpa-mcp-'))
    const handoff = buildHandoff(approvedIntentInput)
    const result = resultForHandoff(handoff)
    writeFileSync(join(root, 'bikinpakeai-handoff.v3.json'), JSON.stringify(handoff))
    writeFileSync(join(root, 'bikinpakeai-result.v3.json'), JSON.stringify(result))
    const paired = await call(root, 'evidence_read')
    expect(paired.binding).toBe('current')
    expect(paired.agentReported).toBe(result.status)
    const mutated = { ...result, ctxId: 'ctx-stale000' }
    writeFileSync(join(root, 'bikinpakeai-result.v3.json'), JSON.stringify(mutated))
    const stale = await call(root, 'evidence_read')
    expect(stale.binding).toBe('stale')
    expect(stale.agentReported).toBe('stale')
    expect(stale.historicalAgentReported).toBe(result.status)
    expect((await call(root, 'result_read')).currentStatus).toBeNull()
  })
  test('matching run with a fabricated task never overlays app, CLI or MCP status', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bpa-mcp-'))
    const handoff = buildHandoff(approvedIntentInput)
    const result = resultForHandoff(handoff)
    result.tasks.push({ id: 'impl-99', status: 'done' })
    const handoffPath = join(root, 'bikinpakeai-handoff.v3.json')
    const resultPath = join(root, 'bikinpakeai-result.v3.json')
    const text = JSON.stringify(result)
    writeFileSync(handoffPath, JSON.stringify(handoff))
    writeFileSync(resultPath, text)
    const error = 'unknown task id "impl-99"'

    expect(applyResultImport({
      text, expectedCtxId: handoff.ctxId, expectedSpecDigest: handoff.run.specDigest,
      expectedRunId: handoff.run.runId, expectedHandoffDigest: handoff.run.handoffDigest,
      expectedBaseCommit: handoff.run.baseCommit, projectName: handoff.project.name,
      boardTaskIds: [], implementation: [false],
    })).toMatchObject({ ok: false, errors: [expect.stringContaining(error)] })

    const cli = (...args: string[]) => Bun.spawnSync(['bun', 'cli/cli.ts', ...args], { cwd: join(import.meta.dir, '..') })
    for (const args of [['status', root], ['task', 'next', root]]) {
      const rejected = cli(...args)
      expect(rejected.exitCode).toBe(2)
      expect(rejected.stderr.toString()).toContain(error)
    }
    for (const paths of [[root], [handoffPath, resultPath]]) {
      const rejected = cli('validate', ...paths)
      expect(rejected.exitCode).toBe(1)
      expect(rejected.stdout.toString()).toContain(error)
    }
    expect(await call(root, 'result_read')).toMatchObject({
      valid: true, binding: 'stale', bindingErrors: [expect.stringContaining(error)],
      currentStatus: null, historicalStatus: 'completed',
    })
    expect(await call(root, 'evidence_read')).toMatchObject({ binding: 'stale', agentReported: 'stale' })
  }, 20000)
  test('pre-intent v3 files stay readable but cannot establish current MCP evidence', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bpa-mcp-'))
    for (const name of ['bikinpakeai-handoff.v3.json', 'bikinpakeai-result.v3.json']) {
      writeFileSync(join(root, name), readFileSync(join(import.meta.dir, '..', 'examples', name)))
    }
    expect(await call(root, 'result_read')).toMatchObject({
      valid: true, binding: 'stale', currentStatus: null, historicalStatus: 'completed',
      bindingErrors: [expect.stringContaining('does not bind approved intent')],
    })
  })
  test('invalid result is invalid, not completed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bpa-mcp-'))
    writeFileSync(join(root, 'bikinpakeai-result.v3.json'), '{"bogus":true}')
    expect(await call(root, 'evidence_read')).toMatchObject({ binding: 'invalid', agentReported: 'invalid' })
    expect(await call(root, 'project_status')).toMatchObject({ result: 'present-invalid (invalid)', binding: 'invalid' })
    expect(await call(root, 'result_read')).toMatchObject({ valid: false, label: null, binding: 'invalid', currentStatus: null })
  })
})
