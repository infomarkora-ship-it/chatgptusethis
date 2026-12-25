/* InstantDM inbound host + bridge (v6.0.0).
 *
 * RULE 1: this module never touches a line of the InstantDM app (server/inbound/**). It runs the
 * vendored dm-setter v3.3 as a child process, reverse-proxies it under /inbound/* on the shared
 * dashboard, and bridges the two engines through InstantDM's OWN documented database schema:
 *
 *   outbound -> inbound : when the extension reports a sent DM/follow-up, the send is recorded on
 *   the lead's InstantDM thread (contact + conversation + one 'out' message), so the InstantDM AI
 *   sees "we messaged first" in the transcript (its own historyToMessages prepends
 *   "[You sent the first message.]" when a thread opens with our turn). No InstantDM code changed.
 *
 *   inbound -> outbound : a poller reads new InstantDM messages and, when a lead replies, marks the
 *   Maison lead as replied and cancels every pending dm/followup task, so the outbound engine stops
 *   following up. Comment/booking/knowledge/AI-reply flows stay 100% inside InstantDM.
 *
 *   self-send guard : our own outbound sends must never read as a human taking over. Sends recorded
 *   here carry the extension's Instagram message id, so InstantDM's own echo check
 *   (messageIdKnown / recentOutboundWithBody) classifies them as ours. If an echo still lands as a
 *   takeover (no message id reported, late relay), the poller sees that the takeover bubble is our
 *   own outbound text and hands the thread back to the AI through InstantDM's admin API.
 *
 * Inbound relies 100% on InstantDM: the server no longer reads the Instagram inbox anywhere.
 */
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { now, DAY, str, num, j } = require("./util");
const { parseCookies } = require("./http");

const TICK_MS = 10_000;
/* v6.1: the plain-English label recorded on every conversation the outbound engine opened. It rides
   the vendored conversation's own lead_notes column (shown on the InstantDM dashboard and fed to its
   AI as "Notes so far"), so chats we started are labelled as replies to OUR outreach - never as
   comment leads - without changing a line of the vendored app. */
const OUTREACH_NOTE = "Reply to our outreach: Maison One started this thread with a cold DM - the first message below is ours, no comment or inbound DM came first.";

