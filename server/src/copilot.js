/* The AI Copilot (the orb in the bottom-right corner, Instantly-style).
   It can DO everything, not just chat: every turn the model may return an array of actions
   (create a campaign, edit a campaign, reply to a lead, change the CRM stage, bulk-add accounts,
   run a deliverability test, pause/resume a campaign) which the server executes after the model
   proposes them and the user confirms (or instantly, when the action is safe and reversible). */
const { now, j, str, num, clamp, uid, HttpError } = require("./util");

const SAFE_ACTIONS = ["answer", "summarize", "list"];   // execute without a confirm button
const CONFIRM_ACTIONS = ["create_campaign", "update_campaign", "reply_lead", "set_lead_stage", "set_pipeline",
  "bulk_add_accounts", "run_deliverability_test", "pause_campaign", "resume_campaign", "stop_all"];

function createCopilot(ctx) {
  const { db, haiku, leads, inbound, bus, growth } = ctx;

  /* ---------- the data packet the model reads (read-only views of the real DB) ---------- */
  function snapshot() {
    const clients = db.all("SELECT * FROM clients ORDER BY name").map((c) => ({ id: c.id, name: c.name, active: !!c.active, tz: c.tz, dailyCap: c.daily_cap, sendStart: c.send_start, sendEnd: c.send_end, autoReply: !!c.auto_reply, offer: str(c.offer, 160) }));
    const counts = {
      leadsTotal: db.get("SELECT COUNT(*) AS n FROM leads").n,
      pendingReview: db.get("SELECT COUNT(*) AS n FROM leads WHERE review = 'pending'").n,
      replied: db.get("SELECT COUNT(*) AS n FROM leads WHERE stage IN ('replied','interested','booked')").n,
      waitingDrafts: db.get("SELECT COUNT(*) AS n FROM tasks WHERE type = 'reply' AND status = 'draft'").n,
      inboundToday: db.get("SELECT COUNT(*) AS n FROM messages WHERE direction = 'in' AND ts >= ?", Math.floor(now() / 1000) - 86400).n,
      accounts: db.get("SELECT COUNT(*) AS n FROM accounts WHERE state != 'killed'").n,
      sentToday: db.get("SELECT COUNT(*) AS n FROM tasks WHERE type IN ('dm','followup','reply') AND status = 'done' AND done_at >= ?", now() - 86400000).n
    };
    const recent = db.all("SELECT l.id, l.username, l.stage, l.reply_intent, l.source_type, l.needs_human FROM leads l ORDER BY l.updated_at DESC LIMIT 12")
      .map((l) => ({ id: l.id, username: l.username, stage: l.stage, intent: l.reply_intent, inbound: l.source_type === "organic_inbound", needsHuman: !!l.needs_human }));
    return { clients, counts, recent };
  }

  /* ---------- action execution ---------- */
  const CAMPAIGN_FIELDS = { name: "name", offer: "offer", target: "target", tone: "tone", bookingLink: "booking_link", openerTemplate: "opener_template",
    dailyCap: "daily_cap", sendStart: "send_start", sendEnd: "send_end", autoReply: "auto_reply", autoBook: "auto_book", active: "active",
    preDmTouch: "pre_dm_touch", minFollowers: "min_followers", maxFollowers: "max_followers", supervision: "supervision" };

  function doCreateCampaign(p) {
    const name = str(p.name, 80).trim();
    if (!name) throw new HttpError(400, "The campaign needs a name.");
    const t = now();
    const fields = { name, tz: str(p.tz, 60) || "America/New_York", offer: str(p.offer, 800), target: str(p.target, 600), tone: str(p.tone, 200) || "friendly, short, casual",
      booking_link: str(p.bookingLink, 300), opener_template: str(p.openerTemplate, 400), followups: "[]", daily_cap: clamp(num(p.dailyCap, 20), 1, 40),
      send_start: clamp(num(p.sendStart, 9), 0, 23), send_end: clamp(num(p.sendEnd, 20), 1, 24), auto_reply: p.autoReply === false ? 0 : 1,
      auto_book: p.autoBook === false ? 0 : 1, active: p.active === false ? 0 : 1, pre_dm_touch: p.preDmTouch === false ? 0 : 1, created_at: t };
    const k = Object.keys(fields);
    const id = db.run(`INSERT INTO clients(${k.join(",")}) VALUES(${k.map(() => "?").join(",")})`, ...k.map((x) => fields[x])).id;
    bus?.publish({ t: "campaign", id });
    return { created: name, campaignId: id };
  }
  function doUpdateCampaign(p) {
    const c = db.get("SELECT * FROM clients WHERE id = ?", num(p.campaignId));
    if (!c) throw new HttpError(404, "Campaign not found.");
    const sets = [], vals = [];
    for (const [key, col] of Object.entries(CAMPAIGN_FIELDS)) {
      if (p[key] === undefined) continue;
      sets.push(`${col} = ?`);
      vals.push(key === "name" ? str(p[key], 80) : ["dailyCap"].includes(key) ? clamp(num(p[key], 20), 1, 40)
        : ["sendStart"].includes(key) ? clamp(num(p[key], 9), 0, 23) : ["sendEnd"].includes(key) ? clamp(num(p[key], 20), 1, 24)
        : ["autoReply", "autoBook", "active", "preDmTouch"].includes(key) ? (p[key] ? 1 : 0) : str(p[key], 800));
    }
    if (sets.length) db.run(`UPDATE clients SET ${sets.join(", ")} WHERE id = ?`, ...vals, c.id);
    bus?.publish({ t: "campaign", id: c.id });
    for (const a of db.all("SELECT id FROM accounts WHERE client_id = ?", c.id)) bus?.bump(a.id);
    return { updated: c.name, fields: sets.length };
  }
  function doReplyLead(p) {
    const l = leads.must(num(p.leadId));
    const text = str(p.text, 700).trim();
    if (!text) throw new HttpError(400, "Write the reply.");
    const existing = db.get("SELECT id FROM tasks WHERE lead_id = ? AND type = 'reply' AND status IN ('pending','draft')", l.id);
    if (existing) db.run("UPDATE tasks SET status = 'skipped', done_at = ? WHERE id = ?", now(), existing.id);
    db.run("INSERT INTO tasks(account_id, client_id, lead_id, type, text, status, not_before, created_at) VALUES(?,?,?,?,?,?,?,?)",
      l.sender_account_id, l.client_id, l.id, "reply", text, "pending", now(), now());
    leads.touch(l.id, { needs_human: 0 });
    if (l.sender_account_id) bus?.bump(l.sender_account_id);
    return { queued_reply_to: l.username, text };
  }
  function doSetLeadStage(p) {
    const l = leads.must(num(p.leadId));
    const out = leads.update(l.id, { stage: str(p.stage, 40) });
    return { stage_changed: l.username + " -> " + out.stage };
  }
  function doSetPipeline(p) {
    const l = leads.must(num(p.leadId));
    if (ctx.crm) ctx.crm.setPipeline(l.id, str(p.pipeline, 40));
    return { pipeline_changed: l.username };
  }
  function doBulkAddAccounts(p) {
    const list = (Array.isArray(p.usernames) ? p.usernames : String(p.usernames || "").split(/[\s,;]+/)).map((x) => String(x || "").toLowerCase().replace(/^@/, "")).filter((x) => /^[a-z0-9._]{1,30}$/.test(x));
    if (!list.length) throw new HttpError(400, "Give at least one Instagram username.");
    if (!p.clientId && !db.get("SELECT id FROM clients LIMIT 1")) throw new HttpError(400, "Create a campaign first.");
    const clientId = num(p.clientId) || db.get("SELECT id FROM clients ORDER BY id LIMIT 1").id;
    const igAge = ["new", "young", "established"].includes(p.igAge) ? p.igAge : "young";
    const made = [], skipped = [];
    for (const u of [...new Set(list)].slice(0, 200)) {
      try { const r = ctx.accounts.create({ kind: "sender", label: u, igUsername: u, clientId, igAge }); made.push({ username: u, pairingCode: ctx.accounts.pairingCode(r.account, r.token, p.baseUrl || "") }); }
      catch (e) { skipped.push({ username: u, why: e.message }); }
    }
    return { added: made.length, pairingCodes: made, skipped };
  }
  function doRunDeliverabilityTest(p) {
    if (!ctx.deliverability) throw new HttpError(503, "Deliverability module not available.");
    return ctx.deliverability.runTest(p);
  }
  function doPauseResume(p, on) {
    const c = db.get("SELECT * FROM clients WHERE id = ?", num(p.campaignId));
    if (!c) throw new HttpError(404, "Campaign not found.");
    db.run("UPDATE clients SET active = ? WHERE id = ?", on ? 1 : 0, c.id);
    bus?.publish({ t: "campaign", id: c.id });
    for (const a of db.all("SELECT id FROM accounts WHERE client_id = ?", c.id)) bus?.bump(a.id);
    return { campaign: c.name, active: on };
  }
  function doStopAll() {
    db.run("UPDATE clients SET active = 0");
    db.run("UPDATE tasks SET status = 'skipped', done_at = ? WHERE status = 'pending' AND type IN ('dm','followup')", now());
    bus?.bumpAll(db.all("SELECT id FROM accounts").map((a) => a.id));
    return { stopped: "all campaigns paused, outbound tasks cancelled" };
  }

  const EXEC = {
    create_campaign: doCreateCampaign, update_campaign: doUpdateCampaign, reply_lead: doReplyLead,
    set_lead_stage: doSetLeadStage, set_pipeline: doSetPipeline, bulk_add_accounts: doBulkAddAccounts,
    run_deliverability_test: doRunDeliverabilityTest,
    pause_campaign: (p) => doPauseResume(p, false), resume_campaign: (p) => doPauseResume(p, true),
    stop_all: doStopAll
  };

  function execAction(a) {
    const fn = EXEC[a?.action];
    if (!fn) return { error: "Unknown action: " + str(a?.action, 40) };
    try { return fn(a.params || {}); } catch (e) { return { error: e.message }; }
  }

  /* ---------- the chat itself ---------- */
  const SYSTEM = `You are the AI copilot of a growth platform (Maison One). You sit in the bottom-right corner of the dashboard.
You can answer questions, summarize conversations and leads, and DO things through actions.

Current platform snapshot (live data):
<snapshot>
__SNAPSHOT__
</snapshot>

Reply with ONLY JSON:
{"say":"short, direct answer to the user (1-4 sentences)","actions":[{"action":"name","params":{...},"why":"one line"}]}
Action names and params:
- create_campaign {name, offer?, target?, tone?, bookingLink?, dailyCap?, sendStart?, sendEnd?, autoReply?, autoBook?}
- update_campaign {campaignId, offer?, target?, tone?, bookingLink?, dailyCap?, sendStart?, sendEnd?, autoReply?, autoBook?, active?, preDmTouch?}
- reply_lead {leadId, text}
- set_lead_stage {leadId, stage}       stages: new, contacted, replied, interested, booked, customer, cold, do_not_contact
- set_pipeline {leadId, pipeline}
- bulk_add_accounts {usernames (string or array), clientId?, igAge?}
- run_deliverability_test {accountId?, name?}
- pause_campaign {campaignId} / resume_campaign {campaignId}
- stop_all {}
Use actions freely - the user asked you to run the platform. For any action with real effects, briefly say what you are doing in "say".
If the user only asks a question, use no actions. Never invent lead or campaign ids: use ids from the snapshot, or answer asking which one.`;

  async function chat({ messages, context }) {
    if (!haiku.enabled()) throw new HttpError(503, "Connect an AI provider first (Settings).");
    const snap = JSON.stringify(snapshot());
    const convo = (Array.isArray(messages) ? messages : []).slice(-16).map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: str(m.content, 4000) }));
    let out = null;
    try {
      out = await haiku.askJson({ maxTokens: 700, system: SYSTEM.replace("__SNAPSHOT__", snap), user: convo.map((m) => `${m.role === "assistant" ? "ASSISTANT" : "USER"}: ${m.content}`).join("\n---\n") });
    } catch { out = null; }
    if (!out || !out.say) throw new HttpError(502, "The copilot could not answer. Try again.");

    /* execute safe/answer actions at once; confirm-actions come back as proposals */
    const done = [], proposals = [];
    for (const a of (Array.isArray(out.actions) ? out.actions : []).slice(0, 5)) {
      const name = str(a.action, 40);
      if (CONFIRM_ACTIONS.includes(name)) proposals.push({ action: name, params: a.params || {}, why: str(a.why, 200) });
      else if (SAFE_ACTIONS.includes(name)) done.push({ action: name, ...execAction(a) });
      else proposals.push({ action: name, params: a.params || {}, why: str(a.why, 200) });   // unknown -> show, never run
    }
    return { say: str(out.say, 2000), done, proposals };
  }

  function confirm(proposal) {
    const a = { action: str(proposal?.action, 40), params: proposal?.params || {} };
    if (!CONFIRM_ACTIONS.includes(a.action)) throw new HttpError(400, "That action needs a fresh proposal.");
    const r = execAction(a);
    return { action: a.action, ...r };
  }

  /* ---------- quick tools the orb chips use ---------- */
  function summarizeReplies() {
    const rows = db.all(`SELECT l.* FROM leads l WHERE l.last_inbound_ts > 0 AND l.last_inbound_ts >= ? ORDER BY l.last_inbound_ts DESC LIMIT 20`, Math.floor(now() / 1000) - 7 * 86400);
    return { summaries: rows.map((l) => inbound.summarize(l.id)).filter(Boolean) };
  }
  function summarizeLead(leadId) { const s = inbound.summarize(num(leadId)); if (!s) throw new HttpError(404, "Lead not found."); return s; }

  return { chat, confirm, snapshot, summarizeReplies, summarizeLead, execAction };
}
module.exports = { createCopilot, SAFE_ACTIONS, CONFIRM_ACTIONS };
