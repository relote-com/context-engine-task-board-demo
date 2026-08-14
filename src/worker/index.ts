import { Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'

import {
  SCOPES,
  appBaseUrl,
  completeAuth,
  redirectUri as computeRedirectUri,
  refresh as refreshTokens,
  startAuth,
} from './oidc'
import { McpError, TTL, callTool, invalidateForToken, listTools, probe, sweepCache } from './mcp'
import { readTaskBoard, setTaskDone } from './tasks'
import {
  createSession,
  deleteSession,
  getOrCreateBoard,
  getSession,
  newId,
  ownsCard,
  ownsList,
  readBoard,
  reindex,
  saveAuthState,
  takeAuthState,
  updateSessionTokens,
  upsertUser,
  type SessionRow,
  type UserRow,
} from './db'

const SESSION_COOKIE = 'tb_session'
/** Refresh a little before the engine would start rejecting the token. */
const REFRESH_SKEW_SECONDS = 60

type Vars = { session: SessionRow; user: UserRow }

const app = new Hono<{ Bindings: Env; Variables: Vars }>()

/* ------------------------------------------------------------------ */
/* Sign-in                                                             */
/* ------------------------------------------------------------------ */

function isSecure(request: Request): boolean {
  return new URL(request.url).protocol === 'https:'
}

app.get('/auth/login', async (c) => {
  const returnTo = c.req.query('return_to') ?? '/'

  try {
    const auth = await startAuth(c.env, c.req.raw)

    await saveAuthState(c.env.DB, {
      state: auth.state,
      nonce: auth.nonce,
      codeVerifier: auth.codeVerifier,
      redirectUri: auth.redirectUri,
      // Only same-origin paths, so this cannot be used as an open redirect.
      returnTo: returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/',
    })

    return c.redirect(auth.authorizationUrl, 302)
  } catch (error) {
    // Discovery or configuration failed — show it on the sign-in screen rather
    // than dumping a JSON error page in the browser.
    const message = error instanceof Error ? error.message : String(error)
    console.error('could not start sign-in', message)
    return c.redirect(`/?auth_error=${encodeURIComponent(`Could not start sign-in: ${message}`)}`, 302)
  }
})

app.get('/auth/callback', async (c) => {
  const url = new URL(c.req.url)

  const engineError = url.searchParams.get('error')
  if (engineError) {
    const description = url.searchParams.get('error_description') ?? ''
    return c.redirect(`/?auth_error=${encodeURIComponent(`${engineError}: ${description}`)}`, 302)
  }

  const state = url.searchParams.get('state')
  if (!state) return c.redirect('/?auth_error=missing_state', 302)

  const stored = await takeAuthState(c.env.DB, state)
  if (!stored) return c.redirect('/?auth_error=unknown_or_expired_state', 302)

  // Verify against the redirect_uri we actually used to start the flow.
  const currentUrl = new URL(stored.redirect_uri)
  currentUrl.search = url.search

  try {
    const result = await completeAuth(c.env, currentUrl, {
      state: stored.state,
      nonce: stored.nonce,
      codeVerifier: stored.code_verifier,
    })

    const user = await upsertUser(c.env.DB, result.sub, result.name, result.email)
    await getOrCreateBoard(c.env.DB, user.id)

    const sessionId = await createSession(c.env.DB, user.id, {
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      expiresAt: result.expiresAt,
      scope: result.scope,
    })

    setCookie(c, SESSION_COOKIE, sessionId, {
      httpOnly: true,
      secure: isSecure(c.req.raw),
      sameSite: 'Lax',
      path: '/',
      maxAge: 14 * 24 * 60 * 60,
    })

    c.executionCtx.waitUntil(sweepCache(c.env).catch(() => undefined))
    return c.redirect(stored.return_to || '/', 302)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('sign-in failed', message)
    return c.redirect(`/?auth_error=${encodeURIComponent(message)}`, 302)
  }
})

app.post('/auth/logout', async (c) => {
  const sessionId = getCookie(c, SESSION_COOKIE)
  if (sessionId) await deleteSession(c.env.DB, sessionId)
  deleteCookie(c, SESSION_COOKIE, { path: '/' })
  return c.json({ ok: true })
})

/* ------------------------------------------------------------------ */
/* Session middleware                                                  */
/* ------------------------------------------------------------------ */

async function resolveSession(env: Env, sessionId: string | undefined) {
  if (!sessionId) return null
  const found = await getSession(env.DB, sessionId)
  if (!found) return null

  const { session, user } = found
  const expiring =
    session.token_expires_at !== null &&
    session.token_expires_at - REFRESH_SKEW_SECONDS <= Math.floor(Date.now() / 1000)

  if (expiring) {
    if (!session.refresh_token) return null
    try {
      const refreshed = await refreshTokens(env, session.refresh_token)
      await updateSessionTokens(env.DB, session.id, refreshed)
      session.access_token = refreshed.accessToken
      session.refresh_token = refreshed.refreshToken
      session.token_expires_at = refreshed.expiresAt
      if (refreshed.scope) session.granted_scope = refreshed.scope
    } catch {
      // Refresh failed — treat as signed out rather than showing an empty board.
      await deleteSession(env.DB, session.id)
      return null
    }
  }

  return { session, user }
}

app.use('/api/*', async (c, next) => {
  if (c.req.path === '/api/me') return next()
  const resolved = await resolveSession(c.env, getCookie(c, SESSION_COOKIE))
  if (!resolved) {
    deleteCookie(c, SESSION_COOKIE, { path: '/' })
    return c.json({ error: 'reauth', message: 'Sign in again to continue.' }, 401)
  }
  c.set('session', resolved.session)
  c.set('user', resolved.user)
  return next()
})

app.get('/api/me', async (c) => {
  const resolved = await resolveSession(c.env, getCookie(c, SESSION_COOKIE))
  if (!resolved) {
    return c.json({
      authenticated: false,
      signInUrl: '/auth/login',
      requestedScopes: SCOPES,
      redirectUri: computeRedirectUri(c.env, c.req.raw),
    })
  }
  return c.json({
    authenticated: true,
    user: {
      id: resolved.user.id,
      sub: resolved.user.sub,
      name: resolved.user.name,
      email: resolved.user.email,
    },
    requestedScopes: SCOPES,
    grantedScopes: resolved.session.granted_scope,
    appBaseUrl: appBaseUrl(c.env, c.req.raw),
  })
})

/* ------------------------------------------------------------------ */
/* Board (local data)                                                  */
/* ------------------------------------------------------------------ */

app.get('/api/board', async (c) => c.json(await readBoard(c.env.DB, c.get('user').id)))

app.post('/api/lists', async (c) => {
  const user = c.get('user')
  const { title } = await c.req.json<{ title?: string }>()
  const clean = (title ?? '').trim()
  if (!clean) return c.json({ error: 'title is required' }, 400)

  const board = await getOrCreateBoard(c.env.DB, user.id)
  const max = await c.env.DB.prepare('SELECT MAX(position) AS m FROM lists WHERE board_id = ?')
    .bind(board.id)
    .first<{ m: number | null }>()

  await c.env.DB.prepare('INSERT INTO lists (id, board_id, title, position) VALUES (?, ?, ?, ?)')
    .bind(newId('l_'), board.id, clean.slice(0, 120), (max?.m ?? -1) + 1)
    .run()

  return c.json(await readBoard(c.env.DB, user.id))
})

app.patch('/api/lists/:id', async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')
  if (!(await ownsList(c.env.DB, user.id, id))) return c.json({ error: 'not found' }, 404)

  const { title } = await c.req.json<{ title?: string }>()
  if (typeof title === 'string' && title.trim()) {
    await c.env.DB.prepare('UPDATE lists SET title = ? WHERE id = ?')
      .bind(title.trim().slice(0, 120), id)
      .run()
  }
  return c.json(await readBoard(c.env.DB, user.id))
})

