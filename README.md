<h1 align="center">Task Board</h1>

<p align="center">
  A Trello-style board for the tasks already living in your Context Engine.
</p>

![The board, with tasks grouped by when they are due](docs/board.png)

Your engine already knows what needs doing — the commitment made in a meeting, the
follow-up that slipped, the thing someone promised a customer. It just doesn't look
like a board.

This makes it one. Sign in with your engine account and your tasks show up as cards.
Tick one and it's completed in the engine. There is no second database and nothing to
sync: your engine stays the system of record, and this is a window onto it.

---

## What you get

**Your tasks, grouped by when they matter.** Overdue, This week, Next 30 days, Later,
Done. Nobody has to maintain the columns — they follow the due dates already on your
tasks.

**Tick to complete.** The checkbox on a card completes the task in your engine, and
unticking reopens it. What you see on the board is what your engine holds a moment
later.

**Add a task without leaving the board.** Type a title, pick a date, done — it becomes a
real task in your engine, not a local note that lives only in this app.

<img src="docs/add-task.png" alt="Adding a task from a column" width="330">

**Everything the task already knows.** Open a card for its notes, its due date, and the
people, meetings and notes it's linked to — plus a link straight into your engine's
console for the full record.

<img src="docs/task-detail.png" alt="A task opened, showing its notes and linked entities" width="620">

**Filter by tag.** Whatever you tag tasks with — an initiative, an objective, a customer,
`blocked` — becomes a one-click filter across the board. Tags that describe the *state*
of the work, like `blocked` and `slipped`, are called out on the cards themselves.

**Your permissions, respected.** The board asks your engine what your account is
actually allowed to do and shows only that. Someone with read access gets a clean
read-only board rather than buttons that fail when they press them.

---

## Run it on your own engine

You'll need a Cloudflare account and about ten minutes. It deploys as a single Worker —
no servers to run, nothing to keep alive.

**1. Get the code**

```bash
git clone https://github.com/relote-com/context-engine-task-board-demo.git
cd context-engine-task-board-demo
npm install
```

**2. Register the app with your engine**

Ask your engine admin for an OIDC client — a client id and a secret — and give them the
redirect URI you'll use. It's your app's address with `/auth/callback` on the end:

```
https://<your-worker>.<your-subdomain>.workers.dev/auth/callback
```

It has to match exactly: no trailing slash, no wildcards.

**3. Point it at your engine**

In `wrangler.jsonc`, set the four values under `vars`:

| | |
| --- | --- |
| `OIDC_ISSUER` | your engine's address |
| `MCP_ENDPOINT` | the same address with `/mcp` on the end |
| `OIDC_CLIENT_ID` | from step 2 |
| `APP_BASE_URL` | where this app will live, no trailing slash |

Then create the database and store the client secret:

```bash
npx wrangler d1 create task-board     # paste the id it prints into wrangler.jsonc
npm run db:migrate
npx wrangler secret put OIDC_CLIENT_SECRET
```

That database holds sign-in sessions and a short-lived cache — never a copy of a task.

**4. Ship it**

```bash
npm run deploy
```

Open the URL, sign in, approve the permission screen once, and your tasks are there.

<details>
<summary>Running it locally instead</summary>

```bash
cp .dev.vars.example .dev.vars     # add OIDC_CLIENT_SECRET and APP_BASE_URL=http://localhost:8787
npm run db:migrate:local
npm run build && npx wrangler dev  # http://localhost:8787
```

Register `http://localhost:8787/auth/callback` as a redirect URI too.
</details>

---

## Make it yours

This is meant as a starting point. The things people tend to change first:

**Different columns.** `src/client/components/EngineBoard.tsx` opens with a list of
columns — each one a title and a rule for which tasks belong in it. Group by tag instead
of due date if initiatives matter more to you than deadlines, or cut it down to three
columns.

**A different kind of entity.** Nothing here is task-specific except the tool names in
`src/worker/tasks.ts`. Point it at `note`, `meeting` or `signal` and you have a board of
those instead — the reading, caching and permission handling work the same for any
entity type your engine holds.

**Read-only.** Remove `events:emit` from the scope list in `src/worker/oidc.ts`. The add
and complete controls disappear on their own and the board explains why.

**Branding.** Colours are Tailwind classes in `src/client/` — there's no theme file to
learn first.

---

## What it asks permission for

The first time someone signs in, they see an approval screen. This is all that's on it:

| | |
| --- | --- |
| `openid profile email` | who you are, so the board knows whose session this is |
| `*:read` | read your tasks |
| `events:emit` | complete, reopen and create tasks |

It doesn't ask to upload files, act on anyone else's behalf, or touch anything
administrative. A board has no business holding those, and asking would rightly worry
whoever approves it.

Approving happens once per person. If you change the list later, everyone approves
again — worth knowing before you add a scope.

---

## Good to know

**Everyone sees their own engine, not yours.** The board reads as whoever is signed in,
so two people opening the same deployment see what their own accounts can see.

**It doesn't hammer your engine.** Reads are cached for a minute or two, so a board left
open doesn't turn into a busy audit log. The ↻ button forces a fresh read when you want
one.

**Large boards.** It loads up to 45 tasks at a time and tells you when there are more,
rather than quietly showing you part of the picture.

**Expired sessions** send you back to sign-in instead of showing an empty board.

---

## Under the hood

Cloudflare Workers · Hono · D1 · React · Tailwind. Two ideas carry the whole app:

- **One credential.** The token you get from signing in is the same token used to read
  your data. There's no API key hidden in the config.
- **Ask, don't assume.** On load it asks your engine what this token can do and which
  tools exist, then builds the board from the answer — so it bends around engine
  versions and user roles instead of breaking on them.

| | |
| --- | --- |
| `src/worker/oidc.ts` | signing people in |
| `src/worker/mcp.ts` | talking to the engine — caching, failures, permissions |
| `src/worker/tasks.ts` | reading and writing tasks |
| `src/client/` | the board |

---

## License

MIT — see [LICENSE](LICENSE). Clone it, change it, ship it.
