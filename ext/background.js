importScripts("shared.js");

const VERSION = chrome.runtime.getManifest().version;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => Math.floor(a + Math.random() * (b - a));
const MIN = 60_000;
const HOUR = 3_600_000;   // was missing here - "HOUR is not defined" came from maybeIdle() below

/* v6.14.2: content scripts mirror their capture into chrome.storage.session so a navigation cannot
   erase what was read. By default that store is trusted-contexts-only; this one call opens it to
   the tabs. Without it the mirror silently stays page-local - nothing else changes. */
try { chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_AND_UNTRUSTED_CONTEXTS" }).catch(() => {}); } catch { /* an older Chrome without session storage: the capture stays page-local */ }

/* v7 feature 16: when the human last touched this browser (memory + a session mirror, so a worker
   restart does not forget it). The campaign queue holds off for a short while after activity. */
let lastUserActiveAt = 0, lastUserActiveWrite = 0, lastUserDeferDiary = 0;
try { chrome.storage.session.get({ lastUserActiveAt: 0 }).then((o) => { lastUserActiveAt = o.lastUserActiveAt || 0; }).catch(() => {}); } catch { /* older Chrome: memory only */ }
const BOOT = Date.now();                                         // v7 feature 20: service-worker start, for uptimeMs
let fleetDone = { day: "", warm: 0, test: 0 };                   // v7 feature 20: today's done warm/test results (memory)

const DEFAULTS = {
  server: "", token: "", localKill: false,
  /* v7.2: nextInboxAt/inboxRuns/liveChatTest/lastUnreadSweep/hookReloadAt are gone with the inbox
     sweep - the extension no longer reads the Instagram inbox (inbound replies live 100% on
     InstantDM). Warm-up, outbound, warnings and account protection are untouched. */
  busyAt: 0, busyBeat: 0, lastIdentityAt: 0, unknownIdentity: 0,
  status: null, log: [], prefs: {},
  deferUntil: {},                       // task id -> time before which we will not act on it
  nextSendAt: 0,                        // earliest time for the next outbound DM
  sendTimes: [],                        // timestamps of this browser's outbound sends (hourly cap)
  lastIdleAt: 0,                        // last "just browsed" session
  lockUntil: 0, lockReason: "",         // local safety pause
  failStreak: 0,
  sentLocal: { day: "", count: 0 },     // cold DMs + follow-ups sent from this browser today
  lastRoutine: "", leads: null,
  conn: null,                           // last contact with the server: { ok, at, ms, error, code }
  pulseRev: -1, pulseAt: 0,             // real-time link to the server
  myWindows: [],                        // Instagram windows THIS extension opened (swept if the worker died mid-task)
  perm: { inbound: 0, warm: 0, camp: 0 },// v6.12: tab ids of the three permanent helper tabs
  permTryAt: 0,                         // backstop so a failed tab creation cannot loop every tick
  taskBeat: 0, taskBeatId: "", taskBeatStart: 0,  // v6.14.2: the running tab task's own heartbeat - the TAB is the truth
  outbox: [],                           // v7 feature 14: reports that could not reach the server yet, flushed later
  identityLock: false,                  // v7 feature 2: wrong Instagram account signed in; a matching WHOAMI clears it
  logLevels: [],                        // v7 feature 11: the level of each stored log line (popup warning counts)
  blockedMsg: "",                       // v7 feature 13: the server's upgrade demand, shown in the popup
  ipGuardOn: false, lastIpHash: "", ipChangedAt: 0,   // v7 feature 9: the opt-in IP guard
  fleet: null                           // v7 feature 20: the last heartbeat's browser stats for the popup
};
const store = async () => {
  const s = await chrome.storage.local.get(DEFAULTS);
  s.prefs = { ...Shared.DEFAULT_PREFS, ...s.prefs };
  return s;
};
const set = (o) => chrome.storage.local.set(o);

/* ---------- talking to the server (and remembering how it went, so the popup can explain problems) ---------- */
class ApiError extends Error { constructor(msg, code) { super(msg); this.code = code; } }
let lastConnWrite = 0;
async function noteConn(c) {
  const prev = (await chrome.storage.local.get({ conn: null })).conn;
  /* v7 feature 1: conn keeps two derived fields so the offline kill switch can measure "how long
     since the server last answered", not "how long since the last attempt failed":
       okAt      - the time of the last SUCCESSFUL contact (preserved across failed attempts);
       failSince - when the current failure streak began (0 while things work).
     Nothing else about conn changes; the popup reads the same fields as before. */
  const okAt = c.ok ? c.at : ((prev && prev.okAt) || (prev && prev.ok ? prev.at : 0));
  let failSince = 0;
  if (!c.ok) failSince = (prev && !prev.ok) ? (prev.failSince || prev.at || c.at) : c.at;
  if (Date.now() - lastConnWrite < 10_000 && prev && prev.ok === c.ok && prev.code === c.code) return;   // don't hammer storage
  lastConnWrite = Date.now(); await set({ conn: { ...c, okAt, failSince } });
}
async function api(path, body, { timeout = 20_000 } = {}) {
  const { server, token } = await store();
  if (!server || !token) throw new ApiError("Not paired. Open the extension and enter the pairing code.", "unpaired");
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), timeout), t0 = Date.now();
  try {
    const res = await fetch(server.replace(/\/$/, "") + path, {
      method: body ? "POST" : "GET", signal: ctrl.signal,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined
    });
    if (!res.ok) {
      const code = res.status === 401 ? "bad_token" : "http_" + res.status;
      await noteConn({ ok: false, at: Date.now(), code, error: res.status === 401 ? "The server rejected this token. Pair again from the dashboard." : `The server answered ${res.status}.` });
      throw new ApiError(`${path.split("?")[0]} returned ${res.status}`, code);
    }
    const data = await res.json();
    if (!path.startsWith("/ext/pulse")) await noteConn({ ok: true, at: Date.now(), ms: Date.now() - t0, code: "ok" });
    return data;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    const code = e.name === "AbortError" ? "timeout" : "network";
    await noteConn({ ok: false, at: Date.now(), code, error: code === "timeout" ? "The server took too long to answer." : "Cannot reach the server. Check the address and your internet connection." });
    throw new ApiError(code === "timeout" ? "timeout" : "network error: " + e.message, code);
  } finally { clearTimeout(timer); }
}

/* The activity log is kept here and also sent to the server, so the dashboard shows what every browser is doing right now. */
let outbox = [], flushTimer = null;
async function log(line, level = "info") {
  const { log: lines, logLevels: levels } = await store();
  lines.unshift(`${new Date().toLocaleTimeString()}  ${line}`);
  /* v7 feature 11: the level of each line is kept alongside it, so the popup can count warnings. */
  await set({ log: lines.slice(0, 60), logLevels: [level, ...levels].slice(0, 60) });
  outbox.push({ text: line, level }); if (outbox.length > 30) outbox.shift();
  setLive({ logLine: String(line).slice(0, 180) });            // the dashboard's Senders Live card shows the last few of these
  if (!flushTimer) flushTimer = setTimeout(async () => {
    flushTimer = null; const lines = outbox; outbox = [];
    try { await api("/ext/log", { lines }); } catch { await queueReport("/ext/log", { lines }).catch(() => {}); }   // v7 feature 14: queued instead of lost
  }, 1500);
}
async function lock(reason, hours) {
  await set({ lockUntil: Date.now() + hours * 60 * MIN, lockReason: reason });
  await log(`Paused for safety: ${reason}`, "bad");
  await badge();
  notify("lock", `${await accountLabel()}: paused for safety`, reason).catch(() => {});   // v7 feature 12
}
async function badge() {
  const s = await store();
  let text = "", color = "#12805c";
  if (s.localKill) { text = "OFF"; color = "#c2362b"; }
  else if (Date.now() < s.lockUntil) { text = "!"; color = "#c2362b"; }
  else if (s.status && s.status.state !== "active") { text = "!"; color = "#b7791f"; }
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color });
}

/* ================================================================== */
/* v7 additions: helpers for the new features (see README-v7.md).      */
/* ================================================================== */

/* ---------- v7 feature 12: desktop notifications, throttled per category ---------- */
const notifyLast = { warn: 0, lock: 0, fail: 0 };
async function notify(category, title, message) {
  try {
    if (!chrome.notifications || !chrome.notifications.create) return;
    const now = Date.now();
    if (now - (notifyLast[category] || 0) < 5 * MIN) return;      // max 1 per 5 minutes per category
    notifyLast[category] = now;
    chrome.notifications.create(`ms-${category}-${now}`, { type: "basic", iconUrl: "icons/icon128.png", title: String(title || "").slice(0, 120), message: String(message || "").slice(0, 300) }, () => { if (chrome.runtime.lastError) { /* a missed notification is nothing */ } });
  } catch { /* a missed notification is nothing */ }
}
async function accountLabel() {
  try { const s = await store(); return s.status && s.status.expectedUsername ? "@" + s.status.expectedUsername : "Maison Setter"; } catch { return "Maison Setter"; }
}

/* ---------- v7 feature 9: the IP guard (opt-in; api.ipify stays an optional permission) ---------- */
const fnvHash = (s) => { let h = 2166136261; for (const c of String(s || "")) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; } return (h >>> 0).toString(36); };   // same fnv as screen.js
let ipMemo = { at: 0, hash: "" };
async function ipHashNow() {
  const s = await chrome.storage.local.get({ ipGuardOn: false, lastIpHash: "" });
  if (!s.ipGuardOn) return s.lastIpHash || "";
  if (ipMemo.hash && Date.now() - ipMemo.at < 5 * MIN) return ipMemo.hash;
  try {
    const granted = await chrome.permissions.contains({ origins: ["https://api.ipify.org/*"] }).catch(() => false);
    if (!granted) return s.lastIpHash || "";
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 8000);
    const r = await fetch("https://api.ipify.org/?format=json", { signal: ctrl.signal });
    clearTimeout(timer);
    const j = await r.json().catch(() => null);
    const ip = j && j.ip ? String(j.ip) : "";
    if (!ip) return s.lastIpHash || "";
    const h = fnvHash(ip);
    ipMemo = { at: Date.now(), hash: h };
    if (s.lastIpHash && s.lastIpHash !== h) {
      await set({ lastIpHash: h, ipChangedAt: Date.now() });
      await log(`This browser's public IP changed (was ${s.lastIpHash}, now ${h}). Nothing pauses; the dashboard is told.`, "warn");
      diary("the public IP changed - the new fingerprint rides along with every heartbeat from now on");
      try { await api("/ext/event", { kind: "ip_changed", from: s.lastIpHash, to: h }); }
      catch { try { await api("/ext/log", { lines: [{ text: `public IP changed (${s.lastIpHash} -> ${h})`, level: "warn" }] }); } catch { await queueReport("/ext/log", { lines: [{ text: `public IP changed (${s.lastIpHash} -> ${h})`, level: "warn" }] }); } }
    } else if (!s.lastIpHash) await set({ lastIpHash: h });
    return h;
  } catch { return s.lastIpHash || ""; }
}

