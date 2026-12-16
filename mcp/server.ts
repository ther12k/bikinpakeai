// bikinpakeai MCP server (stdio, local, least-privilege).
// Control plane only: status, Plan->Tasks routing label, execution
// confirmation, handoff/result/evidence read. It never dispatches,
// spends, deploys, or writes outside the bound root (audit log only).
import { closeSync, existsSync, fstatSync, openSync, readFileSync, realpathSync, writeSync, constants } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { confirmExecution, isExecutionConfirmed, resolvePlanTasksModel, EXECUTION_STEPS, type ExecutionConfirmation, type ExecutionRequest } from '../src/routing'
import { parseResultJson, validateHandoff } from '../src/handoff-contract'

const ROOT = realpathSync(resolve(process.env.BIKINPAKEAI_MCP_ROOT || process.cwd()))
const TOKEN = process.env.BIKINPAKEAI_MCP_TOKEN || ''
const OPERATOR_CODE = process.env.BIKINPAKEAI_MCP_OPERATOR_CODE || ''
let authed = TOKEN === '' // no token configured = local stdio owner only; docs require token for shared setups
let confirmation: ExecutionConfirmation | null = null

function audit(tool: string, ok: boolean) {
  // Open the audit object itself O_NOFOLLOW: a planted symlink must
  // never redirect audit writes outside the bound root.
  try {
    const fd = openSync(join(ROOT, '.bikinpakeai-mcp-audit.jsonl'), constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW, 0o600)
    try { if (!fstatSync(fd).isFile()) return; writeSync(fd, JSON.stringify({ at: new Date().toISOString(), tool, ok }) + '\n') } finally { closeSync(fd) }
  } catch {}
}
function safeRead(name: string): string | null {
  const p = resolve(ROOT, name)
  if (p !== ROOT && !p.startsWith(ROOT + sep)) throw new Error('path escapes bound root')
  if (!existsSync(p)) return null
  const fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW)
  try { if (!fstatSync(fd).isFile()) throw new Error('not a regular file'); return readFileSync(fd, 'utf8') } finally { closeSync(fd) }
}
const TOOLS = [
  { name: 'project_status', description: 'Stage/evidence status from bound root handoff+result files (read-only)', inputSchema: { type: 'object', properties: {} } },
  { name: 'plan_tasks_route', description: 'Plan->Tasks model route: Sol primary, GLM fallback labeled. No live generation call; manual default.', inputSchema: { type: 'object', properties: { solAvailable: { type: 'boolean' } } } },
  { name: 'execution_confirm', description: 'Record explicit user confirmation for Design->Test (BYO harness/model or Luna). Requires confirmed=true from the user; cancel = never call / confirmed=false clears. Zero dispatch by this server.', inputSchema: { type: 'object', required: ['confirmed', 'project', 'runId', 'sessionId', 'harness', 'model', 'scope', 'steps', 'costRisk'], properties: { confirmed: { type: 'boolean' }, project: { type: 'string' }, runId: { type: 'string' }, sessionId: { type: 'string' }, harness: { type: 'string' }, model: { type: 'string' }, scope: { type: 'string' }, steps: { type: 'array', items: { type: 'string', enum: [...EXECUTION_STEPS] } }, costRisk: { type: 'string' }, operatorCode: { type: 'string', description: 'operator-set code, per confirmation, never stored' } } } },
  { name: 'execution_status', description: 'Check whether a request is still confirmed unchanged (change = re-confirm)', inputSchema: { type: 'object', required: ['project', 'runId', 'sessionId', 'harness', 'model', 'scope', 'steps', 'costRisk'], properties: { project: { type: 'string' }, runId: { type: 'string' }, sessionId: { type: 'string' }, harness: { type: 'string' }, model: { type: 'string' }, scope: { type: 'string' }, steps: { type: 'array', items: { type: 'string', enum: [...EXECUTION_STEPS] } }, costRisk: { type: 'string' } } } },
  { name: 'handoff_read', description: 'Read+validate bikinpakeai-handoff.v1.json in bound root', inputSchema: { type: 'object', properties: {} } },
  { name: 'result_read', description: 'Read+validate bikinpakeai-result.v1.json in bound root; agent-reported, not verified', inputSchema: { type: 'object', properties: {} } },
  { name: 'evidence_read', description: 'Evidence summary: result validation + confirmation binding, labels kept separate', inputSchema: { type: 'object', properties: {} } },
]
type Args = Record<string, unknown>
function reqStr(a: Args, k: string): string { const v = a[k]; if (typeof v !== 'string' || !v.trim()) throw new Error(`${k} must be a non-empty string`); return v }
function parseExecutionRequest(a: Args): ExecutionRequest {
  const steps = a.steps
  if (!Array.isArray(steps) || steps.length === 0 || steps.some((x) => !(EXECUTION_STEPS as readonly unknown[]).includes(x))) throw new Error('steps must be a non-empty subset of Design/Development/Testing')
  return { project: reqStr(a, 'project'), runId: reqStr(a, 'runId'), sessionId: reqStr(a, 'sessionId'), harness: reqStr(a, 'harness'), model: reqStr(a, 'model'), scope: reqStr(a, 'scope'), steps: steps as ExecutionRequest['steps'], costRisk: reqStr(a, 'costRisk') }
}
function callTool(name: string, args: Args): unknown {
  if (!authed) throw new Error('unauthorized: pass token in initialize params')
  switch (name) {
    case 'project_status': {
      const h = safeRead('bikinpakeai-handoff.v1.json'); const r = safeRead('bikinpakeai-result.v1.json')
      return { root: ROOT, handoff: h ? 'present' : 'absent', result: r ? 'present (agent-reported)' : 'absent', executionConfirmed: confirmation !== null, stages: ['Planning', 'Tasks', 'Design', 'Development', 'Testing', 'Deploy'] }
    }
    case 'plan_tasks_route': return { ...resolvePlanTasksModel(args.solAvailable !== false), generation: 'manual-default; no live Sol/GLM call by MCP server', stages: ['Planning', 'Tasks'] }
    case 'execution_confirm': {
      // Harness authentication is NOT operator consent. Confirmation
      // requires the operator code the operator set in their own
      // terminal env (trusted surface), presented per confirmation
      // and never stored/logged. Without it configured, MCP can
      // never record consent — use the app confirmation gate.
      const request = parseExecutionRequest(args) // validate first: invalid input leaves state unchanged
      if (args.confirmed === false) { confirmation = null; return { confirmed: false, dispatched: false, consent: 'declined', note: 'declined/cancelled: zero dispatch' } }
      if (args.confirmed !== true) throw new Error('confirmed must be boolean')
      if (!OPERATOR_CODE) throw new Error('operator consent unavailable via MCP: BIKINPAKEAI_MCP_OPERATOR_CODE not set by operator; use app confirmation gate')
      if (args.operatorCode !== OPERATOR_CODE) throw new Error('operator code mismatch: harness assertion is not operator consent')
      confirmation = confirmExecution(request)
      return { confirmed: true, dispatched: false, consent: 'operator-code', fingerprint: confirmation.fingerprint, harness: confirmation.harness, model: confirmation.model, steps: confirmation.steps, note: 'harness executes; bikinpakeai is control plane' }
    }
    case 'execution_status': return { confirmed: isExecutionConfirmed(confirmation, parseExecutionRequest(args)) }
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
    let msg: { id?: unknown; method?: string; params?: { token?: string; name?: string; arguments?: Args } }; try { msg = JSON.parse(line) } catch { continue }
    const reply = (result: unknown) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n')
    const fail = (message: string) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message } }) + '\n')
    try {
      if (msg.method === 'initialize') {
        if (TOKEN && msg.params?.token !== TOKEN) { authed = false; fail('unauthorized'); continue }
        authed = true
        reply({ protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'bikinpakeai', version: '0.1.0' } })
      } else if (msg.method === 'tools/list') reply({ tools: TOOLS })
      else if (msg.method === 'tools/call') {
        const name = String(msg.params?.name ?? '')
        try { const out = callTool(name, msg.params?.arguments ?? {}); audit(name, true); reply({ content: [{ type: 'text', text: JSON.stringify(out) }] }) }
        catch (e) { audit(String(name), false); fail(e instanceof Error ? e.message : String(e)) }
      } else if (msg.method === 'ping') reply({})
      else if (msg.id !== undefined) fail(`method not found ${msg.method}`)
    } catch (e) { fail(e instanceof Error ? e.message : String(e)) }
  }
})
