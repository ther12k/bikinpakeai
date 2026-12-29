// bikinpakeai MCP server (stdio, local, least-privilege).
// Control plane only: status, Plan->Tasks routing label, execution
// confirmation, handoff/result/evidence read. It never dispatches,
// spends, deploys, or writes outside the bound root (audit log only).
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync, writeSync, constants } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { confirmExecution, isExecutionConfirmed, resolvePlanTasksModel, EXECUTION_STEPS, type ExecutionConfirmation, type ExecutionRequest } from '../src/routing'
import { parseResultJson, validateHandoff, classifyPair, pickTransportFile, RESULT_FILENAMES, HANDOFF_FILENAMES } from '../src/handoff-contract'

const ROOT = realpathSync(resolve(process.env.BIKINPAKEAI_MCP_ROOT || process.cwd()))
const TOKEN = process.env.BIKINPAKEAI_MCP_TOKEN || ''
let authed = TOKEN === '' // no token configured = local stdio owner only; docs require token for shared setups
let confirmation: ExecutionConfirmation | null = null

function audit(tool: string, ok: boolean) { tool = TOOLS.some((t) => t.name === tool) ? tool : 'unknown'
  // Open the audit object itself O_NOFOLLOW: a planted symlink must
  // never redirect audit writes outside the bound root.
  try {
    const fd = openSync(join(ROOT, '.bikinpakeai-mcp-audit.jsonl'), constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600)
    try { if (!fstatSync(fd).isFile()) return; writeSync(fd, JSON.stringify({ at: new Date().toISOString(), tool, ok }) + '\n') } finally { closeSync(fd) }
  } catch {}
}
function safeRead(name: string): string | null {
  const p = resolve(ROOT, name)
  if (p !== ROOT && !p.startsWith(ROOT + sep)) throw new Error('path escapes bound root')
  // lstat (not existsSync): a dangling symlink is present-but-refused,
  // never absent — legacy fallback must not surface behind it (Dot R1 P2).
  try { lstatSync(p) } catch (e) { if ((e as { code?: string }).code === 'ENOENT') return null; throw e }
  const fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try { if (!fstatSync(fd).isFile()) throw new Error('not a regular file'); return readFileSync(fd, 'utf8') } finally { closeSync(fd) }
}
type TransportRead = { name: string; text: string | null; exists: boolean; refused: boolean }
function readTransport(names: readonly [string, string]): TransportRead {
  const read = (name: string): TransportRead => {
    try { const text = safeRead(name); return { name, text, exists: text !== null, refused: false } }
    catch { return { name, text: null, exists: false, refused: true } } // symlink/non-regular: present-but-refused, fail closed
  }
  const v3 = read(names[0])
  if (v3.exists || v3.refused) return v3 // lazy: legacy read only if v3 conclusively absent
  return pickTransportFile([v3, read(names[1])])
}
const readResult = () => readTransport(RESULT_FILENAMES)
const readHandoff = () => readTransport(HANDOFF_FILENAMES)
const TOOLS = [
  { name: 'project_status', description: 'Stage/evidence status from bound root handoff+result files (read-only)', inputSchema: { type: 'object', properties: {} } },
  { name: 'plan_tasks_route', description: 'Plan->Tasks model route: Sol primary, GLM fallback labeled. No live generation call; manual default.', inputSchema: { type: 'object', properties: { solAvailable: { type: 'boolean' } } } },
  { name: 'execution_confirm', description: 'ADVISORY mirror of a harness-asserted Design->Test confirmation. NOT operator consent and NOT a dispatch gate; real consent = app confirmation gate/trusted UI. Zero dispatch by this server.', inputSchema: { type: 'object', required: ['confirmed', 'project', 'runId', 'sessionId', 'harness', 'model', 'scope', 'steps', 'costRisk'], properties: { confirmed: { type: 'boolean' }, project: { type: 'string' }, runId: { type: 'string' }, sessionId: { type: 'string' }, harness: { type: 'string' }, model: { type: 'string' }, scope: { type: 'string' }, steps: { type: 'array', items: { type: 'string', enum: [...EXECUTION_STEPS] } }, costRisk: { type: 'string' } } } },
  { name: 'execution_status', description: 'Check whether a request is still confirmed unchanged (change = re-confirm)', inputSchema: { type: 'object', required: ['project', 'runId', 'sessionId', 'harness', 'model', 'scope', 'steps', 'costRisk'], properties: { project: { type: 'string' }, runId: { type: 'string' }, sessionId: { type: 'string' }, harness: { type: 'string' }, model: { type: 'string' }, scope: { type: 'string' }, steps: { type: 'array', items: { type: 'string', enum: [...EXECUTION_STEPS] } }, costRisk: { type: 'string' } } } },
  { name: 'handoff_read', description: 'Read+validate bikinpakeai-handoff.v3.json (legacy v1 only when v3 absent) in bound root', inputSchema: { type: 'object', properties: {} } },
  { name: 'result_read', description: 'Read+validate bikinpakeai-result.v3.json (legacy v1 only when v3 absent) in bound root; agent-reported, not verified', inputSchema: { type: 'object', properties: {} } },
  { name: 'evidence_read', description: 'Evidence summary: result validation + advisory record presence (not binding), labels kept separate', inputSchema: { type: 'object', properties: {} } },
]

