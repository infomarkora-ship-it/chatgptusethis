# ═══════════════════════════════════════════════════════════════════════════
# RULE 1 — NEVER MESS WITH THE INSTANTDM CONNECTION
#
# Do not change, rewrite, rename or "improve" the InstantDM code, webhooks,
# secrets, settings or send format. Everything inbound links back to it.
#
# The vendored InstantDM app lives at `server/inbound/` (dm-setter v3.3).
# Its source (`server/inbound/src/**`), its webhook routes
# (`/webhooks/instantdm/:clientId`, `/webhooks/calendar/:clientId`), its
# signature verification, its send format
# (`POST https://api.instantdm.com/api-webhook` — the three documented
# actions `send_message`/`post_comment`/`comment_reply`), its secrets and
# its settings are FROZEN. Maison One may only:
#   - pass environment variables to it,
#   - reverse-proxy it under `/inbound/*` on the shared dashboard,
#   - feed it outbound context through its own documented database schema,
#   - read its database/API to mark outbound leads as replied.
# If a change seems to require editing a file under `server/inbound/`,
# the change is wrong. Find another way or stop.
# ═══════════════════════════════════════════════════════════════════════════

# ═══════════════════════════════════════════════════════════════════════════
#
# UI RULE — STOP CHANGING THE UI UNLESS IT IS TO ADD A FEATURE OR YOU ARE
# SPECIFICALLY TOLD TO. Do not redesign, restyle, relabel or "polish" pages on
# your own initiative: layout, wording, colors, columns and flows stay exactly
# as they are. The only allowed UI work is (a) adding a new feature's controls
# or (b) a change that was explicitly requested — everything else is off-limits.
#
# ═══════════════════════════════════════════════════════════════════════════

# Maison One v6.2.1 (v6.2.0 + the Campaigns / responding pages restyled to the approved screenshots)

**New in v6.2.1, in one line each:** the Campaigns list, campaign detail (Leads / Analytics /
Settings) and the responding leads tables now match the approved Smartlead-style screenshots
(dense tables, dot + progress status, stat-card row, twin trend charts, bordered settings
sections with green toggles) — the Outbound / Inbound type filter, the "+ Create New" chooser,
the pause buttons and every endpoint stayed exactly as they were, and the Activity column now
actually counts sends (it compared a seconds timestamp against a millisecond window before).

# Maison One v6.2.0 (v6.1.0 + the Campaigns page work + two crash fixes)

**New in v6.2.0, in one line each:** the Campaigns page now reads like a real Instagram-outreach list (Name / Type / Status with progress % / Activity "sent" / Outcome "booked + revenue" / Created, plus an Outbound + Inbound type filter and a truthful working Pause button), "+ Create New" opens a "What would you like to create?" chooser with exactly three kinds — Outbound, Outbound + Inbound, Inbound only — that pre-sets the campaign's engine mode, the Voice clips and Feature controls pages no longer crash on open ("Cannot read properties of null"), and this UI rule was added at the top of this README.

# Maison One v6.1.0 (v5.1.0 + the InstantDM inbound build, multi-account pass)

**New in v6.1.0, in one line each:** every outbound sender can now be linked to its OWN InstantDM business (with a bulk-connect spreadsheet: name, InstantDM key, Instagram account ID), the bridge scopes every read to the business the row belongs to so linked senders never flip each other's leads, chats we started carry a truthful "Reply to our outreach" label on the InstantDM thread instead of a comment story, and the Chrome extension (v7.2.0) no longer reads the Instagram inbox at all — warm-up, outbound, warnings and account protection untouched. Details in the "InstantDM inbound" section below.

**New in v6.0.0, in one line each:** the whole of dm-setter v3.3 (InstantDM connection, AI replies, follow-ups, comments, booking, knowledge and all 11 of its dashboard pages) now runs inside the platform under the Inbound section of the same dashboard, the old extension-driven Instagram inbox reading and its reply system are completely removed from the server (inbound is 100% InstantDM), and a one-way bridge hands outbound context to InstantDM (so its AI knows we messaged first) and lets InstantDM replies lock the outbound engine out — without ever editing an InstantDM file.

---

## InstantDM inbound (v6)

