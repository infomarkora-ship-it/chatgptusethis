/* Deliverability engine (the outbound upgrade, Instantly-style):
   1. A/B VARIANTS - every outbound touchpoint (opener + each follow-up step) can carry several
      text variants. Sending picks a variant per lead (sticky, so a lead always gets the same arm),
      tracks replies per variant, and the dashboard reports which arm wins. Like Instantly's
      {{RANDOM | a | b | c}} but for DMs.
   2. DM GAPS - human-like spacing between messages, configurable per campaign: min/max minutes
      between any two outbound sends by one account, plus jitter and an hourly burst cap.
   3. DELIVERABILITY TESTS - a queue of per-account health checks (profile loads? DM box opens?
      story visible?) the extension runs like a test task and reports pass/fail on, with history
      in a deliverability_tests table and a Tests tab in Accounts (Inbox/Spam-style statuses). */
const { now, DAY, HOUR, MIN, j, str, num, clamp, rand, uid, HttpError } = require("./util");

/* ---------- A/B variants ---------- */
/* Variant text format: variants are stored as JSON arrays on the task payload and chosen at queue
   time (sticky per lead). The plain-text field stays the chosen variant for compatibility. */
function pickVariant(variants, leadId) {
  const list = (Array.isArray(variants) ? variants : []).map((x) => str(x, 800)).filter(Boolean);
  if (!list.length) return null;
  const h = String(leadId || 0).split("").reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 99991, 7);
  return list[h % list.length];
}
/* Per-step arm stats for the bandit picker: the last 300 finished dm/followup tasks that carry a
   variant tag, aggregated per variant index for one step. Same reply rule as abStats. */
function armStats(db, clientId, step) {
  const rows = db.all(`SELECT t.payload, t.status, t.result_code, l.reply_intent, l.stage FROM tasks t JOIN leads l ON l.id = t.lead_id
    WHERE t.client_id = ? AND t.type IN ('dm','followup') AND t.status IN ('done','failed') AND t.payload LIKE '%"ab"%' ORDER BY t.id DESC LIMIT 300`, clientId);
  const arms = {};
  for (const r of rows) {
    const p = j(r.payload, {});
    if (!p.ab || p.ab.step !== step) continue;
    arms[p.ab.index] ||= { step, index: p.ab.index, sent: 0, replies: 0, failed: 0 };
    arms[p.ab.index].sent += r.status === "done" ? 1 : 0;
    arms[p.ab.index].failed += r.status === "failed" ? 1 : 0;
    if (["replied", "interested", "booked", "customer"].includes(r.stage) || ["interested", "booked", "question"].includes(r.reply_intent || "")) arms[p.ab.index].replies++;
  }
  return Object.values(arms).sort((a, b) => b.sent - a.sent);
}

/* Bandit pick: with enough history (20+ tagged sends) mostly send the best-replying arm, with a 20%
   explore share so weak arms keep a chance. With little or no history this falls back to the plain
   hash pickVariant, so new campaigns behave exactly as before. Returns { index, text } (index within
   the filtered variant list) or null when the pool is empty. The chosen index is stored in payload.ab
   by the caller and never recomputed for the same lead/task. */
function pickVariantSmart(variants, leadId, stats) {
  const list = (Array.isArray(variants) ? variants : []).map((x) => str(x, 800)).filter(Boolean);
  if (!list.length) return null;
  const hashPick = () => { const t = pickVariant(list, leadId); return { index: list.indexOf(t), text: t }; };
  const per = new Map((Array.isArray(stats) ? stats : []).map((a) => [a.index, a]));
  const scored = list.map((text, index) => ({ index, text, sent: per.get(index)?.sent || 0, replies: per.get(index)?.replies || 0 }));
  const total = scored.reduce((s, a) => s + a.sent, 0);
  if (!stats || !total || total < 20) return hashPick();
  if (Math.random() < 0.2) return scored[Math.floor(Math.random() * scored.length)];
  const best = scored.reduce((b, a) => {
    const ra = a.sent ? a.replies / a.sent : -1, rb = b.sent ? b.replies / b.sent : -1;
    if (ra !== rb) return ra > rb ? a : b;
    if (a.sent !== b.sent) return a.sent > b.sent ? a : b;
    return hashPick();                              // full tie: the old hash decides
  });
  return best;
}

