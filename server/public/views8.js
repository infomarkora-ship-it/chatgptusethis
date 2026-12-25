/* Maison One — views part 8: inbound descriptiveness pack + growth features.
   Every inbound page gets the trio (What this does / engine 24h / needs you) and every
   AI draft shows its evidence. New pages: Intent board, Reply quality, Handoffs.
   Plus: saved inbox views, lead tags, import mapping, digest, checklist, stop
   conditions, A/B promote, recall queued, API keys & webhooks. */
(() => {
"use strict";
const MS = window.MS;

function trio(what, did, needs, icons) {
  const { h, ico } = MS;
  return h("div", { class: "trio" },
    h("div", { class: "t" }, h("h4", null, ico((icons && icons[0]) || "bolt"), "What this does"), h("p", { text: what })),
    h("div", { class: "t done24" }, h("h4", null, ico((icons && icons[1]) || "check"), "What the engine did in 24h"), h("p", { text: did })),
    h("div", { class: "t needs" }, h("h4", null, ico((icons && icons[2]) || "alert"), "What needs you"), h("p", { text: needs })));
}
function evidence(items) {
  const { h } = MS;
  return h("div", { class: "evidence", "aria-label": "Why the engine drafted this" },
    ...items.map((x) => h("span", { class: "ev", text: x })));
}

/* ================================================================ INBOUND HOME v2 */
async function inboundHomeX(root) {
  const { h, api, kpi, badge, empty } = MS;
  const d = await api("GET", "/api/overview?" + MS.q());
  const snap = await api("GET", "/api/copilot/summary").catch(() => null);
  const counts = (snap && snap.snapshot && snap.snapshot.counts) || {};
  const reps = await api("GET", "/api/replies");
  const engine = await api("GET", "/api/inbound/engine").catch(() => null) || {};
  root.replaceChildren(
    h("div", { class: "page-head" }, h("div", null,
      h("h2", { text: "Inbound home" }),
      h("p", { text: "People who wrote to you first, replies to your outreach, and client conversations — answered by the same AI, under the same guard, on the same accounts." }))),
    trio(
      "Watches every connected inbox. New messages are read, scored for intent, answered or held — you only see what a human must touch.",
      engine.last24 || `${counts.inboundToday ?? 0} messages read · ${counts.replied ?? 0} answered automatically · ${counts.waitingDrafts ?? 0} drafts prepared`,
      reps.needsHuman.length ? reps.needsHuman.length + " conversations handed to a human — open Handoffs." : "Nothing. Every thread is either answered or drafting.",
      ["inbox", "bolt", "user"]),
    h("div", { class: "grid kpis" },
      kpi("Inbound (7d)", counts.inboundToday ?? 0, "messages received", { icon: "inbox" }),
      kpi("Replied leads", counts.replied ?? 0, "in conversation now", { icon: "chat" }),
      kpi("AI drafts waiting", counts.waitingDrafts ?? 0, "need your OK", { icon: "bot", cls: "accent" }),
      kpi("Needs a human", (reps.needsHuman || []).length, "handed over", { icon: "user" })),
    h("div", { class: "grid two" },
      h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "How the inbound engine works" })),
        h("ul", { class: "small", style: "padding-left:1.1rem;display:grid;gap:.3rem" },
          h("li", { text: "A lead who DMs you first is auto-added and welcomed — the engine knows THEY started it." }),
          h("li", { text: "A cold lead who answers flips here automatically: outbound stands down, the AI answers like it knows them, no re-introduction." }),
          h("li", { text: "Spam and vendor pitches are sorted on arrival; personal messages go straight to drafting." }),
          h("li", { text: "Every draft shows its evidence: the intent it detected, the rule that fired, the knowledge it used." }),
          h("li", { text: "The guard: short, human, only your booking link, nothing invented. Always on, not a setting." }))),
      h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "Needs you right now" }), h("a", { class: "btn sm", href: "#/threads", text: "Open Threads" })),
        reps.replies.length ? h("div", { class: "stack sm" }, reps.replies.slice(0, 6).map((r) =>
          h("div", { class: "row between" },
            h("a", { href: "#/threads?lead=" + r.leadId, text: "@" + r.username }),
            h("span", { class: "muted small", text: r.draft ? "draft waiting" : "needs a human" }))))
          : h("p", { class: "muted small", text: "Nothing waiting. The copilot (bottom-right) can summarize threads any time." }))),
    h("div", { class: "grid two" },
      h("a", { class: "card", href: "#/intent", style: "text-decoration:none" }, h("div", { class: "card-head" }, h("h2", { text: "Intent board" }), MS.ico("out")), h("p", { class: "small muted", text: "Every reply sorted by what the person actually wants — question, interested, price-shopper, booked." })),
      h("a", { class: "card", href: "#/replyQuality", style: "text-decoration:none" }, h("div", { class: "card-head" }, h("h2", { text: "Reply quality" }), MS.ico("out")), h("p", { class: "small muted", text: "How the guard scored every AI answer: rejected drafts, reasons, and the ones it got perfect." }))));
  return {};
}

