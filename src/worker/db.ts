export interface UserRow {
  id: number
  sub: string
  email: string | null
  name: string | null
  created_at: number
  updated_at: number
}

export interface SessionRow {
  id: string
  user_id: number
  access_token: string
  refresh_token: string | null
  token_expires_at: number | null
  granted_scope: string | null
  created_at: number
  expires_at: number
}

export const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000
const AUTH_STATE_TTL_MS = 10 * 60 * 1000

export function newId(prefix = ''): string {
  return prefix + crypto.randomUUID().replace(/-/g, '')
}

/* ----------------------------- users ------------------------------ */

/**
 * Look up by `sub` (stable for the life of the account) and refresh the
 * mutable claims. Email is never used as the key — it can change.
 */
export async function upsertUser(
  db: D1Database,
  sub: string,
  name: string | null,
  email: string | null,
): Promise<UserRow> {
  const now = Date.now()
  await db
    .prepare(
      'INSERT INTO users (sub, email, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ' +
        'ON CONFLICT(sub) DO UPDATE SET ' +
        '  email = COALESCE(excluded.email, users.email), ' +
        '  name  = COALESCE(excluded.name,  users.name), ' +
        '  updated_at = excluded.updated_at',
    )
    .bind(sub, email, name, now, now)
    .run()

  const user = await db
    .prepare('SELECT * FROM users WHERE sub = ?')
    .bind(sub)
    .first<UserRow>()
  if (!user) throw new Error('Failed to persist the user record')
  return user
}

/* ---------------------------- sessions ---------------------------- */

export async function createSession(
  db: D1Database,
  userId: number,
  tokens: {
    accessToken: string
    refreshToken: string | null
    expiresAt: number | null
    scope: string | null
  },
): Promise<string> {
  const id = newId('s_')
  const now = Date.now()
  await db
    .prepare(
      'INSERT INTO sessions (id, user_id, access_token, refresh_token, token_expires_at, granted_scope, created_at, expires_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(
      id,
      userId,
      tokens.accessToken,
      tokens.refreshToken,
      tokens.expiresAt,
      tokens.scope,
      now,
      now + SESSION_TTL_MS,
    )
    .run()
  return id
}

export async function getSession(
  db: D1Database,
  id: string,
): Promise<{ session: SessionRow; user: UserRow } | null> {
  const row = await db
    .prepare('SELECT * FROM sessions WHERE id = ? AND expires_at > ?')
    .bind(id, Date.now())
    .first<SessionRow>()
  if (!row) return null
  const user = await db.prepare('SELECT * FROM users WHERE id = ?').bind(row.user_id).first<UserRow>()
  if (!user) return null
  return { session: row, user }
}

export async function updateSessionTokens(
  db: D1Database,
  id: string,
  tokens: {
    accessToken: string
    refreshToken: string | null
    expiresAt: number | null
    scope: string | null
  },
): Promise<void> {
  await db
    .prepare(
      'UPDATE sessions SET access_token = ?, refresh_token = ?, token_expires_at = ?, ' +
        'granted_scope = COALESCE(?, granted_scope) WHERE id = ?',
    )
    .bind(tokens.accessToken, tokens.refreshToken, tokens.expiresAt, tokens.scope, id)
    .run()
}

export async function deleteSession(db: D1Database, id: string): Promise<void> {
  await db.prepare('DELETE FROM sessions WHERE id = ?').bind(id).run()
}

/* --------------------------- auth states -------------------------- */

export async function saveAuthState(
  db: D1Database,
  input: {
    state: string
    nonce: string
    codeVerifier: string
    redirectUri: string
    returnTo: string | null
  },
): Promise<void> {
  await db
    .prepare(
      'INSERT INTO auth_states (state, nonce, code_verifier, redirect_uri, return_to, expires_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(
      input.state,
      input.nonce,
      input.codeVerifier,
      input.redirectUri,
      input.returnTo,
      Date.now() + AUTH_STATE_TTL_MS,
    )
    .run()
}

