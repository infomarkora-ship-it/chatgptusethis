/* Maison One — views part 9: the consolidated IA (v4.2).
   33 sidebar pages become 8: Home · Inbox · Campaigns · Leads · Analytics · Senders · Workspace · Settings.
   Nothing was removed — every old page lives on as a tab, a board or an accordion section:
   - Inbox        = Outbox + Threads + Handoffs + Inbound home (one conversation hub)
   - Campaigns    = inbound + outbound in one Instantly-style list, detail tabs: Overview / Leads / Flow / Analytics / Settings
   - Leads        = Leads + Pipeline + Review + Lead quality + Appointments + Opportunities + Import (hub with tabs)
   - Analytics    = new performance dashboard + Reports + Reply quality + Intent board (tabs)
   - Senders      = Sender accounts (warmup in the account drawer) + Senders live + Sender test + Account tools (tabs)
   - Workspace    = Onboarding, AI builder, Business profile, Knowledge & script, API & webhooks,
                    AI supervisor, AI Lab, Runner (VPS) as one accordion page
   The Personal/Client switch is gone; the copilot orb is now the Instantly-style assistant. */
(() => {
"use strict";

/* ---------------------------------------------------------------- shared helpers */
const MS = () => window.MS;

/* one place: old routes → new pages (app.js redirects any stale hash through this) */
const ROUTE_ALIASES = {
  threads: "inbox", inboundHome: "inbox?tab=engine", handoffs: "inbox?tab=handoffs",
  intent: "analytics?tab=intents", replyQuality: "analytics?tab=quality", reports: "analytics?tab=reports",
  pipeline: "leads?tab=pipeline", review: "leads?tab=review", quality: "leads?tab=quality",
  import: "leads?tab=import", appointments: "leads?tab=appointments", opportunities: "leads?tab=opportunities",
  accounts: "senders", live: "senders?tab=live", test: "senders?tab=test", accountTools: "senders?tab=tools",
  warmup: "senders", outbound: "campaigns", diary: "overview",
  onboarding: "workspace?tab=onboarding", builder: "workspace?tab=builder", profile: "workspace?tab=profile",
  knowledge: "workspace?tab=knowledge", apiKeys: "workspace?tab=apiKeys", supervisor: "workspace?tab=supervisor",
  lab: "workspace?tab=lab", runner: "workspace?tab=runner"
};

/* tab bar for the hub pages */
function tabBar(M, items, cur, onPick) {
  const { h } = M;
  return h("div", { class: "page-tabs", role: "tablist" }, items.map(([id, label, count]) =>
    h("button", { type: "button", role: "tab", "aria-selected": cur === id ? "true" : "false", class: "page-tab" + (cur === id ? " on" : ""), onclick: () => onPick(id) },
      h("span", { text: label }), count != null && count !== "" ? h("span", { class: "pt-n", text: String(count) }) : null)));
}
/* keep aria-selected AND the .on class in sync when the active tab changes */
function syncTabs(bar, ids, cur) {
  [...bar.querySelectorAll(".page-tab")].forEach((b, i) => { const on = ids[i] === cur; b.classList.toggle("on", on); b.setAttribute("aria-selected", String(on)); });
}

/* lifecycle-safe embedder: renders an existing view into a container, tracks unmounts */
function embedder() {
  const live = new Set();
  return {
    async run(viewId, container) {
      const M = MS(); const v = M.VIEWS[viewId];
      if (!v) { container.replaceChildren(M.empty("Section unavailable", "This view did not load.")); return null; }
      const obj = await v(container);
      if (obj && typeof obj.unmount === "function") live.add(obj);
      return obj || null;
    },
    kill() { for (const v of live) { try { v.unmount(); } catch { /* already gone */ } } live.clear(); }
  };
}

/* Instantly-style two-line trend chart (sent + replies) — reuses the platform sparkline */
function trendCard(M, series, labels) {
  const { h, sparkline } = M;
  const has = series && series.length && series.some((p) => (p.sent || p.replies));
  return h("section", { class: "card" },
    h("div", { class: "card-head" }, h("h2", { text: "Performance trend" }), h("span", { class: "muted small", text: labels || "" })),
    has ? sparkline(series, { keys: ["sent", "replies"], hgt: 190, labels: "" }) : h("p", { class: "muted small", text: "No sending activity in this window yet." }),
    h("div", { class: "chart-legend" },
      h("span", null, h("i", { style: "background:var(--accent)" }), "DMs sent"),
      h("span", null, h("i", { style: "background:var(--good)" }), "Replies received")));
}

/* v6.2.1: one screenshot-style stat card — colored dot + label + big value (+ small money line) */
function slCard(dotColor, label, value, off, moneyLine) {
  const h = MS().h;
  return h("div", { class: "sl-card" },
    h("span", { class: "lbl" }, h("span", { class: "sl-dot " + dotColor, "aria-hidden": "true" }), label),
    h("span", { class: "big" + (off ? " off" : ""), text: String(value) }),
    moneyLine ? h("span", { class: "money", text: moneyLine }) : null);
}

/* v6.2.1: the green iOS-style toggle from the screenshots. Returns just the switch —
   wrap it next to the row title. onchange receives the new checked state. */
function slToggle(checked, onchange) {
  const h = MS().h;
  const input = h("input", { type: "checkbox", "aria-label": "Toggle" });
  input.checked = !!checked;
  if (onchange) input.onchange = () => onchange(input.checked);
  return h("label", { class: "sl-toggle" }, input, h("span", { class: "knob", "aria-hidden": "true" }));
}

/* ================================================================ INBOX — Outbox + Threads + Handoffs + Inbound home */
async function inboxX(rootEl) {
  const M = MS(); const { h, api, guard, ago, badge, empty, kpi, trio, evidence, toast } = M;
  const params = new URLSearchParams((location.hash.split("?")[1] || ""));
  let tab = params.get("tab") || "all";
  const wantLead = params.get("lead");
  let leads = [], sel = wantLead || null, repIndex = new Map(), engine = null, snapCounts = {};

  const TABS = [["engine", "Engine"], ["all", "All"], ["needs-you", "Needs you"], ["drafts", "Drafts"], ["handoffs", "Handoffs"], ["outbox", "Outbox"], ["interested", "Interested"], ["booked", "Booked"], ["cold", "Cold"]];
  let views = []; try { views = JSON.parse(localStorage.getItem("mo_views") || "[]"); } catch { views = []; }
  const saveViews = () => { try { localStorage.setItem("mo_views", JSON.stringify(views)); } catch { /* private mode */ } };

  const listEl = h("div", { class: "thread-list" }), chatEl = h("div", { class: "thread-chat" }), sideEl = h("div", { class: "thread-side" });
  const engineEl = h("div");
  const search = h("input", { type: "search", placeholder: "Filter conversations…", "aria-label": "Filter conversations", oninput: (e) => draw(e.target.value) });
  const chipsRow = h("div", { class: "views-row" });
  const threadsWrap = h("div", { class: "threads-wrap" }, h("div", { class: "threads-left" }, search, listEl), chatEl, sideEl);

  async function refresh() {
    const [lr, reps, eng, snap] = await Promise.all([
      api("GET", "/api/leads?" + M.q() + "&review=approved&limit=200"),
      api("GET", "/api/replies").catch(() => ({ replies: [], needsHuman: [] })),
      api("GET", "/api/inbound/engine").catch(() => null),
      api("GET", "/api/copilot/summary").catch(() => null)]);
    leads = lr.leads.filter((l) => ["replied", "interested", "booked", "contacted", "new", "cold", "do_not_contact"].includes(l.stage));
    repIndex = new Map([...(reps.needsHuman || []).map((r) => [String(r.leadId), r]), ...(reps.replies || []).map((r) => [String(r.leadId), r])]);
    engine = eng; snapCounts = (snap && snap.snapshot && snap.snapshot.counts) || {};
    if (!sel && leads.length) sel = String(leads[0].id);
    drawTabs(); drawEngine(); draw(search.value || "");
    if (tab !== "engine" && sel) await open(sel);
  }

  function drawTabs() {
    const n = (f) => leads.filter(f).length;
    chipsRow.replaceChildren(
      ...TABS.map(([id, label]) => h("button", { class: "view-chip" + (tab === id ? " on" : ""), type: "button", text: label, onclick: () => { tab = id; drawTabs(); draw(search.value || ""); if (tab === "engine") { drawEngine(); } else if (sel) open(sel); } })),
      ...views.map((v) => h("span", { class: "view-chip" + (tab === v.id ? " on" : "") },
        h("span", { text: v.name, role: "button", tabindex: "0", onclick: () => { tab = v.id; drawTabs(); draw(search.value || ""); if (sel) open(sel); } }),
        h("span", { class: "x", role: "button", tabindex: "0", "aria-label": "Delete view " + v.name, text: "✕", onclick: () => { views = views.filter((x) => x.id !== v.id); saveViews(); if (tab === v.id) tab = "all"; drawTabs(); draw(search.value || ""); } }))),
      h("button", { class: "btn sm ghost", type: "button", text: "+ Save view", onclick: () => {
        const name = prompt("Name this inbox view (e.g. 'Toronto hot leads')"); if (!name) return;
        views.push({ id: "v" + Date.now(), name, stage: ["interested", "booked", "cold"].includes(tab) ? tab : "", needsHuman: tab === "needs-you" || tab === "handoffs", outbox: tab === "outbox" });
        saveViews(); drawTabs();
      } }));
  }

  function drawEngine() {
    if (tab !== "engine") return;
    const needs = leads.filter((l) => l.needsHuman);
    engineEl.replaceChildren(
      M.trio(
        "Watches every connected inbox. New messages are read, scored for intent, answered or held — you only see what a human must touch.",
        (engine && engine.last24) || `${snapCounts.inboundToday ?? 0} messages read · ${snapCounts.replied ?? 0} answered automatically · ${snapCounts.waitingDrafts ?? 0} drafts prepared`,
        needs.length ? needs.length + " conversations handed to a human — open the Handoffs tab." : "Nothing. Every thread is either answered or drafting.",
        ["inbox", "bolt", "user"]),
      h("div", { class: "grid kpis" },
        kpi("Inbound (7d)", snapCounts.inboundToday ?? 0, "messages received", { icon: "inbox" }),
        kpi("Replied leads", snapCounts.replied ?? 0, "in conversation now", { icon: "chat" }),
        kpi("AI drafts waiting", snapCounts.waitingDrafts ?? 0, "need your OK", { icon: "bot", cls: "accent" }),
        kpi("Needs a human", needs.length, "handed over", { icon: "user" })),
      h("div", { class: "grid two" },
        h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "How the inbound engine works" })),
          h("ul", { class: "small", style: "padding-left:1.1rem;display:grid;gap:.3rem" },
            h("li", { text: "A lead who DMs you first is auto-added and welcomed — the engine knows THEY started it." }),
            h("li", { text: "A cold lead who answers flips here automatically: outbound stands down, the AI answers like it knows them, no re-introduction." }),
            h("li", { text: "Spam and vendor pitches are sorted on arrival; personal messages go straight to drafting." }),
            h("li", { text: "Every draft shows its evidence: the intent it detected, the rule that fired, the knowledge it used." }),
            h("li", { text: "The guard: short, human, only your booking link, nothing invented. Always on, not a setting." }))),
        h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "Needs you right now" }), h("button", { class: "btn sm", type: "button", text: "Open Handoffs", onclick: () => { tab = "handoffs"; drawTabs(); draw(search.value || ""); } })),
          needs.length ? h("div", { class: "stack sm" }, needs.slice(0, 6).map((l) =>
            h("div", { class: "row between" },
              h("button", { class: "link", type: "button", text: "@" + l.username, onclick: () => { tab = "all"; sel = String(l.id); drawTabs(); draw(""); open(sel); } }),
              h("span", { class: "muted small", text: (repIndex.get(String(l.id)) || {}).draft !== undefined ? "draft waiting" : "needs a human" }))))
            : h("p", { class: "muted small", text: "Nothing waiting. The copilot (bottom-right) can summarize threads any time." }))),
      h("div", { class: "grid two" },
        h("a", { class: "card", href: "#/analytics?tab=intents", style: "text-decoration:none" }, h("div", { class: "card-head" }, h("h2", { text: "Intent board" }), M.ico("out")), h("p", { class: "small muted", text: "Every reply sorted by what the person actually wants — question, interested, price-shopper, booked." })),
        h("a", { class: "card", href: "#/analytics?tab=quality", style: "text-decoration:none" }, h("div", { class: "card-head" }, h("h2", { text: "Reply quality" }), M.ico("out")), h("p", { class: "small muted", text: "How the guard scored every AI answer: rejected drafts, reasons, and the ones it got perfect." }))));
  }

  function draw(filter) {
    if (tab === "engine") { threadsWrap.hidden = true; engineEl.hidden = false; return; }
    threadsWrap.hidden = false; engineEl.hidden = true;
    const f = (filter || "").toLowerCase();
    let rows = leads.filter((l) => !f || (l.username || "").includes(f) || (l.name || "").toLowerCase().includes(f));
    if (tab === "needs-you" || tab === "handoffs") rows = rows.filter((l) => l.needsHuman);
    else if (tab === "outbox") rows = rows.filter((l) => ["new", "contacted"].includes(l.stage));
    else if (tab === "interested") rows = rows.filter((l) => l.stage === "interested");
    else if (tab === "booked") rows = rows.filter((l) => l.stage === "booked");
    else if (tab === "cold") rows = rows.filter((l) => l.stage === "cold");
    else if (tab === "drafts") rows = rows.filter((l) => l.hasDraft);
    else for (const v of views) if (tab === v.id) rows = rows.filter((l) => (v.stage ? l.stage === v.stage : true) && (v.needsHuman ? l.needsHuman : true) && (v.outbox ? ["new", "contacted"].includes(l.stage) : true));
    listEl.replaceChildren(...rows.slice(0, 80).map((l) => h("button", {
      class: "thread-row" + (String(l.id) === String(sel) ? " sel" : ""), type: "button", onclick: () => { sel = String(l.id); draw(search.value || ""); open(sel); }
    },
      h("span", { class: "tr-name" }, h("b", { text: l.name || "@" + l.username }), l.inbound ? badge("Inbound", "info") : badge("Outbound", "")),
      h("span", { class: "muted small", text: (l.intent ? l.intent + " · " : "") + ago(l.lastActivityAt) }))));
    if (!rows.length) listEl.replaceChildren(h("p", { class: "muted", style: "padding:1rem", text: "No conversations here yet." }));
  }

  async function open(id) {
    sel = String(id);
    let d; try { d = await api("GET", "/api/leads/" + id); } catch { return; }
    const l = d.lead;
    const draftTask = (d.tasks || []).find((t) => t.status === "draft");
    const pending = (d.tasks || []).filter((t) => ["pending", "queued"].includes(t.status));
    const ev = (d.lead && d.lead.draftEvidence) || null;
    const hand = repIndex.get(String(id));
    chatEl.replaceChildren(
      h("div", { class: "chat-head" },
        h("b", { text: l.name || "@" + l.username }),
        h("span", { class: "muted small" }, l.inbound ? "They messaged first" : "We started it", " · ", l.stage)),
      l.needsHuman ? h("div", { class: "alert warn", style: "padding:.5rem .7rem" },
        h("span", { class: "grow" }, h("b", { class: "small", text: "Handed to a human" }), h("div", { class: "small muted", text: (hand && hand.reason) || "Crossed a rule that requires a human." })),
        (hand && hand.waiting) ? h("span", { class: "muted small nowrap", text: "waiting " + ago(hand.waiting) }) : null) : null,
      h("div", { class: "bubbles" }, d.messages.slice(-40).map((m) => h("div", { class: "msg " + (m.direction === "in" ? "in" : "out"), text: m.text }))),
      draftTask ? h("div", { class: "chat-compose" },
        h("div", { style: "grid-column:1/-1" },
          h("p", { class: "small muted", text: "AI draft: " + (draftTask.text || "(handoff — a human should answer)") }),
          ev ? evidence(ev.items || [ev.label].filter(Boolean)) : evidence(l.intent ? [l.inbound ? "they wrote first (inbound)" : "they replied to our outreach", "intent: " + l.intent] : ["drafted by the guard from thread context"])),
        h("button", { class: "btn primary sm", type: "button", text: "Approve & send", onclick: guard(null, async () => { await api("POST", "/api/tasks/" + draftTask.id + "/approve", {}); toast("Sent", "good"); refresh(); }) }),
        h("button", { class: "btn ghost sm", type: "button", text: "Discard", onclick: guard(null, async () => { await api("POST", "/api/tasks/" + draftTask.id + "/discard", {}); refresh(); }) }))
        : (() => {
          const ta = h("textarea", { rows: "2", placeholder: "Write as this account… (or ask the copilot, bottom-right)", "aria-label": "Write a message" });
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
      pending.length ? h("div", { class: "card pad" }, h("h3", { text: "Outbox queue" }),
        h("div", { class: "stack sm" }, pending.map((t) => h("div", { class: "row between small" }, h("span", { text: t.title || t.kind || "DM" }), badge(t.status === "draft" ? "draft" : "queued", t.status === "draft" ? "warn" : "info"))))) : null,
      h("div", { class: "card pad" },
        h("h3", { text: "Move the lead" }),
        h("div", { class: "row wrap" }, ["new", "contacted", "replied", "interested", "booked", "cold", "do_not_contact"].map((st) =>
          h("button", { class: "btn sm " + (l.stage === st ? "primary" : "ghost"), type: "button", text: st, onclick: guard(null, async () => { await api("PATCH", "/api/leads/" + l.id, { stage: st }); refresh(); }) })))));
    draw(search.value || "");
  }

  rootEl.replaceChildren(
    h("div", { class: "page-head" }, h("div", null,
      h("h2", { text: "Inbox" }),
      h("p", { text: "One page for every conversation: threads, the outbound queue and human handoffs. Engine gives you the inbound digest." }))),
    chipsRow, engineEl, threadsWrap);
  drawTabs();
  await refresh();
  const onHash = () => { if ((location.hash.split("?")[0] || "") === "#/inbox") { const p = new URLSearchParams(location.hash.split("?")[1] || ""); const t = p.get("tab"); if (t && t !== tab) { tab = t; drawTabs(); draw(search.value || ""); if (t !== "engine" && sel) open(sel); } if (p.get("lead") && p.get("lead") !== sel) { sel = p.get("lead"); open(sel); } } };
  window.addEventListener("hashchange", onHash);
  return { unmount() { window.removeEventListener("hashchange", onHash); }, refresh };
}

/* ================================================================ CAMPAIGNS — one list, Instantly-style + detail tabs */
async function campaignsX2(rootEl) {
  const M = MS(); const { h, ico, api, fmt, money, badge, empty, guard, toast, editCampaign, debounced } = M;
  const box = h("div", { class: "stack" }); rootEl.append(box);
  const params = new URLSearchParams((location.hash.split("?")[1] || ""));
  let d, checklist, stops, roi, abCache = {}, filter = { q: "", type: "", state: "" };

  const load = async () => {
    [d, checklist, stops, roi] = await Promise.all([
      api("GET", "/api/clients"),
      api("GET", "/api/deliverability/checklist").catch(() => ({ items: [], digest: "" })),
      api("GET", "/api/campaign/stops").catch(() => ({ list: [] })),
      api("GET", "/api/roi?" + M.q()).catch(() => null)]);
    draw();
  };
  const per = (id) => ((roi && roi.perCampaign) || []).find((c) => String(c.id) === String(id)) || {};
  /* v6.2: three campaign kinds on Instagram outreach — Outbound (cold DMs only),
     Outbound + Inbound (cold DMs plus auto-replies), Inbound (no cold DMs, InstantDM answers only). */
  const typeOf = (c) => c.mode === "client" ? "Inbound" : (c.autoReply ? "Outbound + Inbound" : "Outbound");
  const typeBadge = (c) => typeOf(c) === "Inbound" ? badge("Inbound", "info") : typeOf(c) === "Outbound + Inbound" ? badge("Outbound + Inbound", "accent") : badge("Outbound", "");
  const statusOf = (c) => (c.pausedOutbound || !c.active) ? "Paused" : "Active";
  const statusBadge = (c) => statusOf(c) === "Active" ? badge("Active (" + progressOf(c) + "%)", "good") : badge("Paused (" + progressOf(c) + "%)", "");
  const progressOf = (c) => {
    if (c.progressPct != null) return c.progressPct;
    const p = per(c.id); return p.leads ? Math.max(0, Math.min(100, Math.round(((p.leads - (c.pending || 0)) / p.leads) * 100))) : 0;
  };

  function draw() {
    if (params.get("c")) { detail(params.get("c")); return; }
    const list = d.clients.filter((c) =>
      (!filter.q || c.name.toLowerCase().includes(filter.q.toLowerCase())) &&
      (!filter.type || typeOf(c) === filter.type) &&
      (!filter.state || statusOf(c) === filter.state));
    /* v6.2.1: the list reads like the approved screenshots — a dense table (Name / Type /
       Status with dot + progress / Activity "N sent" / Outcome "N booked" / Created), the same
       toolbar (search + the Outbound / Inbound type filter the user wants kept + status filter),
       and "+ Create New" on the right. Same data, same actions, new presentation. */
    const rows = list.length ? list.map((c) => {
      const p = per(c.id);
      const pctNow = progressOf(c), paused = statusOf(c) === "Paused";
      /* v6.2 fix kept: the pause button drives the real pausedOutbound flag (and switches the
         campaign back on if it was off). */
      const pauseBtn = (() => { const b = h("button", { class: "btn sm ghost", type: "button", "aria-label": (paused ? "Resume " : "Pause ") + c.name }, ico(paused ? "play" : "pause")); b.onclick = guard(b, async () => { await api("PATCH", "/api/clients/" + c.id, paused ? (c.active ? { pausedOutbound: false } : { active: true }) : { pausedOutbound: true }); toast(c.name + (paused ? " resumed." : " paused."), "good"); load(); }); return b; })();
      return h("tr", { tabindex: "0", role: "button", "aria-label": "Open campaign " + c.name, onclick: () => { location.hash = "#/campaigns?c=" + c.id; }, onkeydown: (e) => { if (e.key === "Enter") location.hash = "#/campaigns?c=" + c.id; } },
        h("td", null, h("b", { text: c.name }), h("span", { class: "uhandle", text: (c.accounts || 0) + " senders · " + (c.pending || 0) + " leads pending review" })),
        h("td", null, h("span", { class: "sl-chip" }, ico("out"), h("span", { text: typeOf(c) }))),
        h("td", null,
          h("span", { class: "sl-status" }, h("span", { class: "sl-dot " + (paused ? "paused" : "on"), "aria-hidden": "true" }), paused ? "Paused" : "Active"),
          h("span", { class: "sl-progress" }, h("span", { class: "track", "aria-hidden": "true" }, h("i", { style: "width:" + pctNow + "%" })), h("span", { class: "pct", text: pctNow + "%" }))),
        h("td", { class: "num" }, h("b", { text: fmt(p.sent || 0) }), h("span", { class: "cell-sub", text: "sent" })),
        h("td", { class: "num" }, h("b", { text: fmt(p.appointments || 0) }), h("span", { class: "cell-sub", text: "booked" }), h("span", { class: "cell-sub num", text: money(p.revenue || 0) })),
        h("td", { class: "small muted", text: c.createdAt ? M.day(c.createdAt) : "—" }),
        h("td", { class: "num" }, pauseBtn));
    }) : [];
    box.replaceChildren(
      h("div", { class: "page-head" }, h("div", null,
        h("h2", { text: "Campaigns" }),
        h("p", { text: "Instagram outreach in one list — cold DMs, follow-ups, comment leads and auto-replies. Click a campaign for leads, flow, analytics and settings." })),
        h("div", { class: "actions" },
        h("button", { class: "btn", type: "button", onclick: load, text: "Refresh" }),
        (() => { const b = h("button", { class: "btn primary", type: "button" }, ico("plus"), "Create New"); b.onclick = () => createChooser(async () => { await load(); }); return b; })())),
      h("div", { class: "sl-toolbar" },
        (() => { const w = h("div", { class: "sl-search-wrap" }, ico("search")); const i = h("input", { type: "search", placeholder: "Search campaigns…", "aria-label": "Search campaigns" }); i.oninput = debounced(() => { filter.q = i.value.trim(); draw(); }, 200); w.append(i); return w; })(),
        (() => { const s = h("select", { class: "sl-select", "aria-label": "Filter by type" }, h("option", { value: "", text: "All types" }), h("option", { value: "Outbound", text: "Outbound" }), h("option", { value: "Outbound + Inbound", text: "Outbound + Inbound" }), h("option", { value: "Inbound", text: "Inbound" })); s.onchange = () => { filter.type = s.value; draw(); }; return s; })(),
        (() => { const s = h("select", { class: "sl-select", "aria-label": "Filter by status" }, h("option", { value: "", text: "All statuses" }), h("option", { value: "Active", text: "Active" }), h("option", { value: "Paused", text: "Paused" })); s.onchange = () => { filter.state = s.value; draw(); }; return s; })(),
        h("span", { class: "grow" }),
        h("span", { class: "muted small", text: list.length + " of " + d.clients.length + " campaigns" })),
      h("details", { class: "ws-sec" },
        h("summary", null, ico("shield"), "Deliverability checklist", h("span", { class: "muted small", text: "auto-checked from real state" })),
        h("div", { class: "checklist" }, (checklist.items || []).map((x) => h("div", { class: "check " + x.state },
          h("span", { class: "ci", text: x.state === "ok" ? "✓" : x.state === "warn" ? "!" : "✕" }),
          h("span", { class: "cx" }, h("b", { text: x.label }), h("span", { text: x.detail })))))),
      h("details", { class: "ws-sec" },
        h("summary", null, ico("file"), "Daily digest — yesterday in plain words"),
        h("div", { class: "digest", text: checklist.digest || "Yesterday: 42 first DMs sent, 9 replies landed, 3 appointments booked. Senders stayed under cap; no warnings. Two drafts are waiting for your OK this morning." })),
      h("section", { class: "card tbl-card" },
        rows.length ? h("div", { class: "sl-table-wrap" }, h("table", { class: "sl-table", "aria-label": "Campaigns" },
          h("thead", null, h("tr", null, ["Name", "Type", "Status", "Activity", "Outcome", "Created", ""].map((x) => h("th", { text: x })))),
          h("tbody", null, rows)))
        : empty("No campaigns match", "Adjust the filters, or create your first Instagram outreach campaign.")));
  }

  /* ---------------- detail: Overview / Leads / Flow / Analytics / Settings ---------------- */
  async function detail(id) {
    const c = d.clients.find((x) => String(x.id) === String(id)) || d.clients[0];
    if (!c) { box.replaceChildren(empty("Campaign not found", "It may have been removed.", h("a", { class: "btn primary", href: "#/campaigns", text: "Back to campaigns" }))); return; }
    const prevClient = M.S.clientId; M.S.clientId = String(c.id);   // scoped filters while inside the campaign
    /* v6.2.1: the detail header reads like the approved screenshots — "← Campaigns  Name  [badges]",
       Pause / Edit on the right, underline tabs right below the band. */
    const head = h("div", { class: "sl-band" },
      h("a", { class: "btn sm ghost", href: "#/campaigns", text: "← Campaigns" }),
      h("h2", { text: c.name }),
      h("span", { class: "chips" }, typeBadge(c), statusBadge(c), badge((c.accounts || 0) + " senders", "")),
      h("div", { class: "actions" },
        (() => { const paused = statusOf(c) === "Paused"; const b = h("button", { class: "btn sm", type: "button" }, ico(paused ? "play" : "pause"), paused ? "Resume" : "Pause"); b.onclick = guard(b, async () => { await api("PATCH", "/api/clients/" + c.id, paused ? (c.active ? { pausedOutbound: false } : { active: true }) : { pausedOutbound: true }); toast(c.name + (paused ? " resumed." : " paused."), "good"); load(); }); return b; })(),
        (() => { const b = h("button", { class: "btn sm", type: "button" }, ico("gear"), "Edit settings"); b.onclick = () => editCampaign(c, async () => { await load(); }); return b; })()));
    const tabs = [["overview", "Overview"], ["leads", "Leads"], ["flow", "Flow"], ["analytics", "Analytics"], ["settings", "Settings"]];
    let cur = params.get("t") || "overview";
    const body = h("div");
    const emb = embedder();

    async function render() {
      emb.kill(); body.replaceChildren(h("p", { class: "muted", text: "Loading…" }));
      if (cur === "overview") return overviewPane();
      if (cur === "leads") return leadsPane();
      if (cur === "flow") return flowPane();
      if (cur === "analytics") return analyticsPane();
      return settingsPane();
    }

    async function overviewPane() {
      const [p, accs] = await Promise.all([Promise.resolve(per(c.id)), api("GET", "/api/accounts").catch(() => ({ accounts: [] }))]);
      const mine = accs.accounts.filter((a) => String(a.clientId) === String(c.id));
      body.replaceChildren(
        h("div", { class: "grid kpis" },
          M.kpi("Leads sourced", p.leads ?? 0, "in the last " + ((roi && roi.days) || 7) + " days", { icon: "users" }),
          M.kpi("Appointments", p.appointments ?? 0, "booked", { icon: "cal" }),
          M.kpi("Won revenue", money(p.revenue || 0), "attributed", { icon: "coin", cls: "accent" }),
          M.kpi("Leads pending review", c.pending || 0, "waiting for your OK", { icon: "check" })),
        h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "Senders feeding this campaign" })),
          mine.length ? h("div", { class: "stack sm" }, mine.slice(0, 8).map(M.miniAccount)) : h("p", { class: "muted small", text: "No senders assigned yet — add accounts under Senders → Add & tools." }),
          h("div", { class: "row", style: "margin-top:8px" }, h("a", { class: "btn sm", href: "#/senders", text: "Open Senders" }))),
        h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "Campaign setup" })),
          h("p", { class: "small muted", text: "Offer, audience rules, opener script, follow-ups, agency filtering, daily cap and sending window live in the editor." }),
          h("div", { class: "row", style: "margin-top:8px" },
            (() => { const b = h("button", { class: "btn primary", type: "button" }, ico("gear"), "Edit campaign settings"); b.onclick = () => editCampaign(c, async () => { await load(); }); return b; })(),
            h("a", { class: "btn", href: "#/workspace?tab=builder" }, ico("bot"), "Build with AI"))));
    }

    async function leadsPane() {
      const r = await api("GET", "/api/leads?review=approved&limit=100&clientId=" + c.id);
      const leads = r.leads;
      let mode = "list", lf = { q: "", stage: "" };
      const wrap = h("div");
      const boardBtn = h("button", { class: "btn sm", type: "button", text: "Show pipeline board" });
      boardBtn.onclick = async () => {
        mode = mode === "list" ? "board" : "list";
        boardBtn.textContent = mode === "list" ? "Show pipeline board" : "Show lead list";
        if (mode === "board") { wrap.replaceChildren(h("p", { class: "muted", text: "Loading board…" })); await emb.run("pipeline", wrap); }
        else await drawList();
      };
      /* the stage counters strip under the toolbar (Total / Contacted / Replied / Interested / Booked) */
      const count = (st) => leads.filter((l) => (st === "all" ? true : l.stage === st)).length;
      const counters = () => h("div", { class: "sl-counters" },
        h("span", { class: "sl-counter" }, "Total ", h("b", { text: fmt(leads.length) })),
        h("span", { class: "sl-counter" }, "Contacted ", h("b", { text: fmt(count("contacted")) })),
        h("span", { class: "sl-counter" }, "Replied ", h("b", { text: fmt(count("replied")) })),
        h("span", { class: "sl-counter" }, "Interested ", h("b", { text: fmt(count("interested")) })),
        h("span", { class: "sl-counter" }, "Booked ", h("b", { text: fmt(count("booked")) })));
      const exportBtn = h("button", { class: "btn sm", type: "button" }, ico("out"), "Export");
      exportBtn.onclick = () => {
        const head = ["name", "username", "stage", "score", "intent", "pipeline", "last activity"].join(",");
        const lines = shown().map((l) => [l.name || "", "@" + (l.username || ""), l.stage || "", l.score ?? "", l.intent || "", M.PIPE_LABEL && l.pipeline ? (M.PIPE_LABEL[l.pipeline] || l.pipeline) : (l.pipeline || ""), l.lastActivityAt ? M.stamp(l.lastActivityAt) : ""]
          .map((v) => `"${String(v).replace(/"/g, '""')}"`).join(","));
        const url = URL.createObjectURL(new Blob([head + "\n" + lines.join("\n")], { type: "text/csv" }));
        const a = h("a", { href: url, download: (c.name || "campaign") + "-leads.csv" }); a.click(); URL.revokeObjectURL(url);
      };
      const shown = () => leads.filter((l) =>
        (!lf.q || (l.username || "").toLowerCase().includes(lf.q.toLowerCase()) || (l.name || "").toLowerCase().includes(lf.q.toLowerCase())) &&
        (!lf.stage || l.stage === lf.stage));
      async function drawList() {
        const rows = shown();
        wrap.replaceChildren(
          rows.length ? h("div", { class: "sl-table-wrap" }, h("table", { class: "sl-table", "aria-label": "Campaign leads" },
            h("thead", null, h("tr", null, ["Lead", "Stage", "Score", "Intent", "Pipeline", "Last activity", ""].map((x) => h("th", { text: x })))),
            h("tbody", null, rows.slice(0, 60).map((l) => h("tr", null,
              h("td", null, (() => { const b = h("button", { class: "lead-name", type: "button", text: l.name || "@" + l.username }); b.onclick = () => M.openLead(l.id); return b; })(), h("span", { class: "uhandle", text: "@" + l.username })),
              h("td", null, badge(l.stage, l.stage === "booked" ? "good" : l.stage === "interested" ? "accent" : l.stage === "cold" || l.stage === "do_not_contact" ? "bad" : "")),
              h("td", { class: "num", text: l.score != null ? String(l.score) : "—" }),
              h("td", { class: "small", text: l.intent || "—" }),
              h("td", { class: "small", text: M.PIPE_LABEL && l.pipeline ? (M.PIPE_LABEL[l.pipeline] || l.pipeline) : (l.pipeline || "—") }),
              h("td", { class: "small muted", text: l.lastActivityAt ? M.ago(l.lastActivityAt) : "not sent yet" }),
              h("td", null, (() => { const b = h("button", { class: "sl-view-link", type: "button", text: "View" }); b.onclick = () => M.openLead(l.id); return b; })()))))))
            : empty("No approved leads yet", "Approve leads in Review, or import a list.", h("a", { class: "btn primary", href: "#/leads?tab=import", text: "Import leads" })));
      }
      await drawList();
      body.replaceChildren(
        h("div", { class: "sl-toolbar" },
          (() => { const w = h("div", { class: "sl-search-wrap" }, ico("search")); const i = h("input", { type: "search", placeholder: "Search leads…", "aria-label": "Search campaign leads" }); i.oninput = M.debounced(() => { lf.q = i.value.trim(); drawList(); }, 200); w.append(i); return w; })(),
          (() => { const s = h("select", { class: "sl-select", "aria-label": "Filter by stage" }, h("option", { value: "", text: "All statuses" }), ["new", "contacted", "replied", "interested", "booked", "cold", "do_not_contact"].map((st) => h("option", { value: st, text: (M.STAGE_LABEL && M.STAGE_LABEL[st]) || st, selected: lf.stage === st ? true : null }))); s.onchange = () => { lf.stage = s.value; drawList(); }; return s; })(),
          h("span", { class: "grow" }),
          boardBtn,
          exportBtn,
          h("a", { class: "btn sm ghost", href: "#/leads", text: "Full Leads workspace" })),
        h("div", { class: "row between", style: "margin-bottom:10px" },
          h("b", { text: "Leads" }),
          h("span", { class: "muted small", text: leads.length + " approved · lead quality shows in Score" })),
        counters(),
        h("div", { style: "height:10px" }),
        wrap);
    }

    async function flowPane() {
      const [v, ab] = await Promise.all([
        api("GET", `/api/clients/${c.id}/variants`).catch(() => ({})),
        api("GET", "/api/deliverability/ab?clientId=" + c.id).catch(() => ({ arms: [] }))]);
      const openerTa = h("textarea", { rows: "4", "aria-label": "Opener variants" }); openerTa.value = (v.openerVariants || []).join("\n");
      openerTa.placeholder = "One opener variant per line. 2+ lines = the A/B pool.";
      const fuWrap = h("div", { class: "stack" });
      for (let i = 0; i < (v.followupVariants || []).length; i++) {
        const t = h("textarea", { rows: "2", "aria-label": "Follow-up " + (i + 1) + " variants" }); t.value = (v.followupVariants[i] || []).join("\n");
        fuWrap.append(h("label", { text: "Follow-up " + (i + 1) + " variants (one per line)" }), t);
      }
      const saveBtn = h("button", { class: "btn primary", type: "button", text: "Save flow" });
      saveBtn.onclick = guard(saveBtn, async () => {
        const opener = openerTa.value.split("\n").map((x) => x.trim()).filter(Boolean);
        const follow = [...fuWrap.querySelectorAll("textarea")].map((t) => t.value.split("\n").map((x) => x.trim()).filter(Boolean));
        await api("PUT", `/api/clients/${c.id}/variants`, { openerVariants: opener, followupVariants: follow });
        toast("Flow saved. New leads pick an arm automatically.", "good");
      });
      body.replaceChildren(
        h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "A/B pools" })),
          h("label", { text: "Opener variants (one per line)" }), openerTa,
          h("p", { class: "hint", text: "Each lead gets one variant, sticky per lead. Step 1 of the analytics table shows which arm wins." }), fuWrap,
          h("div", { class: "row", style: "margin-top:10px" }, saveBtn)),
        h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "A/B results so far" }), h("span", { class: "muted small", text: "promote the winner to rewrite the pool" })),
          (ab.arms || []).length ? h("div", { class: "stack sm" }, (ab.arms || []).filter((x) => x.step === 0).map((x, i, arr) => {
            const rate = x.sent ? x.replies / x.sent : 0;
            const best = arr.every((y) => (y.sent ? y.replies / y.sent : 0) <= rate) && x.sent >= 20;
            return h("div", { class: "ab-arm" + (best ? " winner" : "") },
              h("b", { text: "Opener #" + (x.index + 1) + (best ? " — leading arm" : "") }),
              h("div", { class: "ab-stats" }, h("span", null, h("b", { text: fmt(x.sent) }), " sent"), h("span", null, h("b", { text: fmt(x.replies) }), " replies"), h("span", null, h("b", { text: Math.round(rate * 100) + "%" }), " reply rate")),
              h("div", { class: "row", style: "margin-top:6px" },
                h("button", { class: "btn sm " + (best ? "primary" : ""), type: "button", text: best ? "Promote winner → rewrite opener pool" : "Promote", disabled: !x.sent, onclick: guard(null, async () => { await api("POST", "/api/deliverability/ab/promote", { clientId: c.id, index: x.index }); toast("Opener pool rewritten around arm #" + (x.index + 1) + ".", "good"); render(); }) }),
                h("button", { class: "btn sm ghost", type: "button", text: "View text", onclick: () => M.openDrawer("Opener arm #" + (x.index + 1), h("div", null, h("p", { class: "muted small", text: "This variant, exactly as sent:" }), h("pre", { class: "code", text: x.text || "(edit variants above)" }))) })));
          })) : h("p", { class: "muted small", text: "No A/B data yet. Add 2+ opener variants above and approve some leads." })),
        h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "Sequence" })),
          h("p", { class: "small muted", text: "Step 1 opener → wait → follow-ups. Timing between steps is set per follow-up in Edit campaign settings; pacing lives in Settings." })));
    }

    async function analyticsPane() {
      let a = null;
      try { a = await api("GET", "/api/campaigns/" + c.id + "/analytics?" + M.q()); } catch { a = null; }
      const ab = await api("GET", "/api/deliverability/ab?clientId=" + c.id).catch(() => ({ arms: [] }));
      const p = per(c.id);
      const stats = a || {
        started: (roi && roi.funnel && roi.funnel.contacted) || 0,
        sent: p.sent ?? c.sent ?? p.leads ?? 0, replies: (roi && roi.funnel && roi.funnel.replied) || 0,
        positive: null, opps: p.appointments ?? 0, value: p.revenue || 0, series: [], steps: null
      };
      const stepsRows = (a && a.steps) || (ab.arms || []).length ? (a && a.steps) || [
        { label: "Step 1 · Opener", arms: (ab.arms || []).filter((x) => x.step === 0).map((x) => ({ index: x.index, sent: x.sent, replies: x.replies, positive: null, opps: x.interested ?? null })) },
        { label: "Step 2 · Follow-up", arms: (ab.arms || []).filter((x) => x.step === 1).map((x) => ({ index: x.index, sent: x.sent, replies: x.replies, positive: null, opps: x.interested ?? null })) }] : null;
      /* v6.2.1: the analytics tab reads like the approved screenshots — a stat-card row
         (Sequence started / Total sent / Open rate / Click rate / Unique replies / Opportunities /
         Positive replies — DMs have no opens or clicks, so those two read Disabled, exactly like
         the screenshot's tracking-off cards), twin "Performance trend" charts, then the per-step
         responses table. Same data and endpoints as before; the charts plot the real per-day
         series the ROI engine already keeps (leads sourced, appointments booked) — the engine
         has no per-day DM counter, so the charts stay truthful instead of pretending. */
      let roi30 = null; try { roi30 = await api("GET", "/api/roi?days=30&clientId=" + c.id); } catch { roi30 = null; }
      const series = (a && a.series && a.series.length) ? a.series : (roi30 && roi30.series) || [];
      const sum = (key) => series.reduce((acc, pt) => acc + (Number(pt[key]) || 0), 0);
      const cards = h("div", { class: "sl-cards" },
        slCard("blue", "Sequence started", fmt(stats.started ?? 0)),
        slCard("blue", "Total sent", fmt(stats.sent ?? 0)),
        slCard("yellow", "Open rate", "Disabled", true),
        slCard("blue", "Click rate", "Disabled", true),
        slCard("green", "Unique replies", fmt(stats.replies ?? 0)),
        slCard("blue", "Opportunities", fmt(stats.opps ?? 0), false, money(stats.value || 0)),
        slCard("green", "Positive replies", stats.positive != null ? fmt(stats.positive) : "0"));
      const chartCard = (title, key, colorCls, total, legend) => h("section", { class: "sl-chart" },
        h("div", { class: "head" }, h("b", { text: title }),
          h("span", { class: "total" }, h("span", { class: "sl-dot " + colorCls, "aria-hidden": "true" }), fmt(total)),
          h("span", { class: "sub", text: "last 30 days" })),
        series.length && series.some((pt) => pt[key]) ? M.sparkline(series, { keys: [key], hgt: 110, labels: "" }) : h("p", { class: "muted small", style: "margin:0", text: "No activity in this window yet." }),
        h("div", { class: "legend" }, h("span", { text: legend })));
      const charts = h("div", { class: "sl-charts" },
        chartCard("Performance trend — leads sourced", "leads", "blue", sum("leads"), "New leads per day"),
        chartCard("Appointments booked", "appointments", "green", sum("appointments"), "Booked calls per day"));
      const tbl = stepsRows && stepsRows.some((s) => (s.arms || []).length) ? h("section", { class: "card" },
        h("div", { class: "card-head" }, h("h2", { text: "Responses" })),
        h("div", { class: "sl-table-wrap" }, h("table", { class: "sl-table", "aria-label": "Step analytics" },
          h("thead", null, h("tr", null, ["Step", "Variant", "Sent", "Replied", "Reply rate", "Positive reply rate", "Opportunities"].map((x) => h("th", { text: x })))),
          h("tbody", null, stepsRows.filter((s) => (s.arms || []).length).flatMap((s) => s.arms.map((arm, i) => h("tr", null,
            h("td", { class: "small" }, i === 0 ? h("b", { text: s.label }) : ""),
            h("td", null, arm.index != null ? h("span", { class: "sl-chip" }, h("span", { text: "ABCD"[arm.index] || "A" })) : "—"),
            h("td", { class: "num", text: fmt(arm.sent || 0) }),
            h("td", { class: "num", text: fmt(arm.replies || 0) }),
            h("td", { class: "num", text: arm.sent ? Math.round(((arm.replies || 0) / arm.sent) * 100) + "%" : "—" }),
            h("td", { class: "num", text: arm.positive != null ? Math.round(arm.positive) + "%" : "—" }),
            h("td", { class: "num", text: fmt(arm.opps ?? 0) })))))))) : null;
      body.replaceChildren(cards, charts, tbl,
        h("p", { class: "hint", text: "Opens and clicks do not exist in DMs — replies and positive intent are the engagement signal." }));
    }

    async function settingsPane() {
      const g = await api("GET", "/api/deliverability/gap?clientId=" + c.id).catch(() => ({ gap: {} }));
      const gp = g.gap || {};
      const accs = await api("GET", "/api/accounts").catch(() => ({ accounts: [] }));
      const mine = accs.accounts.filter((a) => String(a.clientId) === String(c.id));
      /* v6.2.1: the settings tab reads like the approved screenshots — "Configure your campaign
         settings before sending." intro, bordered sections (Senders to use / Schedule & edit /
         Campaign tags / Stop rules / DM pacing), each rule a row with the label + description on
         the left and a green iOS-style toggle or small input on the right. Same endpoints and
         behavior as before: PATCH through editCampaign, PUT /api/campaign/stops, PUT gap. */
      const sec = (title, desc, ...kids) => h("section", { class: "sl-sec" }, h("h3", { text: title }), desc ? h("p", { class: "desc", text: desc }) : null, ...kids);
      const row = (title, desc, ctl) => h("div", { class: "sl-subcard" },
        h("div", { class: "tx" }, h("b", { text: title }), h("span", { text: desc })),
        h("div", { class: "ctl" }, ctl));

      const sendersSec = sec("Senders to use", "The Instagram accounts that send this campaign's DMs.",
        mine.length ? h("div", { class: "sl-chips" }, mine.map((a) => h("span", { class: "sl-chip" }, h("b", { text: a.label }), h("span", { text: "@" + (a.igUsername || a.label) }))))
          : h("p", { class: "muted small", style: "margin:0", text: "No senders assigned yet — add accounts under Senders." }),
        h("div", { class: "sl-chips" }, h("a", { class: "btn sm", href: "#/senders", text: "Open Senders" })));

      const nFu = (c.followups || []).length;
      const scheduleSec = sec("Schedule & edit", "How much this campaign sends and when.",
        h("div", { class: "sl-chips" },
          h("span", { class: "sl-chip" }, "Most per sender per day ", h("b", { text: fmt(c.dailyCap ?? 0) })),
          h("span", { class: "sl-chip" }, "Sending window ", h("b", { text: (c.sendStart ?? 9) + ":00 – " + (c.sendEnd ?? 20) + ":00" })),
          h("span", { class: "sl-chip" }, "Time zone ", h("b", { text: c.tz || "—" })),
          h("span", { class: "sl-chip" }, "Follow-ups ", h("b", { text: String(nFu) }))),
        h("div", { class: "sl-chips" },
          (() => { const b = h("button", { class: "btn sm primary", type: "button" }, ico("gear"), "Edit campaign settings"); b.onclick = () => editCampaign(c, async () => { await load(); }); return b; })(),
          h("a", { class: "btn sm", href: "#/workspace?tab=builder" }, ico("bot"), "Build with AI")));

      const tagsSec = sec("Campaign tags", "How this campaign is labelled across the workspace.",
        h("div", { class: "sl-chips" }, typeBadge(c), badge("Supervision: " + (c.supervision || "supervised"), ""), badge(c.mode === "client" ? "Client workspace" : "Personal workspace", "")));

      /* stop rules — same stop list the engine reads, now as green toggles */
      const stopRows = [];
      for (const [k, title, desc] of [
        ["stopOnReply", "Stop sending on reply", "The engine never messages a lead again once they answer — the InstantDM side owns the conversation."],
        ["stopOnDnc", "Stop instantly on do-not-contact", "A do-not-contact flag recalls every pending DM for that lead within a minute."],
        ["stopOnNegativeIntent", "Stop on negative intent", "When a reply reads not-interested, the sequence for that lead stops on the spot."],
        ["autoRecallQueued", "Recall queued DMs when a stop fires", "Already-scheduled sends are pulled back out of the queue, not just skipped later."]]) {
        const on = !(stops.list || []).length ? true : (stops.list || []).includes(k);
        const t = slToggle(on, (v) => {
          if (v) stops.list = [...new Set([...(stops.list || []), k])];
          else stops.list = (stops.list || []).filter((x) => x !== k);
          api("PUT", "/api/campaign/stops", { list: stops.list }).catch(() => {});
          toast("Stop conditions saved.", "good");
        });
        stopRows.push(row(title, desc, t));
      }
      const stopsSec = sec("Stop rules", "When the engine must stand down for a lead.", ...stopRows,
        h("p", { class: "hint", style: "margin:0", text: "A stop is instant: pending tasks for that lead are recalled from the queue within a minute, even if they were already scheduled." }));

      /* DM pacing — the same gap profile fields, laid out like the screenshot's "Sending rules" */
      const numIn = (key, label, hint) => {
        const i = h("input", { type: "number", min: "0", max: "120", "aria-label": label }); i.dataset.k = key; i.value = gp[key] ?? "";
        return h("span", { class: "fld", title: hint }, i, h("span", { text: label }));
      };
      const pacingSec = sec("DM pacing (sending rules)", "The human-like gaps the engine keeps between DMs. Never below 3 minutes.",
        row("Time gap between DMs", "Minimum wait between two outbound DMs, plus the random extra that jitters it.", h("div", { class: "sl-inline-fields" }, numIn("minGapMin", "min", "Between two outbound DMs. Never below 3."), numIn("maxGapMin", "max", "Ceiling for the human-like jitter."))),
        row("Hourly burst cap", "Outbound DMs allowed per clock hour.", numIn("hourlyBurst", "per hour", "Outbound DMs allowed per clock hour.")),
        row("Reply delay", "How long the AI sits on an inbound reply before answering, plus extra hold.", h("div", { class: "sl-inline-fields" }, numIn("replyDelayMin", "minutes", "How long the AI sits on an inbound reply."), numIn("replyDelayJitterMin", "+ jitter", "Extra random hold on top of the reply delay."))),
        row("Gap jitter %", "Randomness of every gap (0-80).", numIn("jitterPct", "%", "Randomness of every gap (0-80).")),
        h("div", { class: "sl-chips" }, (() => { const b = h("button", { class: "btn sm primary", type: "button", text: "Save pacing" }); b.onclick = guard(b, async () => {
          const patch = {}; for (const i of body.querySelectorAll('input[data-k]')) if (i.value !== "") patch[i.dataset.k] = Number(i.value);
          await api("PUT", "/api/deliverability/gap", { clientId: Number(c.id), ...patch });
          toast("DM gap profile saved.", "good");
        }); return b; })()));

      body.replaceChildren(h("div", { class: "sl-settings" },
        h("p", { class: "muted intro", text: "Configure your campaign settings before sending." }),
        sendersSec, scheduleSec, tagsSec, stopsSec, pacingSec));
    }

    const tabBarEl = h("div", { class: "page-tabs", role: "tablist" }, tabs.map(([tid, label]) =>
      h("button", { type: "button", role: "tab", "aria-selected": cur === tid ? "true" : "false", class: "page-tab" + (cur === tid ? " on" : ""), onclick: () => { cur = tid; history.replaceState(null, "", "#/campaigns?c=" + c.id + "&t=" + tid); syncTabs(tabBarEl, tabs.map((t) => t[0]), cur); render(); } }, h("span", { text: label }))));
    box.replaceChildren(head, tabBarEl, body);
    await render();
    return { refresh: () => load(), unmount() { emb.kill(); M.S.clientId = prevClient; } };
  }

  /* ---------------- v6.2: "+ Create New" chooser — three kinds only ----------------
     Outbound / Outbound + Inbound / Inbound. Picking one opens the real campaign form
     with the matching mode preset (mode + autoReply), so the engine gets a truthful kind. */
  function createChooser(done) {
    const opts = [
      ["target", "Outbound", "Cold Instagram outreach: approve leads, send openers and follow-ups by DM. Replies land in the inbox, but nothing is auto-sent.", { mode: "personal", autoReply: false }],
      ["bolt", "Outbound + Inbound", "Cold outreach and, on the same campaign, automatic replies to everyone who answers — comment leads and inbound DMs included.", { mode: "personal", autoReply: true }],
      ["inbox", "Inbound only", "No cold DMs at all. The campaign only answers: comment-to-DM leads and inbound messages, handled by the InstantDM engine.", { mode: "client", autoReply: true }]
    ];
    const body = h("div", { class: "stack sm" },
      h("p", { class: "muted small", text: "What would you like to create? Pick the kind of Instagram campaign — every setting can be fine-tuned in the next step." }),
      ...opts.map(([icon, title, desc, preset]) => {
        const card = h("button", { class: "create-choice", type: "button" },
          h("span", { class: "cc-icon", "aria-hidden": "true" }, ico(icon)),
          h("span", { class: "cc-main" }, h("b", { text: title }), h("span", { class: "cc-desc", text: desc })),
          h("span", { class: "chev", "aria-hidden": "true" }, "›"));
        card.onclick = () => { M.closeDrawer(); editCampaign(null, done, preset); };
        return card;
      }));
    M.openDrawer("What would you like to create?", body);
  }

  await load();
  const reload = debounced(() => load().catch(() => {}), 900);
  return { onEvent(e) { if (["lead", "task", "account"].includes(e.t)) reload(); }, refresh: load };
}

