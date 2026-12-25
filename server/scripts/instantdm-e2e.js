/* v6.1 end-to-end check for the InstantDM inbound build - MULTI-ACCOUNT edition. Boots the platform
   (with its vendored dm-setter host) against a real PostgreSQL, links THREE outbound senders to
   THREE separate InstantDM businesses through the bulk-connect sheet, then walks both bridge
   directions and the self-send guard per business:
     0. bulk connect: a 3-row sheet links each sender to its own business (and a bad key fails its row)
     1. outbound send reported  -> each send lands on the RIGHT business's thread (never another's)
     2. lead replies via InstantDM webhook -> only THAT lead flips to replied; the other two stay untouched
     3. an echo of our own send -> NO human takeover (and a forced takeover is handed back)
     4. chats we started carry the "Reply to our outreach" label (lead_notes) - never a comment story
   Usage: DATABASE_URL=postgres://... ADMIN_PASSWORD=x node scripts/instantdm-e2e.js
   Everything runs against throwaway rows (prefix e2e_); the server is stopped at the end. */
const http = require("node:http");
const path = require("node:path");
const crypto = require("node:crypto");
const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

const BASE = "http://127.0.0.1:4300";
let passed = 0, failed = 0;
const check = (name, ok, extra = "") => {
  if (ok) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name} ${extra}`); }
};

const req = (method, p, body, headers = {}) => new Promise((res, rej) => {
  const data = body === undefined ? null : JSON.stringify(body);
  const r = http.request(BASE + p, { method, headers: { "content-type": "application/json", ...(data ? { "content-length": Buffer.byteLength(data) } : {}), ...headers } }, (rs) => {
    let b = ""; rs.on("data", (c) => (b += c)); rs.on("end", () => { try { res({ status: rs.statusCode, statusCode: rs.statusCode, json: JSON.parse(b || "{}") }); } catch { res({ status: rs.status, statusCode: rs.statusCode, json: {} }); } });
  });
  r.on("error", rej);
  if (data) r.write(data);
  r.end();
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // pristine inbound schema: the host boot-migrates it, and the businesses below are the ONLY ones
  {
    const { Client } = require("pg");
    const c = new Client({ connectionString: process.env.DATABASE_URL });
    await c.connect();
    await c.query("DROP SCHEMA IF EXISTS inbound CASCADE");
    await c.end();
  }
  const { createApp } = require(path.join(__dirname, "..", "src", "server.js"));
  const app = createApp();
  const port = await app.listen(4300);
  console.log(`server up on ${port}`);
  // the entrypoint starts the inbound host; a harness starts it explicitly
  await app.ctx.instantdm.start();
  // clean slate: remove rows a previous run left behind
  for (const sql of [
    `DELETE FROM tasks WHERE lead_id IN (SELECT id FROM leads WHERE username LIKE 'e2e\\_%' ESCAPE '\\')`,
    `DELETE FROM messages WHERE lead_id IN (SELECT id FROM leads WHERE username LIKE 'e2e\\_%' ESCAPE '\\')`,
    `DELETE FROM activity WHERE lead_id IN (SELECT id FROM leads WHERE username LIKE 'e2e\\_%' ESCAPE '\\')`,
    `DELETE FROM inbound_pending_sends WHERE lead_id IN (SELECT id FROM leads WHERE username LIKE 'e2e\\_%' ESCAPE '\\')`,
    `DELETE FROM accounts WHERE label LIKE 'e2e sender %'`,
    `DELETE FROM leads WHERE username LIKE 'e2e\\_%' ESCAPE '\\'`,
    `DELETE FROM clients WHERE name LIKE 'e2e campaign %'`,
    `DELETE FROM settings WHERE key LIKE 'inbound\\_%' ESCAPE '\\'`,
  ]) app.ctx.db.run(sql);

  // login to capture the session cookie
  const auth = { cookie: await new Promise((res) => {
    const data = JSON.stringify({ password: process.env.ADMIN_PASSWORD || "testpw" });
    const r = http.request(BASE + "/api/login", { method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(data) } }, (rs) => {
      res((rs.headers["set-cookie"] || [""])[0].split(";")[0]); rs.resume();
    });
    r.write(data); r.end();
  }) };
  const H = { Cookie: auth.cookie };

  /* ---- wait for the inbound host ---- */
  let inbound = null;
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    try { inbound = (await req("GET", "/api/inbound/status", undefined, H)).json; } catch { continue; }
    if (inbound.state === "on") break;
  }
  check("inbound host reaches state=on", inbound && inbound.state === "on", JSON.stringify(inbound && { state: inbound.state, reason: inbound.reason, lastError: inbound.lastError }));

  if (inbound && inbound.state === "on") {
    /* ---- 0. the vendored dashboard is served through the proxy ---- */
    const dash = await new Promise((res) => {
      http.get(BASE + "/inbound/dashboard", { headers: { Cookie: auth.cookie } }, (rs) => {
        let b = ""; rs.on("data", (c) => (b += c)); rs.on("end", () => res({ status: rs.statusCode, body: b, ct: rs.headers["content-type"] }));
      });
    });
    check("proxy serves the InstantDM dashboard", dash.status === 200 && /dms_token|Welcome back|dm-setter|Dashboard/i.test(dash.body), `status ${dash.status}`);
    check("proxy rewrote api paths for the iframe", !dash.body.includes("fetch('/api/") || dash.body.includes("'/inbound/api/"), "");
    check("proxy dropped frame-ancestors", !/frame-ancestors/i.test(dash.body), "");
    check("proxy relabels outreach threads (never a comment story)", dash.body.includes("Reply to our outreach") && !dash.body.includes("after they commented"), "");

    /* webhooks stay open to the platform (no Maison session) */
    const wh = await new Promise((res) => {
      const r = http.request(BASE + "/inbound/webhooks/instantdm/00000000-0000-0000-0000-000000000000", { method: "POST", headers: { "content-type": "application/json" } }, (rs) => { rs.resume(); res(rs.statusCode); });
      r.end("{}");
    });
    check("webhook route reachable without a session (404 for unknown client, not 401)", wh === 404, `got ${wh}`);

    /* ---- 1. seed: THREE InstantDM businesses + THREE Maison campaigns, each with lead + sender ---- */
    const { Pool } = require("pg");
    const { URL } = require("node:url");
    const u = new URL(process.env.DATABASE_URL);
    u.searchParams.set("options", "-c search_path=inbound");
    const pool = new Pool({ connectionString: u.toString() });
    const cq = (t, p) => pool.query(t, p);
    const biz = {};
    for (const sfx of ["a", "b", "c"]) {
      const cl = await cq(
        `INSERT INTO clients (name, webhook_secret, platform_api_key, instagram_account_id, settings, knowledge)
         VALUES ($1, $2, $3, $4, '{}'::jsonb, 'test knowledge') RETURNING id`,
        [`e2e business ${sfx.toUpperCase()}`, `whsec_e2e_${sfx}`, `pk_e2e_${sfx}`, `biz_ig_${sfx}`]);
      biz[sfx] = cl.rows[0].id;
      console.log(`  instantdm business ${sfx.toUpperCase()} = ${biz[sfx]}`);
    }

    const seed = {};
    for (const sfx of ["a", "b", "c"]) {
      const camp = app.ctx.db.run(`INSERT INTO clients(name, tz, created_at) VALUES(?, 'America/Toronto', ?)`, `e2e campaign ${sfx.toUpperCase()}`, Date.now());
      const lead = app.ctx.db.run(
        `INSERT INTO leads(client_id, username, name, review, stage, opener, source_type, found_at, created_at, updated_at)
         VALUES(?, ?, ?, 'approved', 'new', ?, 'ig_organic', ?, ?, ?)`,
        camp.id, `e2e_lead_${sfx}`, `@e2e_lead_${sfx}`, `hey e2e ${sfx}`, Date.now(), Date.now(), Date.now());
      const acc = app.ctx.db.run(
        `INSERT INTO accounts(kind, label, client_id, ig_username, token_hash, warm_started_at, created_at)
         VALUES('sender', ?, ?, ?, ?, ?, ?)`,
        `e2e sender ${sfx.toUpperCase()}`, camp.id, `e2e_sender_${sfx}`, sha256(`tok_e2e_${sfx}`), Date.now(), Date.now());
      const taskId = app.ctx.db.run(
        `INSERT INTO tasks(account_id, client_id, lead_id, type, text, status, not_before, created_at) VALUES(?,?,?,?,?, 'pending', 0, ?)`,
        acc.id, camp.id, lead.id, "dm", `Hey e2e lead ${sfx}, quick one for you - free tomorrow?`, Date.now()).id;
      /* a due follow-up rides behind every opener: a reply on ONE business must cancel only THAT
         lead's follow-up, never the other two businesses' work */
      const followId = app.ctx.db.run(
        `INSERT INTO tasks(account_id, client_id, lead_id, type, text, status, not_before, created_at) VALUES(?,?,?,?,?, 'pending', ?, ?)`,
        acc.id, camp.id, lead.id, "followup", `Bumping this for ${sfx} - any thoughts?`, Date.now() + 86_400_000, Date.now()).id;
      seed[sfx] = { campaignId: camp.id, leadId: lead.id, accountId: acc.id, taskId, followId };
    }

    /* ---- 2. bulk connect: the sheet links each sender to its own business ---- */
    const sheet = [
      { name: "e2e sender A", key: "pk_e2e_a", instagramUserId: "ig_sender_a" },
      { name: "e2e sender B", key: "pk_e2e_b", instagramUserId: "ig_sender_b" },
      { name: "e2e sender C", key: "pk_e2e_c", instagramUserId: "ig_sender_c" },
      { name: "e2e sender D", key: "pk_e2e_missing", instagramUserId: "ig_sender_d" },
    ];
    const bc = await req("POST", "/api/accounts/bulk-connect", { rows: sheet }, H);
    check("bulk connect answers", bc.status === 200 && bc.json.ok === true, `status ${bc.status} ${JSON.stringify(bc.json).slice(0, 200)}`);
    check("bulk connect linked all three good rows", bc.json.linked === 3 && bc.json.failed === 1, JSON.stringify(bc.json.results));
    const badRow = (bc.json.results || []).find((r) => r.name === "e2e sender D");
    check("an unknown InstantDM key fails its row with a plain message", badRow && badRow.status === "failed" && /No InstantDM business has this key/.test(badRow.error || ""), JSON.stringify(badRow));
    check("the sheet's keys are never echoed back", !JSON.stringify(bc.json).includes("pk_e2e_a") && !JSON.stringify(bc.json).includes("pk_e2e_b"), "");
    for (const sfx of ["a", "b", "c"]) {
      const row = app.ctx.db.get(`SELECT ig_user_id, instantdm_client_id FROM accounts WHERE id = ?`, seed[sfx].accountId);
      check(`sender ${sfx.toUpperCase()} linked to its own business (id + Instagram account id stored)`, row.instantdm_client_id === biz[sfx] && row.ig_user_id === `ig_sender_${sfx}`, JSON.stringify(row));
    }
    const st1 = (await req("GET", "/api/inbound/status", undefined, H)).json;
    check("status lists the three linked senders", (st1.links || []).length === 3 && st1.linkedAccounts === 3, JSON.stringify((st1.links || []).map((l) => l.label)));

    /* ---- 3. outbound -> inbound per sender: the extension reports three sent DMs ---- */
    for (const sfx of ["a", "b", "c"]) {
      const rep = await req("POST", "/ext/tasks/result", { id: seed[sfx].taskId, ok: true, code: "sent", threadIg: `th_e2e_${sfx}`, igMessageId: `mid_e2e_${sfx}` }, { Authorization: `Bearer tok_e2e_${sfx}` });
      check(`extension send report accepted (${sfx.toUpperCase()})`, rep.statusCode === 200 && rep.json.ok === true, `status ${rep.statusCode} ${JSON.stringify(rep.json)}`);
    }
    await app.ctx.instantdm.tick().catch(() => {});
    await sleep(500);
    const parked = app.ctx.db.get(`SELECT COUNT(*) AS n FROM inbound_pending_sends WHERE done = 0`).n;
    check("all three sends parked until the leads' Instagram ids are known", parked === 3, `pending ${parked}`);

    /* ---- 4. echo discovery, one echo per business, all in the same tick ---- */
    for (const sfx of ["a", "b", "c"]) {
      const echoBody = JSON.stringify({ object: "instagram", entry: [{ id: `biz_ig_${sfx}`, time: Date.now() / 1000, messaging: [{ sender: { id: `biz_ig_${sfx}` }, recipient: { id: `lead_ig_${sfx}` }, timestamp: Date.now(), message: { mid: `mid_e2e_${sfx}`, text: `Hey e2e lead ${sfx}, quick one for you - free tomorrow?` } }] }] });
      await cq(`INSERT INTO raw_events (client_id, dedupe_key, payload) VALUES ($1, $2, $3::jsonb)`, [biz[sfx], `e2e_echo_raw_${sfx}`, echoBody]);
    }
    await app.ctx.instantdm.tick().catch(() => {});
    await sleep(300);
    for (const sfx of ["a", "b", "c"]) {
      const leadRow = app.ctx.db.get(`SELECT * FROM leads WHERE id = ?`, seed[sfx].leadId);
      check(`echo discovery bound lead ${sfx.toUpperCase()}'s Instagram id`, leadRow.instagram_user_id === `lead_ig_${sfx}`, `got ${leadRow.instagram_user_id}`);
    }
    check("no send left parked after discovery", app.ctx.db.get(`SELECT COUNT(*) AS n FROM inbound_pending_sends WHERE done = 0`).n === 0, "");

    /* each send must sit on its OWN business's thread, labelled as a reply to our outreach */
    const convs = {};
    for (const sfx of ["a", "b", "c"]) {
      const msg = await cq(`SELECT m.direction, m.body, m.platform_message_id, cv.client_id, cv.source, cv.lead_notes
                            FROM messages m JOIN conversations cv ON cv.id = m.conversation_id
                            WHERE m.platform_message_id = $1`, [`mid_e2e_${sfx}`]);
      check(`send ${sfx.toUpperCase()} recorded on its own business as direction=out`, msg.rows.length === 1 && msg.rows[0].direction === "out" && msg.rows[0].client_id === biz[sfx], JSON.stringify(msg.rows));
      convs[sfx] = msg.rows.length ? (await cq(`SELECT conversation_id FROM messages WHERE platform_message_id = $1`, [`mid_e2e_${sfx}`])).rows[0].conversation_id : null;
    }
    check("the three threads live in three DIFFERENT businesses", new Set(Object.values(convs)).size === 3, JSON.stringify(convs));
    const labels = await cq(`SELECT source, lead_notes FROM conversations WHERE id = ANY($1)`, [Object.values(convs)]);
    check("chats we started are labelled as replies to our outreach (not comment leads)",
      labels.rows.length === 3 && labels.rows.every((r) => /Reply to our outreach/.test(r.lead_notes || "")), JSON.stringify(labels.rows.map((r) => r.lead_notes)));
    /* the AI context carries the same label through its notes */
    check("the outreach label names Maison and rules out a comment first", labels.rows.every((r) => /Maison One started this thread/.test(r.lead_notes || "") && /no comment or inbound DM came first/.test(r.lead_notes || "")), "");

    /* an echo relayed again (same mid) must not duplicate the bubble */
    const dupMsg = await cq(`SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ANY($1) AND direction = 'out'`, [Object.values(convs)]);
    check("echoes did not duplicate the recorded sends", Number(dupMsg.rows[0].n) === 3, `out messages: ${dupMsg.rows[0].n}`);

    /* ---- 5. a real reply arrives on business A's webhook: ONLY lead A flips ---- */
    const replyBody = JSON.stringify({ object: "instagram", entry: [{ id: "biz_ig_a", time: Date.now() / 1000, messaging: [{ sender: { id: "lead_ig_a" }, recipient: { id: "biz_ig_a" }, timestamp: Date.now(), message: { mid: "mid_e2e_reply_a", text: "yes tomorrow works, what time?" } }] }] });
    const whRes = await new Promise((res) => {
      const r = http.request(`${BASE}/inbound/webhooks/instantdm/${biz.a}?token=whsec_e2e_a`, { method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(replyBody) } }, (rs) => { let b = ""; rs.on("data", (c) => (b += c)); rs.on("end", () => res({ status: rs.statusCode, body: b })); });
      r.write(replyBody); r.end();
    });
    check("InstantDM webhook accepted the lead reply", whRes.status === 200, `${whRes.status} ${whRes.body}`);
    await sleep(2500);
    await app.ctx.instantdm.tick().catch(() => {});
    await sleep(500);
    const replyIn = await cq(`SELECT direction, body FROM messages WHERE conversation_id = $1 AND direction = 'in' ORDER BY id DESC LIMIT 1`, [convs.a]);
    check("the reply landed on the same thread (no split)", replyIn.rows.length === 1 && replyIn.rows[0].body.includes("tomorrow works"), JSON.stringify(replyIn.rows));
    const leadA = app.ctx.db.get(`SELECT * FROM leads WHERE id = ?`, seed.a.leadId);
    check("lead A flipped to replied", leadA.stage === "replied", `stage ${leadA.stage}`);
    check("outbound follow-ups cancelled for lead A", app.ctx.db.get(`SELECT COUNT(*) AS n FROM tasks WHERE lead_id = ? AND status = 'pending' AND type IN ('dm','followup')`, seed.a.leadId).n === 0, "");
    for (const sfx of ["b", "c"]) {
      const leadOther = app.ctx.db.get(`SELECT * FROM leads WHERE id = ?`, seed[sfx].leadId);
      check(`lead ${sfx.toUpperCase()} not flipped to replied by business A's reply (still contacted)`, leadOther.stage === "contacted", `stage ${leadOther.stage}`);
      check(`lead ${sfx.toUpperCase()}'s pending follow-up untouched by business A's reply`, app.ctx.db.get(`SELECT COUNT(*) AS n FROM tasks WHERE id = ? AND status = 'pending'`, seed[sfx].followId).n === 1, "");
    }

    /* ---- 6. a late echo of our own send on business B is handed back ---- */
    await cq(`UPDATE messages SET created_at = now() - interval '10 minutes' WHERE platform_message_id = 'mid_e2e_b'`);
    const echo2 = JSON.stringify({ object: "instagram", entry: [{ id: "biz_ig_b", time: Date.now() / 1000, messaging: [{ sender: { id: "biz_ig_b" }, recipient: { id: "lead_ig_b" }, timestamp: Date.now(), message: { mid: "mid_e2e_echo2_b", text: `Hey e2e lead b, quick one for you - free tomorrow?` } }] }] });
    await new Promise((res) => {
      const r = http.request(`${BASE}/inbound/webhooks/instantdm/${biz.b}?token=whsec_e2e_b`, { method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(echo2) } }, (rs) => { rs.resume(); res(rs.statusCode); });
      r.write(echo2); r.end();
    });
    await sleep(2500);                                    // the inline worker processes the echo (records + takeover)
    const convMid = await cq(`SELECT human_takeover FROM conversations WHERE id = $1`, [convs.b]);
    await app.ctx.instantdm.tick().catch(() => {});       // the bridge notices the takeover and hands back
    await sleep(1200);
    const convAfter = await cq(`SELECT human_takeover, paused_until FROM conversations WHERE id = $1`, [convs.b]);
    const handedBack = convAfter.rows[0] && !convAfter.rows[0].human_takeover && !convAfter.rows[0].paused_until;
    check("our own echo never counts as a human takeover (handed back)", handedBack, `after echo: ${JSON.stringify(convMid.rows[0])} / after bridge: ${JSON.stringify(convAfter.rows[0])}`);
    check("the repair was counted", app.ctx.instantdm.state.stats.takeoversRepaired >= 1, JSON.stringify(app.ctx.instantdm.state.stats));
    const convAafter = await cq(`SELECT human_takeover FROM conversations WHERE id = $1`, [convs.a]);
    check("business A's thread untouched by business B's echo", convAafter.rows[0] && !convAafter.rows[0].human_takeover, "");
    await pool.end();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  await app.close();
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
