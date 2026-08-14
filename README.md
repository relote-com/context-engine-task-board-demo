# Task Board

A Trello-shaped task board that signs people in with **A Context Engine** and then
reads the engine's data **as them**, using the same token for both halves.

- **Part 1 — identity:** OpenID Connect authorization code flow with PKCE (S256),
  driven entirely by the engine's discovery document via
  [`openid-client`](https://github.com/panva/openid-client) v6.
- **Part 2 — data:** the engine's MCP server over HTTP (JSON-RPC 2.0), authenticated
  with the access token from part 1. Abilities are probed, tools are discovered, and
  the UI is built from what the token actually holds.

Stack: Cloudflare Workers · Hono · D1 · React 19 · Vite · Tailwind v4.

---

## Redirect URI

The callback path is **`/auth/callback`**. The full URI is `APP_BASE_URL` + that path:

| Environment | Redirect URI |
| --- | --- |
| Production | `https://context-engine-task-board-demo.relotecom.workers.dev/auth/callback` |
| Local dev | `http://localhost:8787/auth/callback` |

Register the production one exactly — no trailing slash, no wildcard.

## Environment variables

Non-secret values live in `wrangler.jsonc` under `vars`; the secret is a Worker secret.

| Name | Where | Value |
| --- | --- | --- |
| `OIDC_ISSUER` | `vars` | `https://a-context-engine.on-relote.com` |
| `OIDC_CLIENT_ID` | `vars` | `4212f91f726e1d8b7ba696b2a78a5826` |
| `MCP_ENDPOINT` | `vars` | `https://a-context-engine.on-relote.com/mcp` |
| `APP_BASE_URL` | `vars` | Exact origin the app is served from. Unset ⇒ derived from the request origin. |
| `OIDC_CLIENT_SECRET` | **secret** | `npx wrangler secret put OIDC_CLIENT_SECRET` |

For local development copy `.dev.vars.example` to `.dev.vars` (git-ignored) and set
`OIDC_CLIENT_SECRET` plus `APP_BASE_URL=http://localhost:8787`.

## Scopes requested

```
openid profile email *:read briefs:assemble
```

`openid profile email` identify the person. `*:read` grants reading across the engine.
`briefs:assemble` is listed separately because assembling a brief is not a read-shaped
action and `*:read` does not cover it.

Deliberately **not** requested: `events:emit`, `files:write`, `signals:write` (this app
writes nothing back), and anything administrative (`users:manage`, `system:config`).

Because the app asks for data and not only identity, each person sees an approval
screen the first time they sign in, listing exactly the above. That is expected, once
per person.

## Deploy

Already provisioned on the Relote account:

- D1 database `task-board` (`92df5dd6-471b-4a5c-8c00-e94b4308f32e`) with
  `migrations/0001_init.sql` applied and recorded in `d1_migrations`, so
  `npm run db:migrate` is a no-op rather than a re-run.
- Worker service `context-engine-task-board-demo` holding the `OIDC_CLIENT_SECRET`
  secret. The `name` in `wrangler.jsonc` matches it deliberately — deploying under any
  other name creates a second Worker that does not have the secret.

So the deploy is one command:

```bash
npm run deploy                              # vite build && wrangler deploy
```

That attaches the D1 and assets bindings, the `vars`, and enables the workers.dev
subdomain (`workers_dev: true`), which is off until the first deploy.

### From the dashboard (Workers Builds)

Build command `npm run build`, deploy command `npx wrangler deploy`. Bindings come from
`wrangler.jsonc`; nothing to configure by hand. Keep the service name as
`context-engine-task-board-demo` so the existing secret applies.

### Starting from scratch elsewhere

```bash
npm install
npx wrangler d1 create task-board          # copy the id into wrangler.jsonc
npm run db:migrate                          # --remote
npx wrangler secret put OIDC_CLIENT_SECRET
npm run deploy
```

Local:

```bash
cp .dev.vars.example .dev.vars              # fill in OIDC_CLIENT_SECRET
npm run db:migrate:local
npm run build && npx wrangler dev           # http://localhost:8787
```

## How it works

### Sign-in (`src/worker/oidc.ts`)

1. `client.discovery()` fetches `/.well-known/openid-configuration` and configures the
   authorization, token and JWKS endpoints plus the signing algorithms. No endpoint
   path is hard-coded.
2. The issuer in the discovery document is asserted to equal `OIDC_ISSUER`, and the
   client authentication method is chosen from `token_endpoint_auth_methods_supported`.
3. `buildAuthorizationUrl()` sends `code_challenge` (S256), `state` and `nonce`.
   The verifier, state and nonce are stored server-side in `auth_states`, single use,
   ten minute lifetime.
4. `authorizationCodeGrant()` verifies the `id_token`: signature against the engine's
   JWKS, `iss`, `aud` = our client id, `exp`, and `nonce` equal to what we sent.
   `idTokenExpected: true` makes a missing id_token an error. `iss`/`aud`/`exp` are
   re-asserted in our own code afterwards.
5. The local user is keyed on `sub` (unique index), never on email. First sign-in
   creates the row from the `name` and `email` claims; later sign-ins look up by `sub`
   and refresh those fields.
6. The access token is stored against this app's own session (`sessions` table, opaque
   id in an HttpOnly cookie), and refreshed with the refresh token when it is close to
   expiry — page loads do not re-authenticate.

### Engine reads (`src/worker/mcp.ts`)

1. **`probe-tool` first.** It reports the abilities this specific token holds — the
   engine bounds every token by the signed-in person's role, so an admin and a viewer
   signing into this same app get different lists. The UI is built from that list, not
   from the scopes that were requested.
2. **`tools/list`** for discovery. Tool names are never hard-coded; panels are matched
   against the returned names and descriptions. `/api/engine/call` refuses any tool the
   engine did not advertise for that token.
3. **`tools/call`** for each panel the token can feed.

Both normal failures are handled explicitly:

- **401** → `{"error":"reauth"}`; the client sends the person back through sign-in
  rather than rendering an empty dashboard.
- **Scope denial** (HTTP 403 or a JSON-RPC error that reads as one) → `{"error":"forbidden"}`;
  that one panel degrades to "Not available for your role" and the rest of the page is
  untouched.

Every read is cached — per isolate, and in the `mcp_cache` D1 table (probe 5 min,
`tools/list` 10 min, tool calls 60 s). Cache keys include a hash of the access token,
so two people never share a cached read. The ↻ button bypasses the cache.

The transport accepts both `application/json` and `text/event-stream` responses, and
performs the MCP `initialize` handshake best-effort so it works against a strict MCP
server and a plain JSON-RPC endpoint alike.

## Layout

```
src/worker/    index.ts (routes) · oidc.ts · mcp.ts · db.ts
src/client/    App.tsx · engine.ts (ability/tool shape handling) · components/
migrations/    D1 schema
```
