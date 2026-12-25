/* Maison One — the merged UI layer. Loads after views5.js, registers into window.MS.
   v4.2: the Personal/Client workspace switch is gone; the old inbound home and Threads
   pages moved into the unified Inbox (views9.js). Kept here: Outbound tuning and Account
   tools (now embedded by Campaign detail and the Senders hub) and the AI copilot orb,
   restyled as the Instantly-style assistant ("How can I help?" + suggestion chips).
   NOTE: MS and its helpers are read lazily (inside each function), because app.js only
   assigns window.MS after every view file has loaded - reading them at the top level
   would throw "Cannot access 'MS' before initialization". */
(() => {
"use strict";

/* ================================================================ OUTBOUND TUNING (A/B + gaps) — embedded by Campaign detail */
async function outbound(root) {
  const { h, api, guard, field, fmt, toast, badge } = window.MS;
  const clients = (await api("GET", "/api/clients")).clients;
  if (!clients.length) { root.replaceChildren(window.MS.empty("No campaigns yet", "Create a campaign first, then tune its outbound machine here.")); return {}; }
  const sel = h("select", null, ...clients.map((c) => h("option", { value: c.id, text: c.name })));
  const body = h("div", { class: "stack" });
  root.replaceChildren(h("h2", { text: "Outbound tuning" }), field(null, "Campaign", sel), body);

  async function load(id) {
    const [v, g, ab, c] = await Promise.all([
      api("GET", `/api/clients/${id}/variants`), api("GET", `/api/deliverability/gap?clientId=${id}`),
      api("GET", `/api/deliverability/ab?clientId=${id}`), api("GET", "/api/clients")]);
    const cli = c.clients.find((x) => String(x.id) === String(id));

    const openerTa = h("textarea", { rows: "4", text: (v.openerVariants || []).join("\n"), placeholder: "One opener variant per line. 2+ lines = the A/B pool." });
    const fuWrap = h("div", { class: "stack" });
    for (let i = 0; i < (v.followupVariants || []).length; i++) {
      fuWrap.append(h("label", { text: "Follow-up " + (i + 1) + " variants (one per line)" }), h("textarea", { rows: "2", text: (v.followupVariants[i] || []).join("\n"), "data-fu": i }));
    }

    const gp = g.gap || {};
    const gapForm = h("div", { class: "grid2" });
    for (const [label, key, hint] of [["Min gap (minutes)", "minGapMin", "Between two outbound DMs. Never below 3."], ["Max gap (minutes)", "maxGapMin", "Ceiling for the human-like jitter."],
      ["Hourly burst cap", "hourlyBurst", "Outbound DMs allowed per clock hour."], ["Reply delay (minutes)", "replyDelayMin", "How long the AI sits on an inbound reply."],
      ["Reply jitter (minutes)", "replyDelayJitterMin", "Extra random hold on top of the reply delay."], ["Jitter %", "jitterPct", "Randomness of every gap (0-80)."]]) {
      const i = h("input", { type: "number", value: gp[key] ?? "", min: "0", max: "120" }); i.dataset.k = key;
      gapForm.append(h("div", null, h("label", { text: label }), i, h("p", { class: "hint small muted", text: hint })));
    }

    const save = guard(null, async () => {
      const opener = openerTa.value.split("\n").map((x) => x.trim()).filter(Boolean);
      const follow = [...fuWrap.querySelectorAll("textarea[data-fu]")].map((t) => t.value.split("\n").map((x) => x.trim()).filter(Boolean));
      await api("PUT", `/api/clients/${id}/variants`, { openerVariants: opener, followupVariants: follow });
      const patch = {}; for (const i of gapForm.querySelectorAll("input")) if (i.value !== "") patch[i.dataset.k] = Number(i.value);
      await api("PUT", "/api/deliverability/gap", { clientId: Number(id), ...patch });
      toast("Saved: variants, gap profile", "good");
      await load(id);
    });

    body.replaceChildren(
      h("div", { class: "card pad" },
        h("h3", { text: "A/B pools" }),
        h("label", { text: "Opener variants (one per line)" }), openerTa,
        h("p", { class: "muted small", text: "Each lead gets one variant, sticky per lead. The results table below shows which arm wins." }),
        fuWrap),
      h("div", { class: "card pad" }, h("h3", { text: "DM gap profile (deliverability pacing)" }), gapForm),
      h("div", { class: "row" }, h("button", { class: "btn primary", type: "button", onclick: save, text: "Save outbound settings" })),
      h("div", { class: "card pad" },
        h("h3", { text: "A/B results so far" }),
        (ab.arms || []).length ? h("table", { class: "tbl" },
          h("tr", null, h("th", { text: "Touch" }), h("th", { text: "Arm" }), h("th", { text: "Sent" }), h("th", { text: "Replies" }), h("th", { text: "Interested" }), h("th", { text: "Booked" }), h("th", { text: "Reply rate" })),
          ...ab.arms.map((a) => h("tr", null, h("td", { text: a.step === 0 ? "Opener" : "Follow-up " + a.step }), h("td", { text: "#" + (a.index + 1) }),
            h("td", { text: fmt(a.sent) }), h("td", { text: fmt(a.replies) }), h("td", { text: fmt(a.interested) }), h("td", { text: fmt(a.booked) }),
            h("td", { text: a.sent ? Math.round((a.replies / a.sent) * 100) + "%" : "-" }))))
          : h("p", { class: "muted small", text: "No A/B data yet. Add 2+ variants and approve some leads." })));
  }
  sel.addEventListener("change", () => load(sel.value));
  if (clients.length) load(clients[0].id);
  return {};
}

/* ================================================================ ACCOUNT TOOLS (bulk add + deliverability tests) */
async function accountTools(root) {
  const { h, api, guard, field, toast, ago, badge } = window.MS;
  const clients = (await api("GET", "/api/clients")).clients;
  const accounts = (await api("GET", "/api/accounts")).accounts;

  const ta = h("textarea", { rows: "5", placeholder: "usernames, comma or newline separated\n@one\ntwo, three" });
  const cliSel = h("select", null, ...clients.map((c) => h("option", { value: c.id, text: c.name })));
  const ageSel = h("select", null, h("option", { value: "young", text: "Young account" }), h("option", { value: "new", text: "New account" }), h("option", { value: "established", text: "Established account" }));
  const out = h("div", { class: "stack" });
  const run = guard(null, async () => {
    const r = await api("POST", "/api/accounts/bulk", { usernames: ta.value, clientId: Number(cliSel.value), igAge: ageSel.value });
    out.replaceChildren(
      h("p", null, h("b", { text: r.added + " added" }), r.skipped.length ? ", " + r.skipped.length + " skipped" : "", "."),
      ...r.pairingCodes.slice(0, 20).map((p) => h("div", { class: "row between" },
        h("code", { text: "@" + p.username }),
        h("button", { class: "btn sm ghost", type: "button", text: "Copy pairing code", onclick: () => window.MS.copyText(p.pairingCode, "Pairing code copied") }))),
      r.pairingCodes.length > 20 ? h("p", { class: "muted small", text: "(" + (r.pairingCodes.length - 20) + " more created)" }) : null,
      ...r.skipped.map((s) => h("p", { class: "muted small", text: "@" + s.username + ": " + s.why })));
    toast(r.added + " accounts created. Pair each browser with its code.", "good");
  });

  const accSel = h("select", null, ...accounts.map((a) => h("option", { value: a.id, text: a.label + " (@" + a.igUsername + ")" })));
  const testsEl = h("div", { class: "stack" });
  async function loadTests() {
    const r = await api("GET", "/api/deliverability/tests");
    testsEl.replaceChildren(...(r.tests.length ? r.tests.map((t) => h("div", { class: "card pad" },
      h("div", { class: "row between" },
        h("b", { text: t.name }),
        badge(t.status === "passed" ? "Passed" : t.status === "warn" ? "Warn" : t.status === "queued" ? "Queued" : t.status === "cancelled" ? "Cancelled" : "Failed",
          t.status === "passed" ? "good" : t.status === "warn" ? "warn" : t.status === "failed" ? "bad" : "")),
      h("p", { class: "small muted", text: t.account + " · " + (t.inbox ?? 0) + " checks passed / " + (t.spam ?? 0) + " flagged · " + ago(t.createdAt) }),
      ...t.results.map((c) => h("p", { class: "small", text: (c.ok ? "✓ " : "✗ ") + c.check + (c.detail ? " - " + c.detail : "") }))))
      : [h("p", { class: "muted", text: "No tests yet. Run one: it checks the profile loads, the DM box opens, stories and explore render - like an inbox-placement test for DMs." })]));
  }
  const runTest = guard(null, async () => {
    await api("POST", "/api/deliverability/run", { accountId: Number(accSel.value) });
    toast("Test queued - it runs the moment that browser checks in", "good");
    setTimeout(loadTests, 1500);
  });

  root.replaceChildren(
    h("h2", { text: "Account tools" }),
    h("div", { class: "grid2" },
      h("div", { class: "card pad" },
        h("h3", { text: "Bulk add sender accounts" }),
        ta, field(null, "Campaign", cliSel), field(null, "Account age", ageSel),
        h("button", { class: "btn primary", type: "button", onclick: run, text: "Create accounts" }),
        out),
      h("div", { class: "card pad" },
        h("h3", { text: "Deliverability tests" }),
        accounts.length ? h("div", { class: "stack" }, field(null, "Account", accSel),
          h("button", { class: "btn primary", type: "button", onclick: runTest, text: "Run new test" }), testsEl)
          : h("p", { class: "muted", text: "Add a sender account first." }))));
  loadTests();
  return {};
}

/* ================================================================ THE COPILOT ORB */
function mountOrb() {
  if (document.getElementById("orb")) return;
  const { h, api, guard, toast } = window.MS;
  const orb = h("button", { id: "orb", class: "orb", type: "button", "aria-label": "Ask the AI copilot", title: "AI copilot" });
  const panel = h("aside", { id: "orbPanel", class: "orb-panel", "aria-label": "AI copilot", hidden: true });
  const msgs = h("div", { class: "orb-msgs" });
  const input = h("input", { type: "text", placeholder: "Ask Maison AI…", "aria-label": "Message the copilot" });
  const chips = h("div", { class: "orb-chips" });

  function addMsg(who, text, extra) {
    const el = h("div", { class: "orb-msg " + who });
    el.append(h("div", { class: "orb-bubble", text }));
    if (extra) el.append(extra);
    msgs.append(el); msgs.scrollTop = msgs.scrollHeight;
    return el;
  }
  async function send(text) {
    const t = (text ?? input.value).trim(); if (!t) return;
    input.value = ""; addMsg("user", t);
    const hist = [...msgs.querySelectorAll(".orb-msg")].slice(-12).map((m) => ({ role: m.classList.contains("user") ? "user" : "assistant", content: (m.querySelector(".orb-bubble") || {}).textContent || "" }));
    addMsg("bot", "…");
    try {
      const r = await api("POST", "/api/copilot/chat", { messages: hist });
      msgs.lastChild.remove();
      addMsg("bot", r.say);
      const props = r.proposals || [];
      if (props.length) {
        const row = h("div", { class: "orb-actions" });
        for (const p of props.slice(0, 3)) {
          row.append(h("button", { class: "btn sm primary", type: "button", text: "Confirm: " + String(p.action).replace(/_/g, " "), onclick: guard(null, async () => {
            try {
              const c = await api("POST", "/api/copilot/confirm", p);
              addMsg("bot", c.error ? "Could not: " + c.error : "Done: " + String(p.action).replace(/_/g, " "));
            } catch (e) { addMsg("bot", "Could not: " + e.message); }
            row.remove();
          }) }));
          row.append(h("button", { class: "btn sm ghost", type: "button", text: "Dismiss", onclick: () => row.remove() }));
        }
        addMsg("bot", (props.map((p) => p.why || p.action).join("; ") || "").slice(0, 200), row);
      }
    } catch (e) { msgs.lastChild.remove(); addMsg("bot", "The copilot is offline: " + e.message); }
  }

  chips.replaceChildren(
    ...["How can I improve my campaign?", "List all active DM openers", "AI system status", "How is this campaign performing?"]
      .map((c) => h("button", { class: "orb-chip", type: "button", text: c, onclick: () => send(c) })));
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); send(); } });
  const sendBtn = h("button", { class: "btn primary sm", type: "button", "aria-label": "Send", onclick: () => send(), text: "↑" });
  panel.append(msgs, chips, h("div", { class: "orb-compose" }, input, sendBtn));
  orb.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    if (!panel.hidden) { input.focus(); if (!msgs.children.length) addMsg("bot", "How can I help?"); }
  });
  document.body.append(orb, panel);
}
const orbTimer = setInterval(() => { const app = document.getElementById("app"); if (app && !app.hidden && window.MS) { mountOrb(); clearInterval(orbTimer); } }, 1200);

/* register the views (MS exists by the time app.js runs go(), but be safe) */
function reg() { const MS = window.MS; if (!MS || !MS.VIEWS) return setTimeout(reg, 300);
  MS.VIEWS.outbound = outbound; MS.VIEWS.accountTools = accountTools; }
reg();
})();