/* ---------- v7 feature 20: the fleet stats that ride with every heartbeat ---------- */
async function fleetStats(s) {
  const today = Shared.dayKey();
  if (fleetDone.day !== today) fleetDone = { day: today, warm: 0, test: 0 };
  let memMb = 0;
  try { memMb = (typeof performance !== "undefined" && performance.memory) ? Math.round(performance.memory.usedJSHeapSize / 1048576) : 0; } catch { /* not available: 0 */ }
  return {
    uptimeMs: Math.max(0, Date.now() - BOOT),
    windowCount: (Array.isArray(s.myWindows) ? s.myWindows.length : 0) + 1,
    tasksDoneToday: (s.sentLocal && s.sentLocal.day === today ? s.sentLocal.count : 0) + fleetDone.warm + fleetDone.test,
    memMb,
    userActive: lastUserActiveAt && Date.now() - lastUserActiveAt < 45_000 ? 1 : 0
  };
}
async function heartbeatExtras() {
  const s = await store();
  const st = await fleetStats(s);
  let ipHash = "";
  try { ipHash = await ipHashNow(); } catch { /* the guard is best effort */ }
  return { ...st, ...(ipHash ? { ipHash } : {}) };
}

/* ---------- v7 feature 13: the server can demand an upgrade through a pulse or heartbeat ---------- */
async function applyBlocked(message) {
  const msg = String(message || "the server requires a newer version of this extension").slice(0, 200);
  await set({ blockedMsg: msg });
  const s = await store();
  if (!/^upgrade required/.test(s.lockReason || "")) await lock(`upgrade required: ${msg.slice(0, 160)}`, 24);
}
async function clearBlocked() {
  const { blockedMsg } = await chrome.storage.local.get({ blockedMsg: "" });
  const s = await store();
  if (!blockedMsg && !/^upgrade required/.test(s.lockReason || "")) return;
  await set({ blockedMsg: "" });
  if (/^upgrade required/.test(s.lockReason || "")) { await set({ lockUntil: 0, lockReason: "" }); await log("The server accepted this version again - the upgrade pause is lifted.", "good"); }
}

/* ---------- v7 feature 14: the offline outbox ---------- */
/* v7 feature 14, hardening: the extension must keep working with the CURRENT server too. A 400/404
   on one of the newer endpoints means this server does not know them yet: the entry is dropped
   after ONE plain log line instead of being requeued forever, so the outbox can never block on its
   own queue head. Network and timeout failures keep the queue-until-the-connection-works behaviour. */
const isPermRej = (e) => e instanceof ApiError && ["http_400", "http_404", "http_405", "http_410", "http_422"].includes(e.code);
const permRejNoted = {};
async function notePermRej(path, code) {
  try {
    const k = `${path}|${code}`;
    if (permRejNoted[k]) return;
    permRejNoted[k] = true;
    await log(`The server does not take ${path} yet (HTTP ${String(code).replace("http_", "")}). Those reports are skipped until the server is updated; everything else keeps running.`, "warn");
  } catch { /* a skipped note is nothing */ }
}
async function queueReport(path, body) {
  try {
    const { outbox: q } = await chrome.storage.local.get({ outbox: [] });
    q.push({ path, body, at: Date.now() });
    while (q.length > 50) q.shift();
    await set({ outbox: q });
  } catch { /* storage itself failed: the report is lost, nothing else breaks */ }
}
async function flushReportQueue() {
  let q = [];
  try { q = (await chrome.storage.local.get({ outbox: [] })).outbox || []; } catch { return; }
  if (!q.length) return;
  const now = Date.now();
  const keep = q.filter((e) => e && e.path && now - (e.at || 0) < 48 * HOUR);
  const dropped = q.length - keep.length;
  let sent = 0, refused = 0;
  for (const e of keep.slice(0, 10)) {
    try { await api(e.path, e.body); sent++; }
    catch (err) {
      if (isPermRej(err)) { refused++; await notePermRej(e.path, err.code); }   // this server does not know the endpoint: drop it, keep flushing the rest
      else break;                                                               // connection trouble: stop here; the rest keeps its order
    }
  }
  if (sent || dropped || refused) await set({ outbox: keep.slice(sent + refused) });
  if (sent) diary(`flushed ${sent} queued report${sent === 1 ? "" : "s"} to the server${dropped ? ` (${dropped} older than 48 h were dropped)` : ""}${refused ? ` (${refused} skipped - the server does not take that report yet)` : ""}`);
}

/* ---------- v7 feature 19: lead post capture batching (max 20 per call, once per profile per day) ---------- */
let leadPostBuf = [], leadPostTimer = null;
function queueLeadPost(post) {
  if (!post || !post.username || !post.text || !post.url) return;
  leadPostBuf.push(post);
  if (leadPostBuf.length > 60) leadPostBuf.shift();
  if (!leadPostTimer) leadPostTimer = setTimeout(() => { leadPostTimer = null; flushLeadPosts().catch(() => {}); }, 20_000);
}
async function flushLeadPosts() {
  if (!leadPostBuf.length) return;
  const batch = leadPostBuf.splice(0, 20);
  try { await api("/ext/lead-posts", { posts: batch }); }
  catch (e) { if (isPermRej(e)) await notePermRej("/ext/lead-posts", e.code); else await queueReport("/ext/lead-posts", { posts: batch }); }
  if (leadPostBuf.length && !leadPostTimer) leadPostTimer = setTimeout(() => { leadPostTimer = null; flushLeadPosts().catch(() => {}); }, 20_000);
}

/* ---------- v7 feature 1: the enforced offline kill switch ---------- */
async function offlineKillSwitch(s) {
  if (!s.server || !s.token) return;
  const c = s.conn || {};
  /* The reference point is the last SUCCESSFUL server contact (okAt); when there has never been
     one, the moment the current failure streak began counts instead. Either way: the server has
     said nothing for over 2 hours -> the browser pauses itself for a rolling hour. */
  const ref = c.okAt || (c.ok ? c.at : 0) || c.failSince || 0;
  if (!ref || Date.now() - ref <= 2 * HOUR) return;
  if (/no server contact/.test(s.lockReason || "") && Date.now() < s.lockUntil) { await set({ lockUntil: Date.now() + HOUR }); return; }   // rolling renewal, no new log
  await lock("no server contact for over 2 hours", 1);
  diary("no server contact for over 2 hours - pausing for an hour; the pause lifts itself the moment a server call succeeds");
}

/* ---------- v7 feature 8: the warning screenshot (best effort, never changes the abort) ---------- */
async function warningShot() {
  let shot = "";
  try {
    if (!chrome.tabs.captureVisibleTab) return "";
    const tabs = await chrome.tabs.query({ url: "https://www.instagram.com/*" }).catch(() => []);
    const tab = tabs && tabs[0];
    if (!tab) return "";
    await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    await sleep(400);
    const raw = await chrome.tabs.captureVisibleTab({ format: "jpeg", quality: 70 });
    if (!raw || !/^data:image/.test(raw)) return "";
    try {
      const blob = await (await fetch(raw)).blob();
      const bmp = await createImageBitmap(blob);
      const scale = Math.min(1, 640 / (bmp.width || 640));
      const w = Math.max(1, Math.round((bmp.width || 640) * scale)), h = Math.max(1, Math.round((bmp.height || 400) * scale));
      const cnv = new OffscreenCanvas(w, h);
      const ctx = cnv.getContext("2d");
      if (ctx) {
        ctx.drawImage(bmp, 0, 0, w, h);
        const out = await cnv.convertToBlob({ type: "image/jpeg", quality: 0.6 });
        shot = await new Promise((res) => { try { const fr = new FileReader(); fr.onload = () => res(String(fr.result || "")); fr.onerror = () => res(""); fr.readAsDataURL(out); } catch { res(""); } });
      }
    } catch { shot = raw; }                                       // downscale failed: the raw capture is still evidence
  } catch { shot = ""; }                                          // activeTab may not be grantable here: no shot, no problem
  return shot;
}

/* ---------- checkpoint auto-kill switch ---------- */
let reporting = false;
async function reportWarning(trigger, url) {
  if (reporting) return; reporting = true;
  try {
    const s = await store(); if (!s.token || !s.server) return;
    /* v7 feature 8: screenshot evidence first, while the warning is still on screen. Whatever
       happens here must never change the abort/quarantine behaviour below. */
    const shot = await warningShot();
    const tabs = await chrome.tabs.query({ url: "https://www.instagram.com/*" }).catch(() => []);
    for (const t of tabs) chrome.tabs.sendMessage(t.id, { type: "ABORT" }).catch(() => {});          // stop whatever is running, now
    await set({ lockUntil: Date.now() + Shared.QUARANTINE_HOURS * 60 * MIN, lockReason: "Instagram showed a warning. This account is quarantined.", deferUntil: {} });
    await badge();
    try {
      const r = await api("/ext/quarantine", { trigger, url: String(url || "").slice(0, 120) });
      await log(`Instagram warning (${trigger.replace(/_/g, " ")}). Quarantined for ${Shared.QUARANTINE_HOURS} hours${r.moved ? `, ${r.moved} queued message${r.moved === 1 ? "" : "s"} moved to other senders` : ""}.`, "bad");
    } catch (e) { await log(`Instagram warning (${trigger}). Paused here; could not tell the server (${e.message}). Will retry.`, "bad"); await set({ pendingWarning: { trigger, url, at: Date.now() } }); }
    /* v7 features 8 + 12: the shot goes to the server (queued when the connection is down) and the
       user hears about the warning even with the popup closed. */
    if (shot) {
      try { await api("/ext/warning-shot", { trigger, url: String(url || "").slice(0, 120), shot }); diary("screenshots: the warning screenshot was saved as evidence"); }
      catch (e) {
        if (isPermRej(e)) { await notePermRej("/ext/warning-shot", e.code); diary("screenshots: this server does not store screenshots yet - the shot was skipped"); }
        else { await queueReport("/ext/warning-shot", { trigger, url: String(url || "").slice(0, 120), shot }); diary("screenshots: the warning screenshot is queued for the server"); }
      }
    } else diary("screenshots: none - the capture did not work this time");
    notify("warn", `${await accountLabel()}: Instagram warning`, "Instagram showed a warning. Everything on this browser is stopped and the account is quarantined.").catch(() => {});
  } finally { reporting = false; }
}
async function retryPendingWarning() {
  const { pendingWarning } = await chrome.storage.local.get({ pendingWarning: null });
  if (!pendingWarning) return;
  try { await api("/ext/quarantine", { trigger: pendingWarning.trigger, url: pendingWarning.url }); await set({ pendingWarning: null }); await log("The server now knows about the earlier Instagram warning.", "warn"); } catch { /* try again next minute */ }
}

