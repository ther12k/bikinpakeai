// bikinpakeai MCP server (stdio, local, least-privilege).
// Control plane only: status, Plan->Tasks routing label, execution
// confirmation, handoff/result/evidence read. It never dispatches,
// spends, deploys, or writes outside the bound root (audit log only).
import { appendFileSync, existsSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { confirmExecution, isExecutionConfirmed, resolvePlanTasksModel, EXECUTION_STEPS, type ExecutionConfirmation, type ExecutionRequest } from '../src/routing'
import { parseResultJson, validateHandoff } from '../src/handoff-contract'

const ROOT = realpathSync(resolve(process.env.BIKINPAKEAI_MCP_ROOT || process.cwd()))
const TOKEN = process.env.BIKINPAKEAI_MCP_TOKEN || ''
let authed = TOKEN === '' // no token configured = local stdio owner only; docs require token for shared setups
let confirmation: ExecutionConfirmation | null = null

function audit(tool: string, ok: boolean) {
  try { appendFileSync(join(ROOT, '.bikinpakeai-mcp-audit.jsonl'), JSON.stringify({ at: new Date().toISOString(), tool, ok }) + '\n') } catch {}
}
function safeRead(name: string): string | null {
  const p = resolve(ROOT, name)
  if (p !== ROOT && !p.startsWith(ROOT + sep)) throw new Error('path escapes bound root')
  if (!existsSync(p)) return null
  const real = realpathSync(p)
  if (real !== ROOT && !real.startsWith(ROOT + sep)) throw new Error('symlink escapes bound root')
  return readFileSync(real, 'utf8')
}
const TOOLS = [
  { name: 'project_status', description: 'Stage/evidence status from bound root handoff+result files (read-only)', inputSchema: { type: 'object', properties: {} } },
  { name: 'plan_tasks_route', description: 'Plan->Tasks model route: Sol primary, GLM fallback labeled. No live generation call; manual default.', inputSchema: { type: 'object', properties: { solAvailable: { type: 'boolean' } } } },
  { name: 'execution_confirm', description: 'Record explicit user confirmation for Design->Test (BYO harness/model or Luna). Requires confirmed=true from the user; cancel = never call / confirmed=false clears. Zero dispatch by this server.', inputSchema: { type: 'object', required: ['confirmed', 'project', 'runId', 'sessionId', 'harness', 'model', 'scope', 'steps', 'costRisk'], properties: { confirmed: { type: 'boolean' }, project: { type: 'string' }, runId: { type: 'string' }, sessionId: { type: 'string' }, harness: { type: 'string' }, model: { type: 'string' }, scope: { type: 'string' }, steps: { type: 'array', items: { type: 'string', enum: [...EXECUTION_STEPS] } }, costRisk: { type: 'string' } } } },
  { name: 'execution_status', description: 'Check whether a request is still confirmed unchanged (change = re-confirm)', inputSchema: { type: 'object', required: ['project', 'runId', 'sessionId', 'harness', 'model', 'scope', 'steps', 'costRisk'], properties: {} } },
  { name: 'handoff_read', description: 'Read+validate bikinpakeai-handoff.v1.json in bound root', inputSchema: { type: 'object', properties: {} } },
  { name: 'result_read', description: 'Read+validate bikinpakeai-result.v1.json in bound root; agent-reported, not verified', inputSchema: { type: 'object', properties: {} } },
  { name: 'evidence_read', description: 'Evidence summary: result validation + confirmation binding, labels kept separate', inputSchema: { type: 'object', properties: {} } },
]
function callTool(name: string, args: any): unknown {
  if (!authed) throw new Error('unauthorized: pass token in initialize params')
  switch (name) {
    case 'project_status': {
      const h = safeRead('bikinpakeai-handoff.v1.json'); const r = safeRead('bikinpakeai-result.v1.json')
      return { root: ROOT, handoff: h ? 'present' : 'absent', result: r ? 'present (agent-reported)' : 'absent', executionConfirmed: confirmation !== null, stages: ['Planning', 'Tasks', 'Design', 'Development', 'Testing', 'Deploy'] }
    }
    case 'plan_tasks_route': return { ...resolvePlanTasksModel(args?.solAvailable !== false), generation: 'manual-default; no live Sol/GLM call by MCP server', stages: ['Planning', 'Tasks'] }
    case 'execution_confirm': {
      if (args?.confirmed !== true) { confirmation = null; return { confirmed: false, dispatched: false, note: 'declined/cancelled: zero dispatch' } }
      confirmation = confirmExecution(args as ExecutionRequest)
      return { confirmed: true, dispatched: false, fingerprint: confirmation.fingerprint, harness: confirmation.harness, model: confirmation.model, steps: confirmation.steps, note: 'harness executes; bikinpakeai is control plane' }
    }
    case 'execution_status': return { confirmed: isExecutionConfirmed(confirmation, args as ExecutionRequest) }
    case 'handoff_read': { const t = safeRead('bikinpakeai-handoff.v1.json'); if (!t) return { present: false }; const v = validateHandoff(JSON.parse(t)); return { present: true, valid: v.ok, errors: v.ok ? [] : v.errors, handoff: v.ok ? v.value : undefined } }
    case 'result_read': { const t = safeRead('bikinpakeai-result.v1.json'); if (!t) return { present: false }; const v = parseResultJson(t); return { present: true, valid: v.ok, label: 'Agent reported', errors: v.ok ? [] : v.errors, result: v.ok ? v.value : undefined } }
    case 'evidence_read': { const t = safeRead('bikinpakeai-result.v1.json'); const v = t ? parseResultJson(t) : null; return { agentReported: v?.ok ? v.value.status : 'absent/invalid', locallyVerified: 'not established by MCP read', githubObserved: 'not established by MCP read', deployment: 'not established by MCP read', executionConfirmed: confirmation !== null } }
    default: throw new Error(`unknown tool ${name}`)
  }
}
let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk: string) => {
  buf += chunk
  let i: number
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
    if (!line) continue
    let msg: any; try { msg = JSON.parse(line) } catch { continue }
    const reply = (result: unknown) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n')
    const fail = (message: string) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message } }) + '\n')
    try {
      if (msg.method === 'initialize') {
        if (TOKEN && msg.params?.token !== TOKEN) { authed = false; fail('unauthorized'); continue }
        authed = true
        reply({ protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'bikinpakeai', version: '0.1.0' } })
      } else if (msg.method === 'tools/list') reply({ tools: TOOLS })
      else if (msg.method === 'tools/call') {
        const name = msg.params?.name
        try { const out = callTool(name, msg.params?.arguments ?? {}); audit(name, true); reply({ content: [{ type: 'text', text: JSON.stringify(out) }] }) }
        catch (e) { audit(String(name), false); fail(e instanceof Error ? e.message : String(e)) }
      } else if (msg.method === 'ping') reply({})
      else if (msg.id !== undefined) fail(`method not found ${msg.method}`)
    } catch (e) { fail(e instanceof Error ? e.message : String(e)) }
  }
})