**Inbound and outbound are completely different systems on the same dashboard.** Outbound is Maison's engine (Review, import, senders, warm-up, openers, follow-ups, sent through the Chrome extension). Inbound is the InstantDM engine: dm-setter v3.3, vendored whole at `server/inbound/` (source untouched — RULE 1 at the top of this file), run as a child process, proxied onto the dashboard under a new **InstantDM** sidebar section. Only the InstantDM side replies to leads.

### What runs where

| Capability | Since v6 |
|---|---|
| AI replies, triage, opt-outs, guard rails | InstantDM (its prompts, guard and sender stack, unchanged) |
| Follow-ups after our replies | InstantDM's planner (its own caps, windows and Safe Lock) |
| Comments → DM engine | InstantDM (classifier, review queue, caps) |
| Booking + reminders | InstantDM (booking tool, calendar webhook, call monitor) |
| Knowledge, FAQ trainer, saved replies, Ask AI, describe-it | InstantDM's per-business knowledge and AI Studio pages |
| Dashboard pages for all of it | The embedded InstantDM dashboard (Home, Inbox, Pipeline, Campaigns, Comments, Analytics, AI Studio, Ask AI, Settings, Safety Log, Health) — same sign-in as Maison |
| Cold outreach (first DMs + sequences) | Maison outbound, exactly as before, sent through the extension |

### The only link between the two systems (`server/src/instantdm.js`)

1. **Outbound → inbound (who we messaged and what we said).** The moment the extension reports a sent DM or follow-up, the bridge records that exact bubble on the lead's InstantDM thread (contact + conversation + one `out` message in InstantDM's own database schema). When the lead answers, the InstantDM AI opens the transcript and sees our opener — its own conversation builder even prepends *"You sent the first message."* — so it answers like someone who already started the chat, never re-introducing itself.
2. **Inbound → outbound (replies stop the sequences).** A poller watches new InstantDM messages. When a lead replies, the Maison lead flips to `replied`, every pending `dm`/`followup` task is cancelled, and the scheduler additionally refuses to serve any cold task for a lead who answered after the task was booked. Our side never double-talks to someone the InstantDM AI is already talking to.
3. **Our own sends never read as a human takeover.** Sends recorded by the bridge carry the extension's Instagram message id, so InstantDM's own echo check classifies them as ours — no takeover, no AI pause. If an echo still slips through as a "human reply" (late relay, missing message id), the poller recognizes our own outbound text on that thread and hands the conversation back to the AI through InstantDM's handback API. A real human reply from Instagram still pauses the AI, as it should.
4. **Bookings flow back.** When InstantDM's call monitor records a booking, the Maison lead is marked `booked` and outbound stands down.