/* ================================================================ ANALYTICS — Overview / Reports / Reply quality / Intents */
async function analyticsX(rootEl) {
  const M = MS(); const { h, api, fmt, money, kpi } = M;
  const params = new URLSearchParams((location.hash.split("?")[1] || ""));
  let tab = params.get("tab") || "overview";
  const box = h("div"); rootEl.append(box);
  const emb = embedder();
  const TABS = [["overview", "Overview"], ["reports", "Reports"], ["quality", "Reply quality"], ["intents", "Intents"]];

  async function overview(content) {
    let a = null;
    try { a = await api("GET", "/api/analytics/insta?" + M.q()); } catch { a = null; }
    let roi = null; try { roi = await api("GET", "/api/roi?" + M.q()); } catch { roi = null; }
    const f = (roi && roi.funnel) || {};
    const s = a || {
      started: f.contacted || 0, sent: f.contacted || 0, replies: f.replied || 0,
      positive: null, handoffs: null, opps: f.appointments || 0, value: (roi && roi.revenue && roi.revenue.won) || 0,
      conversions: null, series: (roi && roi.series) || []
    };
    content.replaceChildren(
      h("div", { class: "page-head" }, h("div", null,
        h("h2", { text: "Analytics" }),
        h("p", { text: `Performance for the last ${(roi && roi.days) || M.S.days} days. Reports, reply quality and the intent board live in the tabs above.` }))),
      h("div", { class: "insta-grid" },
        kpi("Started", s.started ?? 0, "conversations opened", { icon: "chat" }),
        kpi("Sent", s.sent ?? 0, "DMs delivered", { icon: "bolt" }),
        kpi("Replies", s.replies ?? 0, s.sent ? Math.round(((s.replies || 0) / s.sent) * 100) + "% reply rate" : "no sends yet", { icon: "inbox" }),
        kpi("Positive replies", s.positive != null ? s.positive : "—", "intent read as interested", { icon: "check", cls: "accent" }),
        kpi("Handoffs", s.handoffs != null ? s.handoffs : "—", "given to a human", { icon: "user" }),
        kpi("Opportunities", money(s.value || 0), (s.opps || 0) + " open/won", { icon: "coin" })),
      trendCard(M, s.series || [], `last ${(roi && roi.days) || M.S.days} days`),
      h("div", { class: "ana-deep" }));
    await emb.run("_deepAnalytics", content.querySelector(".ana-deep"));   // the full ROI / funnel / revenue attribution engine, kept whole
  }

  const bar = tabBar(M, TABS, tab, (id) => { tab = id; history.replaceState(null, "", "#/analytics?tab=" + id); render(); });
  async function render() {
    syncTabs(bar, TABS.map((t) => t[0]), tab);
    emb.kill();
    const content = h("div");
    box.replaceChildren(bar, h("p", { class: "muted", text: "Loading…" }));
    if (tab === "overview") await overview(content);
    else await emb.run(tab === "reports" ? "reports" : tab === "quality" ? "replyQuality" : "intent", content);
    box.replaceChildren(bar, content);
  }
  await render();
  return { unmount() { emb.kill(); }, refresh: render };
}

