/**
 * Minimal MCP (JSON-RPC 2.0 over HTTP) client for the Context Engine.
 *
 * Authenticated with exactly the access token obtained in part 1 — there is no
 * second credential anywhere in this app.
 */

export type McpFailureKind =
  | 'unauthorized' // 401 — token expired or revoked; send the person back through sign-in
  | 'forbidden' // this role may not use this tool; degrade the panel
  | 'not_found' // tool does not exist on this engine version
  | 'rpc' // some other JSON-RPC error
  | 'transport' // network / protocol level failure

export class McpError extends Error {
  kind: McpFailureKind
  code?: number
  data?: unknown

  constructor(kind: McpFailureKind, message: string, code?: number, data?: unknown) {
    super(message)
    this.name = 'McpError'
    this.kind = kind
    this.code = code
    this.data = data
  }
}

const PROTOCOL_VERSION = '2025-06-18'

interface JsonRpcResponse {
  jsonrpc: '2.0'
  id?: number | string | null
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

/** Per-isolate memo of the MCP session id (if the engine issues one). */
const sessionIds = new Map<string, string>()

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Some MCP servers answer JSON-RPC over `text/event-stream`, some over plain
 * JSON. Accept both, and pull the first frame that carries a JSON-RPC envelope.
 */
async function readEnvelope(response: Response): Promise<JsonRpcResponse> {
  const contentType = response.headers.get('content-type') ?? ''
  const body = await response.text()

  if (!contentType.includes('text/event-stream')) {
    try {
      return JSON.parse(body) as JsonRpcResponse
    } catch {
      throw new McpError('transport', `Engine returned non-JSON body: ${body.slice(0, 300)}`)
    }
  }

  for (const chunk of body.split(/\r?\n\r?\n/)) {
    const data = chunk
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('')
    if (!data) continue
    try {
      const parsed = JSON.parse(data) as JsonRpcResponse
      if (parsed && parsed.jsonrpc === '2.0') return parsed
    } catch {
      // keep scanning
    }
  }
  throw new McpError('transport', 'Engine event stream contained no JSON-RPC envelope')
}

const DENIAL_PATTERN = /\b(scope|forbidden|permission|not allowed|denied|unauthori[sz]ed|insufficient)\b/i

function classifyRpcError(error: { code: number; message: string; data?: unknown }): McpError {
  const blob = `${error.message} ${JSON.stringify(error.data ?? '')}`

  if (error.code === -32601 || /unknown tool|method not found|no such tool/i.test(blob)) {
    return new McpError('not_found', error.message, error.code, error.data)
  }
  if (error.code === 401 || error.code === -32001 || /token (expired|revoked)|invalid_token/i.test(blob)) {
    return new McpError('unauthorized', error.message, error.code, error.data)
  }
  if (error.code === 403 || DENIAL_PATTERN.test(blob)) {
    return new McpError('forbidden', error.message, error.code, error.data)
  }
  return new McpError('rpc', error.message, error.code, error.data)
}

let nextId = 1

async function post(
  env: Env,
  accessToken: string,
  payload: Record<string, unknown>,
  sessionKey: string,
): Promise<Response> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    // Superset of what the engine may answer with; harmless if it always
    // replies with plain JSON.
    Accept: 'application/json, text/event-stream',
    'MCP-Protocol-Version': PROTOCOL_VERSION,
  }
  const sid = sessionIds.get(sessionKey)
  if (sid) headers['Mcp-Session-Id'] = sid

  let response: Response
  try {
    response = await fetch(env.MCP_ENDPOINT, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    })
  } catch (cause) {
    throw new McpError('transport', `Could not reach the engine: ${(cause as Error).message}`)
  }

  const issued = response.headers.get('mcp-session-id')
  if (issued) sessionIds.set(sessionKey, issued)

  return response
}

/**
 * Best-effort MCP handshake. A strict MCP server requires it before any other
 * call; the simpler HTTP JSON-RPC shape does not have it at all. Either way a
 * failure here must not stop us from making the real call.
 */
async function ensureInitialized(env: Env, accessToken: string, sessionKey: string): Promise<void> {
  if (sessionIds.has(sessionKey)) return
  try {
    const response = await post(
      env,
      accessToken,
      {
        jsonrpc: '2.0',
        id: nextId++,
        method: 'initialize',
        params: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'task-board', version: '1.0.0' },
        },
      },
      sessionKey,
    )
    if (response.status === 401) return // surfaced properly by the real call
    if (!response.ok) return
    await readEnvelope(response)
    if (!sessionIds.has(sessionKey)) sessionIds.set(sessionKey, '')
    await post(
      env,
      accessToken,
      { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
      sessionKey,
    ).catch(() => undefined)
  } catch {
    // Engine does not do the handshake — carry on.
  }
}