app.delete('/api/lists/:id', async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')
  if (!(await ownsList(c.env.DB, user.id, id))) return c.json({ error: 'not found' }, 404)
  await c.env.DB.prepare('DELETE FROM cards WHERE list_id = ?').bind(id).run()
  await c.env.DB.prepare('DELETE FROM lists WHERE id = ?').bind(id).run()
  return c.json(await readBoard(c.env.DB, user.id))
})

app.post('/api/cards', async (c) => {
  const user = c.get('user')
  const body = await c.req.json<{ listId?: string; title?: string; description?: string; engineRef?: string }>()
  const listId = body.listId ?? ''
  const title = (body.title ?? '').trim()
  if (!title) return c.json({ error: 'title is required' }, 400)
  if (!(await ownsList(c.env.DB, user.id, listId))) return c.json({ error: 'not found' }, 404)

  const max = await c.env.DB.prepare('SELECT MAX(position) AS m FROM cards WHERE list_id = ?')
    .bind(listId)
    .first<{ m: number | null }>()
  const now = Date.now()

  await c.env.DB.prepare(
    'INSERT INTO cards (id, list_id, title, description, position, engine_ref, created_at, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(
      newId('c_'),
      listId,
      title.slice(0, 200),
      (body.description ?? '').slice(0, 8000),
      (max?.m ?? -1) + 10,
      body.engineRef ?? null,
      now,
      now,
    )
    .run()

  return c.json(await readBoard(c.env.DB, user.id))
})