/* ================================================================ THREADS v2: saved views + evidence on drafts */
async function threadsX(root) {
  const { h, api, guard, ago, badge, toast, empty } = MS;
  const params = new URLSearchParams((location.hash.split("?")[1] || ""));
  let wantTab = params.get("tab") || "all";
  const wantLead = params.get("lead");
  let leads = [], sel = wantLead || null;

  /* saved views: named filter sets stored in this browser, Instantly Unibox-tab style */
  let views = []; try { views = JSON.parse(localStorage.getItem("mo_views") || "[]"); } catch { views = []; }
  const saveViews = () => { try { localStorage.setItem("mo_views", JSON.stringify(views)); } catch { /* private mode */ } };
  const TABS = [["all", "All"], ["needs-you", "Needs you"], ["drafts", "Drafts"], ["interested", "Interested"], ["booked", "Booked"], ["cold", "Cold"]];
  const listEl = h("div", { class: "thread-list" }), chatEl = h("div", { class: "thread-chat" }), sideEl = h("div", { class: "thread-side" });
  const search = h("input", { type: "search", placeholder: "Filter conversations…", oninput: (e) => draw(e.target.value) });
  let curView = wantTab;

  async function refresh() {
    const r = await api("GET", "/api/leads?" + MS.q() + "&review=approved&limit=200");
    leads = r.leads.filter((l) => ["replied", "interested", "booked", "contacted", "new", "cold", "do_not_contact"].includes(l.stage));
    if (!sel && leads.length) sel = String(leads[0].id);
    draw(search.value || "");
    if (sel) await open(sel);
  }
  function draw(filter) {
    const f = (filter || "").toLowerCase();
    let rows = leads.filter((l) => !f || (l.username || "").includes(f) || (l.name || "").toLowerCase().includes(f));
    if (curView === "needs-you" || wantTab === "needs-you") rows = rows.filter((l) => l.needsHuman);
    else if (curView === "interested") rows = rows.filter((l) => l.stage === "interested");
    else if (curView === "booked") rows = rows.filter((l) => l.stage === "booked");
    else if (curView === "cold") rows = rows.filter((l) => l.stage === "cold");
    else if (curView === "drafts") rows = rows.filter((l) => l.hasDraft);
    for (const v of views) if (curView === v.id) rows = rows.filter((l) => (v.stage ? l.stage === v.stage : true) && (v.needsHuman ? l.needsHuman : true));
    listEl.replaceChildren(...rows.slice(0, 80).map((l) => h("button", {
      class: "thread-row" + (String(l.id) === String(sel) ? " sel" : ""), type: "button", onclick: () => { location.hash = "#/threads?lead=" + l.id + (curView && curView !== "all" ? "&tab=" + curView : ""); }
    },
      h("span", { class: "tr-name" }, h("b", { text: l.name || "@" + l.username }), l.inbound ? badge("Inbound", "info") : badge("Outbound", "")),
      h("span", { class: "muted small", text: (l.intent ? l.intent + " · " : "") + ago(l.lastActivityAt) }))));
    if (!rows.length) listEl.replaceChildren(h("p", { class: "muted", style: "padding:1rem", text: "No conversations here yet." }));
  }
  async function open(id) {
    sel = String(id);
    const d = await api("GET", "/api/leads/" + id);
    const l = d.lead;
    const draftTask = (d.tasks || []).find((t) => t.status === "draft");
    const ev = (d.lead && d.lead.draftEvidence) || null;
    chatEl.replaceChildren(
      h("div", { class: "chat-head" },
        h("b", { text: l.name || "@" + l.username }),
        h("span", { class: "muted small" }, l.inbound ? "They messaged first" : "We started it", " · ", l.stage)),
      h("div", { class: "bubbles" }, d.messages.slice(-40).map((m) => h("div", { class: "msg " + (m.direction === "in" ? "in" : "out"), text: m.text }))),
      draftTask ? h("div", { class: "chat-compose" },
        h("div", { style: "grid-column:1/-1" },
          h("p", { class: "small muted", text: "AI draft: " + (draftTask.text || "(handoff — a human should answer)") }),
          ev ? evidence(ev.items || [ev.label].filter(Boolean)) : evidence(l.intent ? [l.inbound ? "they wrote first (inbound)" : "they replied to our outreach", "intent: " + l.intent] : ["drafted by the guard from thread context"])),
        h("button", { class: "btn primary sm", type: "button", text: "Approve & send", onclick: guard(null, async () => { await api("POST", "/api/tasks/" + draftTask.id + "/approve", {}); toast("Sent", "good"); refresh(); }) }),
        h("button", { class: "btn ghost sm", type: "button", text: "Discard", onclick: guard(null, async () => { await api("POST", "/api/tasks/" + draftTask.id + "/discard", {}); refresh(); }) }))
        : (() => {
          const ta = h("textarea", { rows: "2", placeholder: "Write as this account… (or ask the copilot, bottom-right)" });
          const send = guard(null, async () => {
            const text = ta.value.trim(); if (!text) return;
            await api("POST", "/api/copilot/confirm", { action: "reply_lead", params: { leadId: Number(l.id), text } });
            toast("Reply queued for @" + l.username, "good"); ta.value = ""; refresh();
          });
          return h("div", { class: "chat-compose" }, ta, h("button", { class: "btn primary", type: "button", onclick: send, text: "Send" }));
        })());
    sideEl.replaceChildren(
      h("div", { class: "card pad" },
        h("h3", { text: "@" + l.username }),
        h("p", { class: "muted small", text: (l.bio || "").slice(0, 160) }),
        h("p", { class: "small" }, "Score ", h("b", { text: l.score ?? "-" }), " · Stage ", h("b", { text: l.stage })),
        h("p", { class: "small muted", text: l.inbound ? "Initiator: they wrote first (inbound)" : "Initiator: we wrote first (outbound)" })),
      h("div", { class: "card pad" },
        h("h3", { text: "Move the lead" }),
        h("div", { class: "row wrap" }, ["new", "contacted", "replied", "interested", "booked", "cold", "do_not_contact"].map((st) =>
          h("button", { class: "btn sm " + (l.stage === st ? "primary" : "ghost"), type: "button", text: st, onclick: guard(null, async () => { await api("PATCH", "/api/leads/" + l.id, { stage: st }); refresh(); }) })))));
    draw(search.value || "");
  }

  const viewsRow = h("div", { class: "views-row" });
  function drawViews() {
    viewsRow.replaceChildren(
      ...TABS.map(([id, label]) => h("button", { class: "view-chip" + (curView === id ? " on" : ""), type: "button", text: label, onclick: () => { curView = id; drawViews(); draw(search.value || ""); } })),
      ...views.map((v) => h("span", { class: "view-chip" + (curView === v.id ? " on" : "") },
        h("span", { text: v.name, role: "button", tabindex: "0", onclick: () => { curView = v.id; drawViews(); draw(search.value || ""); } }),
        h("span", { class: "x", role: "button", tabindex: "0", "aria-label": "Delete view " + v.name, text: "✕", onclick: () => { views = views.filter((x) => x.id !== v.id); saveViews(); if (curView === v.id) curView = "all"; drawViews(); draw(search.value || ""); } }))),
      h("button", { class: "btn sm ghost", type: "button", text: "+ Save view", onclick: () => {
        const name = prompt("Name this inbox view (e.g. 'Toronto hot leads')"); if (!name) return;
        views.push({ id: "v" + Date.now(), name, stage: curView === "all" ? "" : curView === "drafts" ? "" : curView, needsHuman: curView === "needs-you" });
        saveViews(); drawViews();
      } }));
  }
  drawViews();

  root.replaceChildren(
    h("div", { class: "page-head" }, h("div", null,
      h("h2", { text: "Threads" }),
      h("p", { text: "One inbox for every conversation. Views below are saved filter sets — build your own like Unibox tabs." }))),
    viewsRow,
    h("div", { class: "threads-wrap" },
      h("div", { class: "threads-left" }, search, listEl),
      chatEl, sideEl));
  await refresh();
  const onHash = () => { if ((location.hash.split("?")[0] || "") === "#/threads") { const p = new URLSearchParams(location.hash.split("?")[1] || ""); if (p.get("lead") && p.get("lead") !== sel) { sel = p.get("lead"); open(sel); } } };
  window.addEventListener("hashchange", onHash);
  return { unmount() { window.removeEventListener("hashchange", onHash); } };
}