export async function rpc(
  env: Env,
  accessToken: string,
  method: string,
  params?: Record<string, unknown>,
): Promise<unknown> {
  const sessionKey = await sha256Hex(accessToken)
  if (method !== 'initialize') await ensureInitialized(env, accessToken, sessionKey)

  const response = await post(
    env,
    accessToken,
    { jsonrpc: '2.0', id: nextId++, method, ...(params ? { params } : {}) },
    sessionKey,
  )

  if (response.status === 401 || response.status === 403) {
    // Carry a slice of the body: a 403 from the engine is a scope denial, but a
    // 403 from something in front of it is a network problem wearing the same
    // status code, and telling them apart from the message matters.
    const detail = (await response.text().catch(() => '')).slice(0, 300)
    if (response.status === 401) {
      sessionIds.delete(sessionKey)
      throw new McpError('unauthorized', `The engine rejected the access token (401). ${detail}`.trim(), 401)
    }
    throw new McpError('forbidden', `Refused by the engine (403). ${detail}`.trim(), 403)
  }
  if (response.status === 404 && sessionIds.get(sessionKey)) {
    // Expired MCP session — drop it so the next attempt re-initializes.
    sessionIds.delete(sessionKey)
  }
  if (!response.ok && response.status !== 200) {
    const body = await response.text()
    throw new McpError(
      'transport',
      `Engine responded ${response.status}: ${body.slice(0, 300)}`,
      response.status,
    )
  }

  const envelope = await readEnvelope(response)
  if (envelope.error) throw classifyRpcError(envelope.error)
  return envelope.result
}

/* ------------------------------------------------------------------ */
/* Caching                                                             */
/* ------------------------------------------------------------------ */

/** Small per-isolate cache in front of the D1 one, for burst renders. */
const memory = new Map<string, { value: unknown; expiresAt: number }>()

/**
 * Keys are `<token hash>:<call hash>`. The token hash leads so that two people
 * signed into this app never share a cached read, and so a write can drop one
 * person's whole namespace by prefix.
 */
async function cacheKey(accessToken: string, method: string, params: unknown): Promise<string> {
  const token = await sha256Hex(accessToken)
  const call = await sha256Hex(`${method}|${JSON.stringify(params ?? null)}`)
  return `${token}:${call}`
}

async function cacheGet(env: Env, key: string): Promise<{ hit: boolean; value?: unknown }> {
  const now = Date.now()
  const local = memory.get(key)
  if (local && local.expiresAt > now) return { hit: true, value: local.value }
  if (local) memory.delete(key)

  const row = await env.DB.prepare('SELECT value, expires_at FROM mcp_cache WHERE key = ?')
    .bind(key)
    .first<{ value: string; expires_at: number }>()
  if (!row || row.expires_at <= now) return { hit: false }

  const value = JSON.parse(row.value) as unknown
  memory.set(key, { value, expiresAt: row.expires_at })
  return { hit: true, value }
}

async function cachePut(env: Env, key: string, value: unknown, ttlMs: number): Promise<void> {
  const expiresAt = Date.now() + ttlMs
  memory.set(key, { value, expiresAt })
  await env.DB.prepare(
    'INSERT INTO mcp_cache (key, value, expires_at) VALUES (?, ?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at',
  )
    .bind(key, JSON.stringify(value), expiresAt)
    .run()
}

export async function sweepCache(env: Env): Promise<void> {
  await env.DB.prepare('DELETE FROM mcp_cache WHERE expires_at <= ?').bind(Date.now()).run()
}

/**
 * Drop every cached read held for this token. Called after a write so the next
 * render reflects what the engine now holds rather than what it held a minute
 * ago. Writes are rare, so wiping the namespace beats tracking dependencies.
 */
export async function invalidateForToken(env: Env, accessToken: string): Promise<void> {
  const prefix = `${await sha256Hex(accessToken)}:`
  for (const key of memory.keys()) if (key.startsWith(prefix)) memory.delete(key)
  await env.DB.prepare('DELETE FROM mcp_cache WHERE key LIKE ?').bind(`${prefix}%`).run()
}

export interface CallOptions {
  /** milliseconds; 0 disables caching for this call */
  ttlMs?: number
  /** skip the cache and refill it */
  refresh?: boolean
}

async function cachedRpc(
  env: Env,
  accessToken: string,
  method: string,
  params: Record<string, unknown> | undefined,
  options: CallOptions,
): Promise<{ result: unknown; cached: boolean }> {
  const ttl = options.ttlMs ?? 0
  if (ttl <= 0) return { result: await rpc(env, accessToken, method, params), cached: false }

  const key = await cacheKey(accessToken, method, params)
  if (!options.refresh) {
    const hit = await cacheGet(env, key)
    if (hit.hit) return { result: hit.value, cached: true }
  }
  const result = await rpc(env, accessToken, method, params)
  await cachePut(env, key, result, ttl)
  return { result, cached: false }
}

/* ------------------------------------------------------------------ */
/* The three things this app actually calls                            */
/* ------------------------------------------------------------------ */

export const TTL = {
  probe: 5 * 60 * 1000,
  tools: 10 * 60 * 1000,
  call: 60 * 1000,
}

/**
 * `probe-tool` reports the abilities THIS token actually holds. The engine
 * bounds every token by the signed-in person's role, so the requested scopes
 * are not necessarily the granted ones — the UI is built from this list.
 */
export function probe(env: Env, accessToken: string, options: CallOptions = {}) {
  return cachedRpc(
    env,
    accessToken,
    'tools/call',
    { name: 'probe-tool', arguments: {} },
    { ttlMs: TTL.probe, ...options },
  )
}

/** Tool names are discovered, never hard-coded. */
export function listTools(env: Env, accessToken: string, options: CallOptions = {}) {
  return cachedRpc(env, accessToken, 'tools/list', undefined, { ttlMs: TTL.tools, ...options })
}

export function callTool(
  env: Env,
  accessToken: string,
  name: string,
  args: Record<string, unknown>,
  options: CallOptions = {},
) {
  return cachedRpc(
    env,
    accessToken,
    'tools/call',
    { name, arguments: args },
    { ttlMs: TTL.call, ...options },
  )
}