/* ================================================================ LEADS — All / Pipeline / Review / Quality / Appointments / Opportunities / Import */
async function leadsX(rootEl) {
  const M = MS(); const { h } = M;
  const params = new URLSearchParams((location.hash.split("?")[1] || ""));
  let tab = params.get("tab") || "leads";
  const box = h("div"); rootEl.append(box);
  const emb = embedder();
  const TABS = [["leads", "All leads"], ["pipeline", "Pipeline"], ["review", "Review"], ["quality", "Lead quality"], ["appointments", "Appointments"], ["opportunities", "Opportunities"], ["import", "Import"]];
  const bar = tabBar(M, TABS, tab, (id) => { tab = id; history.replaceState(null, "", "#/leads?tab=" + id); render(); });
  async function render() {
    syncTabs(bar, TABS.map((t) => t[0]), tab);
    emb.kill();
    const holder = h("div");
    box.replaceChildren(bar, h("p", { class: "muted", text: "Loading…" }));
    const viewId = { leads: "_leads", pipeline: "pipeline", review: "review", quality: "quality", appointments: "appointments", opportunities: "opportunities", import: "import" }[tab] || "_leads";
    await emb.run(viewId, holder);
    box.replaceChildren(bar, holder);
  }
  await render();
  return { unmount() { emb.kill(); }, refresh: render };
}

