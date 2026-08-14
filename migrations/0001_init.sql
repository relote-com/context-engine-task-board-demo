-- Local user records. Keyed on the OIDC `sub` claim, never on email.
CREATE TABLE IF NOT EXISTS users (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  sub         TEXT    NOT NULL,
  email       TEXT,
  name        TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_sub ON users (sub);

-- This app's own login session. Holds the engine access token used for part 2.
CREATE TABLE IF NOT EXISTS sessions (
  id                TEXT    PRIMARY KEY,
  user_id           INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  access_token      TEXT    NOT NULL,
  refresh_token     TEXT,
  token_expires_at  INTEGER,
  granted_scope     TEXT,
  created_at        INTEGER NOT NULL,
  expires_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at);

-- Short-lived, single-use PKCE / state / nonce material for an in-flight login.
CREATE TABLE IF NOT EXISTS auth_states (
  state         TEXT    PRIMARY KEY,
  nonce         TEXT    NOT NULL,
  code_verifier TEXT    NOT NULL,
  redirect_uri  TEXT    NOT NULL,
  return_to     TEXT,
  expires_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_states_expires ON auth_states (expires_at);

-- Task board data (local to this app).
CREATE TABLE IF NOT EXISTS boards (
  id         TEXT    PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title      TEXT    NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_boards_user ON boards (user_id);

CREATE TABLE IF NOT EXISTS lists (
  id       TEXT    PRIMARY KEY,
  board_id TEXT    NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
  title    TEXT    NOT NULL,
  position INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lists_board ON lists (board_id, position);

CREATE TABLE IF NOT EXISTS cards (
  id          TEXT    PRIMARY KEY,
  list_id     TEXT    NOT NULL REFERENCES lists (id) ON DELETE CASCADE,
  title       TEXT    NOT NULL,
  description TEXT    NOT NULL DEFAULT '',
  position    INTEGER NOT NULL,
  -- Free-form pointer at engine data (e.g. the subject a brief is assembled for).
  engine_ref  TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cards_list ON cards (list_id, position);

-- Response cache for engine (MCP) reads, so a render does not mean a round trip.
CREATE TABLE IF NOT EXISTS mcp_cache (
  key        TEXT    PRIMARY KEY,
  value      TEXT    NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mcp_cache_expires ON mcp_cache (expires_at);