/* ---------- Senders Live: report what this browser is doing, right now ----------
   A small status blob goes to /ext/status whenever something changes and at least every ~20s while
   something is happening (piggybacked on the pulse loop), plus once a minute on the heartbeat. The
   dashboard's "Senders live" page turns it into a live card for this account.
   v6.4: the blob also narrates: a human task label ("First message"), step x/y, WHY it is waiting
   and WHAT comes next, plus a batch of new Day-diary lines ("opened @x's profile", "watched their
   story", "typing... 66%") whenever they were produced. */
let live = { phase: "idle", taskType: "", taskId: null, username: "", step: "", screen: "", note: "", lastError: "", logLine: "", taskLabel: "", stepIndex: 0, stepTotal: 0, next: "", why: "" };
let lastPush = 0, pushTimer = null;
let diaryBuf = [];                                              // new Day-diary lines waiting to go out
const diaryRing = [];                                           // the last lines, for the popup's "doing right now" card
function diary(line) {
  const text = String(line).slice(0, 200);
  diaryBuf.push(text); if (diaryBuf.length > 60) diaryBuf.splice(0, diaryBuf.length - 60);
  diaryRing.unshift({ at: Date.now(), text }); if (diaryRing.length > 40) diaryRing.pop();
}
function setLive(patch) {
  const changed = Object.keys(patch).some((k) => live[k] !== patch[k]);
  live = { ...live, ...patch };
  if (changed) pushLive(true);
}
async function pushLive(force = false) {
  const nowMs = Date.now();
  if (!force && nowMs - lastPush < 2500) { if (!pushTimer) pushTimer = setTimeout(() => { pushTimer = null; pushLive(true); }, 2600 - (nowMs - lastPush)); return; }
  lastPush = nowMs;
  const lines = diaryBuf.splice(0, 20);
  try {
    const s = await store();
    if (!s.server || !s.token || s.localKill) { diaryBuf.unshift(...lines); return; }
    await api("/ext/status", { ...live, sentToday: Math.max(s.sentLocal?.day === Shared.dayKey() ? s.sentLocal.count : 0, s.status?.sentToday || 0), capToday: s.status?.capToday || 0, driver: "extension", version: VERSION, ...(lines.length ? { diary: lines } : {}) });
  } catch { diaryBuf.unshift(...lines); }   // keep the lines; the next change retries
}

/* ---------- alarm: one tick per minute, created once ---------- */
async function ensureAlarm() { if (!(await chrome.alarms.get("tick"))) chrome.alarms.create("tick", { periodInMinutes: 1 }); }
chrome.runtime.onInstalled.addListener(ensureAlarm);
chrome.runtime.onStartup.addListener(ensureAlarm);
ensureAlarm();
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "tick") { pulseLoop(); tick(); } });
chrome.runtime.onInstalled.addListener(() => { sweepOrphans(); pulseLoop(); ensurePermTabs(); });
chrome.runtime.onStartup.addListener(() => { sweepOrphans(); pulseLoop(); ensurePermTabs(); });   // v6.12: the three helper tabs open the moment Chrome starts
chrome.storage.onChanged.addListener((ch) => { if (ch.token || ch.server) { set({ pulseRev: -1 }); pulseLoop(); tick(); } });

/* ---------- v6.11: keep Chrome from killing the worker mid-task, and never freeze on a stale flag ----------
   Chrome (Manifest V3) suspends this background worker after ~30 quiet seconds. A human-paced DM
   types for 30-60s with no extension API calls in between - exactly long enough to be killed - and
   then the "busy" flag sat in storage for 15 minutes while EVERY check skipped: no tasks, no inbox,
   no tests. Two fixes, belt and braces:
     1. while busy, a keepalive beat touches storage every 20s (an extension API call resets Chrome's
        idle timer), so the worker survives the whole task;
     2. a busy flag without a fresh beat is STALE after 90s, so even if the worker still dies, the
        next minute's tick takes over instead of waiting out 15 minutes of dead air. */
let keepalive = null;
function startKeepalive() {
  if (keepalive) return;
  keepalive = setInterval(() => { chrome.storage.local.set({ busyBeat: Date.now() }).catch(() => {}); }, 20_000);
}
function stopKeepalive() { if (keepalive) { clearInterval(keepalive); keepalive = null; } }
async function sweepOrphans() {
  try {
    const { myWindows: mine = [] } = await chrome.storage.local.get({ myWindows: [] });
    for (const id of mine) { try { await chrome.windows.remove(id); } catch { /* already gone */ } }
    if (mine.length) await set({ myWindows: [] });
    if (mine.length) await log(`Cleaned up ${mine.length} Instagram window${mine.length === 1 ? "" : "s"} left open by an earlier run.`, "info");
  } catch { /* a failed sweep is nothing */ }
}

/* ---------- kill switch: local stop is instant ---------- */
chrome.storage.onChanged.addListener(async (ch) => {
  if (ch.localKill) {
    if (ch.localKill.newValue === true) {
      const tabs = await chrome.tabs.query({ url: "https://www.instagram.com/*" });
      for (const t of tabs) chrome.tabs.sendMessage(t.id, { type: "ABORT" }).catch(() => {});
      log("Stop pressed. Anything in progress is being cancelled.");
    }
    badge();
  }
});

/* v7 feature 18: keyboard commands, no popup needed. */
chrome.commands.onCommand.addListener((cmd) => {
  (async () => {
    try {
      if (cmd === "pause") { await lock("paused from keyboard", 1); diary("paused from the keyboard shortcut (1 hour)"); }
      else if (cmd === "panic") {
        await set({ localKill: true });
        const tabs = await chrome.tabs.query({ url: "https://www.instagram.com/*" }).catch(() => []);
        for (const t of tabs) chrome.tabs.sendMessage(t.id, { type: "ABORT" }).catch(() => {});
        await badge();
        await log("Panic stop from the keyboard. Everything on this browser is off and every Instagram task was aborted.");
        diary("panic stop: everything off, all Instagram tasks aborted (keyboard)");
      }
    } catch { /* a failed command is nothing */ }
  })();
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.type === "STEP") {                                     // a narrated micro-step from the page
    diary(msg.text || "");
    setLive({ step: String(msg.text || "").slice(0, 150) });
    reply({ ok: true }); return;
  }
  if (msg.type === "TASK_HEARTBEAT") {                           // v6.14.2: a running tab task proves it is alive
    // Each beat also wakes this worker, so Chrome stops suspending it mid-task - the root cause of
    // "it was typing and halfway through it just opened the warm-up". A done beat clears the lock.
    (async () => {
      try {
        if (msg.done) await set({ taskBeat: 0, taskBeatId: "", taskBeatStart: 0 });
        else await set({ taskBeat: Date.now(), taskBeatId: String(msg.taskId || "").slice(0, 60), taskBeatStart: Number(msg.start) || Date.now() });
      } catch { /* a lost beat is nothing */ }
    })();
    return;
  }
  if (msg.type === "INBOX_DEBUG") {                              // popup button (kept so the UI never changes)
    (async () => {
      // v7.2: the inbox sweep is gone from the extension - inbound replies live 100% on InstantDM.
      // The button stays (no UI change) and answers honestly about the retirement.
      reply({ ok: false, error: "the inbox sweep was removed in v7.2 - inbound replies live on InstantDM now" });
    })();
    return true;
  }
  /* v7.2: UNREAD_SPOTTED is gone - the helper tabs no longer watch the inbox badge and nothing
     opens unread conversations. The DM_CAPTURE relay, the per-thread cache and the SEEN_STATE
     read-receipt batching fed the sweep too; all removed with it. */
  if (msg.type === "GET_LIVE") {                                 // the popup's "doing right now" card
    reply({ live, diary: diaryRing.slice(0, 20) }); return;
  }
  if (msg.type === "PRE_SEND_CHECK") {
    (async () => {
      const s = await store();
      // A test-bench send is one manual, user-initiated click: it may run while paused or outside the
      // sending hours (the server still refuses anything from a quarantined or switched-off account).
      // v6.11: a conversation REPLY obeys the same clock as a person answering their phone - it goes
      // out at any hour (24/7 replies), but a local safety pause still holds it, and the server's
      // active-state check below still refuses everything from a paused/quarantined account.
      const replying = !!msg.reply;
      if (s.localKill) return reply({ allowed: false });
      if (!msg.test && Date.now() < s.lockUntil) return reply({ allowed: false });
      if (!msg.test && !replying && !Shared.inWindow(s.prefs)) return reply({ allowed: false });
      try { const c = await api("/ext/config" + (msg.taskId ? "?task=" + encodeURIComponent(msg.taskId) : "")); reply({ allowed: (c.state === "active" || (msg.test && c.state === "paused")) && c.taskOk !== false }); }   // taskOk: no other sender owns this message now
      catch { reply({ allowed: false }); }   // can't reach the server: don't send
    })();
    return true;
  }
  if (msg.type === "IG_WARNING") { reportWarning(msg.trigger || "rate_limit", msg.url); reply({ ok: true }); return; }
  /* v7.2: DM_CAPTURE + SEEN_STATE are gone with the inbox sweep (see the INBOX_DEBUG note above).
     The page script still relays JUST-SENT message ids privately (findSentMessageId) - that is
     outbound send confirmation, not inbox reading. */
  if (msg.type === "LEAD_POST") {                                // v7 feature 19: latest post text from a profile visit
    (async () => {
      try {
        const u = String(msg.username || "").replace(/^@/, "").toLowerCase();
        if (!u || !msg.text || !msg.url) return reply({ ok: false });
        const today = Shared.dayKey();
        let dedupe = {};
        try { dedupe = (await chrome.storage.session.get({ msLeadPosts: {} })).msLeadPosts || {}; } catch { /* no session store: dedupe is memory-only */ }
        if (dedupe[u] === today) return reply({ ok: true, dup: true });   // one report per profile per day
        dedupe[u] = today;
        try { await chrome.storage.session.set({ msLeadPosts: dedupe }); } catch { /* same as above */ }
        queueLeadPost({ username: u, text: String(msg.text).slice(0, 800), url: String(msg.url).slice(0, 300) });
        reply({ ok: true });
      } catch { try { reply({ ok: false }); } catch { /* the tab moved on */ } }
    })();
    return true;
  }
  if (msg.type === "USER_ACTIVE") {                              // v7 feature 16: a human is driving this tab
    lastUserActiveAt = Date.now();
    if (Date.now() - lastUserActiveWrite > 5000) { lastUserActiveWrite = Date.now(); chrome.storage.session.set({ lastUserActiveAt }).catch(() => {}); }
    return;
  }
  if (msg.type === "SYNC_NOW") { tick(true).then(() => reply({ ok: true })).catch((e) => reply({ ok: false, error: e.message })); return true; }
  if (msg.type === "LAUNCH") {                                   // the Launch button: resume + start working right away
    (async () => {
      try {
        await set({ localKill: false, lastIdentityAt: 0 });
        await badge();
        setLive({ phase: "idle", note: "Launched from the popup" });
        await log("Launch pressed: resuming and picking up tasks now.", "good");
        pulseLoop(); tick(true);
        reply({ ok: true });
      } catch (e) { reply({ ok: false, error: e.message }); }
    })();
    return true;
  }
  if (msg.type === "TEST_CONNECTION") {
    (async () => { try { const t0 = Date.now(); const c = await api("/ext/config"); reply({ ok: true, ms: Date.now() - t0, config: c }); } catch (e) { reply({ ok: false, error: e.message, code: e.code }); } })();
    return true;
  }
  if (msg.type === "GET_LEADS") {
    (async () => {
      try {
        const r = await api("/ext/leads?limit=300");
        await set({ leads: { at: Date.now(), items: r.leads || [] } });
        reply({ ok: true, count: (r.leads || []).length });
      } catch (e) { reply({ ok: false, error: e.message }); }
    })();
    return true;
  }
});