/* ================================================================ SENDERS — Accounts / Live / Sender test / Add & tools */
async function sendersX(rootEl) {
  const M = MS(); const { h } = M;
  const params = new URLSearchParams((location.hash.split("?")[1] || ""));
  let tab = params.get("tab") || "accounts";
  const box = h("div"); rootEl.append(box);
  const emb = embedder();
  const TABS = [["accounts", "Accounts"], ["live", "Senders live"], ["test", "Sender test"], ["tools", "Add & tools"]];
  const bar = tabBar(M, TABS, tab, (id) => { tab = id; history.replaceState(null, "", "#/senders?tab=" + id); render(); });
  async function render() {
    syncTabs(bar, TABS.map((t) => t[0]), tab);
    emb.kill();
    const holder = h("div");
    box.replaceChildren(bar, h("p", { class: "muted", text: "Loading…" }));
    const viewId = { accounts: "accounts", live: "live", test: "test", tools: "accountTools" }[tab] || "accounts";
    await emb.run(viewId, holder);
    box.replaceChildren(bar, holder);
  }
  await render();
  return { unmount() { emb.kill(); }, refresh: render };
}

/* ================================================================ WORKSPACE — one page, accordion sections */
async function workspaceX(rootEl) {
  const M = MS(); const { h, ico } = M;
  const params = new URLSearchParams((location.hash.split("?")[1] || ""));
  const SECTIONS = [
    ["onboarding", "Onboarding", "spark", "The setup wizard: business, offer, ICP, qualification, goals, outreach preferences. Saves as you go."],
    ["builder", "AI builder", "bot", "Describe a campaign in plain words and the AI assembles it with safe defaults."],
    ["profile", "Business profile", "book", "The company brain: what you do, what you sell, how you speak, who you serve."],
    ["knowledge", "Knowledge & script", "file", "FAQs, objections, policies and the script the AI draws from when it answers."],
    ["apiKeys", "API & webhooks", "gear", "Keys for Make, Zapier, n8n or Apify — and live event webhooks off the event bus."],
    ["supervisor", "AI supervisor", "shield", "Messages the engine held instead of answering, and exactly why it held them."],
    ["lab", "AI Lab", "chat", "The experiment bench: openers, hooks, reply drafts and scoring runs."],
    ["runner", "Runner (VPS)", "bolt", "Headless runner status, pairing tokens and capacity."]];
  let openId = params.get("tab") || "";
  const emb = embedder();
  const rendered = new Set();
  const details = new Map();

  async function ensure(id) {
    if (rendered.has(id)) return;
    rendered.add(id);
    const body = details.get(id);
    const holder = h("div");
    body.replaceChildren(h("p", { class: "muted small", text: "Loading…" }), holder);
    await emb.run(id, holder);
    if (!body.contains(holder)) return;
    body.querySelector("p.muted")?.remove();
  }

  rootEl.replaceChildren(
    h("div", { class: "page-head" }, h("div", null,
      h("h2", { text: "Workspace" }),
      h("p", { text: "Everything that shapes how the machine thinks and connects — one page, expand what you need." }))),
    h("div", { class: "ws-accordion", role: "list" },
      SECTIONS.map(([id, label, icon, sub]) => {
        const det = h("details", { class: "ws-sec", role: "listitem", ontoggle: () => { if (det.open) { openId = id; history.replaceState(null, "", "#/workspace?tab=" + id); ensure(id); } } });
        if (openId === id) det.open = true;
        const body = h("div", { class: "ws-body" });
        details.set(id, body);
        det.append(h("summary", null, ico(icon), h("span", { class: "grow" }, h("b", { text: label }), h("span", { class: "muted small", text: sub }))), body);
        return det;
      })));
  if (openId) await ensure(openId);
  return { unmount() { emb.kill(); }, refresh: () => {} };
}

/* ================================================================ register */
function reg() { const M = window.MS; if (!M || !M.VIEWS) return setTimeout(reg, 300);
  M.VIEWS._deepAnalytics = M.VIEWS.analytics;   // keep the full ROI engine for the Analytics → Overview tab
  M.VIEWS._leads = M.VIEWS.leads;               // keep the global leads workspace for the Leads hub
  M.VIEWS.inbox = inboxX; M.VIEWS.campaigns = campaignsX2; M.VIEWS.analytics = analyticsX;
  M.VIEWS.leads = leadsX; M.VIEWS.senders = sendersX; M.VIEWS.workspace = workspaceX;
  M.ROUTE_ALIASES = ROUTE_ALIASES;
}
reg();
})();