app.patch('/api/cards/:id', async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')
  if (!(await ownsCard(c.env.DB, user.id, id))) return c.json({ error: 'not found' }, 404)

  const body = await c.req.json<{
    title?: string
    description?: string
    engineRef?: string | null
    listId?: string
    /** index within the destination list */
    index?: number
  }>()

  if (typeof body.title === 'string' && body.title.trim()) {
    await c.env.DB.prepare('UPDATE cards SET title = ?, updated_at = ? WHERE id = ?')
      .bind(body.title.trim().slice(0, 200), Date.now(), id)
      .run()
  }
  if (typeof body.description === 'string') {
    await c.env.DB.prepare('UPDATE cards SET description = ?, updated_at = ? WHERE id = ?')
      .bind(body.description.slice(0, 8000), Date.now(), id)
      .run()
  }
  if (body.engineRef !== undefined) {
    await c.env.DB.prepare('UPDATE cards SET engine_ref = ?, updated_at = ? WHERE id = ?')
      .bind(body.engineRef, Date.now(), id)
      .run()
  }

  if (typeof body.listId === 'string') {
    if (!(await ownsList(c.env.DB, user.id, body.listId))) return c.json({ error: 'not found' }, 404)
    const previous = await c.env.DB.prepare('SELECT list_id FROM cards WHERE id = ?')
      .bind(id)
      .first<{ list_id: string }>()

    // Position halfway between neighbours, then normalise the destination list.
    const index = Math.max(0, body.index ?? 0)
    const siblings = await c.env.DB.prepare(
      'SELECT id, position FROM cards WHERE list_id = ? AND id != ? ORDER BY position, rowid',
    )
      .bind(body.listId, id)
      .all<{ id: string; position: number }>()
    const rows = siblings.results ?? []
    const before = index > 0 ? (rows[index - 1]?.position ?? (rows.at(-1)?.position ?? 0) + 10) : null
    const after = rows[index]?.position ?? null
    const position =
      before === null && after === null
        ? 0
        : before === null
          ? after! - 10
          : after === null
            ? before + 10
            : (before + after) / 2

    await c.env.DB.prepare('UPDATE cards SET list_id = ?, position = ?, updated_at = ? WHERE id = ?')
      .bind(body.listId, position, Date.now(), id)
      .run()

    await reindex(c.env.DB, body.listId)
    if (previous && previous.list_id !== body.listId) await reindex(c.env.DB, previous.list_id)
  }

  return c.json(await readBoard(c.env.DB, user.id))
})

app.delete('/api/cards/:id', async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')
  if (!(await ownsCard(c.env.DB, user.id, id))) return c.json({ error: 'not found' }, 404)
  await c.env.DB.prepare('DELETE FROM cards WHERE id = ?').bind(id).run()
  return c.json(await readBoard(c.env.DB, user.id))
})

/* ------------------------------------------------------------------ */
/* Engine (MCP)                                                        */
/* ------------------------------------------------------------------ */

/**
 * Both failures below are normal, not exceptional:
 *   401       → the token expired or was revoked; the client sends the person
 *               back through sign-in instead of rendering an empty dashboard.
 *   forbidden → this person's role does not permit that tool; the client
 *               degrades that one panel and leaves the rest of the page alone.
 */
