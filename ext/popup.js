const $ = (id) => document.getElementById(id);
const P = Shared;
const MIN = 60_000;                                              // v7 feature 11: the stats math uses it
if (innerWidth > 700) document.body.classList.add("full");
try { $("ver").textContent = "v" + (chrome.runtime.getManifest ? chrome.runtime.getManifest().version : "6.6.2"); } catch { /* manifest unavailable */ }

const STAGE_LABELS = { new: "Ready", contacted: "Contacted", awaiting_reply: "Awaiting reply", replied: "Replied", interested: "Interested", high_intent: "High intent", qualified_opportunity: "Opportunity", booking_pending: "Booking pending", booked: "Booked", meeting_completed: "Meeting done", proposal: "Proposal", won: "Won", lost: "Lost", customer: "Customer", cold: "No response", do_not_contact: "Do not contact" };
const stageLabel = (s) => STAGE_LABELS[s] || (s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ") : "Unknown");
const when = (ms) => (ms ? new Date(ms).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : "");

function announce(msg) { const l = $("live"); l.textContent = ""; setTimeout(() => { l.textContent = msg; }, 60); }
function setMsg(id, text, kind) { const m = $(id); m.textContent = text; m.className = "msg" + (kind ? " " + kind : ""); }

/* ---------------- tabs (arrow keys, Home, End) ---------------- */
const allTabs = [...document.querySelectorAll('[role="tab"]')];
function selectTab(t, focus) {
  allTabs.forEach((x) => { const on = x === t; x.setAttribute("aria-selected", String(on)); x.tabIndex = on ? 0 : -1; $(x.getAttribute("aria-controls")).hidden = !on; });
  if (focus) t.focus();
}
allTabs.forEach((t) => {
  t.addEventListener("click", () => selectTab(t));
  t.addEventListener("keydown", (e) => {
    const i = allTabs.indexOf(t), k = e.key; let n = null;
    if (k === "ArrowRight") n = allTabs[(i + 1) % allTabs.length]; else if (k === "ArrowLeft") n = allTabs[(i - 1 + allTabs.length) % allTabs.length];
    else if (k === "Home") n = allTabs[0]; else if (k === "End") n = allTabs[allTabs.length - 1];
    if (n) { e.preventDefault(); selectTab(n, true); }
  });
});

const STATE_KEYS = ["server", "token", "localKill", "status", "log", "prefs", "lockUntil", "lockReason", "sentLocal", "leads", "ui", "conn", "pulseAt", "nextInboxAt", "liveChatTest", "sendTimes", "failStreak", "logLevels", "ipGuardOn", "lastIpHash", "ipChangedAt", "fleet", "blockedMsg"];
const readState = () => chrome.storage.local.get(STATE_KEYS);
function applyUi(ui) { document.documentElement.dataset.size = ui?.size || "m"; document.documentElement.dataset.contrast = ui?.contrast ? "on" : "off"; }

/* ---------------- "doing right now": the live narration from the background worker ---------------- */
const NOW_PHASE = { idle: "Idle — nothing scheduled this minute", waiting: "Waiting out a human-like pause", working: "Working on a task", browsing: "Browsing Instagram like a person", inbox: "Checking the inbox for replies", identity: "Checking who is logged in", paused: "Paused", quarantined: "Quarantined", offline: "Not connected" };
const TASK_LABELS = { dm: "First message", followup: "Follow-up", reply: "Reply", touch: "Warm-touch", warm: "Warm-up session", story_reply: "Story reply", comment: "Comment" };
let lastLive = null;
async function paintNow() {
  const r = await chrome.runtime.sendMessage({ type: "GET_LIVE" }).catch(() => null);
  if (!r) return;
  lastLive = r;
  const l = r.live || {}, card = $("nowCard"), text = $("nowText");
  if (!l || (!l.step && !l.phase)) { text.textContent = "Waiting for its first move"; $("nowWhy").hidden = true; $("nowNext").hidden = true; }
  else {
    const who = l.username ? " @" + l.username : "";
    const label = l.taskLabel || TASK_LABELS[l.taskType] || "";
    const stepBit = l.stepIndex && l.stepTotal ? ` (step ${l.stepIndex}/${l.stepTotal})` : "";
    text.textContent = (l.phase === "working" || l.phase === "browsing") && label ? `${label}${who}${stepBit}: ${l.step || "in progress"}` : (NOW_PHASE[l.phase] || l.note || "Connected");
    const why = $("nowWhy"); why.hidden = !l.why; why.textContent = l.why ? "Why waiting: " + l.why : "";
    const nx = $("nowNext"); nx.hidden = !l.next; nx.textContent = l.next ? "Next: " + l.next : "";
  }
  const list = $("nowSteps"), lines = (r.diary || []).slice(0, 6);
  const sig = lines.map((x) => x.text).join("|");
  if (sig !== paintNow.sig) {
    paintNow.sig = sig; list.replaceChildren();
    for (const x of lines) { const li = document.createElement("li"); li.textContent = x.text; list.append(li); }
    card.hidden = !lines.length && !l.step;
  }
}

/* ---------------- the connection card: says exactly what is wrong, in plain words ---------------- */
function paintConn(s) {
  const dot = $("connDot"), t = $("connText"), sub = $("connSub"), c = s.conn, live = s.pulseAt && Date.now() - s.pulseAt < 45_000;
  if (!s.token) { dot.className = "dot off"; t.textContent = "Not connected"; sub.textContent = "Open Settings and paste the pairing code from your command center."; return; }
  if (!c) { dot.className = "dot mid"; t.textContent = "Connecting…"; sub.textContent = "Waiting for the first answer from the server."; return; }
  if (!c.ok) { dot.className = "dot off"; t.textContent = c.code === "bad_token" ? "Token rejected" : "Cannot reach the server"; sub.textContent = `${c.error || ""} Last tried ${P.ago(c.at)}.`; return; }
  dot.className = "dot " + (live ? "on" : "mid");
  t.textContent = live ? "Live link to your command center" : "Connected";
  sub.textContent = `${c.ms} ms · last contact ${P.ago(c.at)}${live ? "" : " · live link starting"}`;
}

/* ---------------- status (repainted every 2 seconds) ---------------- */
async function paint() {
  const s = await readState(), prefs = { ...P.DEFAULT_PREFS, ...(s.prefs || {}) }, c = s.status, now = Date.now();
  const locked = s.lockUntil && now < s.lockUntil, chip = $("state");
  paintConn(s);
  const quarantined = c && c.state === "quarantined";
  if (s.localKill) { chip.textContent = "Stopped by you"; chip.className = "chip bad"; }
  else if (!s.token) { chip.textContent = "Not paired"; chip.className = "chip warn"; }
  else if (quarantined || (locked && /quarantined/.test(s.lockReason))) { chip.textContent = "Quarantined"; chip.className = "chip bad"; }
  else if (locked) { chip.textContent = "Paused for safety"; chip.className = "chip bad"; }
  else if (!c) { chip.textContent = "Connecting"; chip.className = "chip warn"; }
  else if (c.state === "active" && c.warm?.stage === "warming") { chip.textContent = "Warming up"; chip.className = "chip warn"; }
  else { chip.textContent = { active: "Active", paused: "Paused", killed: "Switched off", cooldown: "Resting", restricted: "Restricted" }[c.state] || c.state; chip.className = "chip " + (c.state === "active" ? "" : "bad"); }

  $("stop").hidden = !!s.localKill; $("go").hidden = !s.localKill;
  const lockNote = $("lockNote");
  lockNote.hidden = !(locked || quarantined);
  if (quarantined) lockNote.textContent = `Quarantined until ${when(c.quarantineUntil)}. ${c.reason || ""}`;
  else if (locked) lockNote.textContent = `${s.lockReason || "Paused."} Resumes about ${when(s.lockUntil)}.`;
  const reason = $("reason"); reason.hidden = !(c && c.reason && !quarantined); reason.textContent = c?.reason || "";

  if (c) {
    $("acct").textContent = `@${c.expectedUsername}`; $("campaign").textContent = c.campaign || "";
    const cap = Math.max(1, c.capToday || 1), sent = c.sentToday || 0;
    $("sentBar").max = cap; $("sentBar").value = Math.min(sent, cap); $("sentNum").textContent = `${sent} / ${c.capToday || 0}`;
    const h = c.health || { score: 0, level: "unknown" };
    $("healthBar").value = h.score; $("healthNum").textContent = `${h.score} (${h.level})`;
    const w = c.warm || {}, pgr = c.program;
    if (pgr) {
      $("warmText").textContent = pgr.active ? `Day ${pgr.day} of ${pgr.total} · ${pgr.phaseLabel}` : "Program finished";
      const warn = pgr.warnings ? `, ${pgr.warnings} warning${pgr.warnings === 1 ? "" : "s"}` : "";
      $("planText").textContent = `${pgr.sessionsDone}/${pgr.sessionsRequired} sessions · ${pgr.dmsSent}/${pgr.dmsAllowed ?? 0} first messages${warn}`;
    } else {
      $("warmText").textContent = w.stage === "active" ? "Finished" : `${w.stage || "Not started"}${w.day ? `, day ${w.day}` : ""}`;
      $("planText").textContent = "-";
    }
  } else {
    $("acct").textContent = s.token ? "Waiting for the server…" : "Not paired yet"; $("campaign").textContent = "";
    $("sentBar").value = 0; $("sentNum").textContent = "0 / 0"; $("healthBar").value = 0; $("healthNum").textContent = "-"; $("warmText").textContent = "-"; $("planText").textContent = "-";
  }
  paintSnapshot(s);
  const b = P.windowBounds(prefs);
  $("windowText").textContent = `${P.fmtMin(b.start)} to ${P.fmtMin(b.end)}${P.inWindow(prefs) ? " (open)" : " (closed)"}`;
  const today = P.dayKey(), count = s.sentLocal?.day === today ? s.sentLocal.count : 0;
  $("localText").textContent = `${count} of ${prefs.maxDmsPerDay}`;
  // v7.2: the inbox sweep is gone from the extension (inbound replies live 100% on InstantDM), so
  // the "Next inbox check" line stays at its "-" placeholder - there is no sweep to schedule.
  $("inboxText").textContent = "-";

  const logSig = (s.log?.length || 0) + "|" + (s.log?.[0] || "");
  if (logSig !== paint.logSig) {
    paint.logSig = logSig; const el = $("log"); el.replaceChildren();
    for (const l of (s.log?.length ? s.log : ["No activity yet."])) { const li = document.createElement("li"); li.textContent = l; el.append(li); }
  }
  if ((s.leads?.at || 0) !== paint.leadSig) { paint.leadSig = s.leads?.at || 0; paintLeads(s); paintSnapshot(s); }
  const bn = $("blockedNote");                                    // v7 feature 13: the server's upgrade demand
  bn.hidden = !s.blockedMsg;
  bn.textContent = s.blockedMsg ? `The server requires an update: ${s.blockedMsg}` : "";
  paintStats(s);
  paintIp(s);
}

/* ---------------- v7 feature 11: the Stats block (all from existing storage keys) ---------------- */
function paintStats(s) {
  const today = P.dayKey();
  const sentToday = s.sentLocal && s.sentLocal.day === today ? s.sentLocal.count : 0;
  $("statsSends").textContent = String(sentToday);
  const nowMs = Date.now();
  const buckets = new Array(12).fill(0);                          // 12 slots of 5 minutes, oldest first
  for (const ts of s.sendTimes || []) {
    const age = nowMs - ts;
    if (age >= 0 && age < 60 * MIN) buckets[11 - Math.floor(age / (5 * MIN))]++;
  }
  const maxB = Math.max(1, ...buckets);
  const spark = $("spark");
  spark.replaceChildren(...buckets.map((n) => { const d = document.createElement("div"); d.className = "sparkbar" + (n ? " has" : ""); d.style.height = (n ? Math.round(8 + (n / maxB) * 18) : 4) + "px"; d.title = n ? `${n} send${n === 1 ? "" : "s"} in this 5-minute slot` : "no sends in this slot"; return d; }));
  const t = [...(s.sendTimes || [])].sort((a, b) => a - b);
  let avg = 0;
  if (t.length >= 2) { const gaps = []; for (let i = 1; i < t.length; i++) gaps.push(t[i] - t[i - 1]); avg = Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length / MIN); }
  $("statsGap").textContent = t.length >= 2 ? `about ${avg} min` : "not enough sends yet";
  $("statsFail").textContent = String(s.failStreak || 0);
  const lv = s.logLevels || [], lg = s.log || [];
  let wcount = 0, lastWarn = "";
  for (let i = 0; i < lg.length; i++) if (lv[i] === "warn" || lv[i] === "bad") { wcount++; if (!lastWarn) lastWarn = String(lg[i]).replace(/^\S+\s+/, ""); }
  $("statsWarn").textContent = String(wcount);
  $("statsLastWarn").textContent = lastWarn || "none yet";
  $("statsIp").textContent = s.ipGuardOn && s.lastIpHash ? (s.ipChangedAt && nowMs - s.ipChangedAt < 24 * 3600_000 ? "on - IP changed recently" : "on") : "off";
  const f = s.fleet;                                              // v7 feature 20: the one-line browser status
  if (f && f.at) {
    const up = Math.max(0, nowMs - (f.at - (f.upMs || 0)));
    const h = Math.floor(up / 3600_000), m = Math.round((up % 3600_000) / 60_000);
    $("fleetText").textContent = `up ${h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`}, ${f.windows || 1} window${(f.windows || 1) === 1 ? "" : "s"}, ${f.tasks || 0} tasks today`;
  } else $("fleetText").textContent = "-";
}

/* ---------------- v7 feature 9: the IP guard state (Settings) ---------------- */
function paintIp(s) {
  const el = $("ipState"), chip = $("ipChip"), btn = $("ipBtn");
  if (!el || !btn) return;
  const on = !!s.ipGuardOn;
  el.textContent = on ? `On - fingerprint ${s.lastIpHash || "?"}` : "Off";
  chip.hidden = !(s.ipChangedAt && Date.now() - s.ipChangedAt < 24 * 3600_000);
  btn.textContent = on ? "Disable" : "Enable";
}

/* ---------------- campaign pipeline snapshot (Home) ---------------- */
function paintSnapshot(s) {
  const box = $("snapshot"), note = $("snapshotNote"), items = s.leads?.items || [];
  if (!s.token || !items.length) { box.hidden = true; note.textContent = ""; return; }
  box.hidden = false;
  const ORDER = [["interested", "Interested"], ["high_intent", "High intent"], ["qualified_opportunity", "Opportunity"], ["booking_pending", "Booking pending"], ["booked", "Booked"], ["won", "Won"], ["replied", "Replied"], ["contacted", "Contacted"], ["awaiting_reply", "Waiting"], ["ready", "Ready"], ["cold", "Cold"]];
  const by = {}; for (const l of items) { const k = l.stage || "other"; by[k] = (by[k] || 0) + 1; }
  const picks = ORDER.filter(([k]) => by[k]).slice(0, 8);
  box.replaceChildren(...picks.map(([k, label]) => { const el = document.createElement("div"); el.className = "st"; const b = document.createElement("b"); b.textContent = String(by[k]); const sp = document.createElement("span"); sp.textContent = label; el.append(b, sp); return el; }));
  const strong = items.filter((l) => (l.score || 0) >= 75).length;
  note.textContent = strong ? `${strong} lead${strong === 1 ? "" : "s"} in this campaign score 75 or higher.` : "Pipeline snapshot for this campaign.";
}

/* ---------------- leads ---------------- */
function fillOptions(select, values, labelFn, all) {
  const cur = select.value, sorted = [...values].sort(), want = ["", ...sorted].join("|");
  if (select.dataset.sig === want) return; select.dataset.sig = want;
  select.replaceChildren(new Option(all, "")); for (const v of sorted) select.append(new Option(labelFn(v), v));
  select.value = sorted.includes(cur) ? cur : "";
}
function paintLeads(s) {
  const data = s.leads, list = $("leadList");
  if (!data) { $("leadSummary").textContent = "No lead data yet. Press Refresh."; list.replaceChildren(); $("leadCount").textContent = ""; return; }
  const items = data.items || []; $("leadStamp").textContent = `Updated ${new Date(data.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  const byStage = {}; for (const l of items) byStage[l.stage || "unknown"] = (byStage[l.stage || "unknown"] || 0) + 1;
  $("leadSummary").textContent = items.length ? Object.entries(byStage).map(([k, v]) => `${v} ${stageLabel(k).toLowerCase()}`).join(", ") + "." : "No approved leads for this account's campaign yet.";
  fillOptions($("leadStage"), new Set(items.map((l) => l.stage).filter(Boolean)), stageLabel, "All stages");
  const q = $("leadSearch").value.trim().toLowerCase().replace(/^@/, ""), stage = $("leadStage").value;
  const shown = items.filter((l) => (!stage || l.stage === stage) && (!q || (l.username || "").toLowerCase().includes(q) || (l.name || "").toLowerCase().includes(q)));
  list.replaceChildren();
  for (const l of shown.slice(0, 150)) {
    const li = document.createElement("li"); li.className = "lead";
    const top = document.createElement("div"); top.className = "lead-top";
    const name = document.createElement("strong"); name.textContent = l.name ? `${l.name} (@${l.username})` : `@${l.username}`; top.append(name);
    if (l.score != null) { const s2 = document.createElement("span"); s2.className = "score-pill " + (l.score >= 75 ? "s-hi" : l.score >= 50 ? "s-mid" : "s-lo"); s2.textContent = String(l.score); s2.title = "Lead score out of 100"; top.append(s2); }
    if (l.customerType) { const t = document.createElement("span"); t.className = "tag"; t.textContent = l.customerType; top.append(t); }
    const meta = document.createElement("p"); meta.className = "note";
    const bits = [stageLabel(l.stage)];
    if (l.followUpTotal) bits.push(`follow-up ${l.followUpStep || 0} of ${l.followUpTotal}`);
    const nf = P.toMs(l.nextFollowUpAt); if (nf) bits.push(`next ${when(nf)}`);
    meta.textContent = bits.join(" · "); li.append(top, meta); list.append(li);
  }
  $("leadCount").textContent = `Showing ${Math.min(shown.length, 150)} of ${items.length}.`;
}
for (const id of ["leadSearch", "leadStage"]) $(id).addEventListener("input", async () => paintLeads(await readState()));
$("refreshLeads").addEventListener("click", async () => {
  const r = await chrome.runtime.sendMessage({ type: "GET_LEADS" }).catch((e) => ({ ok: false, error: String(e) }));
  if (r?.ok) announce(`Loaded ${r.count} leads`); else $("leadSummary").textContent = `Could not load leads: ${r?.error || "unknown error"}.`;
  paint();
});

/* ---------------- instagram tab: open or closed? ---------------- */
async function paintIg() {
  const tabs = await chrome.tabs.query({ url: "https://www.instagram.com/*" }).catch(() => []);
  const dot = $("igDot"), t = $("igText"), n = tabs.length;
  if (!dot || !t) return;
  dot.className = "dot " + (n ? "on" : "off");
  t.textContent = n ? `Instagram tab: open (${n})` : "Instagram tab: closed";
  $("openIg").hidden = !!n;
}
$("openIg").addEventListener("click", () => chrome.tabs.create({ url: "https://www.instagram.com/" }));

/* ---------------- stop / resume / check now / dashboard / log ---------------- */
$("launch").addEventListener("click", async () => {          // Launch: start it up right now
  const b = $("launch"); b.disabled = true; b.textContent = "Launching…";
  const r = await chrome.runtime.sendMessage({ type: "LAUNCH" }).catch((e) => ({ ok: false, error: String(e) }));
  b.disabled = false; b.textContent = "Launch";
  announce(r?.ok ? "Launched. It checks the server and picks up its first task right away." : `Launch failed: ${r?.error}`);
  paint();
});
$("stop").addEventListener("click", async () => { await chrome.storage.local.set({ localKill: true }); announce("Everything stopped on this browser"); paint(); $("go").focus(); });
$("go").addEventListener("click", async () => { await chrome.storage.local.set({ localKill: false, lastIdentityAt: 0 }); announce("Resumed"); paint(); $("stop").focus(); });
$("syncNow").addEventListener("click", async () => { const b = $("syncNow"); b.disabled = true; b.textContent = "Checking…"; await chrome.runtime.sendMessage({ type: "SYNC_NOW" }).catch(() => {}); b.disabled = false; b.textContent = "Check now"; paint(); });
$("inboxDebug").addEventListener("click", async () => {   // v7.2: kept so the button stays where it is; the worker answers with the retirement notice
  const b = $("inboxDebug"); b.disabled = true; b.textContent = "Reading…";
  const r = await chrome.runtime.sendMessage({ type: "INBOX_DEBUG" }).catch((e) => ({ ok: false, error: String(e) }));
  b.disabled = false; b.textContent = "Inbox debug";
  announce(r?.ok ? "Reading the inbox - the Activity tab lists every conversation it saw" : `Inbox debug: ${r?.error || "failed"}`);
  selectTab($("tab-activity")); paint();
});
$("openLive").addEventListener("click", async () => {   // the always-up-to-date live screen, as its own little window
  const url = chrome.runtime.getURL("live.html");
  const tabs = await chrome.tabs.query({ url }).catch(() => []);
  if (tabs.length) { chrome.windows.update(tabs[0].windowId, { focused: true }).catch(() => chrome.tabs.create({ url })); return; }
  chrome.windows.create({ url, type: "popup", width: 400, height: 720 });
});
$("openDash").addEventListener("click", async () => { const { server } = await chrome.storage.local.get({ server: "" }); if (server) chrome.tabs.create({ url: server }); else announce("Connect first"); });
$("testConn").addEventListener("click", async () => {
  const b = $("testConn"); b.disabled = true; b.textContent = "…";
  const r = await chrome.runtime.sendMessage({ type: "TEST_CONNECTION" }).catch((e) => ({ ok: false, error: String(e) }));
  b.disabled = false; b.textContent = "Test"; announce(r?.ok ? `Connected in ${r.ms} milliseconds` : `Connection failed: ${r?.error}`); paint();
});
$("copyLog").addEventListener("click", async () => { const s = await chrome.storage.local.get({ log: [] }); try { await navigator.clipboard.writeText(s.log.join("\n")); announce("Log copied"); } catch { announce("Could not copy the log"); } });
$("clearLog").addEventListener("click", async () => { await chrome.storage.local.set({ log: [] }); announce("Log cleared"); paint(); });

/* ---------------- v7 feature 9: the IP guard (opt-in, api.ipify stays optional) ---------------- */
$("ipBtn").addEventListener("click", async () => {
  const b = $("ipBtn"); b.disabled = true; b.textContent = "…";
  try {
    const { ipGuardOn } = await chrome.storage.local.get({ ipGuardOn: false });
    if (ipGuardOn) {
      await chrome.storage.local.set({ ipGuardOn: false });
      await chrome.permissions.remove({ origins: ["https://api.ipify.org/*"] }).catch(() => { /* already gone */ });
      announce("IP guard off");
    } else {
      const granted = await chrome.permissions.request({ origins: ["https://api.ipify.org/*"] }).catch(() => false);
      if (!granted) { setMsg("prefsMsg", "Chrome did not grant the api.ipify.org permission, so the IP guard stays off.", "err"); return; }
      const r = await fetch("https://api.ipify.org/?format=json").catch(() => null);
      const j = r ? await r.json().catch(() => null) : null;
      if (!j || !j.ip) { setMsg("prefsMsg", "Could not read the public IP right now - try again in a minute.", "err"); return; }
      await chrome.storage.local.set({ ipGuardOn: true, lastIpHash: P.fnv(j.ip) });
      announce("IP guard on - the dashboard is told if the IP changes");
    }
  } finally { b.disabled = false; paint(); }
});

/* ---------------- settings ---------------- */
function fillSettings(s) {
  const p = { ...P.DEFAULT_PREFS, ...(s.prefs || {}) };
  $("server").value = s.server || ""; $("token").value = s.token || "";
  $("startHour").value = p.startHour; $("endHour").value = p.endHour; $("maxDms").value = p.maxDmsPerDay; $("maxHour").value = p.maxPerHour || 3; $("gapMin").value = p.minGapMin; $("gapMax").value = p.maxGapMin;
  $("replyMin").value = p.replyDelayMin; $("replyMax").value = p.replyDelayMax; $("warmJitter").value = p.warmJitterMin;
  $("permTabs").checked = p.permanentTabs !== false;
  $("typeRealism").checked = p.typeRealism !== "off";              // v7 feature 4
  $("voiceNotes").checked = p.voiceNotes === "on";                 // v7 feature 7
  $("userDeferral").checked = p.userDeferral !== "off";            // v7 feature 16
  $("size").value = s.ui?.size || "m"; $("contrast").checked = !!s.ui?.contrast;
}
$("showToken").addEventListener("change", (e) => { $("token").type = e.target.checked ? "text" : "password"; });
$("fullTab").addEventListener("click", (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });
if (document.body.classList.contains("full")) $("fullTabHelp").hidden = true;

$("pairForm").addEventListener("submit", async (e) => {
  e.preventDefault(); setMsg("pairMsg", "", "");
  const fromCode = P.parsePairing($("pairCode").value);
  const server = (fromCode?.server || $("server").value).trim(), token = (fromCode?.token || $("token").value).trim();
  if ($("pairCode").value.trim() && !fromCode) return setMsg("pairMsg", "That pairing code isn't valid. Copy it again from the command center.", "err");
  if (!server || !token) return setMsg("pairMsg", "Enter a pairing code, or both the server address and the token.", "err");
  let url; try { url = new URL(server); } catch { return setMsg("pairMsg", "The server address isn't a valid web address.", "err"); }
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) return setMsg("pairMsg", "The server address must start with https://", "err");

  // Must be the first await so Chrome still counts this as the click that asked for permission.
  const granted = await chrome.permissions.request({ origins: [url.origin + "/*"] }).catch(() => false);
  if (!granted) return setMsg("pairMsg", "Chrome needs your permission to let this extension talk to your server. Press Connect again and choose Allow.", "err");

  setMsg("pairMsg", "Testing the connection…", "");
  try {
    const r = await fetch(url.origin + "/ext/config", { headers: { authorization: `Bearer ${token}` } });
    if (r.status === 401 || r.status === 403) return setMsg("pairMsg", "The server rejected that token. Make a new pairing code in the command center.", "err");
    if (!r.ok) return setMsg("pairMsg", `The server answered with an error (${r.status}).`, "err");
    const c = await r.json();
    /* v7 feature 15: if this browser already runs a different sender account, warn before the
       pairing is replaced. A second press of Connect replaces it on purpose - no other change. */
    const cur = await chrome.storage.local.get({ token: "", status: null });
    const oldWho = String((cur.status && cur.status.expectedUsername) || "").toLowerCase();
    const newWho = String(c.expectedUsername || "").toLowerCase();
    if (oldWho && newWho && oldWho !== newWho && !$("pairBtn").dataset.reWarned) {
      $("pairBtn").dataset.reWarned = "1";
      return setMsg("pairMsg", `This browser is paired to @${oldWho} and you are connecting it to @${newWho}. To run both senders, give each one its own Chrome profile (see "Running several senders" below). Press Connect again if replacing the pairing here is what you mean to do.`, "err");
    }
    $("pairBtn").dataset.reWarned = "";
    await chrome.storage.local.set({ server: url.origin, token, status: null, conn: null, pulseRev: -1, lastIdentityAt: 0, lockUntil: 0, lockReason: "", localKill: false });
    $("server").value = url.origin; $("token").value = token; $("pairCode").value = "";
    setMsg("pairMsg", `Connected to @${c.expectedUsername || "your account"}. The live link is starting.`, "good"); announce("Connected");
    chrome.runtime.sendMessage({ type: "SYNC_NOW" }).catch(() => {}); selectTab($("tab-home")); paint();
  } catch { setMsg("pairMsg", "Could not reach the server. Check the address and your internet connection.", "err"); }
});

$("prefsForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const n = (id) => Number($(id).value);
  const p = { startHour: n("startHour"), endHour: n("endHour"), maxDmsPerDay: n("maxDms"), maxPerHour: n("maxHour"), minGapMin: n("gapMin"), maxGapMin: n("gapMax"), replyDelayMin: n("replyMin"), replyDelayMax: n("replyMax"), warmJitterMin: n("warmJitter"), permanentTabs: $("permTabs").checked,
    typeRealism: $("typeRealism").checked ? "on" : "off",          // v7 feature 4
    voiceNotes: $("voiceNotes").checked ? "on" : "off",            // v7 feature 7
    userDeferral: $("userDeferral").checked ? "on" : "off" };      // v7 feature 16
  const bad = [];
  if (!(p.startHour >= 0 && p.startHour <= 23)) bad.push("Sending must start between 0 and 23.");
  if (!(p.endHour > p.startHour && p.endHour <= 24)) bad.push("Sending must stop after it starts, and by 24.");
  if (!(p.maxDmsPerDay >= 1 && p.maxDmsPerDay <= 60)) bad.push("Daily messages must be between 1 and 60.");
  if (!(p.maxPerHour >= 1 && p.maxPerHour <= 12)) bad.push("Messages per hour must be between 1 and 12.");
  if (p.maxPerHour > p.maxDmsPerDay) bad.push("Messages per hour can't be more than messages per day.");
  if (!(p.minGapMin >= 2 && p.maxGapMin >= p.minGapMin)) bad.push("The longest wait between messages must be at least the shortest, and the shortest at least 2 minutes.");
  if (!(p.replyDelayMin >= 2 && p.replyDelayMax >= p.replyDelayMin)) bad.push("The longest wait before replying must be at least the shortest, and the shortest at least 2 minutes.");
  if (!(p.warmJitterMin >= 0)) bad.push("Warm-up delay can't be negative.");
  if (bad.length) return setMsg("prefsMsg", bad.join(" "), "err");
  const ui = { size: $("size").value, contrast: $("contrast").checked };
  await chrome.storage.local.set({ prefs: p, ui }); applyUi(ui);
  setMsg("prefsMsg", "Settings saved.", "good"); announce("Settings saved"); paint();
});

/* ---------------- start ---------------- */
(async () => {
  const s = await readState();
  applyUi(s.ui); fillSettings(s);
  if (!s.token) selectTab($("tab-settings"));
  await paint(); paintNow(); paintIg(); setInterval(paintNow, 2000); setInterval(paint, 2000); setInterval(paintIg, 2000);
})();
