/* Maison Setter live screen — repaints the whole "what is it doing" picture every second. */
const $ = (id) => document.getElementById(id);
const P = Shared;
try { $("ver").textContent = "v" + (chrome.runtime.getManifest ? chrome.runtime.getManifest().version : ""); } catch { /* no manifest */ }

const NOW_PHASE = { idle: "Idle — nothing scheduled this minute", waiting: "Waiting out a human-like pause", working: "Working on a task", browsing: "Browsing Instagram like a person", inbox: "Checking the inbox for replies", identity: "Checking who is logged in", paused: "Paused", quarantined: "Quarantined", offline: "Not connected" };
const TASK_LABELS = { dm: "First message", followup: "Follow-up", reply: "Reply", touch: "Warm-touch", warm: "Warm-up session", story_reply: "Story reply", comment: "Comment" };
const STATE_KEYS = ["server", "token", "localKill", "status", "log", "lockUntil", "lockReason", "sentLocal", "pulseAt", "conn"];
const readState = () => chrome.storage.local.get(STATE_KEYS);
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });

/* ---------- instagram tab: open or closed? ---------- */
async function paintIg() {
  const tabs = await chrome.tabs.query({ url: "https://www.instagram.com/*" }).catch(() => []);
  const dot = $("igDot"), t = $("igText"), n = tabs.length;
  dot.className = "dot " + (n ? "on" : "off");
  t.textContent = n ? `Instagram tab: open (${n})` : "Instagram tab: closed";
  $("openIg").hidden = !!n;
}
$("openIg").addEventListener("click", () => chrome.tabs.create({ url: "https://www.instagram.com/" }));
$("launch").addEventListener("click", async () => {
  const b = $("launch"); b.disabled = true; b.textContent = "…";
  await chrome.runtime.sendMessage({ type: "LAUNCH" }).catch(() => null);
  b.disabled = false; b.textContent = "Launch";
  paint();
});

/* ---------- header chip + banners ---------- */
function paintStatus(s) {
  const c = s.status, now = Date.now(), locked = s.lockUntil && now < s.lockUntil, chip = $("state");
  const live = s.pulseAt && now - s.pulseAt < 45_000;
  if (s.localKill) { chip.textContent = "Stopped by you"; chip.className = "chip bad"; }
  else if (!s.token) { chip.textContent = "Not paired"; chip.className = "chip warn"; }
  else if ((c && c.state === "quarantined") || (locked && /quarantined/i.test(s.lockReason || ""))) { chip.textContent = "Quarantined"; chip.className = "chip bad"; }
  else if (locked) { chip.textContent = "Paused for safety"; chip.className = "chip bad"; }
  else if (c && c.state !== "active") { chip.textContent = c.state === "quarantined" ? "Quarantined" : "Paused"; chip.className = "chip warn"; }
  else { chip.textContent = live ? "Running" : "Running (server quiet)"; chip.className = "chip ok"; }

  const lock = $("lockNote"); lock.hidden = !locked; lock.textContent = locked ? `Paused until ${clock(s.lockUntil)}: ${s.lockReason || "safety pause"}` : "";
  const rs = $("reason"); const r = c && c.state !== "active" ? (c.reason || "") : ""; rs.hidden = !r || s.localKill; rs.textContent = r;
  $("pulseText").textContent = s.pulseAt ? P.ago(s.pulseAt) : "-";
  const sentToday = Math.max(s.sentLocal?.day === P.dayKey() ? s.sentLocal.count : 0, c?.sentToday || 0), cap = c?.capToday || 0;
  $("sentNum").textContent = `${sentToday} / ${cap || "?"}`;
  $("sentBar").max = Math.max(1, cap); $("sentBar").value = sentToday;
  $("localText").textContent = String(s.sentLocal?.day === P.dayKey() ? s.sentLocal.count : 0);
  $("lockText").textContent = locked ? clock(s.lockUntil) : "not paused";
  $("stop").hidden = !!s.localKill; $("go").hidden = !s.localKill;
}

/* ---------- the "doing right now" card, from the background worker ---------- */
let lastFeedSig = "";
function paintNow(r) {
  const l = r?.live || {};
  const who = l.username ? " @" + l.username : "";
  const label = l.taskLabel || TASK_LABELS[l.taskType] || "";
  const stepBit = l.stepIndex && l.stepTotal ? ` (step ${l.stepIndex}/${l.stepTotal})` : "";
  const big = (l.phase === "working" || l.phase === "browsing") && label
    ? `${label}${who}${stepBit}: ${l.step || "in progress"}`
    : (NOW_PHASE[l.phase] || l.note || "Connected");
  $("nowPhase").textContent = NOW_PHASE[l.phase] || l.phase || "—";
  $("nowText").textContent = big;
  const sc = $("nowScreen"); sc.hidden = !l.screen; sc.textContent = l.screen || "";
  const wrap = $("nowProgressWrap");
  if (l.stepIndex && l.stepTotal && l.stepTotal > 1) { wrap.hidden = false; $("nowBar").max = l.stepTotal; $("nowBar").value = l.stepIndex; $("nowStepLabel").textContent = label || "Step"; $("nowStepNum").textContent = `${l.stepIndex} / ${l.stepTotal}`; }
  else wrap.hidden = true;
  const why = $("nowWhy"); why.hidden = !l.why; why.textContent = l.why ? "Why waiting: " + l.why : "";
  const nx = $("nowNext"); nx.hidden = !l.next; nx.textContent = l.next ? "Next: " + l.next : "";
  const err = $("nowErr"); err.hidden = !l.lastError; err.textContent = l.lastError ? "Last error: " + l.lastError : "";
}

/* ---------- live narration feed (diary lines, newest first) ---------- */
function paintFeed(r) {
  const lines = (r?.diary || []).slice(0, 40), list = $("feed");
  $("feedStamp").textContent = lines.length ? `${lines.length} recent moves` : "";
  const sig = lines.map((x) => x.text).join("|");
  if (sig === lastFeedSig) return;
  list.replaceChildren();
  for (const x of lines) {
    const li = document.createElement("li");
    const at = document.createElement("span"); at.className = "at"; at.textContent = clock(x.at);
    const tx = document.createElement("span"); tx.textContent = x.text;
    li.append(at, tx); list.append(li);
  }
}

/* ---------- activity log ---------- */
function paintLog(s) {
  const list = $("log"), lines = s.log || [];
  list.replaceChildren();
  for (const line of lines) { const li = document.createElement("li"); li.textContent = line; list.append(li); }
}

async function paint() {
  const [r, s] = await Promise.all([chrome.runtime.sendMessage({ type: "GET_LIVE" }).catch(() => null), readState()]);
  paintNow(r); paintFeed(r); paintStatus(s); paintLog(s);
  paintIg();
}
$("copyLog").addEventListener("click", async () => { const { log } = await chrome.storage.local.get({ log: [] }); try { await navigator.clipboard.writeText(log.join("\n")); $("copyLog").textContent = "Copied"; setTimeout(() => { $("copyLog").textContent = "Copy"; }, 1200); } catch { /* clipboard refused */ } });
$("stop").addEventListener("click", async () => { await chrome.storage.local.set({ localKill: true }); paint(); });
$("go").addEventListener("click", async () => { await chrome.storage.local.set({ localKill: false, lastIdentityAt: 0 }); paint(); });

paint();
setInterval(paint, 1000);
chrome.storage.onChanged.addListener(paint);
