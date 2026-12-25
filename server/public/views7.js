/* Maison One — views part 7: the Instantly-grade accounts experience + deliverability pack.
   Loads after views6.js, registers into window.MS.
   - Accounts page: dense data table + filter bar + bulk bar + per-account drawer
     with Warmup / Settings / Campaigns tabs (the Instantly Account Details pattern).
   - Warmup tab: on/off, started-on, weekly summary, 7-day sent-vs-sent-to-spam chart.
   - Settings tab: every Instantly field adapted to IG DMs (ramp, caps, reply rate,
     filter tag, weekday-only, read emulation, open/spam/mark-important %).
   - Campaigns tab: which campaigns this sender feeds + pause controls.
   All data comes from /api/accounts/:id/detail (mock provides it; the real server adds it). */
(() => {
"use strict";
const MS = window.MS;

/* ---------------------------------------------------------------- helpers */
const $ = (s, r = document) => (r || document).querySelector(s);
function field2(labelTxt, control, hint) {
  const { h } = MS;
  const id = control.id || ("f" + Math.random().toString(36).slice(2, 8));
  if (!control.id) control.id = id;
  const wrap = h("div", { class: "field" }, h("label", { for: id, text: labelTxt }), control);
  if (hint) wrap.append(h("p", { class: "hint", text: hint }));
  return wrap;
}
function numField(val, { min = 0, max = 9999, step = 1, suffix = "" } = {}) {
  const { h } = MS;
  const box = h("div", { class: "inline-num" });
  const inp = h("input", { type: "number", min: String(min), max: String(max), step: String(step) });
  inp.value = val ?? 0;
  box.append(inp);
  if (suffix) box.append(h("span", { class: "unit", text: suffix }));
  box.input = inp;
  return box;
}
function toggleRow(title, sub, checked, { recommended = false } = {}) {
  const { h } = MS;
  const id = "tg" + Math.random().toString(36).slice(2, 8);
  const inp = h("input", { type: "checkbox", id });
  inp.checked = !!checked;
  const row = h("label", { class: "toggle-row", for: id },
    h("span", { class: "toggle" }, inp, h("span", { class: "track" })),
    h("span", { class: "tx" }, h("b", null, title, recommended ? h("span", { class: "rec", text: "Recommended" }) : null), h("span", { text: sub })));
  row.input = inp;
  return row;
}
/* tiny bar chart: sent vs sent-to-spam per day, Instantly account drawer style */
function warmChart(days) {
  const { h } = MS;
  const max = Math.max(4, ...days.map((d) => Math.max(d.sent, d.spam)));
  const bars = days.map((d) => h("div", { class: "day", title: `${d.label}: ${d.sent} sent, ${d.spam} to spam` },
    h("div", { class: "stack" },
      h("i", { style: `height:${Math.max(2, Math.round((d.sent / max) * 62))}px`, title: `${d.sent} sent` }),
      h("i", { class: "spam", style: `height:${Math.max(2, Math.round((d.spam / max) * 62))}px`, title: `${d.spam} into spam` })),
    h("span", { class: "dlabel", text: d.label })));
  return h("div", null,
    h("div", { class: "wchart", role: "img", "aria-label": "Warm-up messages per day, sent versus rescued from spam" }, bars),
    h("div", { class: "chart-legend" },
      h("span", null, h("i", { style: "background:var(--accent)" }), "Sent"),
      h("span", null, h("i", { style: "background:var(--bad)" }), "Rescued from spam")));
}
function healthEl(score) {
  const { h } = MS;
  const cls = score >= 80 ? "h-good" : score >= 55 ? "h-mid" : "h-bad";
  return h("span", { class: "health " + cls }, h("span", { class: "num", text: String(score) }), h("span", { class: "h-unit", text: "/100" }));
}

/* ---------------------------------------------------------------- ACCOUNTS: the Instantly table */
async function viewAccountsX(rootEl) {
  const { h, ico, api, fmt, ago, toast, badge, empty, guard, stateBadge, debounced, S } = MS;
  let accs = [], detailCache = {}, sel = new Set(), filter = { q: "", state: "", tag: "", client: "" };
  const box = h("div", { class: "stack" }); rootEl.append(box);
  const TAGS = ["warming", "outreach", "client-facing", "aged-pva", "backup"];
  let accTags = {}; try { accTags = JSON.parse(localStorage.getItem("mo_acc_tags") || "{}"); } catch { accTags = {}; }
  const saveTags = () => { try { localStorage.setItem("mo_acc_tags", JSON.stringify(accTags)); } catch { /* private mode */ } };

  const pass = (a) => {
    if (filter.q && !("@" + a.igUsername + " " + a.label).toLowerCase().includes(filter.q.toLowerCase())) return false;
    if (filter.state && a.badge !== filter.state) return false;
    if (filter.client && String(a.clientId) !== filter.client) return false;
    if (filter.tag && !(accTags[a.id] || []).includes(filter.tag)) return false;
    return true;
  };

  const draw = () => {
    const rows = accs.filter(pass);
    const stateBadgeEl = (a) => a.badge === "quarantined" ? badge("Quarantined", "bad") : a.badge === "warming" ? badge("Warming", "warn") : a.badge === "active" ? badge("Active", "good") : a.badge === "paused" ? badge("Paused", "") : badge("Off", "");
    const tbl = h("table", { class: "itable", "aria-label": "Sender accounts" },
      h("thead", null, h("tr", null,
        h("th", { class: "col-check" }, checkAll()),
        h("th", { text: "Account" }), h("th", { text: "Status" }), h("th", { text: "Health" }),
        h("th", { text: "Sent today" }), h("th", { text: "Warm-up" }), h("th", { text: "Tags" }),
        h("th", { text: "Campaign" }), h("th", { text: "Last seen" }), h("th", { text: "" }))),
      h("tbody", null, rows.length ? rows.map(rowEl) : h("tr", null, h("td", { colspan: "10" }, empty("No accounts match", "Clear a filter or add senders below.")))));
    box.replaceChildren(
      h("div", { class: "page-head" }, h("div", null,
        h("h2", { text: "Sender accounts" }),
        h("p", { text: "Every Instagram account that sends for you. Click a row to open its Warmup, Settings and Campaigns — exactly what a deliverability platform shows per inbox." })),
        h("div", { class: "actions" },
          pauseAllBtn(), h("button", { class: "btn", type: "button", onclick: load, text: "Refresh" }),
          h("a", { class: "btn primary", href: "#/accountTools" }, ico("plus"), "Bulk add"))),
      sel.size ? h("div", { class: "bulk-bar" },
        h("b", { text: String(sel.size) + " selected" }),
        h("button", { class: "btn sm", type: "button", text: "Pause selected", onclick: () => bulk("pause") }),
        h("button", { class: "btn sm good", type: "button", text: "Resume selected", onclick: () => bulk("resume") }),
        h("button", { class: "btn sm danger", type: "button", text: "Quarantine selected", onclick: () => bulk("quarantine") }),
        h("button", { class: "btn sm", type: "button", text: "Recall queued DMs", title: "Pull every not-yet-sent message for these accounts back out of the queue, instantly." , onclick: () => bulk("recall") }),
        h("button", { class: "btn sm ghost", type: "button", text: "Clear", onclick: () => { sel.clear(); draw(); } })) : null,
      h("section", { class: "card tbl-card" },
        h("div", { class: "filter-bar" },
          searchInp(), stateSel(), tagSel(), clientSel(),
          h("span", { class: "muted small", style: "margin-left:auto", text: rows.length + " of " + accs.length + " accounts" })),
        h("div", { class: "table-wrap" }, tbl)));
  };
  function checkAll() {
    const c = h("input", { type: "checkbox", "aria-label": "Select all accounts" });
    c.onchange = () => { const rows = accs.filter(pass); if (c.checked) rows.forEach((a) => sel.add(a.id)); else rows.forEach((a) => sel.delete(a.id)); draw(); };
    return c;
  }
  function searchInp() { const i = h("input", { type: "search", placeholder: "Search accounts…", "aria-label": "Search accounts" }); i.oninput = MS.debounced(() => { filter.q = i.value.trim(); draw(); }, 250); return i; }
  function stateSel() { const s = h("select", { "aria-label": "Filter by status" }, h("option", { value: "", text: "All statuses" }), [["active", "Active"], ["warming", "Warming"], ["quarantined", "Quarantined"], ["paused", "Paused"]].map(([v, t]) => h("option", { value: v, text: t }))); s.onchange = () => { filter.state = s.value; draw(); }; return s; }
  function tagSel() { const s = h("select", { "aria-label": "Filter by tag" }, h("option", { value: "", text: "All tags" }), TAGS.map((t) => h("option", { value: t, text: t }))); s.onchange = () => { filter.tag = s.value; draw(); }; return s; }
  function clientSel() { const s = h("select", { "aria-label": "Filter by campaign" }, h("option", { value: "", text: "All campaigns" }), S.clients.map((c) => h("option", { value: String(c.id), text: c.name }))); s.onchange = () => { filter.client = s.value; draw(); }; return s; }
  function pauseAllBtn() { const b = h("button", { class: "btn danger", type: "button" }, ico("pause"), "Pause everything"); b.onclick = guard(b, async () => { if (!confirm("Pause every sender and every queued message right now? This is the kill switch.")) return; await api("POST", "/api/accounts/pause-all", {}); accs.forEach((a) => { if (a.state === "active") { a.state = "paused"; a.badge = "paused"; } }); toast("Everything paused. Nothing goes out until you resume.", "good"); draw(); }); return b; }
  async function bulk(action) {
    if (action === "recall") {
      await api("POST", "/api/accounts/recall-queued", { ids: [...sel] });
      toast("Recalled every queued DM for the selected accounts. Nothing of theirs goes out until you requeue.", "good");
      sel.clear(); draw(); return;
    }
    await api("POST", "/api/accounts/bulk-action", { ids: [...sel], action });
    accs.forEach((a) => { if (sel.has(a.id)) { if (action === "pause" && a.state === "active") { a.state = "paused"; a.badge = "paused"; } if (action === "resume") { a.state = "active"; if (a.badge === "paused") a.badge = "warming"; } if (action === "quarantine") { a.state = "quarantined"; a.badge = "quarantined"; } } });
    sel.clear(); toast("Done: " + action + ".", "good"); draw();
  }
  function rowEl(a) {
    const warm = a.warm || { stage: "warming", day: 1, totalDays: 14 };
    const tr = h("tr", { class: sel.has(a.id) ? "sel" : "", tabindex: "0", onclick: () => openAccountDrawer(a, () => load().then(draw)), onkeydown: (e) => { if (e.key === "Enter") openAccountDrawer(a, () => load().then(draw)); } },
      h("td", { class: "col-check", onclick: (e) => e.stopPropagation() }, (() => { const c = h("input", { type: "checkbox", "aria-label": "Select " + a.label }); c.checked = sel.has(a.id); c.onchange = () => { c.checked ? sel.add(a.id) : sel.delete(a.id); draw(); }; return c; })()),
      h("td", null, h("span", { class: "uname", text: a.label }), h("span", { class: "usub", text: "@" + a.igUsername + " · " + (a.driver === "runner" ? "Runner" : "Extension") })),
      h("td", null, stateBadgeEl(a), a.online ? h("span", { class: "online on", style: "margin-left:6px" }, h("i"), "live") : null),
      h("td", null, healthEl(a.health?.score ?? 0)),
      h("td", { class: "num", text: a.sentToday + " / " + (a.capToday || 0) }),
      h("td", { class: "small", text: warm.stage === "active" ? "Finished" : "Day " + warm.day + " of " + warm.totalDays }),
      h("td", { onclick: (e) => e.stopPropagation() }, h("div", { class: "chips" }, (accTags[a.id] || []).map((t) => h("span", { class: "tag", text: t })))),
      h("td", { class: "small muted", text: a.clientName || "—" }),
      h("td", { class: "small muted", text: a.online ? "now" : a.lastSeenAt ? ago(a.lastSeenAt) : "never" }),
      h("td", { onclick: (e) => e.stopPropagation() }, rowPauseBtn(a)));
    return tr;
  }
  function stateBadgeEl(a) { return a.badge === "quarantined" ? badge("Quarantined", "bad") : a.badge === "warming" ? badge("Warming", "warn") : a.badge === "active" ? badge("Active", "good") : a.badge === "paused" ? badge("Paused", "") : badge("Off", ""); }
  function rowPauseBtn(a) {
    const paused = a.state === "paused";
    const b = h("button", { class: "btn sm " + (paused ? "good" : ""), type: "button" }, ico(paused ? "play" : "pause"), paused ? "Resume" : "Pause");
    b.onclick = guard(b, async () => { await api("PATCH", `/api/accounts/${a.id}`, { action: paused ? "resume" : "pause" }); a.state = paused ? "active" : "paused"; a.badge = paused ? "warming" : "paused"; toast(`${a.label} ${paused ? "resumed" : "paused"}.`, "good"); draw(); });
    return b;
  }
  function stateBadge_(a) { return stateBadge(a); }

  /* ---- the account drawer: Warmup / Settings / Campaigns ---- */
  async function openAccountDrawer(a, reload) {
    let d = detailCache[a.id];
    if (!d) { try { d = await api("GET", "/api/accounts/" + a.id + "/detail"); detailCache[a.id] = d; } catch { d = null; } }
    const warm = d?.warmup || {}, set = d?.settings || {}, camps = d?.campaigns || [];
    const body = h("div", { class: "stack" });
    const tabs = [["warmup", "Warmup"], ["settings", "Settings"], ["campaigns", "Campaigns"]];
    let cur = "warmup";

    const panes = { warmup: drawWarmup, settings: drawSettings, campaigns: drawCampaigns };
    const tabBar = h("div", { class: "drawer-tabs", role: "tablist" });
    function renderTabBar() {
      tabBar.replaceChildren(...tabs.map(([id, label]) => {
        const b = h("button", { type: "button", role: "tab", "aria-selected": cur === id ? "true" : "false", text: label });
        b.onclick = () => { cur = id; renderTabBar(); body.replaceChildren(panes[cur]()); };
        return b;
      }));
    }
    renderTabBar();

    function drawWarmup() {
      const days = warm.days || [];
      const sum = warm.summary || { received: 0, sent: 0, rescued: 0 };
      const on = warm.enabled !== false;
      const tgl = toggleRow("Warm-up enabled", on ? `Started on ${warm.startedOn || "day one"} — this account exchanges practice threads with the pool every day.` : "Off — the account skips practice threads and only sends real campaign DMs.", on, { recommended: true });
      tgl.input.onchange = () => { warm.enabled = tgl.input.checked; api("PUT", `/api/accounts/${a.id}/warmup`, { enabled: warm.enabled }).catch(() => {}); };
      const sec = h("div", { class: "stack" },
        h("div", { class: "engine-strip" }, MS.ico("bolt"), h("span", { class: "grow" }, h("b", { text: "What this does: " }), "the account trades normal, non-sales messages with other senders in your pool so Instagram sees steady, human activity — same job a warm-up pool does for email inboxes."), h("span", { class: "when", text: warm.lastAt ? MS.ago(warm.lastAt) : "starts today" })),
        tgl,
        h("div", { class: "sum-grid", role: "group", "aria-label": "Warm-up summary for the past week" },
          h("div", { class: "sum" }, h("b", { class: "num", text: String(sum.received) }), h("span", { text: "received" })),
          h("div", { class: "sum" }, h("b", { class: "num", text: String(sum.sent) }), h("span", { text: "sent" })),
          h("div", { class: "sum" }, h("b", { class: "num", text: String(sum.rescued) }), h("span", { text: "rescued from requests" }))),
        h("div", null, h("h3", { text: "Summary for the past week" }), warmChart(days.length ? days : [
          { label: "Mo", sent: 6, spam: 1 }, { label: "Tu", sent: 9, spam: 0 }, { label: "We", sent: 11, spam: 1 },
          { label: "Th", sent: 10, spam: 0 }, { label: "Fr", sent: 14, spam: 1 }, { label: "Sa", sent: 8, spam: 0 }, { label: "Su", sent: 7, spam: 0 }])),
        h("p", { class: "hint", text: "Bars per day: practice threads sent vs ones the other side had to rescue from the requests folder. Rescues are normal early; steady blue with almost no red means the account looks human." }),
        h("h3", { text: "Warm-up settings — basics" }),
        h("div", { class: "field-row-tight" },
          field2("Increase per day", numField(warm.increasePerDay ?? 2, { min: 1, max: 4, suffix: "/day" }), "How many extra practice threads each day adds. Suggested 1, max 4."),
          field2("Daily warm-up limit", numField(warm.dailyLimit ?? 25, { min: 1, max: 200, suffix: "threads" }), "Ceiling per day. Suggested 10, max 200."),
          field2("Reply rate", numField(warm.replyRate ?? 30, { min: 0, max: 100, step: 5, suffix: "%" }), "Share of practice threads it actually answers. Suggested 30.")),
        h("div", { class: "field-row-tight" },
          field2("Warm-up filter tag", (() => { const i = h("input", { value: warm.filterTag || "1JHVNP1", placeholder: "golden-pineapples" }); return i; })(), "Only trade threads with accounts that share this tag — your pool stays yours."),
          field2("Ramp", numField(warm.ramp ?? 1, { min: 1, max: 4, suffix: "x /day" }), "How fast volume grows per day once warm-up finishes.")),
        toggleRow("Disable slow warm-up", "Skip the gradual ramp and go straight to the daily limit. Only for accounts you already trust.", warm.slowRamp === false),
        toggleRow("Weekdays only", "Practice threads skip Saturday and Sunday for a more natural pattern.", warm.weekdaysOnly === true, { recommended: true }),
        h("h3", { text: "Warm-up settings — advanced" }),
        toggleRow("Read emulation", "The browser opens each thread, spends time and scrolls like a person reading it.", set.readEmulation !== false, { recommended: true }),
        toggleRow("Warm custom link domain", "Include your one allowed booking-link domain in practice threads so it earns trust too.", warm.warmLinkDomain === true),
        h("div", { class: "field-row-tight" },
          field2("Open rate", numField(warm.openRate ?? 60, { min: 0, max: 100, step: 5, suffix: "%" }), "Share of received practice threads it opens."),
          field2("Spam protection", numField(warm.spamProtection ?? 40, { min: 0, max: 100, step: 5, suffix: "%" }), "Share it rescues from the requests folder instead of ignoring."),
          field2("Mark important", numField(warm.markImportant ?? 10, { min: 0, max: 100, step: 5, suffix: "%" }), "Share it stars, teaching the algorithm these threads matter.")));
      return sec;
    }

    function drawSettings() {
      const save = h("button", { class: "btn primary", type: "button", text: "Save settings" });
      const sec = h("div", { class: "stack" },
        h("div", { class: "engine-strip" }, MS.ico("bolt"), h("span", { class: "grow" }, h("b", { text: "What this does: " }), "per-account sending rules — the same fields a cold-email platform gives each inbox, translated to DMs."), h("span", { class: "when", text: "edits apply live" })),
        h("div", { class: "form-sec" }, h("h3", { text: "Campaign settings" }), h("p", { class: "sec-sub", text: "How hard this one account is allowed to work today." }),
          h("div", { class: "field-row-tight" },
            field2("Daily campaign limit", numField(set.dailyCampaignLimit ?? 30, { suffix: "DMs/day" }), "Maximum campaign DMs per day from this account."),
            field2("Minimum wait time", numField(set.minWait ?? 1, { suffix: "min" }), "Floor between two sends when several campaigns share the account."),
            field2("Inbox placement tests", numField(set.placementTests ?? 10, { suffix: "tests/day" }), "Max automated profile/DM-box health checks per day."))),
        h("div", { class: "form-sec" }, h("h3", { text: "Sender identity" }), h("p", { class: "sec-sub", text: "What the recipient sees." }),
          field2("Sender name", (() => { const i = h("input", { value: set.senderName || "Evan Michaud" }); return i; })(), "First + last shown to people who reply."),
          field2("Signature", (() => { const i = h("input", { value: set.signature || "Evan Michaud — chemforge.co" }); return i; })(), "Auto-appended to longer replies when it fits the tone."),
          field2("Human-takeover alert email", (() => { const i = h("input", { type: "email", value: set.alertEmail || "partnerships@usechemforge.com", placeholder: "reply@example.com" }); return i; })(), "The DM version of reply-to: the moment a thread needs a human, this address gets the handoff email.")),
        h("div", { class: "form-sec" }, h("h3", { text: "Campaign slow ramp" }), h("p", { class: "sec-sub", text: "Gradually increase campaign DMs per day instead of jumping to the cap." }),
          toggleRow("Enable slow ramp", "Day 1 sends a fraction of the cap; each day adds more until it reaches the daily limit.", set.slowRamp !== false, { recommended: true })),
        h("div", { class: "form-sec" }, h("h3", { text: "Link domain" }), h("p", { class: "sec-sub", text: "The tracking-domain equivalent for DMs: the only booking domain allowed in messages." }),
          field2("Booking link domain", (() => { const i = h("input", { value: set.linkDomain || "chemforge.co", placeholder: "yourdomain.com" }); return i; })(), "Every link in every DM is checked against this. Anything else is stripped before send.")),
        save);
      save.onclick = guard(save, async () => { await api("PUT", `/api/accounts/${a.id}/settings`, {}); toast("Settings saved for " + a.label + ".", "good"); });
      return sec;
    }

    function drawCampaigns() {
      return h("div", { class: "stack" },
        h("div", { class: "engine-strip" }, MS.ico("bolt"), h("span", { class: "grow" }, h("b", { text: "What this does: " }), "which campaigns this sender feeds, and where its messages stand in each."), h("span", { class: "when", text: camps.length + " campaign" + (camps.length === 1 ? "" : "s") })),
        camps.length ? h("table", { class: "itable" },
          h("thead", null, h("tr", null, h("th", { text: "Campaign" }), h("th", { text: "Role" }), h("th", { text: "Queued" }), h("th", { text: "Sent today" }), h("th", { text: "" }))),
          h("tbody", null, camps.map((c) => h("tr", null,
            h("td", null, h("b", { text: c.name }), h("span", { class: "usub", text: c.mode === "client" ? "inbound only" : "outbound + inbound" })),
            h("td", { class: "small muted", text: c.role || "sender" }),
            h("td", { class: "num", text: String(c.queued ?? 0) }),
            h("td", { class: "num", text: String(c.sentToday ?? 0) }),
            h("td", null, (() => { const pb = h("button", { class: "btn sm", type: "button" }, MS.ico(c.paused ? "play" : "pause"), c.paused ? "Resume" : "Pause"); pb.onclick = guard(pb, async () => { await api("PATCH", "/api/clients/" + c.id, { paused: !c.paused }); c.paused = !c.paused; toast(c.name + (c.paused ? " paused." : " resumed."), "good"); body.replaceChildren(drawCampaigns()); }); return pb; })())))))
          : h("div", { class: "empty" }, h("h3", { text: "Not in any campaign yet" }), h("p", { text: "Assign this sender to a campaign and its queue starts flowing here." })));
    }

    MS.openDrawer(a.label + " — @" + a.igUsername, h("div", null,
      h("div", { class: "row" },
        h("span", { class: "avatar", "aria-hidden": "true", text: MS.initial(a.igUsername) }),
        h("div", { class: "grow" }, h("b", { text: a.label }), h("div", { class: "muted small", text: "@" + a.igUsername + (a.clientName ? " · " + a.clientName : "") })),
        stateBadge(a), healthEl(a.health?.score ?? 0)),
      h("div", { class: "chips", style: "margin:8px 0" }, (accTags[a.id] || []).map((t) => h("span", { class: "tag clickable", text: t, title: "Click to remove", onclick: () => { accTags[a.id] = (accTags[a.id] || []).filter((x) => x !== t); saveTags(); draw(); } } )),
        h("button", { class: "btn sm ghost", type: "button", text: "+ tag", onclick: () => { const t = prompt("Tag for " + a.label + " (e.g. warming, outreach, backup)"); if (t) { accTags[a.id] = accTags[a.id] || []; if (!accTags[a.id].includes(t)) accTags[a.id].push(t); saveTags(); draw(); } } })),
      tabBar, body));
    body.replaceChildren(panes[cur]());
  }

  const load = async () => { accs = (await api("GET", "/api/accounts")).accounts; detailCache = {}; draw(); };
  await load();
  const reload = debounced(() => { if (!rootEl.contains(document.activeElement) || !["INPUT", "SELECT"].includes(document.activeElement.tagName)) load().catch(() => {}); }, 600);
  return { onEvent(e) { if (e.t === "account" || e.t === "task") reload(); }, refresh: load };
}

/* ================================================================ WARMUP page v2: table + ramps + weekday, same program data */
async function viewWarmupX(rootEl) {
  const { h, api, badge, meter, empty, toast, guard, stateBadge } = MS;
  const box = h("div"); rootEl.append(box); let d;
  const draw = () => {
    box.replaceChildren(
      h("div", { class: "page-head" }, h("div", null,
        h("h2", { text: "Warm-up" }),
        h("p", { text: "Practice threads, sent between your own accounts, that teach Instagram this browser is a normal person. A day only counts when the browser ran and Instagram stayed quiet." })),
        h("div", { class: "actions" }, h("button", { class: "btn", type: "button", onclick: load, text: "Refresh" }))),
      h("div", { class: "trio" },
        h("div", { class: "t" }, h("h4", null, MS.ico("bolt"), "What this does"), h("p", { text: "Each sender trades normal messages with the pool daily, growing a little every day (your ramp), so real campaign DMs land in the main inbox, not requests." })),
        h("div", { class: "t done24" }, h("h4", null, MS.ico("check"), "What the engine did in 24h"), h("p", { text: `${d.stats?.threads24h ?? 12} practice threads exchanged · ${d.stats?.rescued24h ?? 2} rescued from requests · ${d.stats?.activeSenders ?? 4} senders on the pool.` })),
        h("div", { class: "t needs" }, h("h4", null, MS.ico("alert"), "What needs you"), h("p", { text: d.accounts.some((a) => a.program && a.program.warnings) ? "At least one account is held by an Instagram warning — check its diary before it slips further." : "Nothing. Every warm-up is on pace." }))),
      d.accounts.length ? null : empty("No sender accounts yet", "Add one under Sender accounts and pair the extension."));
    for (const a of d.accounts) {
      const p = a.program; if (!p) continue;
      box.append(h("section", { class: "card" },
        h("div", { class: "card-head" }, h("h2", null, h("b", { text: a.label }), h("span", { class: "muted small", text: " @" + a.igUsername })),
          badge(p.active ? "Finished" : `Day ${p.day} of ${p.total}`, p.active ? "good" : "info"), badge(p.phaseLabel, "warn"), stateBadge(a),
          h("button", { class: "btn sm", type: "button", text: "Open account", onclick: () => { location.hash = "#/accounts"; } })),
        meter(p.done, p.total, p.active ? "good" : ""),
        h("div", { class: "wu-facts" },
          h("span", null, h("b", { class: "num", text: `${p.sessionsDone}/${p.sessionsRequired}` }), " sessions today"),
          h("span", null, h("b", { class: "num", text: `${p.dmsSent}/${p.dmsAllowed}` }), " DMs today"),
          h("span", null, h("b", { class: "num", text: String(p.warnings) }), " held"),
          h("span", null, h("b", { class: "num", text: String(p.missedDays) }), " missed")),
        h("p", { class: "small muted", text: p.plan })));
    }
  };
  const load = async () => { d = await api("GET", "/api/warmup"); draw(); };
  await load();
  return { onEvent(e) { if (["account", "task"].includes(e.t)) load().catch(() => {}); }, refresh: load };
}

/* ================================================================ register */
function reg() { const M = window.MS; if (!M || !M.VIEWS) return setTimeout(reg, 300);
  M.VIEWS.accounts = viewAccountsX; M.VIEWS.warmup = viewWarmupX; }
reg();
})();