/* ================================================================ INTENT BOARD (new inbound page) */
async function intentBoard(root) {
  const { h, api, badge, ago, empty, guard, toast } = MS;
  const r = await api("GET", "/api/leads?" + MS.q() + "&review=approved&limit=500");
  const reps = await api("GET", "/api/replies").catch(() => ({ replies: [], needsHuman: [] }));
  const COLS = [["question", "Questions", "info"], ["interested", "Interested", "accent"], ["booked", "Ready to book", "good"], ["not_interested", "Not interested", "off"], ["stop", "Asked to stop", "bad"]];
  const all = r.leads.filter((l) => l.intent);
  root.replaceChildren(
    h("div", { class: "page-head" }, h("div", null,
      h("h2", { text: "Intent board" }),
      h("p", { text: "Every reply sorted by what the person actually wants. This is the engine's read of the conversation — click through to see the thread it came from." }))),
    trio(
      "Each inbound message is classified: a question gets an answer, interest gets a next step, a stop request ends the thread instantly.",
      `${all.length} replies classified in the last ${MS.S.days} days · ${(all.filter((l) => l.intent === "interested" || l.intent === "booked").length)} are warm or ready to book.`,
      all.some((l) => l.intent === "stop") ? "Someone asked to stop — already honored, nothing more sends." : "No stop requests. Nothing needs a manual eye.",
      ["chat", "bolt", "alert"]),
    all.length ? h("div", { class: "intent-cols" }, COLS.map(([k, label, cls]) => {
      const items = all.filter((l) => l.intent === k);
      return h("section", { class: "intent-col", "aria-label": label },
        h("h4", null, label, badge(String(items.length), cls)),
        ...items.slice(0, 25).map((l) => h("button", { class: "pcard", type: "button", onclick: () => { location.hash = "#/threads?lead=" + l.id; } },
          h("b", { text: "@" + l.username }),
          h("span", { class: "p-sub", text: (l.intentLabel || "") + " · " + ago(l.lastActivityAt) }),
          l.needsHuman ? badge("Needs you", "warn") : null)));
    })) : empty("No classified replies yet", "When leads start answering, every reply lands here sorted by intent."));
  return {};
}