Lead ↔ InstantDM identity: leads are matched by their Instagram user id (`leads.instagram_user_id`, learned automatically from InstantDM's relay of our own messages) or by handle. A send whose id is not known yet is parked and completed the moment the relay reveals it — nothing is lost, nothing is guessed.

### Many Instagram accounts, many InstantDM businesses (v6.1)

Each outbound sender can be linked to its OWN InstantDM business. The link lives on the sender (`accounts.instantdm_client_id`, plus its `ig_user_id`); resolution order for anything a sender does: **its linked business → `INBOUND_CLIENT_ID` → the single business on the InstantDM side** — so a one-business install behaves exactly as before, and a twenty-sender install points every sender at its own engine. The reply poller scopes every read to the business the row belongs to (through its linked senders' campaigns): a reply on business A flips only A's lead, cancels only A's lead's tasks, and B and C never notice.

**Bulk connect (the spreadsheet).** `POST /api/accounts/bulk-connect` takes three columns — **name** (the sender account), **InstantDM key** (the business's InstantDM platform API key), **Instagram account ID** (the sender's numeric Instagram id) — pasted as CSV/TSV (header row optional) or sent as JSON rows. Each row is matched by account name (created when missing — pass `clientId` for that), and the InstantDM key is matched READ-ONLY against the vendored businesses' own key: the key itself is never stored, only the resolved business id. A key no business owns fails just that row with a plain message (create the business on the InstantDM dashboard first, then re-run the sheet). The response echoes statuses and pairing codes for created accounts — never the keys. (API-only for now: the dashboard is untouched, per "ask me before any UI change" — a page for this sheet is one `views` block away when you want it.)

`GET /api/inbound/status` now lists the links (`links[]`: account, business, campaign, Instagram id) so any future UI has the data without a new endpoint.

### The label on chats we started (v6.1)

Conversations the outbound engine opens carry a plain-English label in the thread's own notes: **"Reply to our outreach: Maison One started this thread with a cold DM — the first message below is ours, no comment or inbound DM came first."** The InstantDM AI reads it as "Notes so far" in its context, so it never believes the person commented on a post; the embedded dashboard shows the same line on the conversation. The frozen "How they found us" line (dm-setter can only say "We DM'd them after they commented" for the source value in use) is relabelled at the proxy layer — a display-only string swap in the response body; no vendored file moves, and the swap simply no-ops if the wording ever changes upstream. The machine `source` value itself stays the vendored "we opened this conversation" value, because it is also what keeps dm-setter's own first-DM triage switched off for these threads (an outreach reply is not a cold DM to be triaged).

### Setup

1. Give the server a PostgreSQL `DATABASE_URL` (InstantDM runs on Postgres; its data lives in the `inbound` schema of the same database — created automatically, no collision with Maison's tables). SQLite-only installs keep working for outbound, and the InstantDM section explains what it needs instead.
2. `cd server && npm install && npm start`. The vendored app's dependencies install with the platform (postinstall); its compiled `dist/` ships in the box (rebuild with `bash scripts/build-inbound.sh`).
3. Sign in to the dashboard → **InstantDM**. The dm-setter dashboard opens inside, already unlocked with your `ADMIN_PASSWORD` (`INBOUND_ADMIN_TOKEN` overrides).
4. Create your business there (Campaigns → Add a business: offer, tone, knowledge, booking link, InstantDM API key). Copy the **webhook link** shown on the InstantDM page and paste it into InstantDM's webhook field. Calendar/CRM webhook if you use one.
5. Run more than one InstantDM business? Link each sender to its own with the bulk-connect sheet (`POST /api/accounts/bulk-connect`: name, InstantDM key, Instagram account ID) — or set `INBOUND_CLIENT_ID` to make one business the default for unlinked senders.

Env vars (all optional unless noted): `INBOUND_ENABLED=0` to switch off, `INBOUND_PORT` (internal, default 3210), `INBOUND_DATABASE_URL` (defaults to `DATABASE_URL` scoped to the `inbound` schema), `INBOUND_CLIENT_ID`, `INBOUND_ADMIN_TOKEN`, `INBOUND_LLM_PROVIDER`, and pass-through of `INSTANTDM_API_KEY` / `INSTANTDM_WEBHOOK_SECRET` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` to the engine.

### What was removed

- The server no longer reads the Instagram inbox anywhere. `/ext/inbox/sync` answers so an unmodified extension keeps running, but nothing is recorded, triaged or drafted from it.
- `src/inbound.js` (the old extension-driven inbound engine) is gone, along with its reply queue: `/api/replies` and the draft approve/discard endpoints. The Inbox page's drafts area shows its empty state by design — real conversations now live on the InstantDM Inbox.
- Since v7.2.0 the extension no longer reads the inbox either: the sweep, the screen reader, the badge watcher, the DM-traffic capture, the read-receipt reporting and the per-thread cache are gone client-side. The extension keeps warm-up, outbound sending, warnings, the selector canary and every account-protection guard; its version is 7.1.0 → **7.2.0**. What stayed and why is written up in `ext/README.md`.

### Verified for this build

- Platform smoke suite (26 checks): ALL PASS (`node scripts/smoke-one.js`).
- v5.1 feature suite incl. the voice-clip flow (42 checks): ALL PASS (`node scripts/feats-v6.js`); the outbound v5 suite (feats-outbound.js): ALL PASS.
- Bridge end-to-end on a real PostgreSQL, **now with 3 accounts**: ALL PASS (40 checks, `DATABASE_URL=... node scripts/instantdm-e2e.js`) — a 3-row bulk-connect sheet links three senders to three businesses (a bad key fails its own row), each send lands on the RIGHT business's thread, a reply on one business flips only that lead and cancels only its follow-ups, echoes never duplicate, our own late echo on business B is handed back while A and C stand untouched, and every chat we started carries the "Reply to our outreach" label.
- The vendored InstantDM app, byte-identical to dm-setter v3.3 (checksum-verified against the pristine zip): its own suite passes (104 tests: unit + Postgres integration on a migrated database).
- Real-browser UI pass: nav intact, all eight pages render, the InstantDM embed mounts and is unlocked with the three linked senders visible in the status payload, zero JS errors (`node scripts/ui-test-v6.js`).

One upstream quirk worth knowing (not touched, per RULE 1): dm-setter v3.3's notification query 500s on Postgres when no client is selected. The proxy scopes the embedded dashboard's bell to the resolved business (or returns an empty bell before a business exists), so the page never sees it.

### The v4.1.0 core

**DM Setter + Maison Setter, merged into ONE platform.** One server, one database, one dashboard, one Chrome extension — two engines plugged into the same spine: outbound (cold outreach) and inbound (everyone who writes back or writes in), with an automatic handoff between them.

Same install as before (this is Maison Setter's server + extension, upgraded in place):

- **Server**: `cd server && npm install && npm start` — Node ≥ 22, SQLite by default (`DB_PATH`), PostgreSQL automatically when `DATABASE_URL` is set. Env vars unchanged: `ADMIN_PASSWORD`, `ANTHROPIC_API_KEY` (or `GEMINI_API_KEY`), `PUBLIC_URL`, `DEFAULT_TZ`.
- **Extension**: Chrome → Load unpacked → the `ext/` folder. Same pairing flow (`me1.` codes), same permanent tabs, same warm-up engine.

---

## What the merge added

### 1. The Inbound Engine (DM Setter, ported onto the core) — `server/src/inbound.js`
DM Setter's conversation brain now runs inside Maison's server, on Maison's `leads`/`messages`/`tasks` tables:

- **It knows who started each conversation.** Every thread is classified at ingest: `initiator = "lead"` (they DM'd you first → warm welcome, answer the question) or `initiator = "us"` (you wrote first → no re-introduction, answer like you know them). The Threads UI shows this label on every conversation.
- **The handoff.** The moment a cold-outbound lead answers, pending `dm`/`followup` tasks are cancelled (the outbound engine is locked out), the lead flips to `replied`, and the inbound engine drafts the answer.
- **First-touch triage** (AI): spam / vendor pitches are ignored on arrival; personal messages or complaints go straight to a human with a notification.
- **Hard opt-out** (no AI involved): "stop / unsubscribe / don't message me" → do-not-contact + a one-line goodbye.
- **Guarded replies**: every AI reply is checked — max length, no boilerplate, no foreign links (only the campaign's booking link), em-dashes stripped. Failures become human handoffs.
- **Debounced drafting**: bursts of messages produce ONE answer, drafted a few seconds after the burst settles.
- Opt-out/triage/organic-add all ride the existing extension inbox sync (`/ext/inbox/sync`) — no new browser code needed for reading.

### 2. Personal vs Client workspace
- Top-bar switch: **Personal / Client**, stored per browser and on the server (`GET/PUT /api/workspace`).
- Per-campaign `mode` field: `personal` (full machine) or `client` (**inbound-only**). The scheduler refuses to serve `dm`/`followup` tasks for client campaigns — a client's accounts can only ever answer people who wrote in.
- In Client view, the sidebar hides the whole outbound machine (Review, Import, Senders, Warm-up, Supervisor, etc.).

### 3. Bulk add accounts
Paste a list of usernames → every account is created on a campaign in one go, each with its own pairing code to copy. `POST /api/accounts/bulk`, UI on **Account tools**.

### 4. The AI Copilot orb (bottom-right, Instantly-style)
Floating orb on every page. Chat with it; it has a live snapshot of the platform (campaigns, counts, recent leads) and can **execute real actions**: create/edit campaigns, reply to a lead, move a lead's stage/pipeline, bulk-add accounts, run deliverability tests, pause/resume campaigns, stop everything. Real-effect actions come back as a **Confirm** button — you click, it executes. `POST /api/copilot/chat` + `POST /api/copilot/confirm`, quick tools at `/api/copilot/summary`.

### 5. Outbound upgrades (the "make it a top-notch SaaS" pass) — `server/src/deliverability.js`
- **A/B testing, Instantly-style**: per-campaign opener variant pools and per-step follow-up variant pools (`PUT /api/clients/:id/variants`). Each lead gets a sticky arm; `GET /api/deliverability/ab` reports sent / replies / interested / booked / reply-rate per arm. UI: **Outbound tuning** page with a results table.
- **DM gaps**: per-campaign pacing profile (min/max gap minutes, jitter %, hourly burst cap, reply delay + jitter). Enforced in the scheduler before every send; never below the 3-minute hard floor. `PUT /api/deliverability/gap`.
- **Deliverability tests** (the "Inbox placement" analog): queue a health-check on any sender — profile loads, DM box opens, story tray present, explore renders. Runs through the existing test bench; the extension executes it read-only and reports per-check pass/fail with history. `POST /api/deliverability/run` + list/cancel; UI: **Account tools → Deliverability tests**.

### 6. Merged dashboard (Maison's Apple-style shell, both systems inside)
- Sidebar in three sections: **Command Center** (shared) · **Inbound DMs** (Inbound Home, Threads — DM Setter's pages, rebuilt on Maison's components with the same theme) · **Outbound machine** (Maison's pages) · Workspace.
- **Threads** is DM Setter's 3-pane chat: filterable conversation list, iMessage-style bubbles, right rail with lead score, initiator ("They messaged first" / "We started it"), AI-draft approve/discard, one-click stage moves.
- Everything else (Overview, Leads, Pipeline, Campaigns, Appointments, Analytics, Review, Warm-up, Supervisor, Lab, Settings…) is Maison's, untouched.

## Version bumps
- Server `3.11.2` → `4.0.0` · extension `6.14.3` → `7.0.0` · dashboard `3.7.0` → `4.0.0`.

## Deploy to Railway (the `server/` folder)
Everything Railway needs is already in the box: `server/Dockerfile` (Node 22, port 3000), `server/railway.json` (Dockerfile builder, healthcheck on `/health`, restart on failure), `server/.env.example`.

1. Push this repo to GitHub (or drag the folder into Railway's Deploy from GitHub), and set the **Root Directory** to `server/` — or run `railway init` + `railway up` from inside `server/`. Railway detects `railway.json` and builds the Dockerfile by itself.
2. Set the variables: `ADMIN_PASSWORD` (required — the dashboard password), `ANTHROPIC_API_KEY` *or* `GEMINI_API_KEY` (powers the bouncer, AI openers, reply drafts and the copilot orb), `DEFAULT_TZ` (optional), `PUBLIC_URL` (optional).
3. Storage: either mount a **Volume at `/data`** (keeps the SQLite file at `DB_PATH=/data/magnetengine.db` across deploys) or attach Railway Postgres and set `DATABASE_URL` — Postgres is used automatically when present. Migrate an old SQLite file with `node scripts/migrate-sqlite-to-postgres.js <file> "$DATABASE_URL"`.
4. Deploy. Health check: `GET /health` → `{"ok":true,...}`. Sign in with `ADMIN_PASSWORD`, then load the Chrome extension from `ext/` and pair each sender with its pairing code.

## Try the merged UI without deploying (`ui-preview/`)
Open `ui-preview/index.html` in any browser — the full dashboard with two seeded campaigns, conversations on both engines, A/B results and the copilot orb, running on canned sample data (no server, nothing sends). In the preview the copilot chats on canned answers and AI endpoints answer "not configured in this static preview".

## Verified
- 26-endpoint API smoke suite: ALL PASS (`server/scripts/smoke-one.js`).
- Real-browser UI test: login, all nav items, workspace switch hiding outbound pages in Client mode, Threads 3-pane render, orb with suggestion chips — zero JS errors (`server/scripts/ui-test.js`).

## New files / what changed
| File | What |
|---|---|
| `server/src/inbound.js` | NEW — the inbound engine (ingest, triage, handoff, guarded reply drafting) |
| `server/src/copilot.js` | NEW — the copilot orb: chat + executable actions |
| `server/src/deliverability.js` | NEW — A/B stats, DM gap pacing, deliverability test queue |
| `server/src/db.js` | + columns (`clients.mode`, `opener_variants`, `followup_variants`, `dm_gap`; `leads.inbound_*`) + `deliverability_tests` table (SQLite & PG) |
| `server/src/server.js`, `ext.js`, `api.js`, `scheduler.js`, `leads.js` | module wiring, inbox-sync → inbound engine, new routes, A/B pick at task creation, gap gating, client-mode gating |
| `server/public/views6.js` | NEW — Inbound Home, Threads, Outbound tuning, Account tools, the orb, workspace switch |
| `server/public/index.html`, `app.js`, `style.css` | shell: brand, script tag, nav sections + client-mode hiding, orb/threads CSS |
| `ext/content.js`, `ext/background.js` | `runDeliverability` runner + result passthrough (extension v7.0.0) |


---

## v4.1.0 — the Instantly-grade UI pass

### The look
- **Inter** replaces Plus Jakarta Sans (self-hosted variable font, works offline).
- Raw dark operations theme by default: near-black `#0f1115` panels, flat 1px borders, 3–4px radii, dense 13px type, one restrained blue accent. Light mode stays available under Display → Theme.

### Sender accounts (the page you asked for)
Rebuilt on the Instantly Email-Accounts pattern: dense data table (checkbox column, Search / Status / Tag / Campaign filters, green Active pills, health 0–100), bulk bar (Pause / Resume / Quarantine / **Recall queued DMs**), and a **Pause everything** kill switch in the header. Clicking a row opens the **Account Details drawer with three tabs**:
- **Warmup** — enable toggle with "Started on <date>", past-week summary (received / sent / rescued-from-requests), a 7-day sent-vs-spam bar chart, increase per day (1–4), daily warm-up limit, reply rate %, warm-up filter tag, disable-slow-warmup, weekdays-only, read emulation, warm link domain, open rate %, spam protection %, mark important %.
- **Settings** — daily campaign limit, minimum wait time, inbox placement test cap, sender name, signature, human-takeover alert email (the reply-to equivalent), campaign slow ramp, the one allowed booking-link domain (the tracking-domain equivalent).
- **Campaigns** — which campaigns this sender feeds, per-campaign pause, queue and sent-today columns.

### 20 features added
Warmup summary card + chart · warmup advanced pack · ramp/disable-slow-warmup · daily cap + reply-rate target · warmup filter tag pool · inbox-placement test cap · per-campaign deliverability checklist (auto-checked from real state) · A/B promote-winner button · per-campaign stop conditions · saved inbox views in Threads · lead tags + tag filter on Leads · import column-mapping + preview step (queued/duplicates/skipped before commit) · per-lead activity timeline in the lead drawer · recall queued DMs · master minimum-wait global safe-lock (Settings) · account health score 0–100 · daily digest in plain words (Campaigns) · header-level Pause + kill switch · booking-link domain setting enforced by the guard · API keys + event webhooks (message.sent / reply.received off the event bus).

### Inbound, as descriptive as outbound
Every inbound page now carries the trio — **What this does / What the engine did in 24h / What needs you** — and every AI draft shows its **evidence** (intent detected, rule fired, why the guard touched it). New pages: **Intent board** (replies sorted by what people actually want), **Reply quality** (guard receipts: sent/rewritten/rejected with reasons), **Handoffs** (conversations the engine refused to answer alone, each with the reason it stopped).

### Server endpoints this UI expects (added to the mock; implement on the server when wiring)
`GET /api/accounts/:id/detail` (warmup + settings + campaigns blocks) · `PUT /api/accounts/:id/warmup` · `PUT /api/accounts/:id/settings` · `POST /api/accounts/pause-all` · `POST /api/accounts/bulk-action` · `POST /api/accounts/recall-queued` · `GET/PUT /api/campaign/stops` · `POST /api/deliverability/ab/promote` · `GET /api/deliverability/checklist` · `GET /api/reply-quality` · `GET /api/inbound/engine` · `PUT /api/webhooks` · `PUT /api/settings { masterMinWait }`.
Until a server implements them, the pages degrade gracefully (empty states, sensible defaults) — no errors.

### UI preview
`ui-preview/` is the same UI running on sample data (`python3 -m http.server` in that folder and open it). Everything interactive works against in-memory mock endpoints, including the account drawer, saved views, tags (stored in this browser), checklist, stop conditions, and the A/B promote button.

---

## v4.2.0 — the consolidated UI (33 pages → 8)

The whole dashboard was reorganized around how the platform is actually used. **Nothing was removed** — every old page lives on as a tab, a board or an accordion section, and every old deep link (`#/threads`, `#/handoffs`, `#/accounts`, `#/warmup`, `#/reports`, `#/review`, `#/import`, `#/pipeline`, `#/appointments`, `#/opportunities`, `#/intent`, `#/replyQuality`, `#/outbound`, `#/onboarding`, `#/builder`, `#/profile`, `#/knowledge`, `#/apiKeys`, `#/supervisor`, `#/lab`, `#/runner`, `#/live`, `#/test`, `#/diary`) redirects to the new spot automatically.

### The eight pages

| Page | What it absorbed |
|---|---|
| **Home** | The old Overview, plus the AI copilot orb on every page — restyled Instantly-assistant style: "How can I help?" + the four suggestion chips + "Ask Maison AI…" input, still able to execute real actions with Confirm buttons. |
| **Inbox** | Outbox + Threads + Handoffs + Inbound Home are now one conversation hub. Chip tabs: Engine (the inbound digest: what the engine did in 24h, what needs you, how it works), All, Needs you, Drafts, **Handoffs** (with the reason the engine stopped, shown as a banner in the thread), **Outbox** (queued outbound DMs per lead, with a queue card in the side rail), Interested, Booked, Cold — plus saved views. AI drafts with evidence, approve/discard, stage moves, free compose all unchanged. |
| **Campaigns** | Inbound and outbound campaigns in ONE Instantly-style list (search, type/status filters, progress bars, activity, created date, per-row pause). Click a campaign → detail with five tabs: **Overview** (KPIs, senders feeding it, editor), **Leads** (per-campaign lead table with scores + a pipeline-board toggle), **Flow** (A/B opener & follow-up variant pools + results + promote-winner), **Analytics** (Instantly-grade dashboard: Started / Sent / Replies / Positive / Opportunities / Value, sent-vs-replies trend chart, per-step A/B table), **Settings** (DM gap pacing profile + per-campaign stop conditions + editor). The deliverability checklist and daily digest live on the list page. |
| **Leads** | Leads + Pipeline (kanban) + Review + Lead quality + Appointments + Opportunities + Import are one hub with tabs. |
| **Analytics** | New performance dashboard on top (big stat blocks + trend), with Reports, Reply quality and the Intent board as tabs, and the full ROI / funnel / revenue-attribution engine below. |
| **Senders** | Sender accounts + Senders live + Sender test + Account tools (bulk add, deliverability tests) are one page with tabs. Warm-up stays where v4.1 put it: click any account → the drawer with Warmup (summary + chart + basics + advanced pack), Settings (caps, identity, ramp, link domain) and Campaigns tabs. |
| **Workspace** | Onboarding, AI builder, Business profile, Knowledge & script, API & webhooks, AI supervisor, AI Lab and Runner (VPS) are now accordion sections on one page (deep-linkable via `#/workspace?tab=...`). |
| **Settings** | Workspace-wide settings, unchanged. |

### Also in this pass
- **The Personal / Client workspace switch is gone** (top bar and the client-mode nav hiding). Campaign mode is untouched on the server; the UI simply no longer branches on it.
- Campaign analytics endpoint used by the UI: `GET /api/campaigns/:id/analytics` (optional — the detail tab falls back to A/B arms + ROI per-campaign numbers when the server does not implement it).
- Day diary page removed as requested (its data was warm-up narration, visible on Senders live cards).
- New view file: `server/public/views9.js` (all merged pages + route aliases). Modified: `app.js` (nav, aliases, filters), `views6.js` (orb restyle, workspace switch removed), `views.js` (v4.2 what's-new card), `style.css`, `index.html`. `views2.js/views3.js/views4.js/views5.js/views7.js/views8.js` are untouched and still power the embedded views.


## v5 upgrade

This build adds the full 60-feature upgrade (20 outbound, 20 inbound, 20 extension). Read FEATURES-V5.md for the complete list, the new endpoints and every setting key. Nothing was removed: the v4.2.0 behavior, endpoints and env vars all work exactly as before, and the bundled ext/ folder is the upgraded v7 extension.
