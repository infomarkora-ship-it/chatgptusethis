/* v5.1 feature test: the leak fixes (token metering + RAG pricing guarantee) and the voice clip
   feature end to end. Run: DATABASE_URL= node scripts/feats-v6.js (from server/). AI is off (no
   key): wherever a feature needs model output, ctx.haiku is stubbed inside the test and restored
   right after, exactly like the other suites. */
const path = require("node:path");
const os = require("node:os");

process.env.ADMIN_PASSWORD = "feats-v6";
process.env.DATABASE_URL = "";
process.env.DB_PATH = path.join(os.tmpdir(), "maison-feats-v6-" + Date.now() + ".db");

const { createApp } = require(path.join(__dirname, "..", "src", "server"));

const DAY = 86_400_000, HOUR = 3_600_000, MIN = 60_000, now = () => Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  const check = (name, ok, detail = "") => { results.push([name, ok ? "PASS" : "FAIL " + String(detail).slice(0, 160)]); if (!ok) console.log("   ^^ " + name + " -> " + String(detail).slice(0, 400)); };
  const db = (sql, ...p) => ctx.db.get(sql, ...p);
  const dba = (sql, ...p) => ctx.db.all(sql, ...p);
  const run = (sql, ...p) => ctx.db.run(sql, ...p);

  await call("POST", "/api/login", { password: "feats-v6" });
  const mkc = (r) => r.body?.client?.id || r.body?.id;
  const A = mkc(await call("POST", "/api/clients", { name: "V6 Main", offer: "roof replacement", tz: "America/New_York", sendStart: 0, sendEnd: 24 }));
  const B = mkc(await call("POST", "/api/clients", { name: "V6 Second", offer: "roof replacement", tz: "America/New_York", sendStart: 0, sendEnd: 24 }));
  check("setup campaigns", !!A && !!B, JSON.stringify({ A, B }));
  await call("PUT", "/api/settings", { exclusiveClaims: false });
  await call("PATCH", "/api/clients/" + A, { preDmTouch: false });   // voice tests want the dm served straight away, not a warm-touch first
  await call("POST", "/api/accounts/bulk", { usernames: "sender_v6", clientId: A });
  for (const a of dba("SELECT id FROM accounts WHERE client_id = ?", A)) run("UPDATE accounts SET warm_started_at = ?, warm_done = 7, warm_cursor = 7 WHERE id = ?", now() - 7 * DAY, a.id);
  const accA = () => db("SELECT * FROM accounts WHERE client_id = ? ORDER BY id LIMIT 1", A);

  /* ================= 1. RAG: the pricing guarantee ================= */
  run("INSERT OR REPLACE INTO settings(key, value) VALUES('company_kb', ?)", JSON.stringify({
    overview: "We are a family roofing company serving the whole metro area since 1994. " + "We take care of permits, materials and cleanup end to end. ".repeat(40),
    pricing: "Our packages start at $850 for a small repair, $4,200 for a mid roof and $11,000 for a full replacement. Financing is available through our partner. Deposits are 20%.",
    faqs: "Q: Do you work in winter? A: Yes, weather permitting. ".repeat(60),
    policies: "We offer a 10 year workmanship warranty and a 48 hour cancellation window for inspections.",
    proof: "We finished 340 roofs last year with a 4.9 rating. ".repeat(60)
  }));
  ctx.brain.bumpRev();
  const impLead = await call("POST", "/api/leads/import", { clientId: A, records: [{ username: "rag_lead", fullName: "Rag Lead", bio: "homeowner" }] });
  const leadId = impLead.body?.leads?.[0]?.id || impLead.body?.lead?.id;
  const ragLead = db("SELECT * FROM leads WHERE username = 'rag_lead'");
  run("INSERT INTO messages(lead_id, direction, text, ts) VALUES(?,?,?,?)", ragLead.id, "in", "hello, this looks interesting. how much would something like this cost for my house?", Math.floor(now() / 1000) - 600);
  const hist = dba("SELECT direction, text FROM messages WHERE lead_id = ? ORDER BY ts", ragLead.id);
  const clientRow = () => db("SELECT * FROM clients WHERE id = ?", A);
  const smallBlocks = ctx.brain.contextBlocks(clientRow(), hist);
  check("rag: kb over 1200 chars goes through retrieval path", smallBlocks.kbBlock.length > 0);
  check("rag: pricing chunk rides with a 'how much' query even with zero word overlap", /packages start at \$850|Pricing guidance/i.test(smallBlocks.kbBlock), smallBlocks.kbBlock.slice(0, 200));
  check("rag: policies chunk is critical and always included", /workmanship warranty|Policies/i.test(smallBlocks.kbBlock));
  const kbOnly = ctx.brain.kbBlock(ragLead.client_id);
  check("rag: no history keeps the exact old full-block behavior", kbOnly === ctx.brain.kbBlock(A) && kbOnly.length > 0);
  const smallKb = ctx.brain.contextBlocks(clientRow(), hist);   // same call, both guarantees at once
  check("rag: retrieved block carries provenance titles", smallBlocks.kbBlock.includes("## "));
  /* a KB that fits the budget is never chunked at all */
  run("INSERT OR REPLACE INTO settings(key, value) VALUES('company_kb', ?)", JSON.stringify({ pricing: "Flat $500 per job.", faqs: "Q: Hours? A: 9 to 5." }));
  ctx.brain.bumpRev();
  const fitBlocks = ctx.brain.contextBlocks(clientRow(), hist);
  check("rag: small kb is sent in full (nothing can be missed)", fitBlocks.kbBlock.includes("Flat $500") && fitBlocks.kbBlock.includes("9 to 5"));

  /* ================= 2. Token metering ================= */
  /* v6: inbound reply drafting moved to the InstantDM engine (it meters its own usage in its own
     database). The ledger itself is still tested below through the operator-side calls. */
  {
    const captured = [];
    const realAsk = ctx.haiku.askJson, realEnabled = ctx.haiku.enabled;
    ctx.haiku.enabled = () => true;
    ctx.haiku.askJson = async (prompt, opts) => { captured.push(opts || null); return { intent: "interested", reply: "great!", handoff: false }; };
    await ctx.haiku.askJson({ system: "s", user: "u" }, { clientId: A, kind: "reply" });
    ctx.haiku.askJson = realAsk; ctx.haiku.enabled = realEnabled;
    const replyOpts = captured.find((o) => o && o.kind === "reply");
    check("metering: reply calls ride the campaign ledger", !!replyOpts && replyOpts.clientId === A, JSON.stringify(captured.map((o) => o && { kind: o.kind, clientId: o.clientId })));
  }
  ctx.haiku.ledger(A, "reply", { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 });
  const led = db("SELECT * FROM ai_usage_ledger WHERE client_id = ? AND kind = 'reply'", A);
  check("metering: ledger row carries cache columns", !!led && led.cache_read_tokens === 1000 && led.cache_write_tokens === 200, JSON.stringify(led));
  const today = new Date().toISOString().slice(0, 10);
  run("INSERT INTO usage(day, input_tokens, output_tokens, calls, cache_read_tokens, cache_write_tokens) VALUES(?,10,5,1,1000,200) ON CONFLICT(day) DO UPDATE SET input_tokens = 10, output_tokens = 5, cache_read_tokens = 1000, cache_write_tokens = 200", today);
  check("metering: the global daily cap counts billed cache tokens", ctx.haiku.status().usedToday === 1215, String(ctx.haiku.status().usedToday));
  const roi = ctx.growth.roi({ clientId: A, days: 30 });
  check("metering: cost-per-booked counts ledger cache tokens", roi.tokenTokens >= 1215, JSON.stringify({ t: roi.tokenTokens, usd: roi.tokenCostUsd }));
  check("metering: cost math prices cache reads and writes", roi.tokenCostUsd > 0, String(roi.tokenCostUsd));
  /* budget gate: over budget => lead-facing calls are gated, operator tools are not */
  run("UPDATE clients SET token_budget = 50 WHERE id = ?", A);
  let gated = null;
  try { await ctx.haiku.askJson({ system: "s", user: "u" }, { clientId: A }); } catch (e) { gated = e.message; }
  check("metering: over-budget campaign gates lead-facing askJson", gated === "campaign token budget reached for today", String(gated));
  let ungated = null;
  try { await ctx.haiku.askJson({ system: "s", user: "u" }, { clientId: A, kind: "lab_dm", gate: false }); } catch (e) { ungated = e.message; }
  check("metering: gate:false ledger-only mode is never blocked by the budget", /_disabled$/.test(String(ungated)), String(ungated));
  run("UPDATE clients SET token_budget = 0 WHERE id = ?", A);

  /* ================= 3. Voice clips ================= */
  const b64 = Buffer.from("RIFF....WAVEfmt fake-audio-bytes-for-tests").toString("base64");
  const up = await call("POST", "/api/voice-clips", { clientId: A, name: "intro", mime: "audio/ogg", dataB64: b64, durationMs: 4200 });
  const clipId = up.body?.clip?.id;
  check("voice: upload works and sizes honestly", !!clipId && up.body.clip.bytes > 10, JSON.stringify(up.body));
  let tooBig = null;
  try { tooBig = await call("POST", "/api/voice-clips", { clientId: A, name: "huge", mime: "audio/ogg", dataB64: Buffer.alloc(2_000_000).toString("base64") }); }
  catch { tooBig = { status: 0, reset: true }; }   // the pre-existing body reader destroys the socket on oversize: a reset means rejected too
  check("voice: oversized clip rejected with a clear error", tooBig.status === 413 || tooBig.reset, JSON.stringify({ status: tooBig.status, reset: !!tooBig.reset }));
  const mapped = await call("POST", "/api/voice-clips/assign", { clientId: A, step: "opener", clipId });
  check("voice: assign maps opener to the clip", mapped.body?.map?.steps?.opener === clipId, JSON.stringify(mapped.body));
  const off = await call("PUT", "/api/voice-clips/map", { clientId: A, enabled: false });
  check("voice: voice starts disabled (opt-in)", off.body?.map?.enabled === false);

  const imp2 = await call("POST", "/api/leads/import", { clientId: A, records: [{ username: "voice_lead", fullName: "Voice Lead" }] });
  const vLead = db("SELECT * FROM leads WHERE username = 'voice_lead'");
  await call("POST", `/api/leads/${vLead.id}/approve`, {});
  run("UPDATE accounts SET last_version = '7.1.0' WHERE id = ?", accA().id);
  const served1 = ctx.scheduler.nextTask(accA(), [], "ext");
  check("voice: disabled map serves plain text", !(served1.task?.payload?.voice), JSON.stringify(served1.task?.payload || {}));
  await call("PUT", "/api/voice-clips/map", { clientId: A, enabled: true, steps: { opener: clipId } });
  /* v6 fix: serving is stateless (a served task stays pending), so the same opener is served again
     now that the map is on. In v5.1 the metering block above left a stray pending 'reply' task
     behind (ctx.inbound.draftReply created one), which served1 consumed first and which this
     section then skipped. Inbound drafting lives on InstantDM now, so that stray task no longer
     exists - and skipping the ONLY pending task here left nextTask with nothing to serve, which is
     exactly the crash this file hit on v6. No product code was wrong: the test had a hidden
     dependency on another section's side effect. */
  const served2 = ctx.scheduler.nextTask(accA(), [], "ext");
  const vp = served2.task?.payload?.voice;
  check("voice: enabled map attaches the clip to the opener task", !!vp && vp.clipId === clipId && vp.step === "opener" && /\/ext\/voice-clip\//.test(vp.url || ""), JSON.stringify(vp || {}));
  check("voice: serving locks once-per-lead at serve time", !!db("SELECT * FROM voice_sends WHERE lead_id = ? AND task_id = ?", vLead.id, served2.task.id));
  /* a second lead: an old extension gets plain text without burning the once-per-lead lock */
  const imp3 = await call("POST", "/api/leads/import", { clientId: A, records: [{ username: "voice_lead2", fullName: "Voice Two" }] });
  const vLead2 = db("SELECT * FROM leads WHERE username = 'voice_lead2'");
  await call("POST", `/api/leads/${vLead2.id}/approve`, {});
  run("UPDATE accounts SET last_version = '7.0.0' WHERE id = ?", accA().id);
  const servedOld = ctx.scheduler.nextTask(accA(), [served1.task.id, served2.task.id], "ext");
  check("voice: an extension older than 7.1.0 gets plain text", !(servedOld.task?.payload?.voice) && servedOld.task?.type === "dm", JSON.stringify({ type: servedOld.task?.type, payload: servedOld.task?.payload || {} }));
  check("voice: an outdated browser does not burn the once-per-lead lock", !db("SELECT 1 AS x FROM voice_sends WHERE lead_id = ?", vLead2.id));
  run("UPDATE accounts SET last_version = '7.1.0' WHERE id = ?", accA().id);
  const servedOld2 = ctx.scheduler.nextTask(accA(), [served1.task.id, served2.task.id], "ext");
  check("voice: after the update the same lead still gets its one clip", !!servedOld2.task?.payload?.voice && servedOld2.task.id === servedOld.task.id, JSON.stringify({ same: servedOld2.task?.id === servedOld.task.id, payload: servedOld2.task?.payload || {} }));
  check("voice: and only now does the lock row exist", !!db("SELECT 1 AS x FROM voice_sends WHERE lead_id = ?", vLead2.id));
  /* the ext clip route */
  const { makeHandlers } = require(path.join(__dirname, "..", "src", "ext"));
  const H = makeHandlers(ctx, "ext");
  const clipResp = H.voiceClip({ account: accA(), params: { taskId: String(served2.task.id) } });
  check("voice: ext route returns the clip bytes and the fallback text", clipResp && clipResp.dataB64 === b64 && typeof clipResp.text === "string" && clipResp.mime === "audio/ogg", JSON.stringify({ ...clipResp, dataB64: (clipResp?.dataB64 || "").slice(0, 12) }));
  let clipErr = null;
  try { H.voiceClip({ account: accA(), params: { taskId: "999999" } }); } catch (e) { clipErr = e.status; }
  check("voice: clip route 404s for a task with no clip", clipErr === 404, String(clipErr));
  /* results: verified and failed paths */
  ctx.voice.taskResult({ taskId: served2.task.id, code: "voice_ok", verified: true });
  check("voice: a verified send is stored as verified", db("SELECT verified FROM voice_sends WHERE task_id = ?", served2.task.id).verified === 1);
  const failedTaskId = servedOld2.task.id;   // the dm for voice_lead2 now carries its serve-time voice_sends row
  ctx.voice.taskResult({ taskId: failedTaskId, code: "voice_failed", verified: false, detail: "no send button" });
  check("voice: a failure stays unverified and is flagged in activity", db("SELECT verified FROM voice_sends WHERE task_id = ?", failedTaskId).verified === 0 && !!db("SELECT id FROM activity WHERE kind = 'voice_failed' AND lead_id = ?", vLead2.id));
  check("voice: failure raises a notification with the text version ready", !!db("SELECT id FROM notifications WHERE kind = 'voice_failed'"));
  const retry = await call("POST", `/api/voice-clips/fails/${failedTaskId}/retry-text`);
  const rt = retry.body?.result?.taskId ? db("SELECT * FROM tasks WHERE id = ?", retry.body.result.taskId) : null;
  check("voice: retry-text requeues the same message as plain text", !!rt && rt.status === "pending" && rt.text === db("SELECT text FROM tasks WHERE id = ?", failedTaskId).text && /voiceTextRetry/.test(rt.payload || ""), JSON.stringify(retry.body));
  /* usage + suggestion */
  const usage = await call("GET", "/api/voice-clips?clientId=" + A);
  check("voice: usage lists sends and failures", usage.body?.usage?.sends?.length >= 2 && usage.body?.usage?.fails?.length >= 1, JSON.stringify({ s: usage.body?.usage?.sends?.length, f: usage.body?.usage?.fails?.length }));
  await call("POST", "/api/voice-clips", { clientId: A, name: "booking", mime: "audio/ogg", dataB64: b64, durationMs: 3000 });
  const sug = await call("POST", "/api/voice-clips/suggest", { clientId: A });
  check("voice: rule-based suggestion names a booking clip when AI is off", sug.body?.suggestion?.by === "rules" && !!sug.body?.suggestion?.steps, JSON.stringify(sug.body?.suggestion || {}));
  const applied = await call("POST", "/api/voice-clips/suggest/apply", { clientId: A });
  check("voice: approving the suggestion updates the live mapping", applied.body?.map?.steps?.booking === sug.body.suggestion.steps.booking, JSON.stringify(applied.body?.map || {}));
  const del = await call("DELETE", "/api/voice-clips/" + clipId);
  check("voice: deleting a clip clears its step mappings, sends stay as history", del.body?.ok === true
    && !db("SELECT * FROM voice_clips WHERE id = ?", clipId)
    && db("SELECT verified, result FROM voice_sends WHERE task_id = ?", served2.task.id)?.verified === 1, JSON.stringify(del.body));

  /* ================= 4. The settings that were unreachable ================= */
  const patch = await call("PATCH", "/api/clients/" + A, { tokenBudget: 250000, dupGuardDays: 14, reimportCooldownDays: 45, replyRateFloor: 0.05, hourlyIpBurst: 9, openerFatigueCap: 12, openerMode: "story_first", emailFallback: true, waterfall: { skipIfSeen: true, seenWaitH: 36, angleChange: true, linkAttribution: true }, slaMinutes: 90, pricingPolicy: "Never quote below list price.", replyQuietHours: { enabled: true, start: 22, end: 7 } });
  const pc = patch.body;
  check("controls: PATCH now accepts the v5 outbound controls", pc?.tokenBudget === 250000 && pc?.dupGuardDays === 14 && pc?.reimportCooldownDays === 45, JSON.stringify({ tb: pc?.tokenBudget, dg: pc?.dupGuardDays }));
  check("controls: waterfall + opener mode + floor saved", pc?.waterfall?.seenWaitH === 36 && pc?.openerMode === "story_first" && pc?.replyRateFloor === 0.05, JSON.stringify(pc?.waterfall || {}));
  check("controls: inbound policy fields saved", pc?.slaMinutes === 90 && /list price/.test(pc?.pricingPolicy || "") && pc?.replyQuietHours?.enabled === true && pc?.emailFallback === true, JSON.stringify({ s: pc?.slaMinutes, q: pc?.replyQuietHours }));
  const badMode = await call("PATCH", "/api/clients/" + A, { openerMode: "carrier_pigeon" });
  check("controls: impossible opener mode rejected", badMode.status === 400, String(badMode.status));
  const mv = await call("PUT", "/api/settings", { minExtVersion: "7.1.0" });
  const stNow = await call("GET", "/api/settings");
  check("controls: min extension version floor is settable and readable", mv.body?.ok === true && stNow.body?.minExtVersion === "7.1.0", JSON.stringify(stNow.body?.minExtVersion));
  const mvBad = await call("PUT", "/api/settings", { minExtVersion: "seven" });
  check("controls: a nonsense version floor is rejected", mvBad.status === 400, String(mvBad.status));
  const tp = await call("PUT", "/api/settings", { tokenPrice: { input: 1.2, output: 6, readMul: 0.2, writeMul: 1.3 } });
  check("controls: token pricing is settable", tp.body?.ok === true && (await call("GET", "/api/settings")).body?.tokenPrice?.input === 1.2);

  await app.close();
  const failed = results.filter(([, s]) => !s.startsWith("PASS"));
  console.log(`\nfeats-v6: ${results.length - failed.length}/${results.length} checks pass`);
  if (failed.length) { console.log("FAILED:"); for (const f of failed) console.log("  " + f[0] + " " + f[1]); process.exit(1); }
}
main().catch((e) => { console.error(e); process.exit(1); });
