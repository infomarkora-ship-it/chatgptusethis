/* Maison One v5.1: two new pages the 60-feature build left API-only:
     - Voice clips: upload, name, assign to conversation steps, AI suggestion + approval,
       the once-per-lead send log and the failure list with the text version ready to send.
     - Feature controls: every v5/v5.1 setting that previously could only be changed by an API call,
       campaign level (routing, guards, budget, waterfall, inbound policy, notifications) and
       workspace level (extension version floor, token pricing, competitor watch, DNC, AI audits).
   Pure addition: no existing page, route or view was touched. Same rules as the rest of the UI:
   no framework, no innerHTML, everything untrusted goes through textContent. */
(() => {
"use strict";
const { h, api, fmt, badge, empty, field, sw, guard, toast, day, ico, campaignOptions, S } = window.MS;
const $ = (s, r = document) => (r || document).querySelector(s);
const MS = window.MS;

/* ---------------------------------------------------------------- Voice clips */
async function viewVoice(rootEl) {
  const box = h("div"); rootEl.append(box);
  let d = null, clientId = String(S.clientId || (S.clients && S.clients[0] && S.clients[0].id) || "");
  const pick = h("select", { id: "vClient", "aria-label": "Campaign" }, campaignOptions(clientId, false));
  pick.value = clientId;
  pick.addEventListener("change", () => { clientId = pick.value; load(); });

  const msg = h("p", { class: "msg small", role: "status" });
  const note = (text, good) => { msg.className = good ? "msg small good" : "msg small err"; msg.textContent = text; };

  async function load() {
    if (!S.clients || !S.clients.length) { try { S.clients = (await api("GET", "/api/clients")).clients; pick.replaceChildren(...campaignOptions(clientId, false)); pick.value = clientId; } catch { /* the picker stays as it is */ } }
    if (!clientId) { box.replaceChildren(empty("No campaign yet", "Create a campaign first, then come back to give it a voice.")); return; }
    d = await api("GET", "/api/voice-clips?clientId=" + encodeURIComponent(clientId));
    draw();
    drawSuggestion();   // v6.2 fix: fill the suggestion card after d exists (it used to run while d was still null and crashed the page)
  }

  const secsOf = (c) => (c.durationMs ? (c.durationMs / 1000).toFixed(1) + "s" : "?");
  const clipRow = (c) => {
    const stepSel = h("select", { "aria-label": `Use ${c.name} for step` },
      h("option", { value: "", text: "Not assigned" }),
      ...d.steps.map((s) => h("option", { value: s, text: d.stepLabels[s], selected: d.map.steps[s] === c.id ? true : null })));
    stepSel.value = Object.entries(d.map.steps).find(([, id]) => id === c.id)?.[0] || "";
    stepSel.addEventListener("change", guard(stepSel, async () => {
      await api("POST", "/api/voice-clips/assign", { clientId: Number(clientId), step: stepSel.value, clipId: stepSel.value ? c.id : null });
      note(`"${c.name}" is now ${stepSel.value ? "the " + stepSel.value + " clip" : "unassigned"}.`, true); await load();
    }));
    const del = h("button", { class: "btn sm danger", type: "button", text: "Delete" });
    del.onclick = guard(del, async () => {
      if (!confirm(`Delete the clip "${c.name}"? Leads that already received it keep it; nothing else is affected.`)) return;
      await api("DELETE", "/api/voice-clips/" + c.id); note("Clip deleted.", true); await load();
    });
    return h("tr", null, h("td", null, h("b", { text: c.name })), h("td", { class: "muted small", text: `${secsOf(c)} · ${Math.max(1, Math.round(c.bytes / 1024))}KB · ${c.mime}` }),
      h("td", null, stepSel), h("td", null, del));
  };

  const nameIn = h("input", { id: "vName", placeholder: "Name it, e.g. intro, follow-up, booking" });
  const fileIn = h("input", { id: "vFile", type: "file", accept: "audio/*,.ogg,.oga,.opus,.webm,.m4a,.mp3,.wav" });
  const upBtn = h("button", { class: "btn primary", type: "button", text: "Upload clip" });
  upBtn.onclick = guard(upBtn, async () => {
    const f = fileIn.files && fileIn.files[0];
    if (!f) throw new Error("Pick an audio file first.");
    if (f.size > 1_100_000) throw new Error("That file is over the 1.5MB limit. Trim it to a short voice note.");
    const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(new Error("The file could not be read.")); r.readAsDataURL(f); });
    let durationMs = 0;
    try {
      durationMs = await new Promise((res) => {
        const a = new Audio(); const url = URL.createObjectURL(f);
        const done = (v) => { URL.revokeObjectURL(url); res(v); };
        a.onloadedmetadata = () => done(Number.isFinite(a.duration) ? Math.round(a.duration * 1000) : 0);
        a.onerror = () => done(0);
        a.src = url; setTimeout(() => done(0), 4000);
      });
    } catch { durationMs = 0; }
    const name = nameIn.value.trim() || f.name.replace(/\.[^.]+$/, "");
    await api("POST", "/api/voice-clips", { clientId: Number(clientId), name, mime: f.type || "audio/ogg", dataB64: dataUrl.split(",")[1] || "", durationMs });
    nameIn.value = ""; fileIn.value = "";
    note(`"${name}" uploaded. Assign it to a step below, or let the AI suggest where it fits.`, true);
    await load();
  });

  const enabledSw = () => {
    const el = sw("vEnabled", "Voice notes on", "Tasks for an assigned step carry the clip: the browser presses the mic, the saved clip replaces the recording at upload time. One clip per lead, ever. If it cannot be verified, the lead is flagged with the text version ready.", d.map.enabled);
    el.querySelector("input").addEventListener("change", guard(el, async () => {
      await api("PUT", "/api/voice-clips/map", { clientId: Number(clientId), enabled: el.querySelector("input").checked });
      note(el.querySelector("input").checked ? "Voice notes are on for this campaign." : "Voice notes are off: everything goes out as text.", true);
      await load();
    }));
    return el;
  };
  const stepSelRow = (s) => {
    const sel = h("select", { id: "vStep_" + s, "aria-label": d.stepLabels[s] },
      h("option", { value: "", text: "No clip for this step (plain text)" }),
      ...d.clips.map((c) => h("option", { value: c.id, text: `${c.name} (${secsOf(c)})`, selected: d.map.steps[s] === c.id ? true : null })));
    sel.value = d.map.steps[s] || "";
    sel.addEventListener("change", guard(sel, async () => {
      await api("POST", "/api/voice-clips/assign", { clientId: Number(clientId), step: s, clipId: sel.value ? Number(sel.value) : null });
      note(`${d.stepLabels[s]}: ${sel.value ? "will carry the clip" : "stays plain text"}.`, true); await load();
    }));
    return field("vStep_" + s, d.stepLabels[s], sel, s === "opener" ? "Cold openers and story-first openers." : s === "followup" ? "Every follow-up in the sequence." : s === "booking" ? "Appointment reminders and booking confirmations." : "The one gentle check-back after a snooze.");
  };

  const sugBtn = h("button", { class: "btn", type: "button", text: "Suggest a mapping with AI" });
  const sugBox = h("div");
  const drawSuggestion = () => {
    if (!d || !d.suggestion) { sugBox.replaceChildren(h("p", { class: "muted small", text: "No suggestion yet. The AI looks at your clip names and the campaign's words and proposes which clip fits which step; nothing changes until you approve it." })); return; }   // v6.2 fix: also handle d === null
    const s = d.suggestion;
    sugBox.replaceChildren(h("div", { class: "stack sm" },
      h("p", { class: "small muted", text: `Proposed ${s.at ? day(s.at) : ""} (${s.by === "ai" ? "by the AI" : "by name matching"}). Nothing applied yet.` }),
      ...d.steps.map((st) => { const id = s.steps[st]; const c = d.clips.find((x) => x.id === id);
        return h("p", { class: "small" }, h("b", { text: d.stepLabels[st] + ": " }), c ? c.name : "leave empty", s.why && s.why[st] ? h("span", { class: "muted", text: ` (${s.why[st]})` }) : null); }),
      (() => { const ap = h("button", { class: "btn primary sm", type: "button", text: "Approve and apply" });
        ap.onclick = guard(ap, async () => { await api("POST", "/api/voice-clips/suggest/apply", { clientId: Number(clientId) }); note("Suggestion applied. Toggle voice on when you are ready.", true); await load(); }); return ap; })()));
  };
  sugBtn.onclick = guard(sugBtn, async () => {
    if (!d.clips.length) throw new Error("Upload at least one clip first.");
    const r = await api("POST", "/api/voice-clips/suggest", { clientId: Number(clientId) });
    d.suggestion = r.suggestion; note("Suggestion ready: review it and approve when it looks right.", true); drawSuggestion();
  });

  const sendRow = (s) => {
    const ok = !!s.verified, fail = !ok && !/text_fallback/.test(s.result || "");
    const retry = fail && s.task_id ? (() => { const b = h("button", { class: "btn sm", type: "button", text: "Send as text instead" });
      b.onclick = guard(b, async () => { await api("POST", `/api/voice-clips/fails/${s.task_id}/retry-text`); note("The text version is back in the queue.", true); await load(); }); return b; })() : null;
    return h("tr", null,
      h("td", null, h("b", { text: s.username ? "@" + s.username : "lead #" + s.lead_id })),
      h("td", { class: "muted small", text: s.clip_name || "" }),
      h("td", { class: "muted small", text: s.step }),
      h("td", null, ok ? badge("verified", "good", true) : fail ? badge(s.result || "unverified", "bad", true) : badge(s.result || "text queued", "warn", true)),
      h("td", { class: "muted small", text: day(s.at) }),
      h("td", null, fail ? retry : null));
  };
  const failRow = (f) => {
    const retry = (() => { const b = h("button", { class: "btn sm primary", type: "button", text: "Send as text instead" });
      b.onclick = guard(b, async () => { await api("POST", `/api/voice-clips/fails/${f.taskId}/retry-text`); note("The text version is back in the queue.", true); await load(); }); return b; })();
    return h("div", { class: "alert warn", style: "padding:.5rem .7rem" },
      h("div", { class: "grow" },
        h("b", { class: "small", text: `${f.username ? "@" + f.username : "lead #" + f.leadId}: the ${f.step} clip ${f.result === "voice_ok" ? "could not be verified" : "did not send"}` }),
        h("div", { class: "small muted", text: `Reason: ${f.result || "unknown"}. The text version is ready: "${f.text || "(no text on this task)"}"` })),
      retry);
  };

  function draw() {
    box.replaceChildren(
      h("div", { class: "page-head" }, h("div", null,
        h("h2", { text: "Voice clips" }),
        h("p", { text: "Upload a few short clips, name them, and pick which step of a conversation uses which clip (or let the AI suggest it and you approve). The browser presses Instagram's mic like a person, and your saved clip replaces the recording at upload time. One clip per lead, and every send is verified: what fails is flagged here with the text version ready to go instead." })),
        h("div", { class: "actions" }, pick, (() => { const r = h("button", { class: "btn", type: "button", text: "Refresh" }); r.onclick = guard(r, async () => load()); return r; })())),
      msg,
      h("div", { class: "grid two" },
        h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "Voice for this campaign" }), badge(d.map.enabled ? "On" : "Off", d.map.enabled ? "good" : "off", true)),
          enabledSw(), ...d.steps.map(stepSelRow),
          h("p", { class: "hint", text: "With voice off, or a step without a clip, every message goes out as typed text exactly like before. A lead that already received a clip never gets a second one." })),
        h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "Your clips" })),
          d.clips.length ? h("table", { class: "table", style: "width:100%" },
            h("thead", null, h("tr", null, h("th", { text: "Clip" }), h("th", { text: "Details" }), h("th", { text: "Used for" }), h("th", { text: "" }))),
            h("tbody", null, ...d.clips.map(clipRow))) : h("p", { class: "muted small", text: "No clips yet. Keep them short (a few seconds) and name them for the step they fit: intro, follow-up, booking." }),
          h("h3", { text: "Upload a clip" }), field("vName", "Clip name", nameIn), field("vFile", "Audio file (up to 1.5MB)", fileIn, "Ogg/Opus, WebM, M4A or MP3: whatever your phone or recorder exports."),
          h("div", { class: "row" }, upBtn))),
      h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "AI suggestion" }), badge(d.suggestion ? "Ready to review" : "None yet", d.suggestion ? "info" : "off", true)),
        h("div", { class: "row" }, sugBtn), sugBox),
      h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "Sends, verifications and failures" }),
          badge(`${d.usage.verifiedCount} verified`, "good", true), badge(`${d.usage.failedCount} flagged`, d.usage.failedCount ? "warn" : "off", true)),
        d.usage.fails.length ? h("div", { class: "stack sm" }, ...d.usage.fails.slice(0, 12).map(failRow)) : h("p", { class: "muted small", text: "No failures waiting. When a clip cannot be sent or cannot be verified, it shows up here with the text version of that exact message, one click from going out as text." }),
        d.usage.sends.length ? h("table", { class: "table", style: "width:100%" },
          h("thead", null, h("tr", null, h("th", { text: "Lead" }), h("th", { text: "Clip" }), h("th", { text: "Step" }), h("th", { text: "Verdict" }), h("th", { text: "When" }), h("th", { text: "" }))),
          h("tbody", null, ...d.usage.sends.slice(0, 25).map(sendRow))) : h("p", { class: "muted small", text: "No voice sends yet." }),
        h("p", { class: "hint", text: "Honest by design: a send only counts as verified when the upload was confirmed or the audio is visible in the thread. Everything else is flagged, never guessed." })));
  }

  await load().catch((e) => { box.replaceChildren(empty("Voice clips could not load", e.message)); });
  return {};
}

