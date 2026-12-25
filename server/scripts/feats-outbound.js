/* Outbound v5 feature test: exercises the 20 outbound features end to end on a temp SQLite DB.
   Run: DATABASE_URL= node scripts/feats-outbound.js (from server/). AI is off (no key): the
   AI-dependent paths assert their guarded fallbacks instead. */
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");

process.env.ADMIN_PASSWORD = "feats-test";
process.env.DB_PATH = path.join(os.tmpdir(), "maison-feats-out-" + Date.now() + ".db");

const { createApp } = require(path.join(__dirname, "..", "src", "server"));
const { pickVariant } = require(path.join(__dirname, "..", "src", "deliverability"));

const DAY = 86_400_000, HOUR = 3_600_000, MIN = 60_000, now = () => Date.now();

async function main() {
  const app = createApp();
  const port = await app.listen(0);
  const base = "http://127.0.0.1:" + port;
  const ctx = app.ctx;
  let cookie = "";
  const call = async (method, p, body, headers = {}) => {
    const r = await fetch(base + p, { method, headers: { ...((body || method !== "GET") ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const setC = r.headers.get("set-cookie");
    if (setC && setC.includes("me_session=")) cookie = setC.split(";")[0];
    let j; try { j = await r.json(); } catch { j = null; }
    return { status: r.status, body: j };
  };
  const results = [];
  const check = (name, ok, detail = "") => { results.push([name, ok ? "PASS" : "FAIL " + String(detail).slice(0, 160)]); if (!ok) console.log("   ^^ " + name + " -> " + String(detail).slice(0, 300)); };
  const db = (sql, ...p) => ctx.db.get(sql, ...p);
  const dba = (sql, ...p) => ctx.db.all(sql, ...p);
  const run = (sql, ...p) => ctx.db.run(sql, ...p);

  await call("POST", "/api/login", { password: "feats-test" });

  /* ---------- setup: two campaigns, program-complete senders, open windows, shared claims off ---------- */
  const mk = { sendStart: 0, sendEnd: 24 };
  const A = (await call("POST", "/api/clients", { name: "Feats A", offer: "roofing leads", ...mk })).body.client?.id || (await call("GET", "/api/clients")).body.clients.find((c) => c.name === "Feats A").id;
  const B = (await call("POST", "/api/clients", { name: "Feats B", offer: "dental leads", ...mk })).body.client?.id || (await call("GET", "/api/clients")).body.clients.find((c) => c.name === "Feats B").id;
  await call("PUT", "/api/settings", { exclusiveClaims: false });
  const bulkA = await call("POST", "/api/accounts/bulk", { usernames: "sender_a", clientId: A });
  const bulkB = await call("POST", "/api/accounts/bulk", { usernames: "sender_b", clientId: B });
  check("setup bulk accounts", bulkA.body?.added === 1 && bulkB.body?.added === 1, JSON.stringify(bulkA.body || bulkB.body));
  for (const c of [A, B]) for (const a of dba("SELECT id FROM accounts WHERE client_id = ?", c)) run("UPDATE accounts SET warm_started_at = ?, warm_done = 7, warm_cursor = 7 WHERE id = ?", now() - 7 * DAY, a.id);
  const accA = () => db("SELECT * FROM accounts WHERE client_id = ? ORDER BY id LIMIT 1", A);
  const accB = () => db("SELECT * FROM accounts WHERE client_id = ? ORDER BY id LIMIT 1", B);
  const imp = (cid, records) => call("POST", "/api/leads/import", { clientId: cid, records });

  /* ---------- O1: sender-pool routing ---------- */
  const picked = ctx.accounts.pickSender(A);
  check("O1 pickSender returns the qualifying sender", !!picked && picked.ig_username === "sender_a", picked ? "ok" : "null");
  check("O1 pickSender empty campaign returns null", ctx.accounts.pickSender(999999) === null, "expected null");

  /* ---------- O2: cross-account duplicate guard ---------- */
  await imp(A, [{ username: "dupguy", fullName: "Dup Guy" }]);
  const dupA = db("SELECT * FROM leads WHERE client_id = ? AND username = 'dupguy'", A);
  await call("POST", `/api/leads/${dupA.id}/approve`, {});
  await imp(B, [{ username: "dupguy", fullName: "Dup Guy" }]);   // imported before A's send, so the re-import cooldown does not swallow it
  const dupB = db("SELECT * FROM leads WHERE client_id = ? AND username = 'dupguy'", B);
  await call("POST", `/api/leads/${dupB.id}/approve`, {});
  ctx.leads.addMessage(dupA.id, "out", "Hey there, quick one for you", Math.floor((now() - 2 * DAY) / 1000));
  const dupB2 = db("SELECT * FROM leads WHERE id = ?", dupB.id);
  const dupTaskB = db("SELECT * FROM tasks WHERE lead_id = ? AND type = 'dm' AND status = 'pending'", dupB.id);
  check("O2 dm task pinned to picked sender", !!dupTaskB && dupTaskB.account_id === accB().id, dupTaskB ? `account_id=${dupTaskB.account_id}` : "no task");
  const serve1 = ctx.scheduler.nextTask(accB(), [], "ext");
  const dupAfter = db("SELECT * FROM tasks WHERE id = ?", dupTaskB.id);
  check("O2 dup guard skips the task", dupAfter.status === "skipped" && dupAfter.result_code === "dup_guard", JSON.stringify({ s: dupAfter.status, c: dupAfter.result_code, r: serve1.reason || "" }));
  check("O2 dup guard activity logged", !!db("SELECT 1 AS x FROM activity WHERE lead_id = ? AND kind = 'dup_guard'", dupB.id), "no activity");

  /* ---------- extension contract: heartbeat fleet stats + ip guard ---------- */
  const rot = await call("POST", `/api/accounts/${accB().id}/rotate`, {});
  const tokenB = JSON.parse(Buffer.from(String(rot.body.pairingCode || "").slice(4), "base64url").toString()).t;
  const EXT = { authorization: `Bearer ${tokenB}` };
  const hb = await call("POST", "/ext/heartbeat", { version: "1.2.3", mode: "sender", ipHash: "aabbcc", memMb: 120, windowCount: 2, userActive: true }, EXT);
  const hbAcc = db("SELECT * FROM accounts WHERE id = ?", accB().id);
  check("ext heartbeat stores ext_stats + ip_hash", hb.status === 200 && hbAcc.ip_hash === "aabbcc" && JSON.parse(hbAcc.ext_stats || "{}").memMb === 120, JSON.stringify({ ip: hbAcc.ip_hash, s: hbAcc.ext_stats }));
  await call("POST", "/ext/heartbeat", { version: "1.2.3", mode: "sender", ipHash: "ddeeff" }, EXT);
  check("ext heartbeat records ip change", !!db("SELECT * FROM accounts WHERE id = ? AND ip_hash = 'ddeeff' AND ip_changed_at > 0", accB().id), "no ip_changed_at");
  const ev = await call("POST", "/ext/event", { kind: "ip_changed" }, EXT);
  check("ext event ip_changed accepted", ev.status === 200 && !!db("SELECT 1 AS x FROM activity WHERE account_id = ? AND kind = 'ip_changed'", accB().id), JSON.stringify(ev.body));

  /* ---------- O5: per-lead hook via ext lead-posts ---------- */
  await imp(B, [{ username: "hookguy", fullName: "Hook Guy" }]);
  const hookLead = db("SELECT * FROM leads WHERE client_id = ? AND username = 'hookguy'", B);
  const lp = await call("POST", "/ext/lead-posts", { posts: [{ username: "hookguy", text: "Our new patio just went up. Second sentence here.", url: "https://www.instagram.com/p/abc123/" }] }, EXT);
  const hookOut = (await call("GET", `/api/leads/${hookLead.id}`)).body.lead;
  check("O5 ext lead-posts fills last_post_text/url", lp.body?.updated === 1 && /patio/.test(hookOut.lastPostText || "") && /abc123/.test(hookOut.lastPostUrl || ""), JSON.stringify(lp.body));
  const hookVars = ctx.leads.vars({ ...db("SELECT * FROM leads WHERE id = ?", hookLead.id), personalization_hook: "" }, db("SELECT * FROM clients WHERE id = ?", B));
  check("O5 vars hook uses first sentence of last post", hookVars.hook === "Our new patio just went up.", hookVars.hook);
  check("O5 leadOut exposes hook fields", "lastPostText" in hookOut && "lastPostUrl" in hookOut && "hookSource" in hookOut, "fields missing");

  /* ---------- extension contract: readstate ---------- */
  run("UPDATE leads SET thread_ig = 'th_rs' WHERE id = ?", hookLead.id);
  const rs = await call("POST", "/ext/readstate", { threads: [{ igThreadId: "th_rs", seen: true }] }, EXT);
  check("ext readstate touches last_seen_at", rs.body?.updated === 1 && db("SELECT last_seen_at AS v FROM leads WHERE id = ?", hookLead.id).v > 0, JSON.stringify(rs.body));

  /* ---------- extension contract: warning shots ---------- */
  const tinyJpg = Buffer.from("fakejpegbytes".repeat(4)).toString("base64");
  const ws = await call("POST", "/ext/warning-shot", { trigger: "rate_limit", url: "https://www.instagram.com/", shot: `data:image/jpeg;base64,${tinyJpg}` }, EXT);
  const shot = dba("SELECT * FROM warning_shots ORDER BY id DESC LIMIT 1")[0];
  check("ext warning-shot saved", ws.status === 200 && !!shot && shot.bytes > 0 && fs.existsSync(shot.path), JSON.stringify({ ws: ws.status, shot: !!shot }));
  const bigShot = "A".repeat(600 * 1024);   // ~450KB once base64-decoded, over the 400KB guard
  const ws2 = await call("POST", "/ext/warning-shot", { trigger: "rate_limit", shot: `data:image/jpeg;base64,${bigShot}` }, EXT);
  check("ext warning-shot rejects over 400KB", ws2.status === 413, `status ${ws2.status}`);

  /* ---------- extension contract: minimum version block ---------- */
  await imp(B, [{ username: "blockguy", fullName: "Block Guy" }]);
  const blockLead = db("SELECT * FROM leads WHERE client_id = ? AND username = 'blockguy'", B);
  await call("POST", `/api/leads/${blockLead.id}/approve`, {});
  run("UPDATE accounts SET last_version = '1.2.3' WHERE id = ?", accB().id);
  run("INSERT INTO settings(key, value) VALUES('min_ext_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify("9.9.9"));
  const cfgBlk = await call("GET", "/ext/config", undefined, EXT);
  const nextBlk = await call("GET", "/ext/tasks/next", undefined, EXT);
  check("blocked ext: config reports blocked", cfgBlk.body?.blocked === true && /9.9.9/.test(cfgBlk.body?.message || ""), JSON.stringify(cfgBlk.body));
  check("blocked ext: no outbound task served", (nextBlk.body?.task == null || nextBlk.body?.task?.type === "reply") && !!nextBlk.body?.reason, JSON.stringify(nextBlk.body).slice(0, 120));
  run("INSERT INTO settings(key, value) VALUES('min_ext_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify(""));
  const cfgFree = await call("GET", "/ext/config", undefined, EXT);
  check("unblocked ext after clearing min version", cfgFree.body?.blocked === false, JSON.stringify(cfgFree.body));

  /* ---------- O6: bandit variant selection ---------- */
  await imp(A, [{ username: "bandit0", fullName: "B Zero" }, { username: "bandit1", fullName: "B One" }]);
  const b0 = db("SELECT * FROM leads WHERE client_id = ? AND username = 'bandit0'", A);
  const b1 = db("SELECT * FROM leads WHERE client_id = ? AND username = 'bandit1'", A);
  const t6 = now();
  for (let i = 0; i < 10; i++) run("INSERT INTO tasks(client_id, lead_id, type, payload, status, result_code, done_at, created_at) VALUES(?,?,?,?,?,?,?,?)", A, b0.id, "dm", JSON.stringify({ ab: { step: 0, index: 0 } }), "done", "sent", t6 - i, t6);
  for (let i = 0; i < 10; i++) run("INSERT INTO tasks(client_id, lead_id, type, payload, status, result_code, done_at, created_at) VALUES(?,?,?,?,?,?,?,?)", A, b1.id, "dm", JSON.stringify({ ab: { step: 0, index: 1 } }), "done", "sent", t6 - i, t6);
  run("UPDATE leads SET reply_intent = 'interested' WHERE id = ?", b1.id);
  const stats6 = ctx.deliverability.armStats(A, 0);
  check("O6 armStats aggregates per index", stats6.find((a) => a.index === 0)?.sent === 10 && stats6.find((a) => a.index === 1)?.replies >= 1, JSON.stringify(stats6));
  let ones = 0;
  for (let i = 0; i < 200; i++) if (ctx.deliverability.pickVariantSmart(["Alpha", "Beta"], "any", stats6).index === 1) ones++;
  check("O6 bandit prefers the winning arm", ones >= 150, `${ones}/200 on arm 1`);
  const fb = ctx.deliverability.pickVariantSmart(["Alpha", "Beta"], "leadX", null);
  check("O6 no stats falls back to hash pickVariant", fb.text === pickVariant(["Alpha", "Beta"], "leadX"), JSON.stringify(fb));

  /* ---------- O7: opener fatigue ---------- */
  run("UPDATE clients SET opener_fatigue_cap = 2 WHERE id = ?", A);
  await imp(A, [{ username: "fatigueguy", fullName: "Fatigue Guy" }]);
  const fatLead = db("SELECT * FROM leads WHERE client_id = ? AND username = 'fatigueguy'", A);
  const fatText = "Hey there! Came across your page and love what you are doing. Are you open to new customers right now?";
  for (let i = 0; i < 2; i++) run("INSERT INTO tasks(client_id, type, text, status, result_code, done_at, created_at) VALUES(?,?,?,?,?,?,?)", A, "dm", fatText, "done", "sent", now() - i * MIN, now());
  await call("POST", `/api/leads/${fatLead.id}/approve`, { opener: fatText });
  const fatTask = db("SELECT * FROM tasks WHERE lead_id = ? AND type = 'dm' ORDER BY id DESC LIMIT 1", fatLead.id);
  check("O7 opener fatigue count stored", JSON.parse(fatTask.payload || "{}").fatigue >= 2, fatTask.payload);
  run("UPDATE clients SET opener_fatigue_cap = 30 WHERE id = ?", A);

  /* ---------- O8: email waterfall ---------- */
  await imp(A, [{ username: "emailguy", fullName: "Email Guy", email: "owner@example.com" }]);
  const emailLead = db("SELECT * FROM leads WHERE client_id = ? AND username = 'emailguy'", A);
  run("UPDATE clients SET email_fallback = 1 WHERE id = ?", A);
  ctx.leads.afterFailed({ lead_id: emailLead.id, type: "dm", text: "Hey" }, "private_cant_message");
  await ctx.jobs.drain();
  const emailTask = db("SELECT * FROM tasks WHERE lead_id = ? AND type = 'email'", emailLead.id);
  check("O8 email draft task created", !!emailTask && emailTask.status === "draft" && JSON.parse(emailTask.payload || "{}").to === "owner@example.com" && /could not message you/.test(emailTask.text), emailTask ? emailTask.text.slice(0, 60) : "no task");
  const draftsApi = await call("GET", `/api/emails/drafts?clientId=${A}`);
  check("O8 GET /api/emails/drafts lists it", draftsApi.body?.drafts?.some((d) => d.taskId === emailTask.id), JSON.stringify(draftsApi.body).slice(0, 120));
  const disc = await call("POST", `/api/emails/${emailTask.id}/discard`, {});
  check("O8 discard skips the draft", disc.status === 200 && db("SELECT status AS s FROM tasks WHERE id = ?", emailTask.id).s === "skipped", JSON.stringify(disc.body));
  run("UPDATE clients SET email_fallback = 0 WHERE id = ?", A);

  /* ---------- O9: per-campaign token budget ---------- */
  run("UPDATE clients SET token_budget = 1 WHERE id = ?", A);
  run("INSERT INTO ai_usage_ledger(at, client_id, model, kind, input_tokens, output_tokens, calls) VALUES(?,?,?,?,?,?,1)", now(), A, "test-model", "test", 100, 0);
  let budgetErr = "";
  try { await ctx.haiku.askJson({ system: "s", user: "u" }, { clientId: A, kind: "test" }); } catch (e) { budgetErr = e.message; }
  check("O9 over-budget askJson throws budget error", budgetErr === "campaign token budget reached for today", budgetErr);
  check("O9 spendOK passes without budget", ctx.haiku.spendOK(B) === true, "expected true");
  run("UPDATE clients SET token_budget = 0 WHERE id = ?", A);

  /* ---------- O10: per-lead timezone ---------- */
  await imp(A, [{ username: "berlinguy", fullName: "Berlin Guy", location: "Berlin, Germany" }, { username: "utcguy", fullName: "UTC Guy", bio: "We ship worldwide UTC+2 every day" }]);
  check("O10 detectTz city match", db("SELECT tz_guess AS v FROM leads WHERE username = 'berlinguy'").v === "Europe/Berlin", db("SELECT tz_guess AS v FROM leads WHERE username = 'berlinguy'").v);
  check("O10 detectTz UTC offset pattern", db("SELECT tz_guess AS v FROM leads WHERE username = 'utcguy'").v === "Etc/GMT-2", db("SELECT tz_guess AS v FROM leads WHERE username = 'utcguy'").v);

  /* ---------- O4: waterfall skip on seen-no-reply ---------- */
  await call("PUT", `/api/clients/${A}/variants`, { followupVariants: [["bump A", "bump B"], ["angle A", "angle B"]] });
  await imp(A, [{ username: "waterfallguy", fullName: "Waterfall Guy" }]);
  const wfLead = db("SELECT * FROM leads WHERE client_id = ? AND username = 'waterfallguy'", A);
  run(`UPDATE leads SET review = 'approved', stage = 'contacted', follow_step = 1, thread_ig = 'th_wf', next_follow_at = ?, last_seen_at = ?, no_followup = 0 WHERE id = ?`, now() - MIN, now() - 3 * DAY, wfLead.id);
  ctx.leads.addMessage(wfLead.id, "out", "First message from us", Math.floor((now() - 5 * DAY) / 1000));
  run("INSERT INTO tasks(client_id, lead_id, type, payload, status, result_code, done_at, created_at) VALUES(?,?,?,?,?,?,?,?)", A, wfLead.id, "followup", JSON.stringify({ ab: { step: 1, index: 0 } }), "done", "sent", now() - 5 * DAY, now() - 5 * DAY);
  ctx.scheduler.maintain();
  const wfFresh = db("SELECT * FROM leads WHERE id = ?", wfLead.id);
  const wfTasks = dba("SELECT * FROM tasks WHERE lead_id = ? AND type = 'followup' AND status = 'pending'", wfLead.id);
  const angleSwitched = wfTasks.some((t) => JSON.parse(t.payload || "{}").angleSwitch === true);
  check("O4 waterfall angle switch or stop", angleSwitched || wfFresh.no_followup === 1, JSON.stringify({ angle: angleSwitched, stopped: wfFresh.no_followup, n: wfTasks.length }));
  /* the angle changes ONCE: after the alternate angle also went out and was read with no reply, the
     sequence stops instead of rotating arms for ever */
  const angleTask = wfTasks.find((t) => JSON.parse(t.payload || "{}").angleSwitch === true);
  run("UPDATE tasks SET status = 'done', result_code = 'sent', done_at = ? WHERE id = ?", now() - 4 * DAY, angleTask.id);
  ctx.leads.addMessage(wfLead.id, "out", "angle B text", Math.floor((now() - 4 * DAY) / 1000));
  run("UPDATE leads SET last_seen_at = ?, next_follow_at = ?, no_followup = 0 WHERE id = ?", now() - 3 * DAY, now() - MIN, wfLead.id);
  ctx.scheduler.maintain();
  const wfStopped = db("SELECT * FROM leads WHERE id = ?", wfLead.id);
  const wfPending2 = dba("SELECT * FROM tasks WHERE lead_id = ? AND type = 'followup' AND status = 'pending'", wfLead.id);
  check("O4 angle switch fires once, then the sequence stops", wfStopped.no_followup === 1 && wfPending2.length === 0, JSON.stringify({ nf: wfStopped.no_followup, p: wfPending2.length }));

  /* O4 serving side: an already-moot follow-up is never handed to the browser */
  await imp(A, [{ username: "serveguy", fullName: "Serve Guy" }]);
  const serveLead = db("SELECT * FROM leads WHERE client_id = ? AND username = 'serveguy'", A);
  run(`UPDATE leads SET review = 'approved', stage = 'contacted', follow_step = 1, thread_ig = 'th_srv', next_follow_at = ?, last_seen_at = ?, no_followup = 0 WHERE id = ?`, now() - MIN, now() - 3 * DAY, serveLead.id);
  ctx.leads.addMessage(serveLead.id, "out", "First message from us", Math.floor((now() - 5 * DAY) / 1000));
  run("INSERT INTO tasks(account_id, client_id, lead_id, type, text, status, not_before, created_at) VALUES(?,?,?,?,?,?,?,?)", accA().id, A, serveLead.id, "followup", "bump", "pending", now() - MIN, now());
  const dupATask = db("SELECT id FROM tasks WHERE lead_id = ? AND type = 'dm' AND status = 'pending'", dupA.id);   // keep O3's probe task alive
  ctx.scheduler.nextTask(accA(), dupATask ? [dupATask.id] : [], "ext");
  const srvTask = db("SELECT * FROM tasks WHERE lead_id = ? AND type = 'followup' ORDER BY id DESC LIMIT 1", serveLead.id);
  check("O4 moot followup skipped at serve time", srvTask.status === "skipped" && srvTask.result_code === "seen_no_reply", JSON.stringify({ s: srvTask.status, c: srvTask.result_code }));

  /* ---------- O12: ad-status recheck ---------- */
  const impAds = await call("POST", "/api/leads/import-ads", { clientId: B, records: [{ username: "adguy", ad_copy: "Spring sale", ad_start_date: "2024-01-01" }] });
  check("O12 ad lead imported", impAds.body?.queued === 1, JSON.stringify(impAds.body));
  const adLead = db("SELECT * FROM leads WHERE client_id = ? AND username = 'adguy'", B);
  const adApprove = await call("POST", `/api/leads/${adLead.id}/approve`, {});
  if (!adApprove.body?.lead) console.log("   [debug] approve adguy:", adApprove.status, JSON.stringify(adApprove.body).slice(0, 200), "tasks:", JSON.stringify(dba("SELECT id, type, status FROM tasks WHERE lead_id = ?", adLead.id)));
  const adTask = db("SELECT * FROM tasks WHERE lead_id = ? AND type = 'dm' AND status = 'pending'", adLead.id);
  for (let i = 0; i < 3 && db("SELECT payload AS p FROM tasks WHERE id = ?", adTask.id).p === "{}"; i++) ctx.scheduler.nextTask(accB(), [], "ext");   // earlier queued openers (pre-dm touches) may be served first
  const adAfter = db("SELECT * FROM tasks WHERE id = ?", adTask.id);
  check("O12 old ad postponed once", adAfter.not_before > now() + 6 * DAY && JSON.parse(adAfter.payload || "{}").adchecked === 1, JSON.stringify({ nb: adAfter.not_before - now(), p: adAfter.payload }));

  /* ---------- O13: appointment reminders + recovery ---------- */
  await imp(A, [{ username: "apptguy", fullName: "Appt Guy" }]);
  const apptLead = db("SELECT * FROM leads WHERE client_id = ? AND username = 'apptguy'", A);
  run("UPDATE leads SET thread_ig = 'th_appt' WHERE id = ?", apptLead.id);
  const appt1 = ctx.crm.createAppointment({ leadId: apptLead.id, clientId: A, status: "booked", scheduledAt: now() + HOUR });
  ctx.crm.tick();
  const rem24 = dba("SELECT * FROM tasks WHERE lead_id = ? AND type = 'reply' AND payload LIKE ?", apptLead.id, `%"apptId":${appt1.id}%`);
  check("O13 reminder tasks created", rem24.length >= 1 && db("SELECT reminder_24h AS v FROM appointments WHERE id = ?", appt1.id).v === 1, JSON.stringify({ n: rem24.length, t: rem24[0]?.text }));
  const appt2 = ctx.crm.createAppointment({ leadId: apptLead.id, clientId: A, status: "booked", scheduledAt: now() - 30 * MIN });
  ctx.crm.tick();
  const appt2b = db("SELECT * FROM appointments WHERE id = ?", appt2.id);
  const recTask = db("SELECT * FROM tasks WHERE lead_id = ? AND type = 'reply' AND payload LIKE ?", apptLead.id, `%"recovery":true%`);
  check("O13 recovery flips status + queues reply", appt2b.status === "follow_up_required" && appt2b.recovery_done === 1 && !!recTask, JSON.stringify({ s: appt2b.status, r: !!recTask }));

  /* ---------- O14: global do-not-contact ---------- */
  const dncAdd = await call("POST", "/api/dnc", { username: "@DNCUser", reason: "asked to stop" });
  check("O14 dnc add normalizes", dncAdd.status === 200 && dncAdd.body?.username === "dncuser", JSON.stringify(dncAdd.body));
  const dncImp = await imp(A, [{ username: "dncuser", fullName: "DNC" }]);
  check("O14 import skips dnc username", dncImp.body?.skipped === 1 && dncImp.body?.dncHits === 1, JSON.stringify(dncImp.body));
  await imp(A, [{ username: "dncapprove", fullName: "DNC Two" }]);
  const dncLead = db("SELECT * FROM leads WHERE client_id = ? AND username = 'dncapprove'", A);
  await call("POST", "/api/dnc", { username: "dncapprove", reason: "list" });
  const dncApprove = await call("POST", `/api/leads/${dncLead.id}/approve`, {});
  check("O14 approve blocked with 409", dncApprove.status === 409 && /do-not-contact/.test(dncApprove.body?.error || ""), JSON.stringify(dncApprove.body));
  const dncList = await call("GET", "/api/dnc?q=dnc");
  check("O14 dnc list endpoint", dncList.status === 200 && dncList.body?.entries?.length >= 2, JSON.stringify(dncList.body).slice(0, 100));
  const dncDel = await call("DELETE", "/api/dnc/dncuser");
  check("O14 dnc delete", dncDel.status === 200 && !db("SELECT 1 AS x FROM dnc WHERE username = 'dncuser'"), JSON.stringify(dncDel.body));

  /* ---------- O16: IP-level pacing ---------- */
  run("UPDATE accounts SET ip_hash = 'iphash1' WHERE id = ?", accA().id);
  run("INSERT INTO ip_sends(ip_hash, hour_start, count) VALUES(?,?,12) ON CONFLICT(ip_hash, hour_start) DO UPDATE SET count = excluded.count", "iphash1", Math.floor(now() / HOUR) * HOUR);
  const gap = ctx.deliverability.gapAllowed(accA(), db("SELECT * FROM clients WHERE id = ?", A), "dm");
  check("O16 ip burst paces with paced:'ip'", gap.ok === false && gap.paced === "ip", JSON.stringify(gap));
  run("UPDATE accounts SET ip_hash = '' WHERE id = ?", accA().id);
  run("DELETE FROM ip_sends WHERE ip_hash = 'iphash1'");

  /* ---------- O17: story-reply openers ---------- */
  run("UPDATE clients SET opener_mode = 'story_first' WHERE id = ?", B);
  await imp(B, [{ username: "storyguy", fullName: "Story Guy" }]);
  const storyLead = db("SELECT * FROM leads WHERE client_id = ? AND username = 'storyguy'", B);
  await call("POST", `/api/leads/${storyLead.id}/approve`, {});
  const stStory = db("SELECT * FROM tasks WHERE lead_id = ? AND type = 'story_reply' AND status = 'pending'", storyLead.id);
  const stDm = db("SELECT * FROM tasks WHERE lead_id = ? AND type = 'dm' AND status = 'pending'", storyLead.id);
  check("O17 approve creates story + dm fallback", !!stStory && !!stDm && stDm.not_before > now() + 5 * HOUR, JSON.stringify({ s: !!stStory, dm: stDm ? stDm.not_before - now() : null }));
  ctx.scheduler.result(accB(), { id: stStory.id, ok: false, code: "story_missing" });
  const stDm2 = db("SELECT * FROM tasks WHERE id = ?", stDm.id);
  const pulled = stDm2.status === "pending" && stDm2.not_before > now() + 5 * MIN && stDm2.not_before < now() + 35 * MIN;
  check("O17 story_missing pulls the dm in", pulled && db("SELECT result_code AS c FROM tasks WHERE id = ?", stStory.id).c === "story_missing", JSON.stringify({ nb: stDm2.not_before - now(), s: stDm2.status }));
  await imp(B, [{ username: "storyguy2", fullName: "Story Guy Two" }]);
  const storyLead2 = db("SELECT * FROM leads WHERE client_id = ? AND username = 'storyguy2'", B);
  await call("POST", `/api/leads/${storyLead2.id}/approve`, {});
  const stStory2 = db("SELECT * FROM tasks WHERE lead_id = ? AND type = 'story_reply' AND status = 'pending'", storyLead2.id);
  const stDmB = db("SELECT * FROM tasks WHERE lead_id = ? AND type = 'dm' AND status = 'pending'", storyLead2.id);
  ctx.scheduler.result(accB(), { id: stStory2.id, ok: true, storyResult: "replied" });
  const stDmB2 = db("SELECT * FROM tasks WHERE id = ?", stDmB.id);
  const storyLead2b = db("SELECT * FROM leads WHERE id = ?", storyLead2.id);
  check("O17 story success supersedes the dm", stDmB2.status === "skipped" && stDmB2.result_code === "superseded_by_story", JSON.stringify({ s: stDmB2.status, c: stDmB2.result_code }));
  check("O17 story success books the chain", storyLead2b.stage === "contacted" && !!storyLead2b.next_follow_at, JSON.stringify({ st: storyLead2b.stage, nf: storyLead2b.next_follow_at }));
  run("UPDATE clients SET opener_mode = 'dm' WHERE id = ?", B);

  /* ---------- O15: follow-back stop ---------- */
  await imp(B, [{ username: "followguy", fullName: "Follow Guy" }]);
  const followLead = db("SELECT * FROM leads WHERE client_id = ? AND username = 'followguy'", B);
  await call("POST", `/api/leads/${followLead.id}/approve`, {});
  const fgTask = db("SELECT * FROM tasks WHERE lead_id = ? AND type = 'dm' AND status = 'pending'", followLead.id);
  run("INSERT INTO tasks(client_id, lead_id, type, text, status, not_before, created_at) VALUES(?,?,?,?,?,?,?)", B, followLead.id, "followup", "bump", "pending", now() + DAY, now());
  const fgFollowup = db("SELECT * FROM tasks WHERE lead_id = ? AND type = 'followup' AND status = 'pending'", followLead.id);
  ctx.scheduler.result(accB(), { id: fgTask.id, ok: true, followsYou: 1, igMessageId: "msg_123" });
  const fgLead = db("SELECT * FROM leads WHERE id = ?", followLead.id);
  const fgFollowup2 = db("SELECT * FROM tasks WHERE id = ?", fgFollowup.id);
  check("O15 followsYou cancels the sequence", fgLead.no_followup === 1 && /Follows us back/.test(fgLead.notes || "") && fgFollowup2.status === "skipped", JSON.stringify({ nf: fgLead.no_followup, s: fgFollowup2.status }));
  check("O15 igMessageId stored on payload", JSON.parse(db("SELECT payload AS p FROM tasks WHERE id = ?", fgTask.id).p || "{}").igMessageId === "msg_123", "missing");

  /* ---------- O19: re-import cooling ---------- */
  await imp(A, [{ username: "cooledguy", fullName: "Cooled Guy" }]);
  const cooledLead = db("SELECT * FROM leads WHERE client_id = ? AND username = 'cooledguy'", A);
  ctx.leads.addMessage(cooledLead.id, "out", "we messaged you", Math.floor((now() - DAY) / 1000));
  const cooledImp = await imp(B, [{ username: "cooledguy", fullName: "Cooled Guy" }]);
  check("O19 re-import cooled counter", cooledImp.body?.cooled >= 1 && cooledImp.body?.skipped >= 1, JSON.stringify(cooledImp.body));

  /* ---------- O20: cost-per-booked ---------- */
  run("INSERT INTO ai_usage_ledger(at, client_id, model, kind, input_tokens, output_tokens, calls) VALUES(?,?,?,?,?,?,1)", now(), B, "m", "k", 1000, 500);
  const roiLead = db("SELECT * FROM leads WHERE client_id = ? AND username = 'followguy'", B);
  ctx.crm.createAppointment({ leadId: roiLead.id, clientId: B, status: "booked" });
  const roi = (await call("GET", `/api/roi?clientId=${B}`)).body;
  check("O20 roi costPerBooked present", roi.tokenTokens >= 1500 && typeof roi.costPerBooked === "number" && roi.costPerBooked > 0, JSON.stringify({ t: roi.tokenTokens, c: roi.costPerBooked, m: roi.messagesSent, b: roi.bookedCount }));

  /* ---------- O18: weekly AI audit (rule-based without AI) ---------- */
  const auditRun = await call("POST", "/api/audits/run", { clientId: A });
  check("O18 audits/run stores rule-based audit", auditRun.status === 200 && !!auditRun.body?.audit?.id && JSON.parse(auditRun.body.audit.findings || "[]").length >= 1, JSON.stringify(auditRun.body).slice(0, 140));
  const auditList = await call("GET", `/api/audits?clientId=${A}`);
  check("O18 audits list newest first", auditList.body?.audits?.some((a) => a.id === auditRun.body.audit.id), JSON.stringify(auditList.body).slice(0, 100));
  const auditApply = await call("POST", `/api/audits/${auditRun.body.audit.id}/apply`, {});
  check("O18 apply whitelisted (no changes: no-op ok)", auditApply.status === 200 && !!auditApply.body?.ok, JSON.stringify(auditApply.body));

  /* ---------- O3: auto-pause on reply-rate collapse + hand resume ---------- */
  await imp(A, [{ username: "watchguy", fullName: "Watch Guy" }]);
  const watchLead = db("SELECT * FROM leads WHERE client_id = ? AND username = 'watchguy'", A);
  run("UPDATE clients SET reply_rate_floor = 0.5 WHERE id = ?", A);
  for (let i = 0; i < 40; i++) run("INSERT INTO tasks(client_id, lead_id, type, status, result_code, done_at, created_at) VALUES(?,?,?,?,?,?,?)", A, watchLead.id, "dm", "done", "sent", now() - i * MIN, now());
  ctx.growth.tick();
  const paused = db("SELECT * FROM clients WHERE id = ?", A);
  check("O3 reply-rate collapse pauses outbound", paused.paused_outbound === 1 && /floor/.test(paused.pause_reason || ""), JSON.stringify({ p: paused.paused_outbound, r: paused.pause_reason }));
  check("O3 notification raised", !!db("SELECT 1 AS x FROM notifications WHERE kind = 'campaign_issue' AND client_id = ?", A), "no notification");
  const resume = await call("PATCH", `/api/clients/${A}`, { pausedOutbound: false });
  const resumed = db("SELECT * FROM clients WHERE id = ?", A);
  check("O3 hand resume clears the flag", resume.status === 200 && resumed.paused_outbound === 0 && !!db("SELECT 1 AS x FROM activity WHERE kind = 'campaign_issue' AND text = 'outbound resumed by hand'"), JSON.stringify({ p: resumed.paused_outbound }));
  const pausedTask = db("SELECT * FROM tasks WHERE lead_id = ? AND type = 'dm' AND status = 'pending'", dupA.id);
  check("O3 paused campaign serves no dm (still pending)", !!pausedTask, "task state changed");

  console.log("\n" + results.map(([n, s]) => `${s.startsWith("PASS") ? "ok" : "XX"}  ${n}: ${s}`).join("\n"));
  const fails = results.filter(([, s]) => !s.startsWith("PASS")).length;
  console.log(fails ? `\n${fails} FAILURES` : "\nALL PASS");
  await app.close();
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error("feats crashed:", e); process.exit(1); });
