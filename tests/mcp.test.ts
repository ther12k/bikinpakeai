import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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
    expect(body).toMatchObject({ present: true, valid: false, label: 'Agent reported' })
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