/* ---------------------------------------------------------------- Feature controls */
async function viewFeatures(rootEl) {
  const box = h("div"); rootEl.append(box);
  const msg = h("p", { class: "msg small", role: "status" });
  const note = (text, good) => { msg.className = good ? "msg small good" : "msg small err"; msg.textContent = text; };
  const [st, auditsR] = await Promise.all([api("GET", "/api/settings"), api("GET", "/api/audits").catch(() => ({ audits: [] }))]);
  let clients = [], clientId = String(S.clientId || (S.clients && S.clients[0] && S.clients[0].id) || "");
  let cur = null, comps = [], dncRows = [];

  const pick = h("select", { id: "fcClient", "aria-label": "Campaign" });
  pick.addEventListener("change", () => { clientId = pick.value; loadClient(); });

  async function loadClient() {
    cur = clients.find((c) => String(c.id) === String(clientId)) || null;
    comps = clientId ? (await api("GET", "/api/competitors?clientId=" + encodeURIComponent(clientId)).catch(() => ({ names: [] }))).names : [];
    drawCampaign();
  }

  /* ---- campaign-level form ---- */
  const numIn = (id, v, min, max, step) => { const el = h("input", { id, type: "number", min, max, ...(step ? { step } : {}) }); el.value = v; return el; };
  const txtIn = (id, v, ph) => { const el = h("input", { id, placeholder: ph || "" }); el.value = v; return el; };
  const areaIn = (id, v, rows) => { const el = h("textarea", { id, rows, spellcheck: "false" }); el.value = v; return el; };
  const wf = () => (cur && cur.waterfall) || {};

  function drawCampaign() {
    const c = cur;
    // v6.2 fix: query inside `box`, not the document — on first draw `box` is still a detached
    // fragment, so document.querySelector returned null and the page crashed on replaceChildren.
    if (!c) { box.querySelector("#fcCampaignCard").replaceChildren(h("p", { class: "muted", text: "Create a campaign first." })); return; }
    const els = {
      tokenBudget: numIn("fTok", c.tokenBudget || 0, 0, 100_000_000, 1000),
      dupGuardDays: numIn("fDup", c.dupGuardDays ?? 30, 0, 365),
      reimportCooldownDays: numIn("fRe", c.reimportCooldownDays ?? 60, 0, 3650),
      replyRateFloor: numIn("fRrf", c.replyRateFloor ?? 0.08, 0, 1, 0.01),
      hourlyIpBurst: numIn("fIpb", c.hourlyIpBurst ?? 12, 1, 500),
      openerFatigueCap: numIn("fOfc", c.openerFatigueCap ?? 30, 1, 1000),
      openerMode: (() => { const s = h("select", { id: "fOm" }, h("option", { value: "dm", text: "DM first (default)" }), h("option", { value: "story_first", text: "Story reply first, then the DM" })); s.value = c.openerMode || "dm"; return s; })(),
      seenWaitH: numIn("fSw", (wf().seenWaitH ?? 48), 1, 720),
      slaMinutes: numIn("fSla", c.slaMinutes ?? 60, 1, 10080),
      pricingPolicy: areaIn("fPp", c.pricingPolicy || "", 3),
      qhStart: numIn("fQh1", (c.replyQuietHours || {}).start ?? 22, 0, 23),
      qhEnd: numIn("fQh2", (c.replyQuietHours || {}).end ?? 8, 0, 24),
      hookUrl: txtIn("fWu", (c.notifWebhook || {}).url || "", "https://your-hook.example/maison"),
      hookSecret: txtIn("fWs", (c.notifWebhook || {}).secret || "", "shared secret (sent as x-maison-signature)"),
      hookPrio: (() => { const s = h("select", { id: "fWp" }, ...["info", "warn", "good", "bad", "high"].map((p) => h("option", { value: p, text: p }))); s.value = (c.notifWebhook || {}).minPriority || "info"; return s; })(),
      tgChat: txtIn("fTc", (c.telegram || {}).chatId || "", "Telegram chat id, e.g. 123456789"),
      tgToken: txtIn("fTt", (c.telegram || {}).botToken || "", "bot token from @BotFather"),
      tgPrio: (() => { const s = h("select", { id: "fTp" }, ...["info", "warn", "good", "bad", "high"].map((p) => h("option", { value: p, text: p }))); s.value = (c.telegram || {}).minPriority || "info"; return s; })()
    };
    const swEl = (id, title, sub, on) => { const el = sw(id, title, sub, !!on); return el; };
    const switches = {
      emailFallback: swEl("fEf", "Email fallback", "A lead we cannot DM who has an email on file gets an email draft for you to send.", c.emailFallback),
      skipIfSeen: swEl("fWf", "Skip follow-ups they read but ignored", "After the wait hours below, a read-no-reply follow-up is skipped (or switches angle once).", wf().skipIfSeen),
      angleChange: swEl("fWa", "One alternate angle before standing down", "The skipped follow-up is replaced once with a different-angle version if the step has more than one variant.", wf().angleChange),
      linkAttribution: swEl("fWl", "Attribute booking links", "Booking-origin links carry utm params for the campaign, variant and sender.", wf().linkAttribution),
      autoBook: swEl("fAb", "Book appointments automatically", "When the conversation locks a time, it lands on the calendar by itself.", c.autoBook),
      aiToneAdapt: swEl("fTa", "Sentiment-aware tone", "A frustrated lead gets a calmer, shorter tone; two in a row page a human.", c.aiToneAdapt),
      qhEnabled: swEl("fQh0", "Hold non-urgent replies outside the window", "Interested, booked and question replies always go at once; the rest wait for the morning window.", (c.replyQuietHours || {}).enabled)
    };
    const save = h("button", { class: "btn primary", type: "button", text: "Save campaign controls" });
    save.onclick = guard(save, async () => {
      const body = {
        tokenBudget: Number(els.tokenBudget.value) || 0, dupGuardDays: Number(els.dupGuardDays.value) || 0,
        reimportCooldownDays: Number(els.reimportCooldownDays.value) || 0, replyRateFloor: Number(els.replyRateFloor.value) || 0,
        hourlyIpBurst: Number(els.hourlyIpBurst.value) || 12, openerFatigueCap: Number(els.openerFatigueCap.value) || 30,
        openerMode: els.openerMode.value, slaMinutes: Number(els.slaMinutes.value) || 60,
        pricingPolicy: els.pricingPolicy.value, emailFallback: switches.emailFallback.querySelector("input").checked,
        autoBook: switches.autoBook.querySelector("input").checked, aiToneAdapt: switches.aiToneAdapt.querySelector("input").checked,
        waterfall: { skipIfSeen: switches.skipIfSeen.querySelector("input").checked, angleChange: switches.angleChange.querySelector("input").checked, linkAttribution: switches.linkAttribution.querySelector("input").checked, seenWaitH: Number(els.seenWaitH.value) || 48 },
        replyQuietHours: { enabled: switches.qhEnabled.querySelector("input").checked, start: Number(els.qhStart.value) || 0, end: Number(els.qhEnd.value) || 0 },
        notifWebhook: { url: els.hookUrl.value.trim(), secret: els.hookSecret.value.trim(), minPriority: els.hookPrio.value },
        telegram: { chatId: els.tgChat.value.trim(), botToken: els.tgToken.value.trim(), minPriority: els.tgPrio.value }
      };
      await api("PATCH", "/api/clients/" + c.id, body);
      note(`Saved. "${c.name}" picked it up already.`, true);
      clients = (await api("GET", "/api/clients")).clients; cur = clients.find((x) => String(x.id) === String(clientId));
    });
    const pausedBlock = c.pausedOutbound ? h("div", { class: "alert warn", style: "padding:.5rem .7rem" },
      h("div", { class: "grow" }, h("b", { class: "small", text: "Outbound is paused" + (c.pauseReason ? `: ${c.pauseReason}` : "") }),
        h("div", { class: "small muted", text: "Replies still flow. Cold outreach resumes when you resume it." })),
      (() => { const b = h("button", { class: "btn sm primary", type: "button", text: "Resume outbound" });
        b.onclick = guard(b, async () => { await api("PATCH", "/api/clients/" + c.id, { pausedOutbound: false }); note("Outbound resumed.", true); clients = (await api("GET", "/api/clients")).clients; cur = clients.find((x) => String(x.id) === String(clientId)); drawCampaign(); }); return b; })()) : null;
    const testPush = h("button", { class: "btn sm", type: "button", text: "Send a test notification" });
    testPush.onclick = guard(testPush, async () => { const r = await api("POST", "/api/notifications/test", { clientId: Number(c.id) }); note("Test pushed: " + JSON.stringify(r).slice(0, 140), true); });

    box.querySelector("#fcCampaignCard").replaceChildren(
      h("div", { class: "card-head" }, h("h2", { text: `Campaign controls: ${c.name}` }), badge(c.pausedOutbound ? "Outbound paused" : "Outbound running", c.pausedOutbound ? "warn" : "good", true)),
      pausedBlock,
      h("h3", { text: "Outbound safety and pacing" }),
      field("fTok", "AI token budget per day, this campaign (tokens; 0 = no campaign cap)", els.tokenBudget, "When the ledger passes this, AI drafting for the campaign stands down and threads wait for a human instead. Replies, triage, openers and supervisor calls all count."),
      field("fDup", "Cross-account duplicate guard (days)", els.dupGuardDays, "A username any other sender contacted within this window is skipped, not messaged twice."),
      field("fRe", "Re-import cooling (days)", els.reimportCooldownDays, "A re-imported username contacted within this window anywhere in the workspace waits instead of being re-messaged."),
      field("fRrf", "Reply-rate floor (0 to 1)", els.replyRateFloor, "If the last 40 sends fall under this rate, outbound pauses itself and pings you."),
      field("fIpb", "Hourly burst cap per IP (sends)", els.hourlyIpBurst, "Several browsers on one IP share this ceiling, on top of every account's own cap."),
      field("fOfc", "Opener fatigue cap (same opening in 7 days)", els.openerFatigueCap, "Above this, openers rotate to a less-used variant instead of repeating."),
      field("fOm", "First touch style", els.openerMode),
      h("h3", { text: "Follow-up waterfall" }), switches.skipIfSeen, switches.angleChange, switches.linkAttribution,
      field("fSw", "Seen-but-ignored wait (hours)", els.seenWaitH),
      field("fEf", "", switches.emailFallback),
      h("h3", { text: "Inbound policy" }), switches.autoBook, switches.aiToneAdapt,
      field("fSla", "Handoff reminder (minutes to first nudge)", els.slaMinutes),
      field("fPp", "Pricing policy (the AI may never promise against it)", els.pricingPolicy, "Rides into every draft; a draft that discounts anyway is handed to a human, not sent."),
      switches.qhEnabled, h("div", { class: "field-row" }, field("fQh1", "Quiet from (hour)", els.qhStart), field("fQh2", "Quiet until (hour)", els.qhEnd)),
      h("h3", { text: "Push notifications" }),
      field("fWu", "Webhook URL", els.hookUrl), field("fWs", "Webhook secret", els.hookSecret), field("fWp", "Webhook minimum priority", els.hookPrio),
      field("fTc", "Telegram chat id", els.tgChat), field("fTt", "Telegram bot token", els.tgToken), field("fTp", "Telegram minimum priority", els.tgPrio),
      h("div", { class: "row" }, save, testPush));
  }

  /* ---- competitor watch (per campaign) ---- */
  const compArea = areaIn("fComp", "", 3);
  const compSave = h("button", { class: "btn", type: "button", text: "Save competitor list" });
  compSave.onclick = guard(compSave, async () => {
    if (!clientId) throw new Error("Pick a campaign first.");
    await api("PUT", "/api/competitors", { clientId: Number(clientId), names: compArea.value.split("\n").map((x) => x.trim()).filter(Boolean) });
    note("Competitor list saved. Inbound mentions are tagged from now on.", true);
  });

  /* ---- global controls ---- */
  const minVer = txtIn("fMin", st.minExtVersion || "", "e.g. 7.1.0, empty = not enforced");
  const minSave = h("button", { class: "btn", type: "button", text: "Save version floor" });
  minSave.onclick = guard(minSave, async () => { await api("PUT", "/api/settings", { minExtVersion: minVer.value.trim() }); note("Version floor saved. Older extensions keep tests and replies but lose outbound until they update.", true); });
  const pIn = st.tokenPrice || {};
  const priceInputs = { input: numIn("fPi", pIn.input ?? 0.8, 0, 1000, 0.01), output: numIn("fPo", pIn.output ?? 4.0, 0, 1000, 0.01), readMul: numIn("fPr", pIn.readMul ?? 0.1, 0, 10, 0.01), writeMul: numIn("fPw", pIn.writeMul ?? 1.25, 0, 10, 0.01) };
  const priceSave = h("button", { class: "btn", type: "button", text: "Save token prices" });
  priceSave.onclick = guard(priceSave, async () => {
    await api("PUT", "/api/settings", { tokenPrice: { input: Number(priceInputs.input.value), output: Number(priceInputs.output.value), readMul: Number(priceInputs.readMul.value), writeMul: Number(priceInputs.writeMul.value) } });
    note("Prices saved. Cost per booked call now reflects them.", true);
  });

  /* ---- DNC ---- */
  const dncUser = txtIn("fDnu", "", "username, no @");
  const dncReason = txtIn("fDnr", "", "why (optional)");
  const dncAdd = h("button", { class: "btn", type: "button", text: "Add to do-not-contact" });
  const dncList = h("div", { class: "stack sm" });
  const drawDnc = () => {
    dncList.replaceChildren(...(dncRows.length ? dncRows.map((r) => h("div", { class: "row", style: "justify-content:space-between" },
      h("span", { class: "small" }, h("b", { text: "@" + r.username }), r.reason ? h("span", { class: "muted small", text: ` (${r.reason})` }) : null),
      (() => { const b = h("button", { class: "btn sm ghost", type: "button", text: "Remove" });
        b.onclick = guard(b, async () => { await api("DELETE", "/api/dnc/" + encodeURIComponent(r.username)); dncRows = (await api("GET", "/api/dnc")).entries; drawDnc(); }); return b; })())) : [h("p", { class: "muted small", text: "Empty. Nobody is on the global do-not-contact list." })]));
  };
  dncAdd.onclick = guard(dncAdd, async () => {
    await api("POST", "/api/dnc", { username: dncUser.value.trim(), reason: dncReason.value.trim() });
    dncUser.value = ""; dncReason.value = "";
    dncRows = (await api("GET", "/api/dnc")).entries; drawDnc(); note("Added. Import, approval and serve time all check this list.", true);
  });

  /* ---- audits ---- */
  const auditBox = h("div", { class: "stack sm" });
  const runAudit = h("button", { class: "btn", type: "button", text: "Run an audit now" });
  const drawAudits = (rows) => {
    auditBox.replaceChildren(...(rows.length ? rows.slice(0, 5).map((a) => h("details", null,
      h("summary", null, h("b", { text: `${a.clientName || "Campaign"}: ${a.summary || "audit"}` }), h("span", { class: "muted small", text: ` ${day(a.at)}${a.applied ? " (changes applied)" : ""}` })),
      h("div", { class: "stack sm", style: "padding:.5rem 0" },
        ...(a.findings || []).slice(0, 6).map((f) => h("p", { class: "small" }, h("b", { text: f.title }), h("span", { class: "muted", text: ` ${f.detail || ""}` }))),
        ...(a.changes || []).length ? (a.changes || []).map((ch) => h("div", { class: "row", style: "justify-content:space-between" },
          h("span", { class: "small" }, h("b", { text: String(ch.field) }), h("span", { class: "muted", text: ` ${JSON.stringify(ch.from)} to ${JSON.stringify(ch.to)}: ${ch.why || ""}` })),
          a.applied ? badge("applied", "good", true) : (() => { const b = h("button", { class: "btn sm", type: "button", text: "Apply" });
            b.onclick = guard(b, async () => { await api("POST", `/api/audits/${a.id}/apply`); note("Audit change applied.", true); const r = await api("GET", "/api/audits"); drawAudits(r.audits); }); return b; })())) : [h("p", { class: "muted small", text: "No change suggestions in this audit." })]))) : [h("p", { class: "muted small", text: "No audits yet. One runs weekly by itself; you can also run one now for the campaign picked above." })]));
  };
  runAudit.onclick = guard(runAudit, async () => {
    if (!clientId) throw new Error("Pick a campaign first.");
    await api("POST", "/api/audits/run", { clientId: Number(clientId) });
    const r = await api("GET", "/api/audits?clientId=" + encodeURIComponent(clientId)); drawAudits(r.audits);
    note("Audit done. Review the findings; suggested changes apply only when you press Apply.", true);
  });

  function draw() {
    pick.replaceChildren(...campaignOptions(clientId, false));
    pick.value = clientId;
    box.replaceChildren(
      h("div", { class: "page-head" }, h("div", null,
        h("h2", { text: "Feature controls" }),
        h("p", { text: "Every dial the engine reads, in one place: outbound safety, the follow-up waterfall, inbound policy, push notifications, the AI budget, competitor watch, the do-not-contact list and the weekly audit. Changing something here is the same call the engine itself uses." })),
        h("div", { class: "actions" }, pick)),
      msg,
      h("section", { class: "card", id: "fcCampaignCard" }, h("p", { class: "muted", text: "Loading campaign controls..." })),
      h("div", { class: "grid two" },
        h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "Competitor watch (per campaign)" })),
          field("fComp", "Competitor names (one per line)", compArea, "When a lead names one of these in a message, the mention is tagged on the lead and counted for insights."),
          h("div", { class: "row" }, compSave)),
        h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "Workspace controls" })),
          h("dl", { class: "facts" }, h("dt", { text: "Global AI cap" }), h("dd", { class: "num", text: `${fmt(st.haiku.usedToday)} of ${fmt(st.haiku.dailyCap)} tokens today (from HAIKU_DAILY_TOKEN_CAP)` }),
            h("dt", { text: "AI in use" }), h("dd", { text: `${st.haiku.provider} · ${st.haiku.model}` })),
          field("fMin", "Minimum extension version (empty = not enforced)", minVer, "An older browser keeps tests, replies and results, but outbound sending is held until it updates."),
          h("div", { class: "row" }, minSave),
          h("h3", { text: "Token pricing (USD per 1M tokens)" }),
          h("div", { class: "field-row" }, field("fPi", "Input", priceInputs.input), field("fPo", "Output", priceInputs.output), field("fPr", "Cache read (x input)", priceInputs.readMul), field("fPw", "Cache write (x input)", priceInputs.writeMul)),
          h("div", { class: "row" }, priceSave),
          h("p", { class: "hint", text: "These price the cost-per-booked stat. Cache reads and writes are billed by the provider too, so they are counted and priced instead of being ignored." }))),
      h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "Global do-not-contact list" })),
        h("div", { class: "field-row" }, field("fDnu", "Username", dncUser), field("fDnr", "Reason", dncReason), h("div", null, dncAdd)),
        dncList),
      h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: "Weekly AI campaign audit" })),
        h("p", { class: "muted small", text: "The audit reads the picked campaign's week and proposes small, safe changes (tone, daily cap, DM gaps). Nothing applies by itself." }),
        h("div", { class: "row" }, runAudit), auditBox));
    drawCampaign();
  }

  dncRows = (await api("GET", "/api/dnc").catch(() => ({ entries: [] }))).entries;
  clients = (S.clients && S.clients.length ? S.clients : (await api("GET", "/api/clients")).clients);
  drawAudits(auditsR.audits);
  drawDnc();
  draw();
  await loadClient();
  return {};
}

(function reg() { const M = window.MS; if (!M || !M.VIEWS) return setTimeout(reg, 250); M.VIEWS.voice = viewVoice; M.VIEWS.features = viewFeatures; })();
})();