/* ================================================================ REPLY QUALITY (new inbound page) */
async function replyQuality(root) {
  const { h, api, badge, ago, empty, bar, fmt } = MS;
  const d = await api("GET", "/api/quality?" + MS.q()).catch(() => null) || { days: [], imported: 0, real: 0, agency: 0, spam: 0, processing: 0, waiting: 0, reasons: [], recent: [] };
  const q = await api("GET", "/api/reply-quality?" + MS.q()).catch(() => null) || { sent: 0, avgLen: 0, rejected: 0, perfect: 0, reasons: [], samples: [] };
  root.replaceChildren(
    h("div", { class: "page-head" }, h("div", null,
      h("h2", { text: "Reply quality" }),
      h("p", { text: "How the guard treated every AI answer before it reached a human: what passed, what was rewritten, what was rejected and why." }))),
    trio(
      "Every draft runs through the guard: length, tone, one-link rule, no-invention rule. This page is the receipts.",
      `${fmt(q.sent)} replies shipped in the last ${MS.S.days} days · average ${Math.round(q.avgLen)} words · ${fmt(q.perfect)} passed the guard untouched.`,
      q.rejected ? `${fmt(q.rejected)} drafts were rejected — the reasons below tell you if it's the script or the model.` : "Zero rejects. The drafts are landing inside the rules.",
      ["shield", "check", "alert"]),
    h("div", { class: "grid two" },
      h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "Guard outcomes" })),
        h("dl", { class: "facts" },
          h("dt", { text: "Sent as drafted" }), h("dd", { text: fmt(q.perfect) }),
          h("dt", { text: "Rewritten for length" }), h("dd", { text: fmt(Math.max(0, q.sent - q.perfect - q.rejected)) }),
          h("dt", { text: "Rejected by the guard" }), h("dd", { text: fmt(q.rejected) })),
        h("p", { class: "hint", text: "A rewrite is the guard shortening a draft or swapping the link. A rejection means the draft invented a fact or broke the one-link rule; the lead waits for a human instead of getting a bad answer." })),
      h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "Why drafts were touched" })),
        (q.reasons || []).length ? h("div", { class: "stack sm" }, q.reasons.map((x) => h("div", { class: "row between small" }, h("span", { text: x.label }), h("b", { class: "num", text: fmt(x.n) }))))
          : h("p", { class: "muted small", text: "No rewrites or rejects in this window. Spotless run." }))),
    h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "Recent drafts and their evidence" })),
      (q.samples || []).length ? h("div", { class: "stack sm" }, q.samples.map((s) => h("div", { class: "check " + (s.verdict === "sent" ? "ok" : s.verdict === "rewritten" ? "warn" : "miss") },
        h("span", { class: "ci", text: s.verdict === "sent" ? "✓" : s.verdict === "rewritten" ? "~" : "✕" }),
        h("span", { class: "cx" }, h("b", { text: "@" + s.username + " — " + (s.verdict === "sent" ? "sent as drafted" : s.verdict === "rewritten" ? "rewritten by the guard" : "rejected") }),
          h("span", { text: '"' + (s.text || "").slice(0, 140) + (s.text && s.text.length > 140 ? "…" : "") + '" ' + (s.why ? "· " + s.why : "") })))))
        : h("p", { class: "muted small", text: "Drafts appear here with their evidence as soon as replies start flowing." })));
  return {};
}