function abStats(db, clientId) {
  const rows = db.all(`SELECT t.payload, t.status, t.result_code, l.reply_intent, l.stage FROM tasks t JOIN leads l ON l.id = t.lead_id
    WHERE t.client_id = ? AND t.type IN ('dm','followup') AND t.status IN ('done','failed') AND t.payload LIKE '%ab%' ORDER BY t.id DESC LIMIT 4000`, clientId);
  const arms = {};
  for (const r of rows) {
    const p = j(r.payload, {});
    if (!p.ab) continue;
    const key = p.ab.step + ":" + p.ab.index;
    arms[key] ||= { step: p.ab.step, index: p.ab.index, sent: 0, replies: 0, interested: 0, booked: 0, failed: 0 };
    arms[key].sent += r.status === "done" ? 1 : 0;
    arms[key].failed += r.status === "failed" ? 1 : 0;
    if (["replied", "interested", "booked", "customer"].includes(r.stage) || ["interested", "booked", "question"].includes(r.reply_intent || "")) arms[key].replies++;
    if (r.reply_intent === "interested") arms[key].interested++;
    if (r.reply_intent === "booked" || r.stage === "booked") arms[key].booked++;
  }
  return Object.values(arms).sort((a, b) => b.sent - a.sent);
}

function createDeliverability(ctx) {
  const { db, bus, accounts, leads } = ctx;

  /* ---------- DM gap settings per campaign (with sane, safe defaults) ---------- */
  const GAP_DEFAULTS = { minGapMin: 4, maxGapMin: 11, jitterPct: 20, hourlyBurst: 6, replyDelayMin: 2, replyDelayJitterMin: 8 };
  const gapOf = (client) => ({ ...GAP_DEFAULTS, ...j(client?.dm_gap, {}) });
  function saveGap(clientId, patch) {
    const c = db.get("SELECT * FROM clients WHERE id = ?", clientId);
    if (!c) throw new HttpError(404, "Campaign not found.");
    const cur = gapOf(c), next = {};
    for (const [k, d] of Object.entries(GAP_DEFAULTS)) {
      if (patch[k] === undefined) { if (c.dm_gap && j(c.dm_gap, {})[k] !== undefined) next[k] = j(c.dm_gap, {})[k]; continue; }
      next[k] = k === "jitterPct" ? clamp(Math.round(num(patch[k], d)), 0, 80) : k === "replyDelayMin" || k === "replyDelayJitterMin" ? clamp(Math.round(num(patch[k], d)), 0, 120) : clamp(Math.round(num(patch[k], d)), 1, 120);
    }
    db.run("UPDATE clients SET dm_gap = ? WHERE id = ?", JSON.stringify(next), clientId);
    bus?.publish({ t: "campaign", id: clientId });
    return gapOf(db.get("SELECT * FROM clients WHERE id = ?", clientId));
  }

  /* The pacing gate the scheduler calls before serving any outbound task.
     Returns { ok: true } or { ok: false, waitMs }. Hard floors are always kept:
     never below 3 minutes between outbound sends (the v3 core's own safety line). */
  function gapAllowed(account, client, type) {
    const g = gapOf(client), t = now();
    const last = db.get("SELECT MAX(done_at) AS t FROM tasks WHERE account_id = ? AND type IN ('dm','followup','reply') AND status = 'done'", account.id).t || 0;
    const base = type === "reply" ? g.replyDelayMin : Math.max(3, g.minGapMin);
    if (last) {
      const jitter = 1 + (Math.random() * (g.jitterPct || 0)) / 100;
      const target = base * MIN * jitter;
      if (t - last < target) return { ok: false, waitMs: Math.ceil(target - (t - last)) };
    }
    if (type !== "reply") {
      const hourAgo = t - HOUR;
      const burst = db.get("SELECT COUNT(*) AS n FROM tasks WHERE account_id = ? AND type IN ('dm','followup') AND status = 'done' AND done_at >= ?", account.id, hourAgo).n;
      if (burst >= Math.max(1, g.hourlyBurst)) return { ok: false, waitMs: HOUR - (t - hourAgo), paced: "burst" };
      /* v5: IP-level pacing. When the campaign sets hourly_ip_burst, the shared network address the
         extension reports is capped the same way the account is, so one proxy line cannot blast. */
      if (account.ip_hash && Number(client?.hourly_ip_burst) > 0) {
        const hourStart = Math.floor(t / HOUR) * HOUR;
        const ipRow = db.get("SELECT count FROM ip_sends WHERE ip_hash = ? AND hour_start = ?", account.ip_hash, hourStart);
        if (ipRow && ipRow.count >= Number(client.hourly_ip_burst)) return { ok: false, waitMs: hourStart + HOUR - t, paced: "ip" };
      }
    }
    return { ok: true };
  }

  /* ---------- v5: booking-link attribution (campaign opt-in via waterfall.linkAttribution) ----------
     Rewrites ONLY the campaign's own booking origin inside a send text, appending utm parameters so
     booked calls can be traced back to the exact campaign, variant and lead. Foreign links are never
     touched (the inbound guard strips them before this runs anyway), and URLs that already carry
     utm_campaign are left alone. */
  function attributionLink(text, { clientId, accountId, variantIndex, leadId } = {}) {
    const c = clientId ? db.get("SELECT booking_link FROM clients WHERE id = ?", clientId) : null;
    const link = c?.booking_link || "";
    if (!link || !text) return text;
    let origin; try { origin = new URL(link).origin; } catch { return text; }
    return String(text).replace(/https?:\/\/[^\s)\]]+/g, (raw) => {
      const clean = raw.replace(/[.,!?;)]+$/, ""), tail = raw.slice(clean.length);
      let u; try { u = new URL(clean); } catch { return raw; }
      if (u.origin !== origin || u.searchParams.has("utm_campaign")) return raw;
      u.searchParams.set("utm_source", "instagram");
      u.searchParams.set("utm_medium", "dm");
      u.searchParams.set("utm_campaign", `c${clientId}`);
      u.searchParams.set("utm_content", variantIndex == null ? "na" : String(variantIndex));
      if (leadId != null) u.searchParams.set("lead", String(leadId));
      if (accountId != null) u.searchParams.set("acct", String(accountId));
      return u.toString() + tail;
    });
  }

  /* ---------- deliverability tests ---------- */
  const TEST_KINDS = ["profile_load", "dm_box", "story_view", "explore_load"];
  function runTest({ accountId, name, kinds }) {
    const a = accounts.byId(num(accountId));
    if (!a) throw new HttpError(404, "Account not found.");
    const kk = (Array.isArray(kinds) ? kinds : ["profile_load", "dm_box", "story_view", "explore_load"]).filter((x) => TEST_KINDS.includes(x));
    if (!kk.length) throw new HttpError(400, "Pick at least one check to run.");
    const t = now();
    const id = db.run(`INSERT INTO deliverability_tests(account_id, name, kinds, status, created_at, updated_at) VALUES(?,?,?,?,?,?)`,
      a.id, str(name || "Health check @" + a.ig_username, 120), JSON.stringify(kk), "queued", t, t).id;
    const payload = { kind: "deliverability", testId: id, checks: kk };
    db.run("INSERT INTO tasks(account_id, client_id, type, text, payload, status, not_before, created_at) VALUES(?,?,?,?,?,?,?,?)",
      a.id, a.client_id, "test", "", JSON.stringify(payload), "pending", t, t);
    bus?.bump(a.id);
    return { testId: id, accountId: a.id, checks: kk, status: "queued" };
  }
  function testResult(account, b) {
    /* called from scheduler.result() for tasks whose payload.kind = deliverability */
    const p = j(b.payload, {});
    const id = num(p.testId);
    const row = db.get("SELECT * FROM deliverability_tests WHERE id = ?", id);
    if (!row) return { ok: false };
    const results = (Array.isArray(b.checks) ? b.checks : []).map((c) => ({ check: str(c.check, 40), ok: !!c.ok, detail: str(c.detail, 160) }));
    const failed = results.filter((c) => !c.ok).length;
    const status = failed === 0 ? "passed" : failed < results.length ? "warn" : "failed";
    db.run("UPDATE deliverability_tests SET status = ?, results = ?, inbox = ?, spam = ?, finished_at = ?, updated_at = ? WHERE id = ?",
      status, JSON.stringify(results), results.length - failed, failed, now(), now(), id);
    accounts.note(account, failed ? "warn" : "good", `Deliverability test "${row.name}": ${status === "passed" ? "all checks passed" : failed + " of " + results.length + " checks flagged"}.`, "deliverability");
    bus?.publish({ t: "task", accountId: account.id });
    return { ok: true };
  }
  function listTests({ accountId, limit = 50 } = {}) {
    const rows = db.all(`SELECT d.*, a.label AS account_label, a.ig_username FROM deliverability_tests d LEFT JOIN accounts a ON a.id = d.account_id
      ${accountId ? "WHERE d.account_id = ?" : ""} ORDER BY d.id DESC LIMIT ${clamp(num(limit, 50), 1, 200)}`, ...(accountId ? [num(accountId)] : []));
    return { tests: rows.map((r) => ({ id: r.id, accountId: r.account_id, account: r.account_label || r.ig_username, name: r.name, checks: j(r.kinds, []), status: r.status,
      inbox: r.inbox, spam: r.spam, results: j(r.results, []), createdAt: r.created_at, finishedAt: r.finished_at })) };
  }

  return { abStats, pickVariant, pickVariantSmart, armStats: (clientId, step) => armStats(db, clientId, step), gapOf, saveGap, gapAllowed, attributionLink, runTest, testResult, listTests, TEST_KINDS };
}
module.exports = { createDeliverability, abStats, armStats, pickVariant, pickVariantSmart };