/* ---------- window helpers ---------- */
async function waitReady(tabId) {
  await new Promise((resolve) => {
    const done = () => { chrome.tabs.onUpdated.removeListener(l); clearTimeout(t); resolve(); };
    const l = (id, info) => { if (id === tabId && info.status === "complete") done(); };
    const t = setTimeout(done, 30_000);
    chrome.tabs.onUpdated.addListener(l);
  });
  await sleep(1500);
  for (let i = 0; i < 6; i++) {
    try { await chrome.tabs.sendMessage(tabId, { type: "PING" }); return true; } catch { await sleep(1000); }
  }
  return false;
}
async function withIgWindow(url, fn) {
  const win = await chrome.windows.create({ url, focused: false, type: "normal", width: 1000, height: 800 });
  // v6.11: remember this window so the next worker start can sweep it if we die before the finally runs.
  const { myWindows: mine = [] } = await chrome.storage.local.get({ myWindows: [] });
  await set({ myWindows: [...mine, win.id].slice(-8) });
  try {
    await waitReady(tab0(win));
    const go = async (u) => { await chrome.tabs.update(tab0(win).id, { url: u }); await sleep(800); await waitReady(tab0(win).id); };
    return await fn(tab0(win), go);
  } finally {
    chrome.windows.remove(win.id).catch(() => {});
    try { const { myWindows: now2 = [] } = await chrome.storage.local.get({ myWindows: [] }); await set({ myWindows: now2.filter((x) => x !== win.id) }); } catch {}
  }
}
const tab0 = (win) => win.tabs[0];

/* ---------- v6.12: the three permanent helper tabs (v7.2: none of them reads the inbox) ----------
   The old model opened a throwaway window for every single action and closed it again. That works,
   but the browser never simply "had Instagram open" the way a person does. So three tabs stay open
   for as long as Chrome runs, each with its job in the URL:
     ?job=inbound  a parked Instagram tab that hosts conversation work (follow-ups, and the rare
                   live-chat-test reply) and the selector canary. v7.2: it no longer watches the
                   inbox badge, opens no conversation and reports nothing - inbound replies live
                   100% on InstantDM now.
     ?job=warm     hosts warm-up sessions, warm-touches, follows, likes, harvests and cold DMs.
     ?job=camp     pure presence. Sits in the inbox, gives the list a small scroll every few minutes,
                   never clicks anything, reads nothing. Instagram just sees the account "having the
                   app open".
   Tasks reuse these tabs instead of opening windows (see withIgSurface); a tab closed by hand is
   reopened on the next tick. Turn off "Keep the three helper tabs open" in the popup's settings and
   the old throwaway-window behaviour returns unchanged. */
const PARK = {
  inbound: "https://www.instagram.com/direct/inbox/?job=inbound",
  warm: "https://www.instagram.com/?job=warm",
  camp: "https://www.instagram.com/direct/inbox/?job=camp"
};
async function ensurePermTabs() {
  const s = await store();
  if (!s.prefs.permanentTabs || s.localKill || !s.token) return;
  if (Date.now() < (s.permTryAt || 0)) return;
  const p = { ...s.perm };
  for (const role of ["inbound", "warm", "camp"]) {
    let alive = false;
    if (p[role]) { try { const t = await chrome.tabs.get(p[role]); alive = /instagram\.com/.test(t.url || ""); } catch { alive = false; } }
    if (!alive) {
      const t = await chrome.tabs.create({ url: PARK[role], active: false }).catch(() => null);
      if (!t) continue;
      p[role] = t.id;
      chrome.tabs.update(t.id, { pinned: true }).catch(() => {});
      await set({ permTryAt: Date.now() + 120_000 });
      await log(`Opened the permanent ${role} tab. It stays open and does that job from now on.`);
    }
  }
  if (JSON.stringify(p) !== JSON.stringify(s.perm)) await set({ perm: p });
}
chrome.tabs.onRemoved.addListener((id) => {
  (async () => {
    const s = await store(); const p = { ...s.perm }; let changed = false;
    for (const k of Object.keys(p)) if (p[k] === id) { p[k] = 0; changed = true; }
    if (changed) await set({ perm: p });
  })();
});
const rePark = (id, role) => {
  chrome.tabs.get(id).then((t) => {
    if (!(t.url || "").includes("job=" + role)) chrome.tabs.update(id, { url: PARK[role] }).catch(() => {});
  }).catch(() => {});
};
/* Run fn(tab, go) on a tab that has `url`. With permanent tabs ON, the tab with the matching job is
   reused - navigated, used, parked again - so there is no window churn and the tab exists before and
   after the task. Otherwise it falls back to the old throwaway window. */
/* ---------- v6.14.2: the task lock - never navigate onto a tab that is mid-task ----------
   The old recovery only read a stale worker timestamp, so a long typing task looked dead after
   90 seconds and the scheduler navigated its tab away (warm-up, then /direct/new, mid-message).
   The TAB is the truth now: it answers TASK_STATE from its own sessionStorage marker, and every
   navigation through a shared surface asks the tab first. A tab task's beats also wake this
   worker and land in storage (taskBeat), which feeds the guards below. */
class TabLiveError extends Error {
  constructor() { super("a live task owns this tab"); this.code = "tab_live"; tabStoodDownAt = Date.now(); }
}
let tabStoodDownAt = 0;
async function tabSaysLive(tabId) {
  try {
    const st = await Promise.race([
      Promise.resolve(chrome.tabs.sendMessage(tabId, { type: "TASK_STATE" })).catch(() => null),
      sleep(700).then(() => null)
    ]);
    return !!(st && st.running);
  } catch { return false; }
}
async function liveTabTask() {
  const s = await store();
  if (!s.taskBeat || Date.now() - s.taskBeat > 45_000) return null;              // no fresh beat: nothing live
  if (s.taskBeatStart && Date.now() - s.taskBeatStart > 45 * MIN) return null;   // a 45-minute "task" is a leaked beat, not a task
  return { id: s.taskBeatId || "", at: s.taskBeat };
}

async function withIgSurface(url, fn, role) {
  const s = await store();
  if (role && s.prefs.permanentTabs) {
    const id = s.perm?.[role];
    let alive = false;
    if (id) { try { const t = await chrome.tabs.get(id); alive = /instagram\.com/.test(t.url || ""); } catch { alive = false; } }
    if (alive) {
      if (await tabSaysLive(id)) throw new TabLiveError();         // v6.14.2: never navigate onto a live task
      const go = async (u) => { await chrome.tabs.update(id, { url: u }); await sleep(800); await waitReady(id); };
      try {
        await chrome.tabs.update(id, { url });
        await sleep(800); await waitReady(id);
        return await fn({ id }, go);
      } finally { rePark(id, role); }
    }
  }
  return withIgWindow(url, fn);
}

/* ---------- the live link: a long poll that returns the moment the dashboard changes something for this account ---------- */
let pulsing = false;
async function pulseLoop() {
  if (pulsing) return; pulsing = true;
  let fails = 0;
  try {
    for (;;) {
      const s = await store();
      if (!s.server || !s.token || s.localKill) break;
      try {
        const r = await api(`/ext/pulse?rev=${s.pulseRev}&wait=25000`, null, { timeout: 35_000 });
        fails = 0;
        if (r && r.blocked) await applyBlocked(r.message);            // v7 feature 13: the server demands an upgrade
        await set({ pulseRev: r.rev, pulseAt: Date.now() });          // an extension API call also keeps the worker alive
        if (Date.now() - lastPush > 20_000) await pushLive(true);     // keep the Senders Live card fresh even when nothing changes
        if (r.changed && s.pulseRev !== -1) { await log("Update from the dashboard, checking now."); await tick(true); }
      } catch (e) {
        if (e.code === "bad_token" || e.code === "unpaired") break;
        if (++fails >= 8) break;                                      // the minute alarm starts it again
        await sleep(Math.min(30_000, 2000 * fails));
      }
    }
  } finally { pulsing = false; }
}