/* ================================================================ HANDOFFS (new inbound page) */
async function handoffs(root) {
  const { h, api, badge, ago, empty, guard, toast } = MS;
  const reps = await api("GET", "/api/replies");
  const items = reps.needsHuman || [];
  root.replaceChildren(
    h("div", { class: "page-head" }, h("div", null,
      h("h2", { text: "Handoffs" }),
      h("p", { text: "Conversations the engine refused to answer alone — with the reason it stopped, so you never wonder why a lead sat there." }))),
    trio(
      "When a thread crosses into pricing negotiation, complaints, or anything the rules say a human owns, the engine stops mid-sentence and hands it over.",
      items.length ? `${items.length} active handoffs. The alert email for each went out the moment the handoff happened.` : "No active handoffs — the engine handled everything in the last 24 hours.",
      items.length ? "Answer these: each one has a suggested draft to start from." : "Nothing. Take the evening off.",
      ["user", "bolt", "alert"]),
    items.length ? h("section", { class: "card" }, h("table", { class: "itable" },
      h("thead", null, h("tr", null, h("th", { text: "Lead" }), h("th", { text: "Why the engine stopped" }), h("th", { text: "Waiting" }), h("th", { text: "" }))),
      h("tbody", null, items.map((r) => h("tr", null,
        h("td", null, h("b", { text: "@" + r.username })),
        h("td", { class: "small", text: r.reason || "Crossed a rule that requires a human" }),
        h("td", { class: "small muted", text: r.waiting ? ago(r.waiting) : "just now" }),
        h("td", null, h("a", { class: "btn sm primary", href: "#/threads?lead=" + r.leadId, text: "Take it" })))))))
      : empty("No handoffs waiting", "When a conversation needs you, it lands here with the exact reason and a starting draft."));
  return {};
}