function createInstantdm(ctx) {
  const { db, cfg, auth, leads, bus } = ctx;
  const log = (...a) => console.log("[instantdm]", ...a);

  const S = {
    state: "off", reason: "", child: null, attempts: 0,
    stats: { sendsBridged: 0, repliesLinked: 0, takeoversRepaired: 0, bookings: 0, pending: 0 },
    lastTick: 0, lastError: "", timer: null, clientId: "", clientsAt: 0, stopping: false,
  };

  /* ---------- configuration (env wins, maison defaults fill the rest) ---------- */
  const baseDbUrl = () => (cfg.dbPath && /^postgres:\/\//.test(cfg.dbPath) ? cfg.dbPath : "");
  const inboundDbUrl = () => {
    if (process.env.INBOUND_DATABASE_URL) return process.env.INBOUND_DATABASE_URL;
    const base = baseDbUrl();
    if (!base) return "";
    try {
      const u = new URL(base);
      u.searchParams.set("options", "-c search_path=inbound");
      return u.toString();
    } catch { return base + (base.includes("?") ? "&" : "?") + "options=-c%20search_path%3Dinbound"; }
  };
  const adminToken = () => str(process.env.INBOUND_ADMIN_TOKEN, 200) || cfg.adminPassword || "";
  const internalPort = () => num(process.env.INBOUND_PORT, 3210) || 3210;
  const publicBase = () => (cfg.publicUrl ? cfg.publicUrl.replace(/\/+$/, "") + "/inbound" : `http://127.0.0.1:${internalPort()}`);
  const inboundProvider = () =>
    str(process.env.INBOUND_LLM_PROVIDER, 20) || (process.env.ANTHROPIC_API_KEY ? "anthropic" : (process.env.GEMINI_API_KEY ? "gemini" : "anthropic"));

  let pool = null;
  const q = async (text, params = []) => {
    if (!pool) {
      const url = inboundDbUrl();
      if (!url) throw new Error("no inbound database url");
      const { Pool } = require("pg");
      pool = new Pool({ connectionString: url, max: 4 });
    }
    return (await pool.query(text, params)).rows;
  };

  /* ---------- lifecycle ---------- */
  async function ensureSchema() {
    const base = baseDbUrl() || process.env.INBOUND_DATABASE_URL;
    if (!base) throw new Error("InstantDM needs PostgreSQL: set DATABASE_URL (or INBOUND_DATABASE_URL).");
    const { Pool } = require("pg");
    const p = new Pool({ connectionString: base, max: 1 });
    try { await p.query(`CREATE SCHEMA IF NOT EXISTS inbound`); } finally { await p.end(); }
  }

  async function start() {
    if (process.env.INBOUND_ENABLED === "0" || process.env.INBOUND_ENABLED === "false") {
      S.state = "off"; S.reason = "INBOUND_ENABLED=0"; return;
    }
    if (!adminToken()) { S.state = "error"; S.reason = "No ADMIN_PASSWORD set: the InstantDM dashboard would be unreachable."; return; }
    try { await ensureSchema(); } catch (e) { S.state = "error"; S.reason = e.message; log("schema:", e.message); return; }
    S.state = "starting"; S.reason = "";
    const env = {
      ...process.env,
      DATABASE_URL: inboundDbUrl(),
      ADMIN_TOKEN: adminToken(),
      PORT: String(internalPort()),
      WORKER_INLINE: process.env.INBOUND_WORKER_INLINE || "1",
      PUBLIC_BASE_URL: publicBase(),
      LLM_PROVIDER: inboundProvider(),
    };
    // dm-setter's config requires an AI key to construct its client at boot. With no key at all,
    // hand it a placeholder so the platform still comes up (its calls fail with a clear auth error
    // on the Health page instead of a restart loop). No InstantDM file is touched.
    if (!process.env.ANTHROPIC_API_KEY && !process.env.GEMINI_API_KEY) env.ANTHROPIC_API_KEY = "missing-key-placeholder";
    const cwd = path.join(__dirname, "..", "inbound");
    S.child = spawn(process.execPath, ["dist/server.js"], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    S.startedAt = now(); S.attempts++;
    S.child.stdout.on("data", (d) => { const t = String(d).trim(); if (t) log(t.slice(0, 400)); });
    S.child.stderr.on("data", (d) => log(String(d).trim().slice(0, 400)));
    S.child.on("exit", (code) => {
      S.child = null;
      if (S.stopping) return;
      log(`host exited (code ${code}), attempt ${S.attempts}`);
      if (S.attempts >= 5) { S.state = "error"; S.reason = `The InstantDM host keeps stopping (exit code ${code}). Check the server logs.`; return; }
      S.state = "starting";
      setTimeout(() => { if (!S.stopping) start(); }, Math.min(30_000, 2000 * S.attempts));
    });
    const up = await new Promise((res) => {
      const t0 = Date.now();
      const iv = setInterval(() => {
        const rq = http.get({ host: "127.0.0.1", port: internalPort(), path: "/health", timeout: 1500 }, (r) => { clearInterval(iv); r.resume(); res(true); });
        rq.on("error", () => {}); rq.on("timeout", () => rq.destroy());
        if (Date.now() - t0 > 30_000) { clearInterval(iv); res(false); }
      }, 600);
    });
    if (!up) { S.state = "error"; S.reason = "The InstantDM host did not answer /health within 30s."; return; }
    S.state = "on"; S.attempts = 0;
    log(`host up on 127.0.0.1:${internalPort()} (dashboard proxied at /inbound, worker inline)`);
    if (!S.timer) S.timer = setInterval(() => tick().catch((e) => { S.lastError = e.message; }), TICK_MS);
    tick().catch((e) => { S.lastError = e.message; });
  }

  async function stop() {
    S.stopping = true;
    if (S.timer) clearInterval(S.timer);
    if (S.child) { try { S.child.kill("SIGTERM"); } catch { /* already gone */ } }
    if (pool) { try { await pool.end(); } catch { /* closing */ } pool = null; }
  }

  /* ---------- the shared dashboard: reverse proxy under /inbound/* ----------
     v6.1: the rewrite also relabels the vendored "How they found us" text for conversations the
     outbound engine opened. The frozen renderer can only say "We DM'd them after they commented"
     for the source value we write; the proxy presents the truth instead. These are display-only
     string swaps in the response body - the vendored files, its data and its behaviour stay
     byte-identical, and if a future vendored version words it differently the swap simply no-ops. */
  const REWRITE_HTML = (body) => body
    .replaceAll("'/api/", "'/inbound/api/").replaceAll('"/api/', '"/inbound/api/')
    .replaceAll("/assets/", "/inbound/assets/")
    .replaceAll("We DM\u2019d them after they commented", "Reply to our outreach (we sent the first message)")
    .replaceAll("DM\u2019d after their comment", "Reply to our outreach");
  const sessionOk = (req) => auth.sessionOk(parseCookies(req.headers.cookie).me_session);

  async function proxy(req, res, url) {
    const rest = url.pathname.replace(/^\/inbound/, "") || "/";
    const isWebhook = rest.startsWith("/webhooks/");           // InstantDM's own auth (token/signature); must stay reachable from the platform
    if (!isWebhook && !sessionOk(req)) {
      res.writeHead(401, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "Please sign in." }));
    }
    // The dashboard's bell polls /api/notifications without a client until one is selected, and the
    // vendored v3.3 query for that case 500s on Postgres (its own `LIMIT $2` with one bound param).
    // Rather than touch a line of the InstantDM app (RULE 1), the proxy scopes that poll to the
    // resolved business - exactly what the dashboard itself does once a client is selected.
    let upstreamPath = rest + url.search;
    if (rest === "/api/notifications" && !url.searchParams.has("clientId")) {
      // A resolved business scopes the poll; with none yet, a nil uuid returns a valid empty bell
      // instead of tripping the vendored query's unbound-parameter 500.
      const cid = (await inboundClientId()) || "00000000-0000-0000-0000-000000000000";
      upstreamPath = rest + (url.search ? url.search + "&" : "?") + "clientId=" + encodeURIComponent(cid);
    }
    const headers = { ...req.headers };
    delete headers.host; delete headers.connection; delete headers["content-length"];
    delete headers["accept-encoding"];                          // keep responses uncompressed so the HTML rewrite is byte-exact
    if (rest.startsWith("/api/") && sessionOk(req)) {
      headers.authorization = `Bearer ${adminToken()}`;          // inside the iframe the dashboard is already behind Maison's sign-in
    }
    const upstream = http.request({ host: "127.0.0.1", port: internalPort(), path: upstreamPath, method: req.method, headers }, (ur) => {
      const ct = String(ur.headers["content-type"] || "");
      const head = { ...ur.headers };
      if (ur.headers.location && /^\/(?!inbound)/.test(ur.headers.location)) head.location = "/inbound" + ur.headers.location;
      if (ct.includes("text/html")) {
        if (head["content-security-policy"]) head["content-security-policy"] = String(head["content-security-policy"]).replace(/frame-ancestors[^;]*;?\s*/g, "");
        const chunks = [];
        ur.on("data", (c) => chunks.push(c));
        ur.on("end", () => {
          delete head["content-length"];
          res.writeHead(ur.statusCode, head);
          res.end(Buffer.from(REWRITE_HTML(Buffer.concat(chunks).toString("utf8")), "utf8"));
        });
        return;
      }
      res.writeHead(ur.statusCode, head);
      ur.pipe(res);
    });
    upstream.on("error", () => {
      if (!res.headersSent) { res.writeHead(502, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "The InstantDM host is not running." })); }
      else try { res.end(); } catch { /* gone */ }
    });
    if (req.method === "GET" || req.method === "HEAD") upstream.end();
    else req.pipe(upstream);                                    // webhooks: the HMAC is computed over the raw bytes
  }

  /* ---------- which InstantDM business do Maison leads belong to? ----------
     v6.1: each outbound sender can link to its OWN InstantDM business (accounts.instantdm_client_id,
     resolved from the business's platform_api_key by the bulk-connect sheet). Resolution order for
     any sender-scoped work: the sender's linked business, else INBOUND_CLIENT_ID, else the single
     business on the vendored side. Cross-business reads (the reply poller) scope their lead
     matching to the Maison accounts linked to the business the row belongs to, so two businesses
     that both know a similar contact can never flip each other's leads. */
  async function inboundClientId() {
    if (S.clientId && now() - S.clientsAt < 60_000) return S.clientId;
    const forced = str(process.env.INBOUND_CLIENT_ID, 60);
    let rows = [];
    try { rows = await q(`SELECT id, name FROM clients ORDER BY created_at`); } catch (e) { S.lastError = e.message; return ""; }
    if (forced) {
      if (!rows.some((r) => r.id === forced)) return "";
      S.clientId = forced; S.clientsAt = now(); S.reason = ""; return forced;
    }
    if (rows.length === 1) { S.clientId = rows[0].id; S.clientsAt = now(); S.reason = ""; return rows[0].id; }
    if (!rows.length) { S.reason = "no business yet: create one on the InstantDM dashboard (Campaigns)"; return ""; }
    S.reason = "several businesses: link each sender to its own (Account tools) or set INBOUND_CLIENT_ID";
    return "";
  }

  /* A sender's linked business, validated against the vendored clients table (60 s cache). */
  const clientCache = new Map();                       // id -> { ok, at }
  async function resolveClientId(cid) {
    cid = str(cid, 60);
    if (!cid) return "";
    const c = clientCache.get(cid);
    if (c && now() - c.at < 60_000) return c.ok ? cid : "";
    let ok = false;
    try { ok = (await q(`SELECT 1 AS x FROM clients WHERE id = $1`, [cid])).length > 0; } catch (e) { S.lastError = e.message; }
    clientCache.set(cid, { ok, at: now() });
    return ok ? cid : "";
  }
  async function clientForAccount(account) {
    const linked = await resolveClientId(account && account.instantdm_client_id);
    return linked || (await inboundClientId());
  }
  /* Maison sender accounts linked to a given InstantDM business (60 s cache). Empty means the
     business has no linked sender: every read then falls back to the legacy unscoped match. */
  const acctCache = new Map();                         // business id -> { rows, at }
  async function accountsForClient(cid) {
    if (!cid) return [];
    const c = acctCache.get(cid);
    if (c && now() - c.at < 60_000) return c.rows;
    let rows = [];
    try { rows = db.all(`SELECT id, label, ig_username, client_id FROM accounts WHERE kind = 'sender' AND instantdm_client_id = ?`, cid); } catch { rows = []; }
    acctCache.set(cid, { rows, at: now() });
    return rows;
  }
  /* The Maison campaign ids a business's rows may touch (its linked senders' campaigns). */
  async function clientScopeFor(cid) {
    const accs = await accountsForClient(cid);
    return [...new Set(accs.map((a) => a.client_id).filter(Boolean))];
  }
  const inScope = (scoped) => (scoped && scoped.length ? ` AND client_id IN (${scoped.map(() => "?").join(",")})` : "");

  /* ---------- vendored-schema helpers (column names come from inbound/src/db/schema.sql) ---------- */
  const findContactById = (clientId, platformUserId) =>
    q(`SELECT * FROM contacts WHERE client_id = $1 AND platform_user_id = $2`, [clientId, String(platformUserId)]).then((r) => r[0] || null);
  const findContactByUsername = (clientId, username) =>
    q(`SELECT * FROM contacts WHERE client_id = $1 AND lower(username) = lower($2) LIMIT 1`, [clientId, username]).then((r) => r[0] || null);
  async function upsertContact(clientId, platformUserId, username) {
    const rows = await q(
      `INSERT INTO contacts (client_id, platform_user_id, username) VALUES ($1,$2,$3)
       ON CONFLICT (client_id, platform_user_id) DO UPDATE SET username = COALESCE(EXCLUDED.username, contacts.username)
       RETURNING *`, [clientId, String(platformUserId), username ?? null]);
    return rows[0];
  }

  async function recordOutboundMessage(clientId, contact, text, igMessageId, atMs) {
    let conv = (await q(`SELECT * FROM conversations WHERE client_id = $1 AND contact_id = $2 LIMIT 1`, [clientId, contact.id]))[0];
    if (!conv) {
      // source: the CHECK allows inbound_dm | story_reply | comment_opener | ad_comment. comment_opener
      // is the vendored value that means "WE opened this conversation" (and it keeps dm-setter's own
      // first-DM triage switched off for the thread - an outreach reply is not a cold DM). The plain
      // English label in lead_notes says what actually happened; the dashboard text for this source is
      // rewritten at the proxy layer (REWRITE_HTML) to match, so nothing under server/inbound/ moves.
      conv = (await q(`INSERT INTO conversations (client_id, contact_id, source, lead_notes) VALUES ($1,$2,'comment_opener',$3) RETURNING *`,
        [clientId, contact.id, OUTREACH_NOTE]))[0];
    }
    if (igMessageId) {
      const known = await q(`SELECT 1 AS x FROM messages WHERE client_id = $1 AND platform_message_id = $2`, [clientId, igMessageId]);
      if (known.length) return conv;
    }
    // Same text inside 5 minutes is almost always InstantDM relaying the very bubble we just
    // recorded (same echo, different id namespace). dm-setter's own brake uses the same window.
    const recent = await q(`SELECT 1 AS x FROM messages WHERE conversation_id = $1 AND direction = 'out'
                             AND created_at > now() - interval '5 minutes' AND lower(regexp_replace(body, '\\s+', ' ', 'g')) = lower(regexp_replace($2, '\\s+', ' ', 'g')) LIMIT 1`, [conv.id, text]);
    if (recent.length) return conv;
    if (!igMessageId) {
      // No Instagram message id was reported: a longer 6h body window so a repeated result
      // report can never double-record the same bubble.
      const dup = await q(`SELECT 1 AS x FROM messages WHERE conversation_id = $1 AND direction = 'out' AND body = $2 AND created_at > now() - interval '6 hours' LIMIT 1`, [conv.id, text]);
      if (dup.length) return conv;
    }
    await q(
      `INSERT INTO messages (client_id, conversation_id, direction, body, platform_message_id, created_at)
       VALUES ($1,$2,'out',$3,$4,COALESCE($5, now()))
       ON CONFLICT (client_id, platform_message_id) WHERE platform_message_id IS NOT NULL DO NOTHING`,
      [clientId, conv.id, text, igMessageId || null, atMs ? new Date(atMs).toISOString() : null]);
    await q(`UPDATE conversations SET last_outbound_at = COALESCE($2, last_outbound_at) WHERE id = $1`, [conv.id, atMs ? new Date(atMs).toISOString() : null]);
    return conv;
  }

  /* ---------- outbound -> inbound ---------- */
  /** Called (fire-and-forget) from scheduler.result() when the extension reports a sent dm/followup.
   *  v6.1: `account` (the sender that did the send) picks the InstantDM business when one is linked. */
  async function noteOutboundSend(lead, text, igMessageId, atMs = now(), account = null) {
    try {
      text = str(text, 2000).trim();
      if (!text || !lead) return;
      if (S.state !== "on") return park(lead, text, igMessageId, atMs);
      const clientId = await clientForAccount(account || (lead.sender_account_id ? db.get("SELECT * FROM accounts WHERE id = ?", lead.sender_account_id) : null));
      if (!clientId) return park(lead, text, igMessageId, atMs);
      const igId = str(lead.instagram_user_id, 60) || "";
      let contact = igId ? await findContactById(clientId, igId) : null;
      if (!contact && lead.username) contact = await findContactByUsername(clientId, lead.username);
      if (!contact && igId) contact = await upsertContact(clientId, igId, lead.username);
      if (!contact) return park(lead, text, igMessageId, atMs);   // the poller finishes this once the id is known
      await recordOutboundMessage(clientId, contact, text, igMessageId, atMs);
      db.run(`UPDATE inbound_pending_sends SET done = 1 WHERE lead_id = ? AND done = 0`, lead.id);
      S.stats.sendsBridged++;
    } catch (e) { S.lastError = e.message; log("noteOutboundSend:", e.message); }
  }
  function park(lead, text, igMessageId, atMs) {
    try { db.run(`INSERT INTO inbound_pending_sends(client_id, lead_id, text, ig_message_id, at, done) VALUES(?,?,?,?,?,0)`, lead.client_id || null, lead.id, text, igMessageId || "", atMs); } catch { /* never block a send report */ }
  }

  /* ---------- matching helpers ----------
     v6.1: both helpers accept an optional campaign-id scope (the campaigns the InstantDM business
     at hand is allowed to touch, via its linked senders). An empty/absent scope keeps the legacy
     unscoped match, so a business nobody linked yet behaves exactly as before. */
  const leadByIgId = (igUserId, scope = null) => igUserId
    ? (db.get(`SELECT * FROM leads WHERE instagram_user_id = ? AND COALESCE(merged_into, 0) = 0${inScope(scope)} ORDER BY updated_at DESC LIMIT 1`, String(igUserId), ...(scope || [])) || null) : null;
  const leadByUsername = (username, scope = null) => username
    ? (db.get(`SELECT * FROM leads WHERE username = ? AND COALESCE(merged_into, 0) = 0${inScope(scope)} ORDER BY updated_at DESC LIMIT 1`, String(username).toLowerCase(), ...(scope || [])) || null) : null;

  function handoffTasks(lead, why, inboundTsSec = 0) {
    const t = now();
    db.run(`UPDATE tasks SET status = 'skipped', done_at = ? WHERE lead_id = ? AND status IN ('pending','draft') AND type IN ('dm','followup')`, t, lead.id);
    const f = { last_activity_at: t };
    if (inboundTsSec) f.last_inbound_ts = inboundTsSec;          // the outbound scheduler reads this to stand down
    if (["new", "contacted"].includes(lead.stage)) f.stage = "replied";
    leads.touch(lead.id, f);
    db.run(`INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,?,?,?,?)`, t, lead.id, "good", "inbound_reply", `@${lead.username} replied on InstantDM: outbound follow-ups stopped (${why}).`);
    bus?.publish({ t: "lead", id: lead.id });
  }
  function growthNotify(lead, title, body, priority = "good") {
    try { ctx.growth?.notify?.({ kind: "instantdm", priority, title, body, leadId: lead.id, clientId: lead.client_id }); } catch { /* a notification never breaks the bridge */ }
  }

  /* ---------- echo discovery: InstantDM relays OUR send back; use it to bind lead <-> Instagram id ---------- */
  const oo = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
  function echoOf(payload) {
    const p = oo(payload), flat = { ...p, ...oo(p.data) };
    if (Array.isArray(flat.entry)) {
      for (const e of flat.entry) {
        const entryId = str(oo(e).id, 60);
        for (const m of Array.isArray(oo(e).messaging) ? oo(e).messaging : []) {
          const mo = oo(m), senderId = str(oo(mo.sender).id, 60), recipientId = str(oo(mo.recipient).id, 60);
          const msg = oo(mo.message);
          const mid = str(msg.mid, 120) ?? str(msg.message_id, 120);
          if (senderId && entryId && senderId === entryId && recipientId)
            return { recipientId, text: str(msg.text, 2000) ?? "", messageId: mid };
        }
      }
      return null;
    }
    const kind = String(flat.event ?? flat.type ?? flat.event_type ?? "").toLowerCase();
    if (!kind.includes("echo") && !kind.includes("outbound") && kind !== "dm_sent" && kind !== "message_sent") return null;
    const recipientId = str(flat.recipient_id, 60) ?? str(oo(flat.recipient).id, 60);
    const messageId = str(flat.message_id, 120) ?? str(flat.mid, 120);
    if (!recipientId || !messageId) return null;
    return { recipientId, text: str(flat.text, 2000) ?? str(flat.message, 2000) ?? "", messageId };
  }

  /* ---------- poller cursors (start from "now" so a first boot never replays history) ---------- */
  const cursor = (key) => {
    const v = db.setting(key, null);
    return v === null || v === undefined || v === "" ? null : num(v, 0);
  };
  const setCursor = (key, v) => db.setSetting(key, Number(v) || 0);
  const initCursor = async (key, sql) => {
    const c = cursor(key);
    const rows = await q(sql);
    const max = num(rows[0]?.max, 0) || 0;
    if (c === null || c > max) {            // first run, or the vendored database was reset underneath us: re-floor
      setCursor(key, max);
      return max;
    }
    return c;
  };

  async function tick() {
    if (S.state !== "on") return;
    S.lastTick = now();
    /* v6.1: the poller walks every business's rows (each row carries its own client_id and is
       scoped through its linked senders). A resolved default business is only the FALLBACK for
       rows that predate per-sender links - so with several businesses and no INBOUND_CLIENT_ID
       the poller still runs instead of standing down. */
    const fallbackId = await inboundClientId();
    let anyClients = 0;
    try { anyClients = (await q(`SELECT COUNT(*) AS n FROM clients`))[0]?.n || 0; } catch (e) { S.lastError = e.message; return; }
    if (!anyClients) return;
    db.run(`DELETE FROM inbound_pending_sends WHERE done = 0 AND at < ?`, now() - 14 * DAY);

    /* 0. pending sends whose Instagram id became known in the meantime (v6.1: each replayed send
       goes to the business its sender is linked to, falling back to the resolved default) */
    for (const p of db.all(`SELECT p.*, l.username AS lead_username, l.instagram_user_id, a.instantdm_client_id AS linked_client
                            FROM inbound_pending_sends p
                            JOIN leads l ON l.id = p.lead_id
                            LEFT JOIN accounts a ON a.id = l.sender_account_id
                            WHERE p.done = 0 ORDER BY p.id LIMIT 50`)) {
      const igId = p.instagram_user_id;
      if (!igId) continue;
      const cid = (await resolveClientId(p.linked_client)) || fallbackId;
      if (!cid) continue;
      try {
        const contact = await findContactById(cid, igId) || await upsertContact(cid, igId, p.lead_username);
        await recordOutboundMessage(cid, contact, str(p.text, 2000), str(p.ig_message_id, 120) || null, p.at);
        db.run(`UPDATE inbound_pending_sends SET done = 1 WHERE id = ?`, p.id);
        S.stats.sendsBridged++;
      } catch (e) { S.lastError = e.message; break; }
    }
    S.stats.pending = db.get(`SELECT COUNT(*) AS n FROM inbound_pending_sends WHERE done = 0`).n;

    /* 1. echo discovery (v6.1: an echo belongs to the business the raw event arrived for, and the
       lead match is scoped to that business's linked senders' campaigns) */
    const rawSince = await initCursor("inbound_cursor_raw", `SELECT COALESCE(MAX(id), 0) AS max FROM raw_events`);
    let maxRaw = rawSince;
    const raws = await q(`SELECT id, client_id, payload FROM raw_events WHERE id > $1 ORDER BY id LIMIT 500`, [rawSince]);
    for (const r of raws) {
      maxRaw = Math.max(maxRaw, r.id);
      const ev = echoOf(r.payload);
      if (!ev || !ev.recipientId) continue;
      const scope = await clientScopeFor(await resolveClientId(r.client_id) || fallbackId);
      let lead = leadByIgId(ev.recipientId, scope);
      if (!lead && ev.text) {
        const hit = db.get(`SELECT l.* FROM messages m JOIN leads l ON l.id = m.lead_id
                            WHERE m.direction = 'out' AND m.text = ? AND m.ts > ? AND COALESCE(l.merged_into, 0) = 0${inScope(scope)}
                            ORDER BY m.ts DESC LIMIT 1`, ev.text, Math.floor((now() - 7 * DAY) / 1000), ...(scope || []));
        if (hit) lead = hit;
      }
      if (!lead) continue;
      const cid = (await resolveClientId(r.client_id)) || fallbackId;
      const contact = await findContactById(cid, ev.recipientId) || await upsertContact(cid, ev.recipientId, lead.username);
      if (!lead.instagram_user_id) leads.touch(lead.id, { instagram_user_id: ev.recipientId });
      if (ev.text) await recordOutboundMessage(cid, contact, ev.text, ev.messageId, null);
      db.run(`UPDATE inbound_pending_sends SET done = 1 WHERE lead_id = ? AND done = 0`, lead.id);
    }
    if (maxRaw > rawSince) setCursor("inbound_cursor_raw", maxRaw);

    /* 2. replies: a new 'in' message = the lead answered; stop the outbound engine for them.
       v6.1: the reply belongs to the business its conversation carries, and only that business's
       linked campaigns can be flipped - two businesses that both know a similar contact stay
       isolated from each other. */
    const msgSince = await initCursor("inbound_cursor_msg", `SELECT COALESCE(MAX(id), 0) AS max FROM messages`);
    let maxMsg = msgSince;
    const msgs = await q(`SELECT m.id, m.body, m.created_at, cv.client_id, c.platform_user_id, c.username AS contact_username
                          FROM messages m JOIN conversations cv ON cv.id = m.conversation_id JOIN contacts c ON c.id = cv.contact_id
                          WHERE m.id > $1 AND m.direction = 'in' ORDER BY m.id LIMIT 500`, [msgSince]);
    const senderNames = new Set(db.all(`SELECT ig_username FROM accounts WHERE kind = 'sender'`).map((a) => String(a.ig_username || "").toLowerCase()));
    for (const m of msgs) {
      maxMsg = Math.max(maxMsg, m.id);
      const uname = (m.contact_username || "").toLowerCase();
      if (uname && senderNames.has(uname)) continue;            // one of our own sender accounts, never a lead
      const scope = await clientScopeFor(await resolveClientId(m.client_id) || fallbackId);
      let lead = leadByUsername(uname, scope) || leadByIgId(m.platform_user_id, scope);
      if (!lead) continue;
      if (uname && !lead.instagram_user_id) leads.touch(lead.id, { instagram_user_id: m.platform_user_id });
      const ts = Math.floor(new Date(m.created_at).getTime() / 1000) || Math.floor(now() / 1000);
      if (!db.get(`SELECT 1 AS x FROM messages WHERE lead_id = ? AND direction = 'in' AND text = ? AND ts = ?`, lead.id, m.body, ts)) leads.addMessage(lead.id, "in", m.body, ts);
      handoffTasks(lead, "the InstantDM AI answers from here", ts);
      S.stats.repliesLinked++;
    }
    if (maxMsg > msgSince) setCursor("inbound_cursor_msg", maxMsg);

    /* 3. bookings + self-send guard on takeovers (v6.1: scoped to the conversation's business) */
    const evSince = await initCursor("inbound_cursor_event", `SELECT COALESCE(MAX(id), 0) AS max FROM thread_events`);
    let maxEv = evSince;
    const events = await q(`SELECT id, conversation_id, kind, data FROM thread_events WHERE id > $1 AND kind IN ('human_takeover','call_booked','call_status_changed') ORDER BY id LIMIT 500`, [evSince]);
    for (const ev of events) {
      maxEv = Math.max(maxEv, ev.id);
      const conv = (await q(`SELECT c.*, ct.platform_user_id, ct.username AS contact_username FROM conversations c JOIN contacts ct ON ct.id = c.contact_id WHERE c.id = $1`, [ev.conversation_id]))[0];
      if (!conv) continue;
      const uname = (conv.contact_username || "").toLowerCase();
      if (uname && senderNames.has(uname)) continue;
      const scope = await clientScopeFor(await resolveClientId(conv.client_id) || fallbackId);
      if (ev.kind === "call_booked" || (ev.kind === "call_status_changed" && oo(ev.data).to === "call_booked")) {
        const lead = leadByUsername(uname, scope) || leadByIgId(conv.platform_user_id, scope);
        if (!lead) continue;
        const t = now();
        db.run(`UPDATE tasks SET status = 'skipped', done_at = ? WHERE lead_id = ? AND status IN ('pending','draft') AND type IN ('dm','followup')`, t, lead.id);
        leads.touch(lead.id, { stage: "booked", booked_at: t, last_activity_at: t, no_followup: 1, next_follow_at: null });
        db.run(`INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,?,?,?,?)`, t, lead.id, "good", "instantdm_booking", `@${lead.username} booked a call through InstantDM. Outbound stands down.`);
        growthNotify(lead, `@${lead.username} booked a call (InstantDM)`, "The call landed through InstantDM's booking flow. The lead is marked booked and outbound stopped.");
        S.stats.bookings++;
        continue;
      }
      // human_takeover: a real human, or our own outbound echo arriving without a message id?
      const lead = leadByUsername(uname, scope) || leadByIgId(conv.platform_user_id, scope);
      if (!lead) continue;
      const outs = await q(`SELECT body FROM messages WHERE conversation_id = $1 AND direction = 'out' AND created_at > now() - interval '24 hours'`, [ev.conversation_id]);
      const ours = outs.some((r) => db.get(`SELECT 1 AS x FROM messages WHERE lead_id = ? AND direction = 'out' AND text = ? AND ts > ? LIMIT 1`, lead.id, r.body, Math.floor((now() - 24 * DAY) / 1000)));
      if (!ours) continue;                                       // a real human reply: InstantDM's takeover decision stands
      try {
        const r = await fetch(`http://127.0.0.1:${internalPort()}/api/conversations/${ev.conversation_id}/handback`, {
          method: "POST", headers: { authorization: `Bearer ${adminToken()}`, "content-type": "application/json" }, body: "{}",
        });
        if (r.ok) {
          S.stats.takeoversRepaired++;
          log(`handed back to the AI: the takeover on @${lead.username}'s thread was our own outbound send`);
          db.run(`INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,?,?,?,?)`, now(), lead.id, "info", "instantdm", `Our own outbound message echoed back through InstantDM; the thread was handed back to the AI automatically.`);
        }
      } catch { /* the host may be restarting; unhandled takeovers stay visible on InstantDM's dashboard */ }
    }
    if (maxEv > evSince) setCursor("inbound_cursor_event", maxEv);
  }

  /* ---------- v6.1: bulk connect + status links ---------- */
  /** The InstantDM business whose platform API key matches the sheet row. Read-only on the
   *  vendored database; the key itself never lands in Maison's tables. */
  async function businessForKey(key) {
    const k = str(key, 200).trim();
    if (!k) return null;
    try {
      const rows = await q(`SELECT id, name FROM clients WHERE platform_api_key = $1 LIMIT 1`, [k]);
      return rows[0] ? { id: rows[0].id, name: rows[0].name } : null;
    } catch (e) { S.lastError = e.message; return null; }
  }
  async function links() {
    let rows = [];
    try { rows = db.all(`SELECT id, label, ig_username, ig_user_id, client_id, instantdm_client_id FROM accounts WHERE kind = 'sender' AND instantdm_client_id != '' ORDER BY id`); } catch { rows = []; }
    const out = [];
    for (const a of rows) {
      let clientName = "";
      try { const c = await q(`SELECT name FROM clients WHERE id = $1`, [a.instantdm_client_id]); clientName = c[0]?.name || ""; } catch { /* status only */ }
      out.push({ accountId: a.id, label: a.label, igUsername: a.ig_username, igUserId: a.ig_user_id || "", campaignId: a.client_id || null, clientId: a.instantdm_client_id, clientName });
    }
    return out;
  }

  /* ---------- status for the dashboard page ---------- */
  async function status() {
    const base = {
      enabled: S.state !== "off",
      state: S.state, reason: S.reason, lastError: S.lastError,
      port: internalPort(), publicBase: publicBase(), provider: inboundProvider(),
      stats: { ...S.stats }, lastTick: S.lastTick, clientId: S.clientId || "",
    };
    if (S.state === "off" || S.state === "error") return base;
    try {
      const rows = await q(`SELECT id, name FROM clients ORDER BY name`);
      base.clients = rows.length;
      const c = S.clientId || (rows.length === 1 ? rows[0].id : "");
      if (c) {
        const cl = await q(`SELECT id, webhook_secret, instantdm_webhook_secret FROM clients WHERE id = $1`, [c]);
        if (cl[0]) {
          const secret = cl[0].instantdm_webhook_secret || cl[0].webhook_secret;
          base.clientId = c;
          base.clientName = (rows.find((r) => r.id === c) || {}).name || "";
          base.webhookUrl = `${publicBase()}/webhooks/instantdm/${c}?token=${secret}`;
          base.calendarWebhookUrl = `${publicBase()}/webhooks/calendar/${c}?token=${cl[0].webhook_secret}`;
        }
      }
      if (rows.length > 1) base.reason = base.reason || "several businesses: link each sender to its own (Account tools) or set INBOUND_CLIENT_ID";
      base.links = await links();
      base.linkedAccounts = base.links.length;
    } catch (e) { base.lastError = e.message; }
    return base;
  }

  return { start, stop, proxy, tick, status, noteOutboundSend, adminToken, businessForKey, state: S };
}
module.exports = { createInstantdm };