/* ---------- main loop ---------- */
async function tick() {
  const s = await store();
  if (s.localKill || !s.token || !s.server) { setLive({ phase: "offline", note: s.localKill ? "Stopped by the local Stop switch" : "" }); await badge(); return; }
  // v6.11: a busy flag with no fresh keepalive beat is STALE after 90 seconds. (It used to freeze
  // everything for 15 minutes whenever Chrome killed the worker mid-task.) A live task keeps
  // beating, so a genuine long task still blocks concurrent ticks as before.
  // v6.14.2: a live TAB task counts as life too - its beats arrive from the tab itself, so a
  // genuinely typing tab is never declared dead and never gets its tab navigated away.
  const tabLive = await liveTabTask();
  if (s.busyAt && Date.now() - Math.max(s.busyAt, s.busyBeat || 0, tabLive ? tabLive.at : 0) < 90_000) return;
  await set({ busyAt: Date.now(), busyBeat: Date.now() });
  startKeepalive();
  await offlineKillSwitch(s);                                      // v7 feature 1: the enforced offline kill switch
  await ensurePermTabs();                                          // v6.12: a helper tab closed by hand comes back on the next tick
  setLive({ phase: "idle", taskType: "", username: "", step: "", screen: "", note: "" });
  try {
    await retryPendingWarning();
    const config = await api("/ext/config");
    await set({ status: { ...config, at: Date.now() } });
    await badge();
    // v7 feature 1: the server just answered, so the offline kill switch lifts itself immediately.
    // The lock state is re-read (not reused from tick start) so a pause that was renewed moments
    // ago in this very tick is still seen and lifted the same second the server answers.
    const now2 = await store();
    if (/no server contact/.test(now2.lockReason || "") && Date.now() < now2.lockUntil) {
      await set({ lockUntil: 0, lockReason: "" });
      await log("Server contact is back - the offline pause is lifted.", "good");
      await badge();
    }
    // v7 features 14 + 19: with a good connection, flush queued reports and lead posts.
    await flushReportQueue();
    flushLeadPosts().catch(() => {});
    setLive({ phase: config.state !== "active" ? (config.state === "quarantined" ? "quarantined" : "paused") : "idle", note: config.state !== "active" ? (config.reason || "") : "", sentToday: config.sentToday, capToday: config.capToday });
    // Hard stops: nothing runs, not even a test-bench action.
    if (["quarantined", "cooldown", "restricted", "killed"].includes(config.state)) { await pushLive(true); return; }
    const paused = config.state !== "active";                       // paused in the dashboard: only manual tests run
    if (!paused && (Date.now() - s.lastIdentityAt > 3600_000 || s.unknownIdentity > 0 || s.identityLock)) { if (!(await checkIdentity(config))) return; }   // v7: identityLock forces the check until a matching WHOAMI clears it
    else if (!paused) {
      // v7 features 13 + 20: the heartbeat carries the fleet stats (and the IP hash when the guard
      // is on); its answer can demand an upgrade, or confirm this version is fine.
      const extras = await heartbeatExtras();
      const hb = await api("/ext/heartbeat", { version: VERSION, loggedInAs: config.expectedUsername || "", mode: "sender", phase: live.phase, step: live.step, note: live.note, ...extras });
      if (hb && hb.blocked) await applyBlocked(hb.message); else await clearBlocked();
      await set({ fleet: { upMs: extras.uptimeMs, windows: extras.windowCount, tasks: extras.tasksDoneToday, memMb: extras.memMb, at: Date.now() } });
    }

    /* v7.2: the inbox sweep is gone (inbound = InstantDM). No inbox cadence to schedule, and the
       server's liveChatTest flag is simply ignored. Everything below runs exactly as before. */

    if (Date.now() < s.lockUntil) {
      // A quarantine lasts until the SERVER says the account is active again (released in the dashboard). Other local pauses just run their time.
      if (/quarantined/.test(s.lockReason)) await set({ lockUntil: 0, lockReason: "" });
      else {
        // A local safety pause stops the campaign, but a manual test is one click and still runs.
        const did = await work(config, await store(), { testOnly: true });
        if (!did) { setLive({ phase: "paused", note: s.lockReason || "Paused locally" }); await pushLive(true); }
        return;
      }
    }
    const outOfWindow = !paused && !Shared.inWindow(s.prefs);
    if (outOfWindow) {
      // v6.11: outside today's sending hours the campaign rests, but a queued test still runs
      // immediately AND due conversation replies go out - the extension fetches them through the
      // test door with &replies=1 (a dashboard pause would still hold them; a local safety pause
      // never got here, its branch above already returned).
      const did = await work(config, await store(), { testOnly: true, repliesToo: true });
      if (!did) { setLive({ phase: "idle", note: "Outside today's sending hours - replies and tests only" }); await pushLive(true); }
      return;
    }
    // v7 feature 16: while a human is actively using this browser, the campaign politely waits.
    // Inbox reading above and every abort path are never delayed, and neither are tests.
    if (!paused && s.prefs.userDeferral !== "off" && lastUserActiveAt && Date.now() - lastUserActiveAt < 45_000) {
      if (Date.now() - lastUserDeferDiary > 10 * MIN) { lastUserDeferDiary = Date.now(); diary("you are using this browser right now - the queue holds off for a moment"); }
      setLive({ why: "you are using this browser - tasks wait until it has been quiet for about 45 seconds" });
      return;
    }
    // Paused in the dashboard: only tests (and due live-chat-test replies, which the server hands
    // out ahead of the test-only gate). The regular campaign queue is off until the account is active.
    const did = await work(config, await store(), { testOnly: paused });
    if (!did && !paused) await maybeIdle(config);   // no task right now: maybe it just hangs out on Instagram instead
  } catch (e) { if (e.code !== "network" && e.code !== "timeout") { setLive({ lastError: String(e.message || e).slice(0, 160) }); await log("Error: " + e.message, "warn"); } }
  finally { await set({ busyAt: 0, busyBeat: 0 }); stopKeepalive(); await badge(); }
}

async function checkIdentity(config) {
  setLive({ phase: "identity", screen: "identity check", step: "Checking which account is logged in", username: "" });
  /* v6.11: the probe retries inside the same window (a reload between tries). A single slow or
     half-loaded page used to fail the whole check, which aborted the test you were running and
     blocked the inbox sync behind it, minute after minute. */
  const who = await withIgWindow("https://www.instagram.com/", async (tab) => {
    for (let i = 0; i < 3; i++) {
      const r = await chrome.tabs.sendMessage(tab.id, { type: "WHOAMI" }).catch(() => ({}));
      if (r && r.username) return r.username;
      if (i < 2) { await chrome.tabs.update(tab.id, { url: "https://www.instagram.com/" }); await waitReady(tab.id); }
    }
    return undefined;
  });
  if (who === "__login__") { try { await api("/ext/event", { kind: "login_required" }); } catch { await queueReport("/ext/event", { kind: "login_required" }); } await lock("Instagram is logged out on this browser.", 1); return false; }
  if (who === "__checkpoint__") { await reportWarning("checkpoint", "identity check"); return false; }
  if (!who) {
    const n = (await store()).unknownIdentity + 1; await set({ unknownIdentity: n });
    await log(`Could not confirm which Instagram account is logged in (${n} of 3). Not sending.`, "warn");
    if (n >= 3) { try { await api("/ext/event", { kind: "selector_error", detail: "identity check failed" }); } catch { await queueReport("/ext/event", { kind: "selector_error", detail: "identity check failed" }); } await set({ unknownIdentity: 0 }); }
    return false;
  }
  /* v7 features 13 + 20: the identity heartbeat carries the fleet stats too, and its answer can
     demand an upgrade. A failed heartbeat still throws, exactly as before. */
  const idHb = await api("/ext/heartbeat", { version: VERSION, loggedInAs: who, mode: "sender", ...(await heartbeatExtras()) });
  if (idHb && idHb.blocked) await applyBlocked(idHb.message);
  if (who.toLowerCase() !== (config.expectedUsername || "").toLowerCase()) {
    /* v7 feature 2: HARD IDENTITY ALLOWLIST. A wrong account is not a pause-and-continue anymore:
       everything running is aborted, the server is told, the browser locks for 24 hours and the
       identityLock flag stays set until a matching WHOAMI clears it. The mismatch is reported
       through the same door as an Instagram warning - /ext/quarantine with trigger "rate_limit"
       and detail "identity mismatch" (an /ext/event with a misleading kind would be the wrong
       signal). A best-effort named event still rides along afterwards for dashboards that keep
       one; if the server does not know it, nothing changes. */
    await set({ identityLock: true });
    try {
      const tabs = await chrome.tabs.query({ url: "https://www.instagram.com/*" }).catch(() => []);
      for (const t of tabs) chrome.tabs.sendMessage(t.id, { type: "ABORT" }).catch(() => {});          // stop whatever is running, now
    } catch { /* the abort is best effort here */ }
    try { await api("/ext/quarantine", { trigger: "rate_limit", url: `https://www.instagram.com/${who}/`, detail: "identity mismatch" }); }
    catch { /* the server is unreachable; the local 24 hour lock below still holds */ }
    try { await api("/ext/event", { kind: "identity_mismatch", detail: `logged in as @${who} but this browser is paired to @${config.expectedUsername}` }); } catch { /* optional extra signal */ }
    await lock(`wrong Instagram account is signed in (@${who}, this browser is paired to @${config.expectedUsername}).`, 24);
    diary(`identity mismatch: @${who} is signed in but @${config.expectedUsername} is expected - everything stopped for 24 hours`);
    return false;
  }
  const hadIdentityLock = !!(await store()).identityLock;
  await set({ lastIdentityAt: Date.now(), unknownIdentity: 0, identityLock: false });
  if (hadIdentityLock) await log(`The right Instagram account (@${who}) is signed in again - the identity lock is cleared.`, "good");
  return true;
}

/* ---------- warm-up: several safe "styles", picked by account age and health ----------
   v6.4: a real account LIKES posts. The ranges are bumped to person levels (a person who browses for
   five minutes likes a handful of posts, not zero). The careful range stays low for accounts that are
   not fully healthy. Likes happen on the feed and on explore (the page handles the mechanics). */