/** Single use: reading it removes it. */
export async function takeAuthState(db: D1Database, state: string) {
  const row = await db
    .prepare('SELECT * FROM auth_states WHERE state = ?')
    .bind(state)
    .first<{
      state: string
      nonce: string
      code_verifier: string
      redirect_uri: string
      return_to: string | null
      expires_at: number
    }>()
  await db.prepare('DELETE FROM auth_states WHERE state = ? OR expires_at <= ?').bind(state, Date.now()).run()
  if (!row || row.expires_at <= Date.now()) return null
  return row
}

/* ------------------------------ board ----------------------------- */

export interface ListRow {
  id: string
  board_id: string
  title: string
  position: number
}

export interface CardRow {
  id: string
  list_id: string
  title: string
  description: string
  position: number
  engine_ref: string | null
  created_at: number
  updated_at: number
}

const DEFAULT_LISTS = ['Backlog', 'In progress', 'Review', 'Done']

export async function getOrCreateBoard(db: D1Database, userId: number) {
  let board = await db
    .prepare('SELECT * FROM boards WHERE user_id = ? ORDER BY created_at LIMIT 1')
    .bind(userId)
    .first<{ id: string; user_id: number; title: string; created_at: number }>()

  if (!board) {
    const id = newId('b_')
    const now = Date.now()
    await db
      .prepare('INSERT INTO boards (id, user_id, title, created_at) VALUES (?, ?, ?, ?)')
      .bind(id, userId, 'My board', now)
      .run()
    await db.batch(
      DEFAULT_LISTS.map((title, index) =>
        db
          .prepare('INSERT INTO lists (id, board_id, title, position) VALUES (?, ?, ?, ?)')
          .bind(newId('l_'), id, title, index),
      ),
    )
    board = { id, user_id: userId, title: 'My board', created_at: now }
  }

  return board
}

export async function readBoard(db: D1Database, userId: number) {
  const board = await getOrCreateBoard(db, userId)
  const lists = await db
    .prepare('SELECT * FROM lists WHERE board_id = ? ORDER BY position, rowid')
    .bind(board.id)
    .all<ListRow>()
  const cards = await db
    .prepare(
      'SELECT c.* FROM cards c JOIN lists l ON l.id = c.list_id WHERE l.board_id = ? ' +
        'ORDER BY c.position, c.rowid',
    )
    .bind(board.id)
    .all<CardRow>()

  return {
    id: board.id,
    title: board.title,
    lists: (lists.results ?? []).map((list) => ({
      ...list,
      cards: (cards.results ?? []).filter((card) => card.list_id === list.id),
    })),
  }
}

/** Confirms a list belongs to a board owned by this user. */
export async function ownsList(db: D1Database, userId: number, listId: string): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 AS ok FROM lists l JOIN boards b ON b.id = l.board_id WHERE l.id = ? AND b.user_id = ?')
    .bind(listId, userId)
    .first<{ ok: number }>()
  return !!row
}

export async function ownsCard(db: D1Database, userId: number, cardId: string): Promise<boolean> {
  const row = await db
    .prepare(
      'SELECT 1 AS ok FROM cards c JOIN lists l ON l.id = c.list_id JOIN boards b ON b.id = l.board_id ' +
        'WHERE c.id = ? AND b.user_id = ?',
    )
    .bind(cardId, userId)
    .first<{ ok: number }>()
  return !!row
}

export async function reindex(db: D1Database, listId: string): Promise<void> {
  const cards = await db
    .prepare('SELECT id FROM cards WHERE list_id = ? ORDER BY position, rowid')
    .bind(listId)
    .all<{ id: string }>()
  const rows = cards.results ?? []
  if (!rows.length) return
  await db.batch(
    rows.map((row, index) =>
      db.prepare('UPDATE cards SET position = ? WHERE id = ?').bind(index * 10, row.id),
    ),
  )
}