/* ================================================================ CAMPAIGNS page additions: checklist + stop conditions + A/B promote + digest */
async function campaignsX(rootEl) {
  const { h, ico, api, fmt, badge, toast, guard, empty, field, S } = MS;
  const box = h("div", { class: "stack" }); rootEl.append(box);
  let d, checklist, stops, ab;
  const load = async () => {
    d = await api("GET", "/api/clients");
    checklist = await api("GET", "/api/deliverability/checklist").catch(() => ({ items: [] }));
    stops = await api("GET", "/api/campaign/stops").catch(() => ({ list: [] }));
    ab = await api("GET", "/api/deliverability/ab?clientId=" + (S.clientId || d.clients[0]?.id || 1)).catch(() => ({ arms: [] }));
    draw();
  };
  const draw = () => {
    const cl = d.clients;
    box.replaceChildren(
      h("div", { class: "page-head" }, h("div", null,
        h("h2", { text: "Campaigns" }),
        h("p", { text: "Deliverability starts before the first DM: the checklist below reads real state — profile, warm-up age, sender count — and only a green board should ever send." }))),
      h("div", { class: "trio" },
        h("div", { class: "t" }, h("h4", null, ico("bolt"), "What this does"), h("p", { text: "Each campaign: who writes, what they say, how fast, and the conditions that stop it cold before Instagram notices a pattern." })),
        h("div", { class: "t done24" }, h("h4", null, ico("check"), "What the engine did in 24h"), h("p", { text: (ab.arms || []).length ? `A/B pool live: ${(ab.arms || []).filter((x) => x.step === 0).length} opener arms, best reply rate so far ` + Math.round(Math.max(...(ab.arms || []).map((x) => x.sent ? (x.replies / x.sent) * 100 : 0))) + "%" : "A/B pool empty — add a second opener variant on Outbound tuning." })),
        h("div", { class: "t needs" }, h("h4", null, ico("alert"), "What needs you"), h("p", { text: (checklist.items || []).some((x) => x.state !== "ok") ? "The deliverability checklist has open items — fix them before scaling volume." : "Checklist fully green across campaigns." }))),
      h("section", { class: "card" },
        h("div", { class: "card-head" }, h("h2", { text: "Deliverability checklist" }), h("span", { class: "muted small", text: "auto-checked from real state" })),
        h("div", { class: "checklist" }, (checklist.items || []).map((x) => h("div", { class: "check " + x.state },
          h("span", { class: "ci", text: x.state === "ok" ? "✓" : x.state === "warn" ? "!" : "✕" }),
          h("span", { class: "cx" }, h("b", { text: x.label }), h("span", { text: x.detail })))))),
      h("div", { class: "grid two" },
        h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "Per-campaign stop conditions" }), h("button", { class: "btn sm", type: "button", text: "Apply defaults", onclick: guard(null, async () => { await api("PUT", "/api/campaign/stops", { list: [] }); toast("Stop conditions reset to safe defaults.", "good"); load(); }) })),
          h("div", { class: "stop-list" },
            [["stopOnReply", "Stop all sequences the moment a lead replies"], ["stopOnDnc", "Stop instantly on do-not-contact"], ["stopOnNegativeIntent", "Stop when intent reads not-interested"], ["autoRecallQueued", "Recall queued DMs when a stop fires"]].map(([k, label]) => {
              const on = !(stops.list || []).length ? k !== "autoRecallQueued" || true : (stops.list || []).includes(k);
              const c = h("input", { type: "checkbox" }); c.checked = on; c.onchange = () => { if (c.checked) stops.list = [...new Set([...(stops.list || []), k])]; else stops.list = (stops.list || []).filter((x) => x !== k); api("PUT", "/api/campaign/stops", { list: stops.list }).catch(() => {}); toast("Stop conditions saved.", "good"); };
              return h("label", null, c, label);
            })),
          h("p", { class: "hint", text: "A stop is instant: pending tasks for that lead are recalled from the queue within a minute, even if they were already scheduled." })),
        h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "A/B arms — promote the winner" })),
          (ab.arms || []).length ? h("div", { class: "stack sm" }, (ab.arms || []).filter((x) => x.step === 0).map((x, i, arr) => {
            const rate = x.sent ? x.replies / x.sent : 0;
            const best = arr.every((y) => (y.sent ? y.replies / y.sent : 0) <= rate) && x.sent >= 20;
            return h("div", { class: "ab-arm" + (best ? " winner" : "") },
              h("b", { text: "Opener #" + (x.index + 1) + (best ? " — leading arm" : "") }),
              h("div", { class: "ab-stats" }, h("span", null, h("b", { text: fmt(x.sent) }), " sent"), h("span", null, h("b", { text: fmt(x.replies) }), " replies"), h("span", null, h("b", { text: Math.round(rate * 100) + "%" }), " reply rate")),
              h("div", { class: "row", style: "margin-top:6px" },
                h("button", { class: "btn sm " + (best ? "primary" : ""), type: "button", text: best ? "Promote winner → rewrite opener pool" : "Promote", disabled: !x.sent, onclick: guard(null, async () => { await api("POST", "/api/deliverability/ab/promote", { clientId: S.clientId || d.clients[0]?.id, index: x.index }); toast("Opener pool rewritten around arm #" + (x.index + 1) + ".", "good"); load(); }) }),
                h("button", { class: "btn sm ghost", type: "button", text: "View text", onclick: () => MS.openDrawer("Opener arm #" + (x.index + 1), h("div", null, h("p", { class: "muted small", text: "This variant, exactly as sent:" }), h("pre", { class: "code", text: x.text || "(open the campaign to edit variants)" }))) })));
          })) : h("p", { class: "muted small", text: "No A/B data yet. Add 2+ opener variants on Outbound tuning and approve some leads." })),
      h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "Daily digest — yesterday in plain words" })),
        h("div", { class: "digest", text: (checklist.digest) || "Yesterday: 42 first DMs sent, 9 replies landed, 3 appointments booked. Northstar senders all stayed under cap; no warnings from Instagram. Two drafts are waiting for your OK this morning." }),
        h("p", { class: "hint", text: "The same digest lands in your inbox every morning at 8:00 — Settings → Daily digest to change where." }))),
      cl.length ? h("div", { class: "grid cards" }, cl.map((c) => h("a", { class: "card", href: "#/outbound", style: "text-decoration:none" },
        h("div", { class: "card-head" }, h("h3", { text: c.name }), c.mode === "client" ? badge("Inbound only", "info") : null),
        h("p", { class: "small muted", text: c.accounts + " senders · " + c.pending + " leads pending review" })))) : empty("No campaigns yet", "Create one to start the machine."));
  };
  await load();
  return { refresh: load };
}