const VARIANTS = {
  careful: { label: "Careful", minutes: [2, 4],  likes: [1, 2], pace: 1.5 },   // used when health is not "healthy"
  gentle:  { label: "Gentle",  minutes: [3, 5],  likes: [2, 4], pace: 1.3 },   // first days
  steady:  { label: "Steady",  minutes: [5, 9],  likes: [3, 8], pace: 1.0 },
  settled: { label: "Settled", minutes: [4, 12], likes: [5, 12], pace: 0.9 }   // fully warmed accounts
};
const ROUTINES = [
  { id: "feed",         steps: [{ path: "/", share: 1 }] },
  { id: "feed-explore", steps: [{ path: "/", share: 0.6 }, { path: "/explore/", share: 0.4 }] },
  { id: "explore-feed", steps: [{ path: "/explore/", share: 0.45 }, { path: "/", share: 0.55 }] },
  { id: "inbox-feed",   steps: [{ path: "/direct/inbox/", share: 0.15 }, { path: "/", share: 0.85 }] },
  { id: "profile-feed", steps: [{ path: "@me", share: 0.15 }, { path: "/", share: 0.85 }] },
  /* v6.10: reels binges and story views. A real account watches videos and stories, not just the
     feed - the algorithm judges watch behaviour hard, and pure watching is the safest action there is. */
  { id: "reels",         steps: [{ path: "/reels/", share: 1, reels: true }] },
  { id: "reels-feed",    steps: [{ path: "/reels/", share: 0.5, reels: true }, { path: "/", share: 0.5 }] },
  { id: "stories-feed",  steps: [{ path: "/", share: 0.25, stories: true }, { path: "/", share: 0.75 }] },
  { id: "reels-stories", steps: [{ path: "/reels/", share: 0.45, reels: true }, { path: "/", share: 0.2, stories: true }, { path: "/", share: 0.35 }] }
];
function pickVariant(task, config) {
  const asked = task.payload?.variant;
  if (VARIANTS[asked]) return VARIANTS[asked];
  if (config.health?.level && config.health.level !== "healthy") return VARIANTS.careful;
  if (config.warm?.stage === "active") return VARIANTS.settled;
  return (config.warm?.day || 0) <= 3 ? VARIANTS.gentle : VARIANTS.steady;
}
async function runWarmSession(task, config) {
  const s = await store();
  const v = pickVariant(task, config);
  const pool = (v === VARIANTS.careful ? ROUTINES.filter((r) => ["feed", "inbox-feed", "stories-feed", "reels"].includes(r.id)) : ROUTINES)
    .filter((r) => r.id !== s.lastRoutine);
  const routine = pool[rand(0, pool.length)];
  const total = v.minutes[0] + Math.random() * (v.minutes[1] - v.minutes[0]);
  let likesLeft = rand(v.likes[0], v.likes[1] + 1), liked = 0;
  /* v6.4: a warm session also FOLLOWS a couple of accounts (from the campaign's follow pool plus the
     fresh ones the server collected from previous browsing). Real accounts follow people. */
  const follows = (Array.isArray(task.payload?.follows) ? task.payload.follows : []).slice(0, 3);
  const followed = [], discovered = [];
  await set({ lastRoutine: routine.id });
  const stepTotal = routine.steps.length + follows.length;
  setLive({ phase: "browsing", taskType: "warm", screen: routine.id, username: "", taskLabel: "Warm-up session", stepIndex: 1, stepTotal,
    step: `${v.label} warm-up · ${routine.id.replace(/-/g, " + ")} · about ${Math.round(total)} min${follows.length ? ` · ${follows.length} follow${follows.length === 1 ? "" : "s"} planned` : ""}`,
    note: "", why: "", next: follows.length ? "Following " + follows.map((u) => "@" + u).join(", ") + " afterwards" : "" });
  diary(`warm-up session started: about ${Math.round(total)} min, ${likesLeft} likes planned${follows.length ? `, ${follows.length} follows planned` : ""}`);
  const pathFor = (p) => p === "@me" ? `/${config.expectedUsername}/` : p;
  const first = "https://www.instagram.com" + pathFor(routine.steps[0].path);

  const res = await withIgSurface(first, async (tab, go) => {
    for (let i = 0; i < routine.steps.length; i++) {
      if ((await store()).localKill) return { ok: false, code: "aborted" };
      const step = routine.steps[i];
      if (i > 0) await go("https://www.instagram.com" + pathFor(step.path));
      const r = await chrome.tabs.sendMessage(tab.id, {
        type: "RUN_TASK", config,
        task: { ...task, type: "warm", payload: { minutes: total * step.share, likes: ["/", "/explore", "/reels"].some((p) => step.path.startsWith(p)) ? likesLeft : 0, pace: v.pace, reels: !!step.reels, stories: !!step.stories } }
      }).catch((e) => ({ ok: false, code: "error", error: String(e) }));
      if (!r?.ok) return r;
      liked += r.liked || 0; likesLeft -= r.liked || 0;
      for (const d of r.discovered || []) if (discovered.length < 24 && !discovered.includes(d)) discovered.push(d);
      setLive({ stepIndex: i + 1 });
    }
    // the follows: one profile at a time, like a person deciding whom to follow
    for (let fi = 0; fi < follows.length; fi++) {
      if ((await store()).localKill) break;
      const u = follows[fi];
      setLive({ taskLabel: "Following", username: u, stepIndex: routine.steps.length + fi + 1, step: `Following step ${fi + 1}/${follows.length} — opening @${u}'s profile`, screen: "follow" });
      diary(`following @${u}`);
      await go("https://www.instagram.com/" + u + "/");
      const r = await chrome.tabs.sendMessage(tab.id, { type: "RUN_TASK", config, task: { id: task.id + "-f" + fi, type: "follow", username: u, payload: {} } })
        .catch((e) => ({ ok: false, code: "error", error: String(e) }));
      if (r?.ok && r.detail !== "already following" && Array.isArray(r.followed) && r.followed.length) followed.push(u);
      if (r?.ok && r.detail === "already following") diary(`already following @${u}`);
      if (r && !r.ok && r.code === "blocked") return r;      // a warning during a follow aborts everything
    }
    return { ok: true, code: "sent", liked, followed, discovered };
  }, "warm");
  const okLine = res?.ok ? `done: ${liked} like${liked === 1 ? "" : "s"}${followed.length ? ", followed " + followed.map((u) => "@" + u).join(", ") : ""}` : "stopped: " + res?.code;
  await log(`Warm-up (${v.label}, ${routine.id}, about ${Math.round(total)} min): ${okLine}`);
  diary(`warm-up session finished: ${okLine}`);
  if (discovered.length) diary(`spotted ${discovered.length} account${discovered.length === 1 ? "" : "s"} while browsing, saved for later follows`);
  return { ...res, followed, discovered, followedCount: followed.length };
}

/* ---------- timing: nothing goes out the instant it becomes possible ---------- */
/* Human gaps are log-normal: mostly quick, sometimes long, never a metronome. Everything outbound
   is clamped to 45 minutes - a person who steps away does not vanish for three hours. */
const MAX_HOLD = 45 * MIN;
function boxMuller() { let u = 0; while (!u) u = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random()); }
function lnHold(medianMin, sigma = 0.75) { return Math.min(MAX_HOLD, Math.max(20_000, Math.round(medianMin * MIN * Math.exp(sigma * boxMuller())))); }
function holdMs(task, p) {
  if (task.type === "test") return 0;                // a test-bench action runs the moment it is fetched
  if (task.payload?.testChat) return 0;              // live chat test reply: the server already held it 1-3 minutes
  if (task.type === "reply") {                       // somebody replied: answer like a person who is
    return rand(60_000, 120_000);                    // around but not glued to the phone: 60-120 s (v6.12 fast replies)
  }
  if (task.type === "followup") return lnHold(7, 0.8);
  if (task.type === "warm") return Math.min(rand(0, p.warmJitterMin + 1) * MIN, MAX_HOLD);
  if (task.type === "touch") return rand(30_000, 3 * MIN);   // the warm-touch before a cold opener
  if (task.type === "harvest") return rand(30_000, 2 * MIN); // comment scouting: quick, read-only
  return lnHold(3.5, 0.8);                           // cold DM
}

const BENIGN = ["existing_thread", "private_cant_message", "cant_message", "invalid_profile", "lead_replied", "aborted", "touch_skipped", "no_story_or_post", "no_follow_button", "follow_unconfirmed", "already_following", "deferred_tab_live", "story_missing", "no_post", "comments_off", "voice_unsupported", "voice_no_mic", "voice_failed", "draft_restored"];   // v7: the new kinds' honest, expected outcomes ("no_post" = a comment task found nothing to comment on; v5.1: voice failures degrade to the text flow)
const TASK_LABEL = { dm: "First message", followup: "Follow-up", reply: "Reply", touch: "Warm-touch", warm: "Warm-up session", test: "Account test", harvest: "Competitor harvest", story_reply: "Story reply", comment: "Comment" };
const TEST_LABEL = { follow: "Test: follow", like: "Test: like", dm: "Test: message", dom_canary: "Test: selectors" };

