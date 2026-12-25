/* Endpoints the Chrome extension calls. Auth: "Authorization: Bearer <account token>". */
const fs = require("node:fs");
const path = require("node:path");
const { now, str, num, HttpError, j } = require("./util");

const EVENT_KINDS = ["action_blocked", "checkpoint", "login_required", "selector_error", "ip_changed"];
const PULSE_MAX_MS = 25_000;

/* The handlers are shared: the Chrome extension reaches them at /ext/* with the account's own token, and the runner
   reaches the same ones at /runner/a/:id/* with the runner token (see runner.js). */
function touchSeen(ctx, account) {
  const wasOnline = account.last_seen_at && now() - account.last_seen_at < 90_000;
  ctx.db.run("UPDATE accounts SET last_seen_at = ? WHERE id = ?", now(), account.id);
  if (!wasOnline) ctx.bus.publish({ t: "account", id: account.id });
}
function registerExt(router, ctx) {
  const { db, accounts, bus } = ctx;
  const authed = (handler) => async (c) => {
    const m = /^Bearer\s+(\S+)$/i.exec(String(c.req.headers.authorization || ""));
    const account = m ? accounts.byToken(m[1]) : null;
    if (!account) throw new HttpError(401, "Unknown or expired token. Pair the extension again.");
    touchSeen(ctx, account);
    return handler({ ...c, account });
  };
  const H = makeHandlers(ctx, "ext");
  for (const [method, path, name] of ROUTES) router[method]("/ext" + path, authed(H[name]));
}
const ROUTES = [["get", "/config", "config"], ["get", "/pulse", "pulse"], ["post", "/heartbeat", "heartbeat"], ["post", "/event", "event"], ["post", "/quarantine", "quarantine"], ["post", "/log", "log"],
  ["post", "/status", "status"], ["get", "/tasks/next", "tasksNext"], ["post", "/tasks/result", "tasksResult"], ["post", "/inbox/sync", "inboxSync"], ["get", "/leads", "leads"],
  ["post", "/readstate", "readstate"], ["post", "/lead-posts", "leadPosts"], ["post", "/warning-shot", "warningShot"], ["get", "/voice-clip/:taskId", "voiceClip"]];