function engineFailure(error: unknown): Response {
  if (error instanceof McpError) {
    switch (error.kind) {
      case 'unauthorized':
        return Response.json({ error: 'reauth', message: error.message }, { status: 401 })
      case 'forbidden':
        return Response.json({ error: 'forbidden', message: error.message }, { status: 403 })
      case 'not_found':
        return Response.json({ error: 'not_found', message: error.message }, { status: 404 })
      default:
        return Response.json({ error: 'engine_error', message: error.message }, { status: 502 })
    }
  }
  const message = error instanceof Error ? error.message : 'unknown engine failure'
  return Response.json({ error: 'engine_error', message }, { status: 502 })
}

app.get('/api/engine/abilities', async (c) => {
  const refresh = c.req.query('refresh') === '1'
  try {
    const { result, cached } = await probe(c.env, c.get('session').access_token, { refresh })
    return c.json({ result, cached })
  } catch (error) {
    return engineFailure(error)
  }
})

app.get('/api/engine/tools', async (c) => {
  const refresh = c.req.query('refresh') === '1'
  try {
    const { result, cached } = await listTools(c.env, c.get('session').access_token, { refresh })
    return c.json({ result, cached })
  } catch (error) {
    return engineFailure(error)
  }
})

/** The engine's own task entities, shaped into a board. */
app.get('/api/engine/tasks', async (c) => {
  try {
    const board = await readTaskBoard(c.env, c.get('session').access_token, c.req.query('refresh') === '1')
    return c.json(board)
  } catch (error) {
    return engineFailure(error)
  }
})

/**
 * Completing or reopening a task. Needs the `events:emit` ability; a token
 * without it gets a scope denial, which the client shows on that card without
 * disturbing the rest of the board.
 */
app.post('/api/engine/tasks/:slug/done', async (c) => {
  const token = c.get('session').access_token
  const slug = c.req.param('slug')
  const { done } = await c.req.json<{ done?: boolean }>()
  if (typeof done !== 'boolean') return c.json({ error: 'done must be a boolean' }, 400)

  try {
    const task = await setTaskDone(c.env, token, slug, done)
    // The board it came from is now stale.
    c.executionCtx.waitUntil(invalidateForToken(c.env, token).catch(() => undefined))
    return c.json({ task })
  } catch (error) {
    return engineFailure(error)
  }
})

app.post('/api/engine/call', async (c) => {
  const token = c.get('session').access_token
  const body = await c.req.json<{
    name?: string
    arguments?: Record<string, unknown>
    refresh?: boolean
    ttlMs?: number
  }>()
  const name = (body.name ?? '').trim()
  if (!name) return c.json({ error: 'name is required' }, 400)

  try {
    // Only tools the engine itself advertised for this token may be invoked,
    // so a crafted request cannot reach beyond what discovery exposed.
    const { result: listed } = await listTools(c.env, token)
    const tools = (listed as { tools?: Array<{ name?: string }> } | null)?.tools ?? []
    if (tools.length && !tools.some((tool) => tool.name === name)) {
      return c.json({ error: 'not_found', message: `${name} is not available to this token.` }, 404)
    }

    const { result, cached } = await callTool(c.env, token, name, body.arguments ?? {}, {
      refresh: body.refresh === true,
      ttlMs: typeof body.ttlMs === 'number' ? body.ttlMs : TTL.call,
    })
    return c.json({ result, cached })
  } catch (error) {
    return engineFailure(error)
  }
})

/* ------------------------------------------------------------------ */
/* Static assets + SPA fallback                                        */
/* ------------------------------------------------------------------ */

app.notFound(async (c) => {
  const url = new URL(c.req.url)
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) {
    return c.json({ error: 'not_found' }, 404)
  }
  const asset = await c.env.ASSETS.fetch(new Request(new URL('/index.html', url), { headers: c.req.raw.headers }))
  return new Response(asset.body, {
    status: asset.status,
    headers: { ...Object.fromEntries(asset.headers), 'content-type': 'text/html; charset=utf-8' },
  })
})

app.onError((error, c) => {
  console.error('unhandled', error)
  return c.json({ error: 'server_error', message: error.message }, 500)
})

export default app