async function work(config, s, opts = {}) {
  const p = s.prefs, now = Date.now(), testOnly = !!opts.testOnly;
  const defer = { ...s.deferUntil };
  for (const k of Object.keys(defer)) if (defer[k] < now - 86_400_000) delete defer[k];
  const held = Object.keys(defer).filter((k) => defer[k] > now);

  // v6.11: on the test-only door the browser can also ask for due conversation replies
  // (&replies=1) - that is what makes answers go out at any hour, paused-dashboard aside.
  const next = await api("/ext/tasks/next" + (testOnly ? "?test=1" : "") + (testOnly && opts.repliesToo ? "&replies=1" : "") + (held.length ? (testOnly ? "&" : "?") + "exclude=" + encodeURIComponent(held.join(",")) : ""));
  const task = next.task;
  if (!task) {
    if (!testOnly && next.reason === "pacing") setLive({ why: "Pacing: the daily cap, the hourly cap and the human-gap timers decide when the next message goes out." });
    else if (!testOnly && next.reason && next.reason !== "outside sending window") setLive({ why: next.reason });
    if (!testOnly && next.reason && !["pacing", "outside sending window"].includes(next.reason)) await log("Nothing to do: " + next.reason);
    return false;
  }
  task.payload = typeof task.payload === "string" ? JSON.parse(task.payload || "{}") : (task.payload || {});
  task.threadIg = next.threadIg || task.threadIg;
  /* v5.1 voice clips: when the server attached a clip to this task, fetch the bytes now (only the
     paired account can) and ride them with the task. If the clip cannot be fetched (deleted, server
     down, oversized), the task simply falls back to its text version exactly as before. */
  if (task.payload && task.payload.voice && task.payload.voice.url) {
    try {
      const vc = await api(task.payload.voice.url, undefined, { timeout: 30_000 });
      task.payload.voice = { ...task.payload.voice, name: vc.name, mime: vc.mime, dataB64: vc.dataB64, fallbackText: vc.text, step: vc.step };
      diary(`voice clip "${vc.name}" loaded (${Math.round(((vc.dataB64 || "").length * 3) / 4 / 1024)}KB) - it will replace the mic recording at upload time`);
    } catch (e) {
      delete task.payload.voice;
      await log("Voice clip unavailable (" + String(e && e.message || e).slice(0, 90) + "): sending the text version instead.", "warn");
    }
  }
  // A test-bench task runs as its kind (follow / like / dm), but keeps its own type for the result.
  const isTest = task.type === "test", testKind = isTest ? (task.payload.kind || "dm") : null;
  /* v7 feature 17: "dom_canary" may ride among a deliverability test's kinds. When the list is
     dom_canary-only (and no explicit kind says otherwise) the canary IS the test; when it is
     mixed with a real kind (dm / follow / like), that kind runs first and the canary's per-check
     result is attached to the same result's checks array further below. */
  const kindsCanary = isTest && Array.isArray(task.payload.kinds) && task.payload.kinds.includes("dom_canary");
  const kindsOnlyCanary = kindsCanary && task.payload.kinds.every((k) => k === "dom_canary");
  const execTask = isTest
    ? { id: task.id, type: testKind, username: task.payload.username || task.username, text: task.text || "", payload: { ...(task.payload || {}), test: true }, threadIg: "" }
    : task;
  const execLabel = isTest ? (TEST_LABEL[testKind] || "Test") : (TASK_LABEL[task.type] || task.type);
  // v7 feature 6: story replies and comments are outbound too - same caps, same gaps, same bookkeeping
  const outbound = ["dm", "followup", "story_reply", "comment"].includes(task.type);

  // local ceilings (the server enforces its own on top of these)
  const today = Shared.dayKey();
  const sentToday = s.sentLocal.day === today ? s.sentLocal.count : 0;
  if (outbound && sentToday >= p.maxDmsPerDay) { setLive({ why: `Local daily cap reached (${sentToday}/${p.maxDmsPerDay}). Nothing goes out from this browser today.`, next: "" }); return false; }
  if (outbound && now < s.nextSendAt) { setLive({ why: `Resting between messages: the next one goes out about ${Math.max(1, Math.round((s.nextSendAt - now) / MIN))} min from now (human-like gaps).`, next: "" }); return false; }

  // hourly cap: a real person never fires a burst of five messages inside one clock hour
  if (outbound) {
    const hourCap = Math.max(1, Math.min(12, p.maxPerHour || 3));
    const recent = (s.sendTimes || []).filter((ts) => ts > now - 60 * MIN);
    if (recent.length >= hourCap) {
      defer[task.id] = Math.max(defer[task.id] || now, Math.min(...recent) + 60 * MIN + rand(1, 6) * MIN);
      await set({ deferUntil: defer });
      setLive({ why: `Hourly cap reached (${hourCap} this hour). Waiting for the next clock hour.`, next: "" });
      return false;
    }
  }

  // hold: decide once, per task, how long to wait
  if (!(task.id in defer)) {
    const since = Shared.toMs(task.inboundAt) || now;
    defer[task.id] = since + holdMs(task, p);
    await set({ deferUntil: defer });
    const wait = defer[task.id] - now;
    if (wait > MIN) await log(`Holding ${task.type}${task.username ? " for @" + task.username : ""} for about ${Math.round(wait / MIN)} min so it doesn't go out instantly.`);
  }
  if (now < defer[task.id]) { setLive({ phase: "waiting", taskType: task.type, taskId: task.id, username: task.username || "", taskLabel: TASK_LABEL[task.type] || "", stepIndex: 0, stepTotal: 1, step: `Waiting ${Math.max(1, Math.round((defer[task.id] - now) / MIN))} more min before the ${task.type}`, screen: "", why: `Holding it like a person would: a ${task.type} that lands the second it is possible looks automated.`, next: `Then: ${task.type === "touch" ? "warm-touch first" : task.type === "dm" ? "open profile and send the opener" : task.type === "reply" ? "read and answer" : "send the follow-up"}` }); return false; }

  setLive({ phase: "working", taskType: task.type, taskId: task.id, username: execTask.username || "", taskLabel: execLabel, stepIndex: 1, stepTotal: 1, why: "", next: "",
    step: task.type === "touch" ? `Warming up @${task.username} before the opener` : `Opening ${task.type === "reply" || task.type === "followup" ? "the conversation" : "@" + (execTask.username || (execTask.payload && execTask.payload.postUrl) || "profile")}`, screen: "" });
  diary(`${execLabel}${execTask.username ? " for @" + execTask.username : ""}: starting now${isTest ? " (test bench: it runs immediately, nothing is paced)" : ""}`);
  let res;
  if (isTest && (Date.now() - s.lastIdentityAt > 10 * 60_000 || s.unknownIdentity > 0)) {
    // Safety first: a test must act as the account it is paired to, never as whoever happens to be logged in.
    diary("test bench: checking which Instagram account is logged in first");
    if (!(await checkIdentity(config))) res = { ok: false, code: "aborted", error: "identity check failed - wrong account or logged out", safeToRetry: false };
  }
  if (!res) {
    if (task.type === "warm") {
      try { res = await runWarmSession(task, config); } catch (e) { res = e instanceof TabLiveError ? { ok: false, code: "deferred_tab_live", safeToRetry: true, detail: "deferred: a live task owns the tab" } : { ok: false, code: "error", error: String(e), safeToRetry: true }; }
    } else if (task.type === "dom_canary" || (isTest && (testKind === "dom_canary" || kindsOnlyCanary))) {   // v7 feature 17: as its own type, as the test kind, or as a dom_canary-only kinds list
      /* v7 feature 17: the selector canary - a deliverability check that rides the test bench and
         reports itself as a per-check object in the task result. */
      diary("selector canary: self-testing that Instagram\x27s page markup still matches the selectors");
      const r = await withIgSurface("https://www.instagram.com/direct/inbox/", (tab) => chrome.tabs.sendMessage(tab.id, { type: "DOM_CANARY", config }).catch((e) => ({ ok: false, detail: String(e).slice(0, 120) })), "inbound").catch((e) => ({ ok: false, detail: e instanceof TabLiveError ? "deferred: a live task owns the tab" : String(e).slice(0, 120) }));
      const det = String((r && r.detail) || "");
      res = r && r.ok
        ? { ok: true, code: "sent", detail: det || "selectors OK", checks: [{ check: "dom_canary", ok: true, detail: det || "selectors OK" }] }
        : { ok: false, code: "canary_failed", detail: det || "the inbox page never answered", safeToRetry: false, checks: [{ check: "dom_canary", ok: false, detail: det || "no answer from the page" }] };
    } else {
      const url = (execTask.type === "reply" || execTask.type === "followup")
        ? `https://www.instagram.com/direct/t/${execTask.threadIg}/`
        : execTask.type === "like" && execTask.payload && execTask.payload.postUrl ? execTask.payload.postUrl
        : execTask.type === "harvest" && execTask.payload && execTask.payload.url ? execTask.payload.url
        : `https://www.instagram.com/${execTask.username || ""}/`;
      try {
        // v6.12: conversation work (reply, follow-up) runs on the permanent inbound tab; campaign
        // work (cold DMs, follows, likes, harvests) runs on the warm tab. The two never mix, so the
        // inbox-duty tab only ever talks to people who wrote first.
        const surface = execTask.type === "reply" || execTask.type === "followup" ? "inbound" : "warm";
        res = await withIgSurface(url, (tab) => chrome.tabs.sendMessage(tab.id, { type: "RUN_TASK", task: execTask, config }), surface);
      } catch (e) {
        if (e instanceof TabLiveError) {
          diary("the tab is still working on a live task - standing down instead of interrupting it");
          res = { ok: false, code: "deferred_tab_live", safeToRetry: true, detail: "deferred: a live task owns the tab (v6.14.2 task lock)" };
        } else {
          res = { ok: false, code: "error", error: String(e), safeToRetry: !isTest && (!outbound || /No tab|Receiving end/.test(String(e))) };
        }
      }
    }
  }
  res = res || { ok: false, code: "error", error: "no response", safeToRetry: false };
  /* v7 feature 17: a mixed kinds list (for example "dm" and "dom_canary" together) ran its real
     kind above - the DOM selector self-test still rides along in the same result's checks array. */
  if (kindsCanary && !kindsOnlyCanary && !(Array.isArray(res.checks) && res.checks.some((c) => c && c.check === "dom_canary"))) {
    try {
      const cr = await withIgSurface("https://www.instagram.com/direct/inbox/", (tab) => chrome.tabs.sendMessage(tab.id, { type: "DOM_CANARY", config }).catch((e) => ({ ok: false, detail: String(e).slice(0, 120) })), "inbound").catch((e) => ({ ok: false, detail: e instanceof TabLiveError ? "deferred: a live task owns the tab" : String(e).slice(0, 120) }));
      const det = String((cr && cr.detail) || "");
      res.checks = [{ check: "dom_canary", ok: !!(cr && cr.ok), detail: det || (cr && cr.ok ? "selectors OK" : "no answer from the page") }];
    } catch { /* the canary is an extra check; failing to run it never fails the task itself */ }
  }
  /* Truth check for a Follow the page did not confirm in time: reopen the profile and read the
     actual button state. Instagram often flips the button a beat late, and a private account
     turns it into "Requested" - both are successes, never failures. */
  if (execTask.type === "follow" && ["follow_unconfirmed", "no_follow_button"].includes(res.code) && execTask.username) {
    diary("the page did not confirm the follow - reopening the profile to check the real state");
    const v = await withIgSurface(`https://www.instagram.com/${execTask.username}/`, (tab) => chrome.tabs.sendMessage(tab.id, { type: "VERIFY_FOLLOW", config }), "warm").catch(() => null);
    if (v && v.state === "following") { diary("recheck: the follow went through after all"); res = { ok: true, code: "sent", detail: "followed", followed: [execTask.username] }; }
    else if (v && v.state === "requested") { diary("recheck: it became a follow request (their account is private)"); res = { ok: true, code: "requested", detail: "follow request sent (private account)", followed: [] }; }
  }
  /* No Message button, or the profile route failed to open a box: a person finds another door.
     v6.9: two more doors before giving up -
       1. the ig.me deep link (https://ig.me/m/username): Instagram's own official "message me"
          link. It lands straight in a conversation with that person - no profile visit, no
          Message button at all, nothing a layout change can hide.
       2. the direct composer (instagram.com/direct/new): type the username, pick them, send.
     The message waits in their message requests if they are private or not followed. */
  if (execTask.type === "dm" && ["no_message_button", "no_textbox"].includes(res.code) && execTask.username) {
    const u = String(execTask.username).replace(/^@/, "");
    diary(`no Message button on the profile - opening the dm deep link (ig.me/m/${u}) instead`);
    const directTask = { ...execTask, type: "dm_direct" };
    const r1 = await withIgSurface(`https://ig.me/m/${u}`, async (tab) => {
      for (let i = 0; i < 20; i++) {                    // ig.me bounces to instagram.com - wait for the landing
        try { const t = await chrome.tabs.get(tab.id); if ((t.url || "").startsWith("https://www.instagram.com/")) break; } catch {}
        await sleep(500);
      }
      await waitReady(tab.id);
      return await chrome.tabs.sendMessage(tab.id, { type: "RUN_TASK", task: directTask, config }).catch((e) => ({ ok: false, code: "error", error: String(e), safeToRetry: true }));
    }, "warm").catch((e) => e instanceof TabLiveError ? { ok: false, code: "deferred_tab_live", safeToRetry: true, detail: "deferred: a live task owns the tab" } : { ok: false, code: "error", error: String(e), safeToRetry: true });
    if (r1 && r1.ok) {
      diary("the deep link worked - the message is out");
      res = { ...r1, safeToRetry: false };
    } else {
      diary("the deep link did not open a box - opening the direct composer instead (the message will land in their message requests if they are private)");
      const firstDetail = [res.detail, r1 && !r1.ok ? `deep-link route: ${r1.detail || r1.code || "failed"}` : ""].filter(Boolean).join("; ");
      const composerTask = { ...execTask, type: "dm_new" };
      const r2 = await withIgSurface("https://www.instagram.com/direct/new/", (tab) => chrome.tabs.sendMessage(tab.id, { type: "RUN_TASK", task: composerTask, config }), "warm").catch((e) => e instanceof TabLiveError ? { ok: false, code: "deferred_tab_live", safeToRetry: true, detail: "deferred: a live task owns the tab" } : { ok: false, code: "error", error: String(e), safeToRetry: true });
      if (r2) {
        res = { ...r2, safeToRetry: isTest ? false : !!r2.safeToRetry };
        if (!r2.ok && firstDetail) res.detail = `${firstDetail}; composer route: ${r2.detail || r2.code || "failed"}`;
      }
    }
  }
  if (isTest && res.ok && res.detail === "already following") res = { ...res, code: "already_following" };

  setLive({ phase: "idle", taskType: "", taskId: null, username: "", step: "", screen: "", note: res.ok ? `${execLabel}: ${res.detail || res.code || "done"}` : `${execLabel} failed (${res.code})`, lastError: res.ok ? "" : String(res.error || res.code || "").slice(0, 160), why: "", next: "" });

  /* v7: extra result fields ride along (igMessageId from the network send confirmation, followsYou
     from a profile read, storyResult for story replies, checks for the selector canary), and a
     result the server cannot take right now is queued in the outbox instead of lost (v7 feature 14). */
  const resultBody = { id: task.id, ok: !!res.ok, code: res.code, error: res.error || "", safeToRetry: !!res.safeToRetry, liked: res.liked || 0, detail: res.detail || "",
    followed: res.followed || [], followedCount: res.followedCount || 0, discovered: res.discovered || [],
    threadIg: res.threadIg || "",   // v6.12: the thread id we sent in, parsed from the /direct/t/ URL - the server saves it so follow-ups never wait on an inbox read
    ...(res.voice ? { voice: { code: String(res.voice.code || ""), verified: !!res.voice.verified, detail: String(res.voice.detail || "").slice(0, 200) } } : {}),   // v5.1: the voice verdict rides to the once-per-lead ledger
    ...(res.igMessageId ? { igMessageId: String(res.igMessageId).slice(0, 120) } : {}),
    ...(Number.isInteger(res.followsYou) ? { followsYou: res.followsYou } : {}),
    ...(task.type === "story_reply" ? { storyResult: res.code === "sent" ? "replied" : res.code === "story_missing" ? "missing" : String(res.code || "") } : {}),
    ...(Array.isArray(res.checks) && res.checks.length ? { checks: res.checks } : {}) };
  try { await api("/ext/tasks/result", resultBody); }
  catch { await queueReport("/ext/tasks/result", resultBody); await log("The server did not take a task result just now - it is queued and goes out with the next good connection.", "warn"); }
  if (task.type === "touch") await log(`Warm-touch @${task.username}: ${res.ok ? res.detail || "done" : "skipped (" + res.code + ")"}`, res.ok ? "info" : "warn");
  else if (isTest) await log(`${execLabel}${execTask.username ? " @" + execTask.username : ""}: ${res.ok ? res.detail || res.code || "done" : "failed (" + res.code + ")"}`, res.ok ? "good" : "warn");
  else if (task.type !== "warm") await log(`${task.type}${task.username ? " @" + task.username : ""}: ${res.ok ? "sent" : "did not send (" + res.code + ")"}`, res.ok ? "good" : "warn");

  // local bookkeeping
  delete defer[task.id];
  const patch = { deferUntil: defer };
  if (res.ok && outbound) {
    patch.sentLocal = { day: today, count: sentToday + 1 };
    // Gap between two outbound messages: log-normal (mostly quick, sometimes long), floor = the
    // shortest gap you set, hard ceiling 45 minutes. Never a metronome, never a three-hour silence.
    const typical = Math.max(4, (p.minGapMin + p.maxGapMin) / 2);
    patch.nextSendAt = Date.now() + Math.max(p.minGapMin * MIN, lnHold(typical, 0.8));
    patch.sendTimes = [...(s.sendTimes || []).filter((ts) => ts > Date.now() - 60 * MIN), Date.now()].slice(-40);
    diary(`${task.type}${task.username ? " to @" + task.username : ""}: sent. Next message waits its human gap (about ${Math.round(Math.max(p.minGapMin, (patch.nextSendAt - Date.now()) / MIN))} min).`);
  } else if (res.ok) {
    diary(isTest ? `${execLabel}: finished - ${res.detail || res.code || "done"}` : `${task.type}${task.username ? " for @" + task.username : ""}: done (${res.detail || "ok"})`);
  }
  if (res.ok) patch.failStreak = 0;
  else if (!isTest && !BENIGN.includes(res.code)) patch.failStreak = s.failStreak + 1;   // a failed test is not an automation failure
  await set(patch);

  /* v7 feature 20: count today's done warm/test work for the fleet stats. */
  if (task.type === "warm") fleetDone.warm++; else if (isTest) fleetDone.test++;
  if (["blocked", "checkpoint"].includes(res.code)) {
    await reportWarning(res.trigger || (res.code === "blocked" ? "rate_limit" : "checkpoint"), "task " + task.type);
  } else if (res.code === "login_required") {
    await lock("Instagram is logged out on this browser.", 1);
  } else if (patch.failStreak >= 3) {
    await set({ failStreak: 0 });
    notify("fail", `${await accountLabel()}: three failures in a row`, "Taking a 1 hour break. The activity log shows what failed.").catch(() => {});   // v7 feature 12
    await lock("Three failures in a row. Taking a 1 hour break.", 1);
  }
  return true;
}