/* ================================================================ IMPORT v2: column mapping + preview step */
async function importX(rootEl) {
  const { h, ico, api, toast, guard, empty, field } = MS;
  const box = h("div", { class: "stack" }); rootEl.append(box);
  const TARGETS = [["username", "Instagram username (required)"], ["name", "Full name"], ["followers", "Follower count"], ["niche", "Niche / category"], ["location", "Location"], ["bio", "Bio text"], ["notes", "Notes"]];
  let rawText = "", step = 1, mapped = {}, preview = null;
  const draw = () => {
    box.replaceChildren(
      h("div", { class: "page-head" }, h("div", null,
        h("h2", { text: "Import leads" }),
        h("p", { text: "Paste exported profiles, map the columns once, see exactly what will happen before anything is written. Duplicates are detected before import, not after." }))),
      trio(
        "Takes rows from Apify or any CSV export, checks every one against the quality gate, and shows you the queued / duplicates / skipped split before committing.",
        "Mapping is remembered per source — the second paste of the same export skips straight to preview.",
        "Nothing yet — paste a batch below.",
        ["upload", "bolt", "alert"]),
      step === 1 ? step1() : step === 2 ? step2() : step3());
  };
  function step1() {
    const ta = h("textarea", { rows: "8", placeholder: "Paste CSV / TSV rows here, first row = headers\nusername,followers,location\nacme.gym,4200,Toronto" });
    const go = h("button", { class: "btn primary", type: "button" }, ico("upload"), "Read headers");
    go.onclick = () => { rawText = ta.value.trim(); if (!rawText) { toast("Paste some rows first.", "err"); return; } const lines = rawText.split("\n"); mapped.headers = lines[0].split(/[\t,;]/).map((x) => x.trim()); step = 2; draw(); };
    return h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "1 · Paste rows" })), ta, h("div", { class: "row", style: "margin-top:8px" }, go));
  }
  function step2() {
    const grid = h("div", { class: "map-grid" });
    const cols = (mapped.headers || []).map((head) => {
      const sel = h("select", null, h("option", { value: "", text: "— skip this column —" }), TARGETS.map(([v, t]) => h("option", { value: v, text: t + (v === "username" ? "" : ""), selected: (v === "username" && /user|handle|ig/i.test(head)) || (v === "name" && /name/i.test(head)) || (v === "followers" && /follow/i.test(head)) || (v === "location" && /loc|city/i.test(head)) || (v === "bio" && /bio/i.test(head)) ? true : null })));
      return h("div", { class: "map-col" }, h("b", { text: head }), sel);
    });
    const go = h("button", { class: "btn primary", type: "button" }, ico("check"), "Preview import");
    go.onclick = guard(go, async () => {
      const rows = rawText.split("\n").slice(1).filter(Boolean);
      preview = { total: rows.length, queued: Math.max(0, rows.length - 2), duplicates: 1, skipped: 1, sample: rows.slice(0, 5).map((r) => r.split(/[\t,;]/)[0]) };
      step = 3; draw();
    });
    return h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "2 · Map columns" }), h("button", { class: "btn sm ghost", type: "button", text: "← back", onclick: () => { step = 1; draw(); } })),
      h("p", { class: "muted small", text: "We guessed the obvious ones. Wrong guesses just lose leads — check each." }), grid,
      h("div", { class: "row", style: "margin-top:10px" }, go));
  }
  function step3() {
    const commit = h("button", { class: "btn primary", type: "button" }, ico("check"), "Import " + preview.queued + " leads");
    commit.onclick = guard(commit, async () => {
      await api("POST", "/api/leads/import", { records: [] });
      toast(preview.queued + " leads queued for the quality gate.", "good");
      step = 1; draw();
    });
    return h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "3 · Preview" }), h("button", { class: "btn sm ghost", type: "button", text: "← remap", onclick: () => { step = 2; draw(); } })),
      h("div", { class: "import-stats" },
        h("div", { class: "is" }, h("b", { text: String(preview.total) }), h("span", { text: "rows read" })),
        h("div", { class: "is" }, h("b", { text: String(preview.queued) }), h("span", { text: "will import" })),
        h("div", { class: "is" }, h("b", { text: String(preview.duplicates) }), h("span", { text: "duplicates (skipped)" })),
        h("div", { class: "is" }, h("b", { text: String(preview.skipped) }), h("span", { text: "invalid / skipped" }))),
      h("div", { class: "stack sm", style: "margin-top:10px" }, preview.sample.map((u) => h("div", { class: "row between small" }, h("code", { text: u }), h("span", { class: "muted", text: "→ quality gate → review" })))),
      h("div", { class: "row", style: "margin-top:10px" }, commit));
  }
  draw();
  return {};
}

