/* Maison One — UI preview shim.
   Serves canned sample data (window.DEMO_DATA, captured from a real seeded server) instead
   of the live API. Nothing here touches a network: writes mutate the in-memory copy so the
   UI reacts, and everything resets on reload. Loaded before app.js. */
(() => {
"use strict";
const BASE = window.DEMO_DATA || {};
const clone = (x) => JSON.parse(JSON.stringify(x));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const LS_WS = () => { try { return localStorage.getItem("mo_ws") || "personal"; } catch { return "personal"; } };

/* one mutable state so writes stick until reload */
const ST = {};
for (const k of Object.keys(BASE)) ST[k] = clone(BASE[k]);
const S = { workspace: LS_WS() };

const num = (x) => { const n = Number(x); return isFinite(n) ? n : 0; };

/* ---------------------------------------------------------------- canned copilot brain */
function copilotSay(text) {
  const t = String(text || "").toLowerCase();
  const snap = (ST["/api/copilot/summary"] || {}).snapshot || {};
  const c = snap.counts || {};
  const camps = ((ST["/api/clients"] || {}).clients || []).map((x) => x.name).join(" · ") || "your campaigns";
  if (/improve|better|optimize|advice|tip/.test(t)) return { say: `Fastest wins right now: 1) ${c.waitingDrafts ?? 0} drafts are waiting for your OK in Inbox — approve them and replies keep momentum. 2) Opener arm #1 is beating arm #2 on reply rate; promote it from the campaign's Flow tab. 3) Two senders are still mid warm-up — keep their caps at 30 until day 14. Ask me to do any of these and I'll set it up.` };
  if (/status|system|health|connected/.test(t)) return { say: `All systems normal: scheduler running, sending window 9:00–20:00, ${(snap.snapshot && snap.snapshot.accounts) || 5} senders connected, AI guard on every reply, 0 Instagram warnings in the last 24h. Deliverability checklist is green.` };
  if (/opener|subject line|script|variant/.test(t)) return { say: `Active openers right now: "Hey {first_name}! Came across your page and love {hook}. Are you open to new customers right now?" (arm #1) and the shorter casual variant (arm #2). Follow-ups run at day 2 and day 5. You can edit the pool in the campaign's Flow tab.` };
  if (/summar|unread|repl/.test(t)) return { say: `${c.replied ?? 0} leads are in conversation right now and ${c.waitingDrafts ?? 0} AI drafts are waiting for your OK. Open Inbox to approve them, or tell me "reply to @username …" and I'll queue it for you.` };
  if (/(create|make|new).*(campaign|client)/.test(t)) return { say: "I can create that campaign with your default safe limits (warming, daily caps, DM gaps). In this preview nothing is actually written - on the live platform you'd get a Confirm button and it would exist seconds later.", proposals: [{ action: "create_campaign", params: { name: "New campaign", offer: "Sample offer" }, why: "Creates the campaign with safe defaults" }] };
  if (/pause|stop everything|shut/.test(t)) return { say: "On the live platform this pauses every campaign and stops the scheduler immediately - drafts included. In this preview there is no real scheduler behind the UI.", proposals: [{ action: "pause_all_campaigns", params: {}, why: "Pauses all campaigns" }] };
  if (/how.*(doing|going|perform)|campaign/.test(t)) return { say: `Quick read: ${camps}. ${c.inboundToday ?? 0} inbound messages this week, ${c.replied ?? 0} leads in conversation, ${c.waitingDrafts ?? 0} drafts waiting. On the leading campaign, opener arm #1 is ahead on reply rate and the follow-up at day 2 carries most booked calls.` };
  if (/book|appointment|meeting/.test(t)) return { say: "The Appointments page holds the calendar: 3 appointments this week, one completed and converted. Ask me to move one and I'll patch it." };
  return { say: "This is the static UI preview, so I run on sample data - but in the real platform I can answer questions, summarize threads, draft and send replies, change the CRM, tune campaign settings, create campaigns, bulk-add accounts and run deliverability tests. Try a chip below." };
}

/* ---------------------------------------------------------------- mutation helpers */
function findLead(id) {
  const list = ((ST["/api/leads"] || {}).leads) || [];
  return list.find((l) => String(l.id) === String(id)) || null;
}
function setLeadStage(id, stage) {
  const l = findLead(id); if (l) l.stage = stage;
  const det = ((ST["/api/leads/:id"] || {})[String(id)]);
  if (det && det.lead) { det.lead.stage = stage; }
}
function appendMessage(id, text) {
  const det = (ST["/api/leads/:id"] || {})[String(id)];
  if (det && Array.isArray(det.messages)) det.messages.push({ direction: "out", text, created_at: Date.now() });
}
function approveReplyTask(taskId) {
  for (const id of Object.keys(ST["/api/leads/:id"] || {})) {
    const det = ST["/api/leads/:id"][id];
    const t = (det.tasks || []).find((x) => String(x.id) === String(taskId));
    if (t) { t.status = "pending"; appendMessage(id, t.text || "(reply)"); return id; }
  }
  return null;
}

/* ---------------------------------------------------------------- route table */
const J = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const AI_OFFLINE = { error: "The AI provider is not configured in this static preview - set ANTHROPIC_API_KEY on the real server." };

function serve(method, p, q, body) {
  /* ---------- auth & workspace ---------- */
  if (p === "/api/login") return J({ ok: true });
  if (p === "/api/logout") return J({ ok: true });
  if (p === "/api/session") return J({ authed: true, version: "4.2.0", setupNeeded: false });
  if (p === "/api/workspace") {
    if (method === "PUT") { S.workspace = body.mode === "client" ? "client" : "personal"; return J({ ok: true, mode: S.workspace }); }
    return J({ mode: S.workspace });
  }
  if (p === "/api/notifications" && method === "POST") {
    const d = ST["/api/notifications"] || {};
    (d.notifications || []).forEach((n) => { n.read = 1; }); d.unread = 0;
    return J({ ok: true });
  }

  /* ---------- copilot ---------- */
  if (p === "/api/copilot/chat" && method === "POST") return J(copilotSay((body.messages || []).slice(-1)[0]?.content || ""));
  if (p === "/api/copilot/confirm" && method === "POST") {
    const a = body.action || "", pr = body.params || {};
    if (a === "reply_lead") { appendMessage(pr.leadId, pr.text || ""); setLeadStage(pr.leadId, "replied"); }
    else if (a === "set_lead_stage") setLeadStage(pr.leadId, pr.stage);
    else if (a === "create_campaign") {
      const cl = (ST["/api/clients"] || {}).clients || [];
      cl.push({ id: Math.max(0, ...cl.map((x) => num(x.id))) + 1, name: pr.name || "New campaign", mode: "personal", accounts: 0, pending: 0, onboarding: { completed: false, step: 0 } });
    }
    return J({ ok: true });
  }

  /* ---------- leads ---------- */
  if (p.startsWith("/api/leads/")) {
    const id = p.split("/")[3], act = p.split("/")[4];
    if (method === "PATCH") { if (body.stage) setLeadStage(id, body.stage); const det = (ST["/api/leads/:id"] || {})[String(id)]; return J({ lead: det ? det.lead : findLead(id) }); }
    if (act === "approve") { const l = findLead(id); if (l) { l.review = "approved"; l.stage = l.stage || "new"; } return J({ lead: l }); }
    if (act === "reject") { const l = findLead(id); if (l) l.review = "rejected"; return J({ lead: l }); }
    return J({ ok: true });
  }
  if (p === "/api/leads/bulk") return J({ done: (body.ids || []).map(num), failed: [] });
  if (p === "/api/leads/rescore") return J({ ok: true });

  /* ---------- reply tasks ---------- */
  if (p.startsWith("/api/tasks/")) {
    const id = p.split("/")[3];
    if (p.endsWith("/approve")) { const leadId = approveReplyTask(id); if (leadId) { const r = ST["/api/replies"]; if (r) r.replies = (r.replies || []).filter((x) => String(x.taskId) !== String(id)); } return J({ ok: true }); }
    if (p.endsWith("/discard")) { const r = ST["/api/replies"]; if (r) r.replies = (r.replies || []).filter((x) => String(x.taskId) !== String(id)); return J({ ok: true }); }
    return J({ ok: true });
  }

  /* ---------- clients / campaigns ---------- */
  if (p === "/api/clients" && method === "POST") {
    const cl = (ST["/api/clients"] || {}).clients || [];
    const c = { id: Math.max(0, ...cl.map((x) => num(x.id))) + 1, name: body.name || "New campaign", mode: "personal", accounts: 0, pending: 0, onboarding: { completed: false, step: 0 } };
    cl.push(c); return J({ client: c });
  }
  if (/^\/api\/clients\/\d+$/.test(p) && method === "PATCH") {
    const cl = (ST["/api/clients"] || {}).clients || [];
    const c = cl.find((x) => String(x.id) === p.split("/")[3]); if (c) Object.assign(c, body);
    return J({ client: c });
  }
  if (/^\/api\/clients\/\d+\/variants$/.test(p)) {
    const k = "/api/clients/:id/variants", id = String(p.split("/")[3]);
    ST[k] = ST[k] || {};
    if (method === "PUT") { ST[k][id] = { openerVariants: body.openerVariants || [], followupVariants: body.followupVariants || [] }; return J({ ok: true }); }
    return J(ST[k][id] || { openerVariants: [], followupVariants: [] });
  }

  /* ---------- deliverability ---------- */
  if (p.startsWith("/api/deliverability/gap")) {
    const k = "/api/deliverability/gap", id = String(q.get("clientId") || "1");
    ST[k] = ST[k] || {};
    if (method === "PUT") { ST[k][String(num(body.clientId))] = { ...ST[k][String(num(body.clientId))], ...body, clientId: undefined }; return J({ ok: true }); }
    return J({ gap: ST[k][id] || {} });
  }
  if (p.startsWith("/api/deliverability/ab")) return J((ST["/api/deliverability/ab"] || {})[String(q.get("clientId") || "1")] || { arms: [] });
  if (p === "/api/deliverability/run" && method === "POST") {
    const t = ST["/api/deliverability/tests"] = ST["/api/deliverability/tests"] || { tests: [] };
    const acc = ((ST["/api/accounts"] || {}).accounts || []).find((a) => num(a.id) === num(body.accountId));
    t.tests.unshift({ id: Date.now(), name: "Deliverability test", account: acc ? "@" + acc.igUsername : "@account", status: "queued", inbox: null, spam: null, results: [], createdAt: Date.now() });
    return J({ ok: true, queued: true });
  }
  if (p.startsWith("/api/deliverability/cancel/")) {
    const t = ST["/api/deliverability/tests"]; const id = p.split("/")[4];
    if (t) for (const x of t.tests) if (String(x.id) === id) x.status = "cancelled";
    return J({ ok: true });
  }

  /* ---------- accounts ---------- */
  if (p === "/api/accounts/bulk" && method === "POST") {
    const ac = (ST["/api/accounts"] || {}).accounts || [];
    const names = String(body.usernames || "").split(/[\s,;]+/).map((s) => s.replace(/^@/, "")).filter(Boolean);
    const made = [];
    for (const u of names) {
      const a = clone(ac[0] || {});
      a.id = Math.max(0, ...ac.map((x) => num(x.id))) + 1; a.igUsername = u; a.label = u; a.sentToday = 0; a.online = false; a.lastSeenAt = null; a.state = "warming"; a.badge = "warming"; a.clientId = num(body.clientId);
      ac.push(a); made.push(u);
    }
    return J({ added: made.length, skipped: [], pairingCodes: made.map((u) => ({ username: u, pairingCode: "me1." + btoa(u + ":" + Date.now()).replace(/=+$/, "") })) });
  }
  if (p === "/api/accounts" && method === "POST") return J({ ok: true });
  if (/^\/api\/accounts\/\d+$/.test(p) && method === "PATCH") {
    const ac = (ST["/api/accounts"] || {}).accounts || [];
    const a = ac.find((x) => String(x.id) === p.split("/")[3]); if (a) Object.assign(a, body);
    return J({ account: a });
  }

  /* ---------- settings / kb / onboarding / warmup ---------- */
  if (p === "/api/settings" && method === "PUT") { const s = ST["/api/settings"]; if (s && typeof s === "object" && !Array.isArray(s)) Object.assign(s, body); return J({ ok: true }); }
  if (p === "/api/kb" && method === "PUT") { ST["/api/kb"] = { global: body.kb && typeof body.kb === "object" ? body.kb : (body || {}) }; return J(ST["/api/kb"]); }
  if (p === "/api/onboarding" && method === "PUT") return J({ ok: true });
  if (p === "/api/onboarding/complete") return J({ ok: true });
  if (p === "/api/warmup/assign" || p === "/api/warmup/plans") return J({ ok: true });

  /* ---------- v4.1 additions: Instantly-grade account + campaign + inbound endpoints ---------- */
  if (p === "/api/accounts/pause-all" && method === "POST") return J({ ok: true });
  if (p === "/api/accounts/bulk-action" && method === "POST") return J({ ok: true });
  if (p === "/api/accounts/recall-queued" && method === "POST") return J({ recalled: (body.ids || []).length || 0 });
  if (/^\/api\/accounts\/\d+\/(warmup|settings)$/.test(p) && method === "PUT") {
    const id = p.split("/")[3], k = p.split("/")[4];
    ST["/api/accounts/:id/detail"] = ST["/api/accounts/:id/detail"] || {};
    ST["/api/accounts/:id/detail"][id] = ST["/api/accounts/:id/detail"][id] || {};
    ST["/api/accounts/:id/detail"][id][k === "warmup" ? "warmup" : "settings"] = Object.assign(ST["/api/accounts/:id/detail"][id][k === "warmup" ? "warmup" : "settings"] || {}, body);
    return J({ ok: true });
  }
  if (p === "/api/campaign/stops" && method === "PUT") { ST["/api/campaign/stops"] = { list: body.list || [] }; return J({ ok: true }); }
  if (p === "/api/deliverability/ab/promote" && method === "POST") {
    const arms = ((ST["/api/deliverability/ab"] || {})[String(body.clientId || "1")] || { arms: [] }).arms || [];
    return J({ ok: true, promoted: arms[body.index] || null, note: "Opener pool rewritten around the winning arm. New leads get variants derived from it." });
  }
  if (p === "/api/webhooks" && method === "PUT") return J({ ok: true });
  if (p === "/api/leads/import" && method === "POST") return J({ queued: (body.records || []).length, duplicates: 0, invalid: 0, errors: [], skipped: 0, truncated: false });

  /* ---------- CRM ---------- */
  if (p === "/api/appointments" && method === "POST") return J({ appointment: { id: Date.now(), ...body } });
  if (/^\/api\/appointments\/\d+$/.test(p)) return J({ ok: true });
  if (p === "/api/opportunities" && method === "POST") return J({ opportunity: { id: Date.now(), status: "open", ...body } });
  if (/^\/api\/opportunities\/\d+$/.test(p)) return J({ ok: true });
  if (p === "/api/lead-tasks" && method === "POST") return J({ task: { id: Date.now(), done: 0, ...body } });
  if (/^\/api\/lead-tasks\/\d+$/.test(p)) return J({ ok: true });

  /* ---------- misc actions ---------- */
  if (p === "/api/test/run") return J({ ok: true, queued: true });
  if (p.startsWith("/api/supervisor/")) return J({ ok: true });
  if (p === "/api/harvest/run") return J({ queued: (body.urls || []).length, account: { label: ((ST["/api/accounts"] || {}).accounts || [])[0]?.label || "sender" } });
  if (p === "/api/leads/import" || p === "/api/leads/import-ads") return J({ queued: (body.records || []).length, duplicates: 0, invalid: 0, errors: [], skipped: 0, truncated: false });
  if (p.startsWith("/api/harvest/cancel/")) return J({ ok: true });
  if (p === "/api/livechat/start" || p === "/api/livechat/stop") return J({ ok: true });
  if (p === "/api/runner/token") return J({ token: "preview-not-real" });
  if (p === "/api/reports/generate") return J({ report: ST["/api/report"] || {} });
  if (p === "/api/alerts" || p.startsWith("/api/alerts/")) return J({ ok: true });

  /* ---------- AI-backed endpoints: honest offline error ---------- */
  if (method === "POST" && (p.startsWith("/api/ai/") || p.startsWith("/api/lab/") || p === "/api/settings/ai/test" || p === "/api/settings/import-key")) return J(AI_OFFLINE, 503);

  return J({ ok: true });
}

/* ---------------------------------------------------------------- GET resolution */
/* v4.2 demo enrichments: Instantly-style campaign list + analytics numbers.
   Deterministic so screenshots and charts look intentional every reload. */
const CLIENT_SEED = [
  { sent: 0,     opportunities: 0, progressPct: 3,  createdAt: "Dec 28, 2024" },
  { sent: 2345,  opportunities: 4, progressPct: 49, createdAt: "Dec 20, 2024" },
  { sent: 2432,  opportunities: 3, progressPct: 31, createdAt: "Nov 26, 2024" }
];
function enrichClients(body) {
  const b = clone(body);
  (b.clients || []).forEach((c, i) => {
    const s = CLIENT_SEED[i % CLIENT_SEED.length];
    c.sent = c.sent ?? s.sent; c.opportunities = c.opportunities ?? s.opportunities;
    c.progressPct = c.progressPct ?? s.progressPct; c.createdAt = c.createdAt ?? s.createdAt;
    c.capToday = c.capToday ?? Math.max(30, (c.accounts || 1) * 30);
  });
  return b;
}
function seriesDays(days) {
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const at = Date.now() - i * 86400000;
    const wave = Math.sin((days - i) / 3.1);
    const sent = Math.max(8, Math.round(58 + wave * 26 + ((days - i) % 5) * 3));
    out.push({ at, leads: Math.max(2, Math.round(sent * 0.32)), appointments: Math.max(0, Math.round(sent * 0.041)), revenue: Math.round(sent * 4.1), sent, replies: Math.max(0, Math.round(sent * 0.13) + ((days - i) % 4)) });
  }
  return out;
}
function instaAnalytics(id) {
  const series = seriesDays(30);
  const sum = (k) => series.reduce((a, p) => a + p[k], 0);
  const base = id ? { started: 969 + (id - 1) * 210, positive: [45.5, 38.2, 41.0][(id - 1) % 3], opps: 6 - (id - 1), value: 6000 - (id - 1) * 1500 }
    : { started: 2915, positive: 44.1, opps: 11, value: 14500 };
  return {
    started: base.started, sent: sum("sent"), replies: sum("replies") + 12,
    positive: base.positive, handoffs: id ? 3 : 7, opps: base.opps, value: base.value,
    series,
    steps: [
      { label: "Step 1 · Opener", arms: [
        { index: 0, sent: 969, replies: 11, positive: base.positive, opps: 5 },
        { index: 1, sent: 412, replies: 6, positive: Math.max(10, base.positive - 8), opps: 1 }] },
      { label: "Step 2 · Follow-up", arms: [{ index: 0, sent: 727, replies: 5, positive: 30, opps: 1 }] },
      { label: "Step 3 · Follow-up", arms: [{ index: 0, sent: 549, replies: 1, positive: 0, opps: 0 }] }
    ]
  };
}
function serveGet(p, q) {
  if (p === "/api/session") { const s = clone(ST["/api/session"] || {}); s.version = "4.2.0"; return s; }
  const days = q.get("days");
  if (days && ST[p + "@" + days] !== undefined) return ST[p + "@" + days];
  if (p.startsWith("/api/leads/")) return (ST["/api/leads/:id"] || {})[p.split("/")[3]] || { lead: findLead(p.split("/")[3]), tasks: [], messages: [] };
  if (p === "/api/workspace") return { mode: S.workspace };
  if (p.startsWith("/api/onboarding")) return ST["/api/onboarding:" + (q.get("clientId") || "1")] || ST["/api/onboarding"] || { onboarding: { completed: false, step: 0 } };
  if (/^\/api\/clients\/\d+\/variants$/.test(p)) return (ST["/api/clients/:id/variants"] || {})[p.split("/")[3]] || { openerVariants: [], followupVariants: [] };
  if (p.startsWith("/api/deliverability/gap")) return { gap: (ST["/api/deliverability/gap"] || {})[String(q.get("clientId") || "1")] || {} };
  if (p.startsWith("/api/deliverability/ab")) return (ST["/api/deliverability/ab"] || {})[String(q.get("clientId") || "1")] || { arms: [] };
  if (p === "/api/notifications") {
    const d = ST["/api/notifications"] || {};
    if (q.get("unread") === "1") return { unread: (d.notifications || []).filter((n) => !n.read).length };
    return { unread: (d.notifications || []).filter((n) => !n.read).length, notifications: d.notifications || [] };
  }
  if (p === "/api/accounts") return ST["/api/accounts"] || { accounts: [] };
  if (p === "/api/search") return ST["/api/search"] || { results: [] };
  /* ---------- v4.2: Instantly-style campaign list + performance analytics ---------- */
  if (p === "/api/clients") return enrichClients(ST["/api/clients"] || { clients: [] });
  if (p.startsWith("/api/roi")) {
    const days = q.get("days");
    const base = clone((days && ST["/api/roi@" + days] !== undefined ? ST["/api/roi@" + days] : ST["/api/roi"]) || {});
    const n = Number(days) || 30;
    base.series = seriesDays(n);
    return base;
  }
  let m; if ((m = p.match(/^\/api\/campaigns\/(\d+)\/analytics$/))) return instaAnalytics(Number(m[1]));
  if (p === "/api/analytics/insta") return instaAnalytics(0);
  /* ---------- v4.1: per-account detail (the Instantly Account Details drawer) ---------- */
  if (/^\/api\/accounts\/\d+\/detail$/.test(p)) {
    const id = p.split("/")[3];
    const saved = ((ST["/api/accounts/:id/detail"] || {})[id]) || {};
    const acc = ((ST["/api/accounts"] || {}).accounts || []).find((a) => String(a.id) === String(id)) || {};
    return {
      warmup: Object.assign({
        enabled: true, startedOn: "Dec 8", lastAt: Date.now() - 3600_000 * 5,
        increasePerDay: 2, dailyLimit: 25, replyRate: 30, filterTag: "1JHVNP1", ramp: 2,
        slowRamp: true, weekdaysOnly: true, warmLinkDomain: false,
        openRate: 62, spamProtection: 38, markImportant: 12,
        summary: { received: 121, sent: 108, rescued: 6 },
        days: [{ label: "Mo", sent: 13, spam: 1 }, { label: "Tu", sent: 16, spam: 0 }, { label: "We", sent: 15, spam: 1 },
               { label: "Th", sent: 18, spam: 0 }, { label: "Fr", sent: 21, spam: 1 }, { label: "Sa", sent: 12, spam: 0 }, { label: "Su", sent: 13, spam: 0 }]
      }, saved.warmup || {}),
      settings: Object.assign({
        dailyCampaignLimit: 30, minWait: 1, placementTests: 10, senderName: "Evan Michaud",
        signature: "Evan Michaud — chemforge.co", alertEmail: "partnerships@usechemforge.com",
        slowRamp: true, linkDomain: "chemforge.co"
      }, saved.settings || {}),
      campaigns: [{ id: 1, name: "Northstar Fitness — Outreach", role: "sender", queued: 12, sentToday: 9, paused: false },
                  { id: 2, name: "Northstar Fitness — Inbound", role: "inbound", queued: 3, sentToday: 0, paused: false }]
    };
  }
  /* ---------- v4.1: inbound engine line, checklist, stops, reply quality ---------- */
  if (p === "/api/inbound/engine") return ST["/api/inbound/engine"] || { last24: "17 messages read · 5 answered automatically · 4 drafts prepared · 2 handed to a human" };
  if (p === "/api/deliverability/checklist") {
    const ac = (ST["/api/accounts"] || {}).accounts || [];
    const warmed = ac.filter((a) => a.warm && a.warm.stage === "active").length;
    return ST["/api/deliverability/checklist"] || {
      items: [
        { label: "Profile photo + bio on every sender", state: "ok", detail: "All " + ac.length + " accounts have a profile photo and a bio longer than 20 characters." },
        { label: "Warm-up finished before campaign volume", state: warmed ? "ok" : "warn", detail: warmed ? warmed + " senders are past warm-up and ramping on real volume." : "Every sender is still inside its warm-up program — keep volume low until the first one finishes." },
        { label: "At least 3 senders share the load", state: ac.length >= 3 ? "ok" : "warn", detail: ac.length + " senders connected. Three or more keeps per-account volume human." },
        { label: "One booking-link domain, consistent", state: "ok", detail: "chemforge.co is the only domain in DMs; the guard strips anything else before send." },
        { label: "Sending window respects the audience's day", state: "ok", detail: "9:00–20:00 America/Toronto — no 3 a.m. DMs." }
      ],
      digest: "Yesterday: 42 first DMs sent, 9 replies landed, 3 appointments booked. All senders stayed under cap; zero Instagram warnings. Two drafts are waiting for your OK this morning."
    };
  }
  if (p === "/api/campaign/stops") return ST["/api/campaign/stops"] || { list: ["stopOnReply", "stopOnDnc", "stopOnNegativeIntent"] };
  if (p === "/api/reply-quality") return ST["/api/reply-quality"] || {
    sent: 31, avgLen: 24.6, rejected: 2, perfect: 26,
    reasons: [{ label: "Shortened to under 40 words", n: 3 }, { label: "Link swapped to the allowed domain", n: 2 }, { label: "Rejected: invented a detail", n: 1 }, { label: "Rejected: two links", n: 1 }],
    samples: [
      { username: "jules_toronto", verdict: "sent", text: "Hey! Tuesday 2pm works — here's my calendar if you want to lock it in.", why: "intent: booked · asked for a time · link domain allowed" },
      { username: "fitco.kate", verdict: "rewritten", text: "So to be totally clear, our pricing structure includes a bunch of different tiers depending on…", why: "shortened from 71 words" },
      { username: "smith.gym", verdict: "rejected", text: "Yes we do small-group training on Tuesdays and also Thursdays with coach Marcus.", why: "invented a coach name that is not in the knowledge base" }
    ]
  };
  if (ST[p] !== undefined) return ST[p];
  return {};
}

/* ---------------------------------------------------------------- the fetch shim */
window.fetch = async (input, init = {}) => {
  const method = String(init.method || (typeof input === "object" && input ? input.method : "GET") || "GET").toUpperCase();
  const url = typeof input === "string" ? input : (input && input.url) || "";
  let u; try { u = new URL(url, location.href); } catch { return J({ error: "bad url" }, 400); }
  await wait(140 + Math.random() * 260);
  const p = u.pathname.replace(/\/+$/, "") || "/";
  if (method === "GET") return J(serveGet(p, u.searchParams));
  return serve(method, p, u.searchParams, init.body ? JSON.parse(init.body) : {});
};

/* ---------------------------------------------------------------- EventSource shim */
class DemoES {
  constructor() {
    this.readyState = 0; this.onopen = null; this.onmessage = null; this.onerror = null;
    setTimeout(() => { this.readyState = 1; if (this.onopen) this.onopen(); }, 250);
    this.iv = setInterval(() => {
      if (this.onmessage) this.onmessage({ data: JSON.stringify({ t: "ping" }) });
      if (Math.random() < 0.25 && this.onmessage) this.onmessage({ data: JSON.stringify({ t: "activity", at: Date.now(), level: "info", text: "@atlas.sender01 finished a warm-up session · 2 DMs sent safely" }) });
    }, 22000);
  }
  close() { clearInterval(this.iv); this.readyState = 2; }
}
window.EventSource = DemoES;
})();