/* ---------- idle "just browsed" sessions ----------
   An account that only ever appears on Instagram to send messages looks fake. Between tasks, every
   couple of hours, it sometimes simply hangs out for a couple of minutes: scrolls the feed or
   explore, maybe likes one post. No messages involved, nothing scheduled - just presence. */
let idling = false;
async function maybeIdle(config) {
  if (idling) return;
  const s = await store();
  if (s.localKill || Date.now() < s.lockUntil || !Shared.inWindow(s.prefs)) return;
  const gap = (2.2 + Math.random() * 2.3) * HOUR;      // one little browse every 2-4.5 hours, give or take
  if (s.lastIdleAt && Date.now() - s.lastIdleAt < gap) return;
  if (Math.random() < 0.35) { await set({ lastIdleAt: Date.now() }); return; }   // sometimes it just doesn't feel like it
  idling = true;
  try {
    const minutes = 1 + Math.random() * 2.5;
    await set({ lastIdleAt: Date.now() });
    const url = Math.random() < 0.25 ? "https://www.instagram.com/explore/" : "https://www.instagram.com/";
    setLive({ phase: "browsing", taskType: "warm", taskId: null, username: "", taskLabel: "Just being here", step: `Just browsing for about ${Math.round(minutes)} min (no messages involved)`, screen: "idle browse", note: "", why: "", next: "" });
    diary(`idle browse: hanging out on Instagram for about ${Math.round(minutes)} min, no messages involved`);
    const r = await withIgSurface(url, (tab) => chrome.tabs.sendMessage(tab.id, { type: "RUN_TASK", config,
      task: { id: "idle-" + Date.now(), type: "warm", payload: { minutes, likes: Math.random() < 0.4 ? 1 : 0, pace: 1.2 } } }).catch(() => null), "warm");
    await log(`Just browsed Instagram for about ${Math.round(minutes)} min${r?.liked ? `, liked ${r.liked} post${r.liked === 1 ? "" : "s"}` : ""}. No messages involved.`);
  } catch { /* a failed idle browse is nothing */ }
  finally { idling = false; }
}