function makeHandlers(ctx, via) {
  const { db, accounts, scheduler, leads, bus } = ctx;
  const H = {};
  /* Role separation, enforced on the server: this API only serves sender accounts. */
  const senderOnly = (a) => { if (a.kind !== "sender") throw new HttpError(403, "Only sender accounts can use this."); };

  /* v5: a minimum extension version can be enforced from Settings (min_ext_version). An older extension
     keeps its inbox sync, results and replies, but outbound sending is held so an outdated build can
     never mis-handle a new task shape. Minimal semver compare: numeric major.minor.patch. */
  const semverParts = (v) => String(v || "").split(/[.-]/)[0].split(".").map((n) => parseInt(n, 10) || 0);
  const versionLt = (a, b) => { const x = semverParts(a), y = semverParts(b); for (let i = 0; i < 3; i++) { if ((x[i] || 0) < (y[i] || 0)) return true; if ((x[i] || 0) > (y[i] || 0)) return false; } return false; };
  const versionBlock = (account) => {
    const min = str(db.setting("min_ext_version", ""), 20);
    if (!min) return null;
    return versionLt(account.last_version, min) ? `Update the extension to ${min} or newer (this one reports ${account.last_version || "no version"}). Outbound sending is paused until then.` : null;
  };

  H.config = ({ account, query }) => {
    const cfg = accounts.config(account), taskId = num(query.get("task"));
    if (taskId) {            // last check before a message goes out: is this task still this account's to send?
      const t = db.get("SELECT status, account_id FROM tasks WHERE id = ?", taskId);
      cfg.taskOk = !!t && t.status === "pending" && (t.account_id === null || t.account_id === account.id);
    }
    const block = versionBlock(account);
    return { ...cfg, blocked: !!block, ...(block ? { message: block } : {}) };
  };

  /* Long poll. The extension sends the revision it last saw; this answers when something changed for it
     (a lead approved, a pause, a setting) or after 25 seconds, so commands from the dashboard land within a second. */
  H.pulse = async ({ account, query, req }) => {
    const since = num(query.get("rev"), -1), wait = Math.max(0, Math.min(PULSE_MAX_MS, num(query.get("wait"), PULSE_MAX_MS)));
    const ac = new AbortController(); req.on("close", () => ac.abort());
    const rev = await bus.waitForChange(account.id, since, wait, ac.signal);
    const st = accounts.effectiveState(accounts.byId(account.id));
    const block = versionBlock(account);
    return { rev, state: st.state, changed: rev !== since, serverTime: now(), blocked: !!block, ...(block ? { message: block } : {}) };
  };

  H.heartbeat = ({ account, body }) => {
    db.run("UPDATE accounts SET last_version = ?, logged_in_as = ?, last_mode = ?, proxy_ip = COALESCE(NULLIF(?, ''), proxy_ip) WHERE id = ?", str(body.version, 20), str(body.loggedInAs, 40), body.mode === "sender" ? "sender" : null, str(body.proxyIp, 60), account.id);
    /* v5: fleet stats + IP guard. The heartbeat may carry ipHash plus a few counters; they land in
       accounts.ext_stats as JSON. When the reported IP hash differs from the stored one, the change
       time is recorded (and the /ext/event ip_changed kind reports it actively too). */
    const ip = str(body.ipHash || "", 80);
    const statKeys = ["ipHash", "userActive", "uptimeMs", "windowCount", "tasksDoneToday", "memMb"];
    const stats = {};
    for (const k of statKeys) if (body[k] !== undefined) stats[k] = body[k];
    if (Object.keys(stats).length || ip) {
      const cur = db.get("SELECT ip_hash, ext_stats FROM accounts WHERE id = ?", account.id);
      const patch = {};
      if (Object.keys(stats).length) patch.ext_stats = JSON.stringify({ ...j(cur?.ext_stats, {}), ...stats, at: now() });
      if (ip && ip !== (cur?.ip_hash || "")) {
        patch.ip_hash = ip;
        if (cur?.ip_hash) patch.ip_changed_at = now();
      }
      if (Object.keys(patch).length) db.run(`UPDATE accounts SET ${Object.keys(patch).map((k) => k + " = ?").join(", ")} WHERE id = ?`, ...Object.values(patch), account.id);
    }
    bus.publish({ t: "account", id: account.id });
    const block = versionBlock(account);
    return { ok: true, blocked: !!block, ...(block ? { message: block } : {}) };
  };

  H.event = ({ account, body }) => {
    if (!EVENT_KINDS.includes(body.kind)) throw new HttpError(400, "Unknown event.");
    /* v5: the extension saw the network address move. Recorded on the account row + a warn note. */
    if (body.kind === "ip_changed") {
      db.run("UPDATE accounts SET ip_changed_at = ? WHERE id = ?", now(), account.id);
      accounts.note(account, "warn", `${account.label}: its IP address changed. Pacing counters are per IP, so the new line starts fresh.`, "ip_changed");
      return { ok: true };
    }
    accounts.recordEvent(account, body.kind, body.detail);
    return { ok: true };
  };

  /* Checkpoint auto-kill switch. The extension calls this the moment it sees a rate-limit or warning screen. */
  H.quarantine = ({ account, body }) => {
    senderOnly(account);
    const trigger = ["rate_limit", "automation_warning", "checkpoint", "suspended"].includes(body.trigger) ? body.trigger : "rate_limit";
    const hard = trigger === "checkpoint" || trigger === "suspended";
    const label = { rate_limit: "Instagram said to try again later", automation_warning: "Instagram suspects automated behavior", checkpoint: "Instagram asked for a security check", suspended: "Instagram suspended or disabled the account" }[trigger];
    db.run("INSERT INTO events(account_id, kind, detail, at) VALUES(?,?,?,?)", account.id, hard ? "checkpoint" : "action_blocked", str(body.url, 120), now());
    const r = accounts.quarantine(account, { reason: label, trigger, needsReset: hard });
    return { ok: true, quarantined: true, already: !!r.already, moved: r.moved, released: r.released, until: accounts.byId(account.id).cooldown_until };
  };

  /* The extension's own log lines, so the dashboard can show what each browser is doing right now. */
  H.log = ({ account, body }) => {
    const lines = (Array.isArray(body.lines) ? body.lines : []).slice(0, 20);
    for (const l of lines) accounts.note(account, ["good", "warn", "bad"].includes(l?.level) ? l.level : "info", `${account.label}: ${str(l?.text, 200)}`, "extension");
    return { ok: true, n: lines.length };
  };

  /* Senders Live: the extension posts what it is doing right now (task, step, screen, counts) whenever
     something changes and at least every ~20s. The runner's heartbeats already cover runner accounts.
     v3.4: the blob can also carry a small batch of NEW narrated diary lines (plain-English micro-steps:
     "opened @x's profile", "watched their story", "typing the opener"). They go into the in-memory
     diary ring for the Day diary page AND into the activity table, so they survive a restart and
     show up in the dashboard's live feed too. */
  H.status = ({ account, body }) => {
    if (ctx.live && Array.isArray(body.diary) && body.diary.length) {
      const added = ctx.live.diaryAdd(account.id, body.diary);
      if (added) for (const raw of body.diary.slice(0, 20)) {
        const text = String(raw || "").trim(); if (!text) continue;
        db.run("INSERT INTO activity(at, account_id, level, kind, text) VALUES(?,?,?,?,?)", now(), account.id, "info", "narration", `${account.label}: ${str(text, 200)}`);
        ctx.bus?.publish({ t: "activity", accountId: account.id, level: "info", text: `${account.label}: ${str(text, 200)}` });
      }
    }
    if (!ctx.live) return { ok: true };
    const blob = ctx.live.update(account.id, {
      phase: ["idle", "waiting", "working", "browsing", "inbox", "identity", "paused", "quarantined", "offline"].includes(body.phase) ? body.phase : "idle",
      taskType: str(body.taskType, 20), taskId: num(body.taskId) || null, username: str(body.username, 40),
      taskLabel: str(body.taskLabel, 40), stepIndex: Math.max(0, Math.min(40, num(body.stepIndex, 0))), stepTotal: Math.max(0, Math.min(40, num(body.stepTotal, 0))),
      next: str(body.next, 160), why: str(body.why, 200),
      step: str(body.step, 160), screen: str(body.screen, 40), note: str(body.note, 160),
      sentToday: Math.max(0, Math.min(999, num(body.sentToday, 0))), capToday: Math.max(0, Math.min(999, num(body.capToday, 0))),
      lastError: str(body.lastError, 200), driver: str(body.driver, 10) || account.driver || "extension",
      logLine: str(body.logLine, 200), version: str(body.version, 20)
    });
    ctx.bus.publish({ t: "live", id: account.id, status: blob });
    return { ok: true };
  };

  H.tasksNext = ({ account, query }) => {
    const exclude = String(query.get("exclude") || "").split(",").map(Number).filter(Number.isFinite);
    // test=1: the browser is paused or outside the sending hours and asks ONLY for queued test-bench work.
    // replies=1 (with test=1): due conversation replies go out at any hour too - v3.9.1's 24/7 replies.
    //   (A dashboard-paused account still gets tests only; the scheduler enforces that.)
    // v5: an extension below the enforced minimum version keeps tests/replies/results but no outbound.
    const block = versionBlock(account);
    return scheduler.nextTask(account, exclude, via, { testOnly: query.get("test") === "1", replies: query.get("test") === "1" && query.get("replies") === "1", ...(block ? { noOutbound: true, blockReason: block } : {}) });
  };
  H.tasksResult = ({ account, body }) => scheduler.result(account, body);

  /* v5.1 voice clips: the bytes behind a served task's payload.voice.url. Only the account the task
     was served to can fetch it, only while the task is the one the clip was locked to, and the
     response carries the fallback text too so the browser never needs a second round trip. */
  H.voiceClip = ({ account, params }) => {
    if (!ctx.voice) throw new HttpError(404, "Voice is not available on this server.");
    const taskId = Number(params.taskId);
    const t = taskId ? db.get("SELECT * FROM tasks WHERE id = ?", taskId) : null;
    if (!t) throw new HttpError(404, "Task not found.");
    if (t.account_id && t.account_id !== account.id) throw new HttpError(403, "That task belongs to another account.");
    const s = db.get("SELECT * FROM voice_sends WHERE task_id = ?", taskId);
    if (!s) throw new HttpError(404, "No voice clip is attached to this task.");
    const row = s.clip_id ? ctx.voice.clip(s.clip_id) : null;
    if (!row || !row.data) throw new HttpError(404, "The clip is gone (deleted from the dashboard): send the text version.");
    return { name: row.name, mime: row.mime, dataB64: row.data, text: str(t.text, 500), step: s.step };
  };

  /* v5: read receipts. The extension reports which threads the lead has seen; the lead's last_seen_at
     powers the seen-no-reply waterfall, so the sequence can stand down politely when it is read. */
  H.readstate = ({ account, body }) => {
    senderOnly(account);
    const threads = (Array.isArray(body.threads) ? body.threads : []).slice(0, 200);
    let updated = 0;
    for (const th of threads) {
      const id = str(th?.igThreadId || "", 80);
      if (!id) continue;
      const l = db.get("SELECT id FROM leads WHERE client_id = ? AND thread_ig = ?", account.client_id, id);
      if (!l) continue;
      if (th.seen) { leads.touch(l.id, { last_seen_at: now() }); updated++; }
    }
    return { ok: true, updated };
  };

  /* v5: the extension fills the per-lead hook from the lead's latest post while it browses. */
  H.leadPosts = ({ account, body }) => {
    senderOnly(account);
    const posts = (Array.isArray(body.posts) ? body.posts : []).slice(0, 20);
    let updated = 0;
    for (const p of posts) {
      const u = str(p?.username || "", 40).toLowerCase().replace(/^@/, "");
      if (!/^[a-z0-9._]{1,30}$/.test(u)) continue;
      const l = db.get("SELECT id FROM leads WHERE client_id = ? AND username = ?", account.client_id, u);
      if (!l) continue;
      leads.touch(l.id, { last_post_text: str(p.text || "", 1000), last_post_url: str(p.url || "", 300) });
      updated++;
    }
    return { ok: true, updated };
  };

  /* v5: warning-shot evidence. When the extension trips a rate-limit or warning screen it saves a
     screenshot here so the dashboard can show exactly what Instagram displayed. Capped at 400KB per
     shot and 200 shots kept (older files and rows are pruned). */
  H.warningShot = ({ account, body }) => {
    senderOnly(account);
    const raw = String(body.shot || "");
    const m = /^data:image\/(png|jpe?g);base64,(.+)$/is.exec(raw);
    const b64 = m ? m[2] : raw.replace(/^data:[^,]+,/, "");
    let buf; try { buf = Buffer.from(b64, "base64"); } catch { buf = Buffer.alloc(0); }
    if (!buf.length) throw new HttpError(400, "The screenshot came through empty.");
    if (buf.length >= 400 * 1024) throw new HttpError(413, "The screenshot is over the 400KB limit.");
    const dir = path.join(process.cwd(), "data", "shots");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `w${account.id}_${Date.now()}.jpg`);
    fs.writeFileSync(file, buf);
    db.run("INSERT INTO warning_shots(account_id, at, trigger, url, path, bytes) VALUES(?,?,?,?,?,?)", account.id, now(), str(body.trigger || "", 40), str(body.url || "", 200), file, buf.length);
    accounts.note(account, "warn", `${account.label} saved a warning screenshot (${Math.round(buf.length / 1024)}KB).`, "warning_shot");
    const old = db.all("SELECT id, path FROM warning_shots WHERE id NOT IN (SELECT id FROM warning_shots ORDER BY at DESC, id DESC LIMIT 200)");
    for (const r of old) { try { fs.unlinkSync(r.path); } catch { /* already gone */ } }
    if (old.length) db.run(`DELETE FROM warning_shots WHERE id IN (${old.map((r) => r.id).join(",")})`);
    return { ok: true };
  };

  H.inboxSync = ({ body }) => {
    /* v6: the inbox-reading feature is gone from the server. Inbound replies live 100% on the
       InstantDM engine now (see src/instantdm.js), so this sync is accepted and discarded: nothing
       is recorded, triaged or drafted from it. The endpoint answers so an unmodified extension
       keeps running cleanly. */
    const threads = Array.isArray(body.threads) ? body.threads.length : 0;
    return { ok: true, threads, drafting: 0, dnc: 0, triaged: 0, retired: "inbox reading moved to InstantDM (v6)" };
  };

  H.leads = ({ account, query }) => {
    senderOnly(account);
    const limit = Math.min(500, num(query.get("limit"), 300));
    const client = accounts.clientFor(account), seqLen = client ? j(client.followups, []).length : 0;
    const rows = db.all("SELECT * FROM leads WHERE client_id = ? AND review = 'approved' ORDER BY COALESCE(last_activity_at, updated_at) DESC LIMIT ?", account.client_id, limit);
    return { leads: rows.map((l) => ({ username: l.username, name: l.name, customerType: l.detected_niche || l.lead_type_name, stage: l.stage,
      nextFollowUpAt: l.next_follow_at || null, lastActivityAt: l.last_activity_at || null, followUpStep: l.follow_step, followUpTotal: l.no_followup ? 0 : seqLen })) };
  };
  return H;
}
module.exports = { registerExt, makeHandlers, touchSeen, ROUTES };