function pairBinding() {
  const h = readHandoff(); const r = readResult()
  const invalid: string[] = []
  let handoff = null; let result = null
  if (h.refused) invalid.push('handoff refused: not a regular file')
  else if (h.exists) {
    try { const v = validateHandoff(JSON.parse(h.text ?? '')); if (v.ok) handoff = v.value; else invalid.push(...v.errors.map((e) => `handoff: ${e}`)) }
    catch { invalid.push('handoff: invalid JSON') }
  }
  if (r.refused) invalid.push('result refused: not a regular file')
  else if (r.exists) {
    const v = parseResultJson(r.text ?? '')
    if (v.ok) result = v.value; else invalid.push(...v.errors.map((e) => `result: ${e}`))
  }
  return { h, r, handoff, result, binding: classifyPair({ handoff, result, invalidErrors: invalid }) }
}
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
      const pair0 = pairBinding(); const h = pair0.h; const r = pair0.r
      const state = (t: TransportRead) => t.refused ? 'present-refused' : !t.exists ? 'absent' : t.text === '' ? 'present-empty-invalid' : 'present'
      const pair = pair0; return { root: ROOT, handoff: state(h), handoffFile: h.name, result: pair.result ? `present (agent-reported, ${pair.binding.status})` : state(r) === 'present' ? `present-invalid (${pair.binding.status})` : state(r), resultFile: r.name, binding: pair.binding.status, bindingErrors: pair.binding.errors, advisoryRecordPresent: confirmation !== null, operatorConsent: 'unknown-not-established-by-mcp', stages: ['Planning', 'Tasks', 'Design', 'Development', 'Testing', 'Deploy'] }
    }
    case 'plan_tasks_route': return { ...resolvePlanTasksModel(args.solAvailable !== false), generation: 'manual-default; no live Sol/GLM call by MCP server', stages: ['Planning', 'Tasks'] }
    case 'execution_confirm': {
      // Advisory only: a reusable operator code presented by the
      // harness is NOT exact operator approval of these bytes and
      // NOT a consent gate. Real consent is the app confirmation
      // gate / trusted operator UI; this record only mirrors a
      // harness-asserted confirmation for status/evidence.
      const request = parseExecutionRequest(args)
      if (args.confirmed === false) { confirmation = null; return { harnessReportedConfirmed: false, operatorConsent: 'unknown-not-established-by-mcp', dispatched: false, consent: 'declined-advisory', note: 'declined/cancelled: zero dispatch' } }
      if (args.confirmed !== true) throw new Error('confirmed must be boolean')
      confirmation = confirmExecution(request)
      return { harnessReportedConfirmed: true, operatorConsent: 'unknown-not-established-by-mcp', dispatched: false, consent: 'advisory-harness-asserted; app gate required for dispatch', fingerprint: confirmation.fingerprint, harness: confirmation.harness, model: confirmation.model, steps: confirmation.steps, note: 'harness executes; bikinpakeai is control plane' }
    }
    case 'execution_status': return { harnessReportedConfirmed: isExecutionConfirmed(confirmation, parseExecutionRequest(args)), operatorConsent: 'unknown-not-established-by-mcp' }
    case 'handoff_read': { const r = readHandoff(); if (!r.exists && !r.refused) return { present: false, file: r.name }; if (r.refused || r.text === null) return { present: true, valid: false, file: r.name, errors: ['refused: not a regular file'] }; let parsed: unknown; try { parsed = JSON.parse(r.text) } catch { return { present: true, valid: false, file: r.name, errors: ['invalid JSON'] } } const v = validateHandoff(parsed); return { present: true, valid: v.ok, file: r.name, errors: v.ok ? [] : v.errors, handoff: v.ok ? v.value : undefined } }
    case 'result_read': { const pair = pairBinding(); const r = pair.r; if (!r.exists && !r.refused) return { present: false, file: r.name, label: null, binding: pair.binding.status, bindingErrors: pair.binding.errors, currentStatus: null, historicalStatus: null }; if (r.refused || r.text === null) return { present: true, valid: false, file: r.name, label: null, binding: pair.binding.status, bindingErrors: pair.binding.errors, currentStatus: null, historicalStatus: null, errors: ['refused: not a regular file'] }; const v = parseResultJson(r.text); return { present: true, valid: v.ok, file: r.name, label: v.ok ? 'Agent reported' : null, binding: pair.binding.status, bindingErrors: pair.binding.errors, currentStatus: pair.binding.status === 'current' && v.ok ? v.value.status : null, historicalStatus: v.ok ? v.value.status : null, errors: v.ok ? [] : v.errors, result: v.ok ? v.value : undefined } }
    case 'evidence_read': { const pair = pairBinding(); const current = pair.binding.status === 'current'; return { resultFile: pair.r.name, handoffFile: pair.h.name, binding: pair.binding.status, bindingErrors: pair.binding.errors, agentReported: current && pair.result ? pair.result.status : pair.binding.status, historicalAgentReported: pair.result ? pair.result.status : 'absent/invalid', locallyVerified: 'not established by MCP read', githubObserved: 'not established by MCP read', deployment: 'not established by MCP read', advisoryRecordPresent: confirmation !== null, operatorConsent: 'unknown-not-established-by-mcp' } }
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
    let msg: { id?: unknown; method?: string; params?: { token?: string; name?: string; arguments?: Args } }; try { const parsed: unknown = JSON.parse(line); if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue; msg = parsed as typeof msg } catch { continue }
    if (msg.id === undefined) continue // notification: never respond, never invoke tools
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