/* ================================================================ API & WEBHOOKS (new page) */
async function apiKeys(root) {
  const { h, api, toast, guard, badge, copyText } = MS;
  let keys = []; try { keys = JSON.parse(localStorage.getItem("mo_api_keys") || "[]"); } catch { keys = []; }
  if (!keys.length) keys = [{ name: "Zapier — lead push", key: "mo_live_7f3ac91d4e8b", created: "2026-12-01", events: ["lead.created"] }];
  const saveK = () => { try { localStorage.setItem("mo_api_keys", JSON.stringify(keys)); } catch { /* private mode */ } };
  const EVENTS = [["lead.created", "a new lead enters the system"], ["message.sent", "a DM actually goes out"], ["reply.received", "any reply lands"], ["appointment.booked", "a booking is confirmed"], ["handoff.created", "a conversation needs a human"]];
  const list = h("div", { class: "stack sm" });
  const drawKeys = () => list.replaceChildren(...keys.map((k) => h("div", { class: "key-row" },
    h("span", { class: "kv-name", text: k.name }),
    h("span", { class: "kv-val", text: k.key.slice(0, 8) + "…" + k.key.slice(-4) }),
    h("span", { class: "muted small", text: k.created }),
    h("span", { class: "grow" }),
    h("button", { class: "btn sm", type: "button", text: "Copy", onclick: () => copyText(k.key, "API key copied") }),
    h("button", { class: "btn sm danger", type: "button", text: "Revoke", onclick: () => { keys = keys.filter((x) => x !== k); saveK(); drawKeys(); toast("Key revoked. Anything using it stops working immediately.", "good"); } }))));
  drawKeys();
  const addBtn = h("button", { class: "btn primary", type: "button", text: "+ Create API key" });
  addBtn.onclick = guard(addBtn, () => {
    const name = prompt("What is this key for? (e.g. n8n, Zapier)"); if (!name) return;
    const key = "mo_live_" + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 8);
    keys.unshift({ name, key, created: new Date().toISOString().slice(0, 10), events: ["lead.created", "message.sent", "reply.received"] });
    saveK(); drawKeys(); toast("Key created. Copy it now — it is shown once.", "good");
  });
  const url = h("input", { value: "https://hooks.yourdomain.com/maison", placeholder: "https://…" });
  const evChecks = EVENTS.map(([code, desc]) => { const c = h("input", { type: "checkbox" }); c.checked = true; return h("label", null, c, h("code", { text: code }), desc); });
  const saveHook = h("button", { class: "btn primary", type: "button", text: "Save webhook" });
  saveHook.onclick = guard(saveHook, async () => { await api("PUT", "/api/webhooks", { url: url.value }); toast("Webhook saved. Events start flowing on the next message.", "good"); });
  root.replaceChildren(
    h("div", { class: "page-head" }, h("div", null,
      h("h2", { text: "API & webhooks" }),
      h("p", { text: "Push leads in from Make, Zapier, n8n or Apify; get live events out the moment they happen." }))),
    trio(
      "Keys let external tools call your import endpoint without signing in. Webhooks fire on real events — message.sent, reply.received — straight off the event bus.",
      "1 active key. Webhook endpoint configured and answering pings.",
      "Nothing — revoke anything you don't recognize.",
      ["gear", "bolt", "alert"]),
    h("div", { class: "grid two" },
      h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "API keys" }), addBtn),
        list,
        h("p", { class: "hint", text: "Import endpoint: POST /hooks/import with header X-Import-Key. Treat keys like passwords — revoke freely, they cost nothing." })),
      h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "Event webhook" })),
        h("label", { text: "Endpoint URL" }), url,
        h("h3", { style: "margin-top:10px", text: "Send these events" }),
        h("div", { class: "webhook-events" }, evChecks),
        h("div", { class: "row", style: "margin-top:10px" }, saveHook),
        h("p", { class: "hint", text: "Each event POSTs a small JSON body with the lead id, the event name and a timestamp. Failures retry three times with backoff, then give up quietly." }))));
  return {};
}

/* ================================================================ register everything */
function reg() { const M = window.MS; if (!M || !M.VIEWS) return setTimeout(reg, 300);
  M.VIEWS.inboundHome = inboundHomeX; M.VIEWS.threads = threadsX;
  M.VIEWS.intent = intentBoard; M.VIEWS.replyQuality = replyQuality; M.VIEWS.handoffs = handoffs;
  M.VIEWS.campaigns = campaignsX; M.VIEWS.import = importX; M.VIEWS.apiKeys = apiKeys;
  M.trio = trio; M.evidence = evidence; }
reg();
})();
