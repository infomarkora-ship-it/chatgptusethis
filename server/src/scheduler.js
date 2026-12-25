/* Scheduler: hands the extension its next task, spreads warm-up sessions through the day,
   books follow-ups, and applies the result the extension reports. */
const { now, DAY, HOUR, MIN, j, fill, str, num, rand, HttpError } = require("./util");
const tzlib = require("./tz");

const OUTBOUND = ["dm", "followup", "story_reply"];   // story_reply is an outbound send too (v5 story-first openers)
const TOUCH_MIN = 10, TOUCH_MAX = 30;     // minutes between the warm-touch and the cold opener
const TERMINAL_CODES = ["existing_thread", "private_cant_message", "cant_message", "invalid_profile", "lead_replied", "unconfirmed"];

function createScheduler(ctx) {
  const { db, accounts, leads, bus, warmup } = ctx;
  const clientOf = (id) => (id ? db.get("SELECT * FROM clients WHERE id = ?", id) : null);

  function variantFor(account) {
    const w = accounts.warm(account);
    if (accounts.health(account).level !== "healthy") return "careful";
    if (w.stage === "active") return "settled";
    return w.day <= 3 ? "gentle" : "steady";
  }

  /* Warm-up sessions are booked lazily, a few per day at random times inside the sending hours.
     How many depends on what today's program phase asks for. */
  function ensureDailyWarm(account) {
    const rules = accounts.rulesFor(account), t = now(), start = tzlib.startOfDay(t, rules.tz), end = start + DAY;
    const have = db.get("SELECT COUNT(*) AS n FROM tasks WHERE account_id = ? AND type = 'warm' AND not_before >= ? AND not_before < ?", account.id, start, end).n;
    const w = accounts.warm(account);
    const plan = warmup ? warmup.dayPlan(w.stage === "active" ? 12 : w.day) : null;
    const target = w.stage === "warming" ? (plan ? plan.sessions : w.day <= 2 ? 2 : w.day <= 5 ? 3 : 4) : 2;
    if (have >= target) return;
    const winStart = start + (rules.send_start + 0.4) * HOUR, winEnd = start + (rules.send_end - 0.5) * HOUR;
    const from = Math.max(t + 2 * MIN, winStart);
    if (from >= winEnd) return;
    const n = target - have, slot = (winEnd - from) / n;
    for (let i = 0; i < n; i++) {
      const nb = Math.floor(from + slot * i + Math.random() * slot * 0.7);
      db.run("INSERT INTO tasks(account_id, client_id, type, status, not_before, created_at) VALUES(?,?,?,?,?,?)", account.id, account.client_id, "warm", "pending", nb, t);
    }
  }

  /* Who this account may follow in this warm-up session: a few from the campaign's follow pool plus the
     accounts the AI discovered while browsing (stored per campaign in follow_discovered), never the same
     one twice, and never above the daily cap (lower while the account is still warming up).
     Discovered accounts come first, so the following list keeps growing with fresh, real-looking accounts
     even when the hand-picked pool is small. */
  const FOLLOW_CAP = () => Math.max(0, Math.min(8, Math.round(Number(db.setting("follow_cap", 3)))));
  function followsFor(account) {
    const client = accounts.clientFor(account), pool = j(client?.follow_pool, []), found = j(client?.follow_discovered, []);
    if (!pool.length && !found.length) return [];
    const w = accounts.warm(account);
    const plan = warmup ? warmup.dayPlan(w.stage === "active" ? 12 : w.day) : null;
    const cap = Math.min(FOLLOW_CAP(), plan ? plan.follows : w.stage === "warming" ? 1 : FOLLOW_CAP());
    const today = db.get("SELECT COUNT(*) AS n FROM follows WHERE account_id = ? AND at >= ?", account.id, now() - DAY).n, left = Math.min(3, cap - today);
    if (left <= 0) return [];
    const done = new Set(db.all("SELECT username FROM follows WHERE account_id = ?", account.id).map((r) => r.username)), mine = new Set(db.all("SELECT ig_username FROM accounts").map((r) => r.ig_username));
    const freshFound = found.filter((u) => !pool.includes(u)).sort(() => Math.random() - 0.5);
    return [...freshFound, ...pool].filter((u) => !done.has(u) && !mine.has(u)).slice(0, left);
  }

  /* The extension collected candidate accounts while browsing explore / the feed. Validate each one and
     keep them on the campaign's discovered list (deduped against the pool, leads, sender accounts and
     anything already followed), so tomorrow's warm sessions have fresh follow targets. */
  function noteDiscovered(account, names) {
    const client = accounts.clientFor(account);
    if (!client || !Array.isArray(names) || !names.length) return 0;
    const bad = /\.(php|html?|js|css|json)$/i, re = /^[a-z0-9._]{1,30}$/;
    const skip = new Set([...j(client.follow_pool, []), ...j(client.follow_discovered, [])]);
    for (const r of db.all("SELECT username FROM leads WHERE client_id = ?", client.id)) skip.add(r.username);
    for (const r of db.all("SELECT ig_username FROM accounts")) skip.add(r.ig_username);
    for (const r of db.all("SELECT username FROM follows WHERE account_id = ?", account.id)) skip.add(r.username);
    const out = [];
    for (const raw of names.slice(0, 24)) {
      const u = String(raw || "").toLowerCase().replace(/^@/, "").replace(/\/.*/, "");
      if (!re.test(u) || bad.test(u) || u === account.ig_username || skip.has(u) || ["p", "reel", "explore", "direct", "accounts", "stories", "tv"].includes(u)) continue;
      skip.add(u); out.push(u);
      if (out.length >= 16) break;
    }
    if (out.length) {
      const list = [...j(client.follow_discovered, []), ...out].slice(-300);
      db.run("UPDATE clients SET follow_discovered = ? WHERE id = ?", JSON.stringify(list), client.id);
      accounts.note(account, "info", `${account.label} spotted ${out.length} new account${out.length === 1 ? "" : "s"} to follow later (${out.slice(0, 4).map((u) => "@" + u).join(", ")}${out.length > 4 ? ", ..." : ""}).`, "discover");
    }
    return out.length;
  }

  /* ---------- the test bench: make one sender do one real thing, right now ----------
     A test task (type 'test', payload {kind: follow|like|dm, ...}) is written by POST /api/test/run.
     It jumps the whole queue: no sending window, no daily cap, no warm-up gating, no human-gap hold.
     The only thing a test still respects is a hard stop: quarantine, cooldown, restriction or killed.
     Nothing is retried either - a test reports pass or fail, once. */
  const TEST_HARD_STOP = ["quarantined", "cooldown", "restricted", "killed"];
  function serveTest(row, account) {
    const p = j(row.payload, {});
    /* Maison One: a deliverability test rides the same bench, but reports through its own door. */
    if (p.kind === "deliverability") return { task: { id: row.id, type: "test", payload: p } };
    return { task: { id: row.id, type: "test", username: p.username || undefined, text: row.text || undefined, payload: p } };
  }
  function nextTest(account) {
    const st = accounts.effectiveState(account);
    if (TEST_HARD_STOP.includes(st.state)) return { task: null, reason: st.reason || st.state };
    const row = db.get("SELECT * FROM tasks WHERE type = 'test' AND status = 'pending' AND not_before <= ? AND account_id = ? ORDER BY not_before, id LIMIT 1", now(), account.id);
    return row ? serveTest(row, account) : { task: null };
  }

  /* A due AI reply for a live chat test (the lead is marked source_type 'live_chat_test') jumps the
     queue too, like every test-bench action: it runs while the account is paused or outside the
     sending hours (never while quarantined/cooldown/restricted/killed), ignores the caps and the
     human-gap pacing, and carries payload.testChat so the extension sends it at once - the server
     already held it back 1-3 minutes. It still needs the conversation's thread, which the inbox
     sync captures first. */
  function nextLiveReply(account) {
    const st = accounts.effectiveState(account);
    if (TEST_HARD_STOP.includes(st.state)) return { task: null, reason: st.reason || st.state };
    const row = db.get(`SELECT t.* FROM tasks t JOIN leads l ON l.id = t.lead_id
      WHERE t.type = 'reply' AND t.status = 'pending' AND t.not_before <= ? AND t.account_id = ? AND l.source_type = 'live_chat_test'
      ORDER BY t.not_before, t.id LIMIT 1`, now(), account.id);
    if (!row) return { task: null };
    const lead = leads.get(row.lead_id);
    if (!lead || !lead.thread_ig) return { task: null };   // wait for the inbox sync to capture the thread
    return { task: { id: row.id, type: "reply", username: lead.username, text: row.text, threadIg: lead.thread_ig, inboundAt: row.inbound_at || undefined, payload: { testChat: true } }, threadIg: lead.thread_ig };
  }

  /* v3.9.1: a test task the browser never reported back (the worker was killed mid-run, the laptop
     went to sleep, Chrome closed) used to stay 'pending' forever - and since the test bench refuses
     to queue a second test while one is pending, one zombie wedged the whole bench ("already has a
     test waiting" on every click). Expire it here: 20 minutes without a result is never a live test. */
  function expireStaleTests(t) {
    const rows = db.all("SELECT * FROM tasks WHERE type = 'test' AND status = 'pending' AND created_at < ?", t - 20 * MIN);
    for (const task of rows) {
      db.run("UPDATE tasks SET status = 'failed', result_code = 'expired', done_at = ? WHERE id = ?", t, task.id);
      const a = accounts.byId(task.account_id);
      if (a) accounts.note(a, "warn", `A queued test never ran (the browser did not pick it up within 20 minutes) - it expired so the test bench is free again. Queue it again whenever you like.`, "test");
      bus?.publish({ t: "task", accountId: task.account_id }); bus?.publish({ t: "account", id: task.account_id });
    }
    return rows.length;
  }

  /* A due reply for a REGULAR (real-lead) conversation, served through the test-only door.
     v3.9.1: the extension fetches this with /ext/tasks/next?test=1&replies=1 whenever it is outside
     the sending hours, so an answer really does go out at any hour the way v3.8 promised. The
     sending window only ever gates cold outreach; replies follow the conversation. */
  function nextReply(account, exclude = []) {
    const ex = new Set(exclude.map(Number));
    const rows = db.all(`SELECT t.* FROM tasks t JOIN leads l ON l.id = t.lead_id
      WHERE t.type = 'reply' AND t.status = 'pending' AND t.not_before <= ? AND (t.account_id = ? OR (t.account_id IS NULL AND t.client_id IS ?))
        AND l.review = 'approved' AND l.stage != 'do_not_contact' AND COALESCE(t.text, '') != ''
      ORDER BY t.not_before, t.id LIMIT 20`, now(), account.id, account.client_id);
    for (const row of rows) {
      if (ex.has(row.id)) continue;
      const lead = leads.get(row.lead_id);
      if (!lead || !lead.thread_ig) continue;     // wait for the inbox sync to capture the thread
      if (!row.account_id) db.run("UPDATE tasks SET account_id = ? WHERE id = ? AND account_id IS NULL", account.id, row.id);
      return { task: { id: row.id, type: "reply", username: lead.username, text: row.text, threadIg: lead.thread_ig, inboundAt: row.inbound_at || undefined, payload: {} }, threadIg: lead.thread_ig };
    }
    return { task: null };
  }

  /* v5 seen-no-reply waterfall helper: did the lead read our latest outbound and stay quiet past the
     campaign's wait window (with no inbound message after the read)? last_seen_at comes from the
     extension's read receipts (ext/readstate); message ts is seconds, last_seen_at is ms. */
  function seenNoReply(lead, client, t, wf) {
    if (!wf || !wf.skipIfSeen || !(lead.follow_step >= 1)) return false;
    const lastOutTs = (db.get("SELECT MAX(ts) AS m FROM messages WHERE lead_id = ? AND direction = 'out'", lead.id).m || 0) * 1000;
    const seen = lead.last_seen_at || 0;
    if (!(seen > lastOutTs)) return false;
    if (t - seen < (Number(wf.seenWaitH) || 48) * HOUR) return false;
    if (db.get("SELECT 1 AS x FROM messages WHERE lead_id = ? AND direction = 'in' AND ts > ? LIMIT 1", lead.id, Math.floor(seen / 1000))) return false;
    return true;
  }

  function nextTask(account, exclude = [], via = "ext", opts = {}) {
    // Role separation: only a sender is ever given work. (Finding leads no longer runs through an account at all.)
    if (account.kind !== "sender") return { task: null, reason: "not a sender account" };
    // One driver per account: either the Chrome extension or the runner, never both.
    if ((account.driver === "runner" ? "runner" : "ext") !== via) return { task: null, reason: "this account is driven by the other driver" };
    // Maison One: client-mode campaigns are inbound-only. Their accounts answer replies (and run
    // tests/warm/inbox), but a cold DM or a follow-up is never served from a client workspace.
    const cli = clientOf(account.client_id);
    const clientModeGate = (type) => !(cli && cli.mode === "client" && ["dm", "followup"].includes(type));
    // A queued test jumps every line, even before the pause and sending-window checks.
    const tst = nextTest(account);
    if (tst.task) return tst;
    // ...and so does a due live-chat-test reply (works while paused too - that is the point of a test).
    const live = nextLiveReply(account);
    if (live.task) return live;
    if (opts.testOnly) {
      // v3.9.1: the test-only door can also hand out due conversation replies (&replies=1) so the
      // 24/7 reply promise holds outside the sending hours. Paused still means paused: a dashboard
      // pause stops the campaign, so a paused account gets tests only, never replies.
      if (opts.replies && accounts.effectiveState(account).state === "active") {
        const rep = nextReply(account, exclude);
        if (rep.task) return rep;
      }
      return tst;
    }
    const st = accounts.effectiveState(account);
    if (st.state !== "active") return { task: null };
    const rules = accounts.rulesFor(account), t = now(), hr = tzlib.localHour(t, rules.tz);
    // v3.8: replies answer themselves whenever they arrive, like a person answering their phone.
    // The sending window only gates cold outreach (dm, followup, warm, touch) - never replies.
    const outOfHours = hr < rules.send_start || hr >= rules.send_end;
    if (!outOfHours) ensureDailyWarm(account);
    const w = accounts.warm(account), ex = new Set(exclude.map(Number));
    const rows = db.all(`SELECT * FROM tasks WHERE status = 'pending' AND not_before <= ? AND (account_id = ? OR (account_id IS NULL AND client_id IS ?))
      ORDER BY CASE type WHEN 'reply' THEN 0 WHEN 'story_reply' THEN 1 WHEN 'followup' THEN 2 WHEN 'dm' THEN 3 ELSE 4 END, not_before, id LIMIT 60`, t, account.id, account.client_id);
    let paced = false, sent = null, lastOut = null;
    for (const task of rows) {
      if (ex.has(task.id)) continue;
      if (!clientModeGate(task.type)) continue;   // Maison One: a client workspace never sends cold outreach
      /* v5: email waterfall drafts are human-send-only. They live as status 'draft' and nothing in the
         app ever flips one to pending, but this hard line guarantees the browser can never receive one. */
      if (task.type === "email") continue;
      /* v5: a campaign whose reply rate collapsed has its outbound paused by the watch (outboundWatch);
         replies still flow. Manual resume is the only way back. */
      if (cli && cli.paused_outbound && ["dm", "followup", "touch", "story_reply"].includes(task.type)) continue;
      /* v5: an extension below the enforced minimum version gets no outbound work (tests and replies
         keep flowing so nothing wedges); the reason travels back to the browser. */
      if (opts.noOutbound && task.type !== "reply") continue;
      if (outOfHours && task.type !== "reply") continue;   // outside hours: replies only
      // While the warm-up program is still running, only what today's phase allows goes out.
      // Replies are always fine: answering someone who wrote first is the most human thing there is.
      // Harvest (reading a competitor's comments) is read-only scouting: it is allowed during warm-up too.
      // story_reply is a story reaction (touch-class): allowed during warm-up like harvest (v5).
      if (task.type !== "warm" && task.type !== "reply" && task.type !== "harvest" && task.type !== "story_reply" && w.stage !== "active") {
        const plan = warmup ? warmup.dayPlan(w.day) : null;
        if (!plan || plan.dms <= 0) continue;
      }
      let lead = null;
      if (task.lead_id) {
        lead = leads.get(task.lead_id);
        if (!lead || lead.review !== "approved" || ["do_not_contact", "cold", "customer", "booked"].includes(lead.stage) && task.type !== "reply") { db.run("UPDATE tasks SET status = 'skipped', done_at = ? WHERE id = ?", t, task.id); continue; }
        if (["do_not_contact"].includes(lead.stage)) { db.run("UPDATE tasks SET status = 'skipped', done_at = ? WHERE id = ?", t, task.id); continue; }
        /* v6: the lead answered on InstantDM after this task was booked - the outbound engine stands
           down for them (the InstantDM AI owns the conversation from here). */
        if (["dm", "followup"].includes(task.type) && lead.last_inbound_ts > task.created_at) {
          db.run("UPDATE tasks SET status = 'skipped', result_code = 'lead_replied', done_at = ? WHERE id = ?", t, task.id);
          db.run("UPDATE tasks SET status = 'skipped', done_at = ? WHERE lead_id = ? AND status IN ('pending','draft') AND type IN ('dm','followup')", t, lead.id);
          if (["new", "contacted"].includes(lead.stage)) leads.touch(lead.id, { stage: "replied", last_activity_at: t });
          db.run("INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,?,?,?,?)", t, lead.id, "good", "inbound_reply", `@${lead.username} replied on InstantDM: the queued ${task.type} was dropped.`);
          continue;
        }
      }
      /* v5 per-lead time zone: when the lead's own tz guess is known and differs from the campaign's,
         the sending window is re-checked in THEIR local hours. rulesFor stays the source of the window. */
      if (lead && ["dm", "followup", "touch", "story_reply"].includes(task.type) && lead.tz_guess && lead.tz_guess !== rules.tz) {
        const h2 = tzlib.localHour(t, lead.tz_guess);
        if (h2 < rules.send_start || h2 >= rules.send_end) continue;
      }
      /* v5 ad-status recheck: a Meta Ad Library lead whose ad is long dead and whose profile went quiet
         waits another week, once (payload.adchecked makes it one-time only). */
      if (task.type === "dm" && lead && lead.source_type === "meta_ad_library" && lead.ad_start_date) {
        const p0 = j(task.payload, {});
        if (!p0.adchecked) {
          const startMs = Number.isFinite(Date.parse(lead.ad_start_date)) ? Date.parse(lead.ad_start_date)
            : (Number(lead.ad_start_date) ? (Number(lead.ad_start_date) < 1e12 ? Number(lead.ad_start_date) * 1000 : Number(lead.ad_start_date)) : NaN);
          const adAgeDays = Number.isFinite(startMs) ? Math.floor((t - startMs) / DAY) : 0;
          const quiet = !lead.last_post_at || t - lead.last_post_at > 45 * DAY;
          if (adAgeDays > 75 && quiet) {
            db.run("UPDATE tasks SET not_before = ?, payload = ? WHERE id = ?", t + 7 * DAY, JSON.stringify({ ...p0, adchecked: 1 }), task.id);
            db.run("INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,?,?,?,?)", t, task.lead_id, "info", "ad_recheck", `Ad is old (${adAgeDays} days) and profile quiet: postponed a week once.`);
            continue;
          }
        }
      }
      /* v5 global do-not-contact: the send never goes out, the lead keeps its history. */
      if (lead && ["dm", "followup", "touch", "story_reply"].includes(task.type) && db.get("SELECT 1 AS x FROM dnc WHERE username = ?", lead.username)) {
        db.run("UPDATE tasks SET status = 'skipped', result_code = 'dnc', done_at = ? WHERE id = ?", t, task.id);
        db.run("INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,?,?,?,?)", t, task.lead_id, "warn", "dnc", `Skipped: @${lead.username} is on the global do-not-contact list.`);
        bus?.publish({ t: "task", accountId: account.id });
        continue;
      }
      /* v5 cross-account duplicate guard: another sender of this workspace already messaged this
         username inside the campaign's dup_guard_days window, so this send stands down. */
      if (lead && ["dm", "followup"].includes(task.type)) {
        const guardClient = clientOf(task.client_id);
        const guardDays = Number(guardClient?.dup_guard_days) || 0;
        if (guardDays > 0 && db.get(`SELECT 1 AS x FROM messages m JOIN leads l2 ON l2.id = m.lead_id WHERE l2.username = ? AND l2.id != ? AND m.direction = 'out' AND m.ts > ? LIMIT 1`, lead.username, lead.id, Math.floor((t - guardDays * DAY) / 1000))) {
          db.run("UPDATE tasks SET status = 'skipped', result_code = 'dup_guard', done_at = ? WHERE id = ?", t, task.id);
          db.run("INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,?,?,?,?)", t, task.lead_id, "warn", "dup_guard", `Skipped: @${lead.username} was contacted by another sender within the last ${guardDays} days.`);
          bus?.publish({ t: "task", accountId: account.id });
          continue;
        }
      }
      /* v5 seen-no-reply waterfall, serving side: a follow-up the lead already read and ignored past
         the campaign's wait window is never served. Without a second angle to try the sequence stands
         down right here; with one, maintain() books the angle-switch replacement on its next pass.
         A task that IS the angle switch is served normally: it is the fresh attempt. */
      if (task.type === "followup" && lead && !j(task.payload, {}).angleSwitch) {
        const wfCli = clientOf(task.client_id);
        const wfc = { skipIfSeen: true, seenWaitH: 48, angleChange: true, ...j(wfCli?.waterfall, {}) };
        if (wfc.skipIfSeen && seenNoReply(lead, wfCli, t, wfc)) {
          const wfPools = j(wfCli?.followup_variants, []);
          const wfPool = Array.isArray(wfPools[lead.follow_step]) ? wfPools[lead.follow_step] : [];
          db.run("UPDATE tasks SET status = 'skipped', result_code = 'seen_no_reply', done_at = ? WHERE id = ?", t, task.id);
          if (!(wfc.angleChange && wfPool.length > 1)) {
            const quietHours = Math.max(1, Math.floor((t - (lead.last_seen_at || 0)) / HOUR));
            leads.touch(lead.id, { no_followup: 1, next_follow_at: null, notes: (lead.notes ? lead.notes + "\n" : "") + `Seen our message, no reply after ${quietHours} hours: sequence stopped.` });
            leads.cancelTasks(lead.id, ["followup"]);
            db.run("INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,?,?,?,?)", t, lead.id, "info", "waterfall", `@${lead.username} saw our message and stayed quiet for ${quietHours} hours: the rest of the sequence was stopped.`);
          }
          bus?.publish({ t: "task", accountId: account.id });
          continue;
        }
      }
      if (OUTBOUND.includes(task.type)) {
        if (sent === null) sent = accounts.sentToday(account);
        if (sent >= accounts.capToday(account)) { paced = true; continue; }
        /* Maison One: the campaign's own DM-gap profile replaces the flat 3-minute floor
           (a per-campaign min/max gap with jitter, plus an hourly burst cap). Never below 3 min. */
        if (ctx.deliverability && clientOf(task.client_id)) {
          const g = ctx.deliverability.gapAllowed(account, clientOf(task.client_id), task.type);
          if (!g.ok) { paced = true; lastOut = lastOut || now(); continue; }
        }
        if (lastOut === null) lastOut = db.get("SELECT MAX(done_at) AS t FROM tasks WHERE account_id = ? AND type IN ('dm','followup') AND status = 'done'", account.id).t || 0;
        if (t - lastOut < 3 * MIN) { paced = true; continue; }
        // Pre-DM micro-engagement: before a cold opener goes out, the same account views the story or likes a post,
        // then the opener waits 10 to 30 minutes. The opener is pinned to this account so no other sender can message the lead.
        if (task.type === "dm" && clientOf(task.client_id)?.pre_dm_touch) {
          const tch = db.get("SELECT id, status FROM tasks WHERE lead_id = ? AND type = 'touch' ORDER BY id DESC LIMIT 1", task.lead_id);
          if (!tch) {
            const inflight = db.get(`SELECT COUNT(*) AS n FROM tasks d WHERE d.account_id = ? AND d.type = 'dm' AND d.status = 'pending' AND EXISTS (SELECT 1 FROM tasks x WHERE x.lead_id = d.lead_id AND x.type = 'touch')`, account.id).n;
            if (sent + inflight >= accounts.capToday(account)) { paced = true; continue; }
            const id = db.tx(() => {
              db.run("UPDATE tasks SET account_id = ?, not_before = ? WHERE id = ?", account.id, t + rand(TOUCH_MIN, TOUCH_MAX + 1) * MIN, task.id);
              return db.run("INSERT INTO tasks(account_id, client_id, lead_id, type, status, not_before, created_at) VALUES(?,?,?,?,?,?,?)", account.id, task.client_id, task.lead_id, "touch", "pending", t, t).id;
            });
            const row = db.get("SELECT * FROM tasks WHERE id = ?", id);
            // follow_leads: the touch also follows the lead, so the DM lands on a familiar face
            return { task: { id: row.id, type: "touch", username: lead.username, text: "", threadIg: "", payload: { followLead: !!clientOf(task.client_id)?.follow_leads } } };
          }
          if (tch.status === "pending") continue;                       // the touch comes first
        }
      }
      if (task.type === "reply" && !task.text) continue;
      if (!task.account_id) db.run("UPDATE tasks SET account_id = ? WHERE id = ? AND account_id IS NULL", account.id, task.id);
      // Warm sessions now carry follow targets for BOTH drivers: the extension and the runner follow alike.
      const served = { id: task.id, type: task.type, username: lead ? lead.username : undefined, text: task.text, threadIg: lead ? lead.thread_ig : "",
        inboundAt: task.inbound_at || undefined,
        payload: task.type === "warm" ? { variant: variantFor(account), follows: followsFor(account) } : task.type === "harvest" ? j(task.payload, {}) : {} };
      /* v5.1 voice clips: a dm (opener), followup, booking reminder or snooze check-back can carry
         the campaign's clip for that step, once per lead, extension version permitting. Every other
         task shape and every disabled or over-used path serves exactly as before: plain text. */
      if (ctx.voice && ["dm", "followup", "reply"].includes(task.type) && lead) {
        try {
          const v = ctx.voice.servePayload({ task, lead, client: clientOf(task.client_id), account });
          if (v) {
            served.payload = { ...served.payload, voice: v };
            ctx.voice.recordServe({ clientId: task.client_id, leadId: lead.id, clipId: v.clipId, taskId: task.id, step: v.step });
          }
        } catch { /* voice is a bonus: a lookup problem never delays the send */ }
      }
      return { task: served, threadIg: lead ? lead.thread_ig : undefined };
    }
    /* v5: a blocked extension gets its reason even when the loop found nothing to serve. */
    if (opts.noOutbound) return { task: null, reason: opts.blockReason || "extension update required" };
    return { task: null, ...(paced ? { reason: "pacing" } : { ...(outOfHours ? { reason: "outside sending window" } : {}) }) };
  }

  /* After a warm-touch (whatever came of it), the opener goes out 10 to 30 minutes later. */
  function touchFinished(task, t) {
    db.run("UPDATE tasks SET not_before = ? WHERE lead_id = ? AND type = 'dm' AND status = 'pending'", t + rand(TOUCH_MIN, TOUCH_MAX + 1) * MIN, task.lead_id);
  }
  /* Plain-English verdicts for the test bench, shown in the dashboard and the Day diary. */
  const TEST_OK = {
    follow: { followed: "followed them, confirmed on the page", sent: "followed them", requested: "follow request sent - their account is private, it counts the moment they accept", already_requested: "a follow request to them was already pending" },
    like: { liked: "liked it", sent: "liked it" },
    dm: { sent: "sent, and visible in the thread", sent_requests: "sent - it lands in their message requests (private account)" }
  };
  const TEST_FAIL = {
    invalid_profile: "Instagram says that page does not exist",
    private_cant_message: "that account is private and does not accept messages at all",
    cant_message: "Instagram does not allow messaging that account",
    no_message_button: "no Message button and the direct composer could not open a thread with them",
    no_textbox: "the message box never opened",
    unconfirmed: "the message box emptied but the message was never seen in the thread - check by hand",
    existing_thread: "there is already a conversation with them",
    no_follow_button: "no Follow button found (already following, or the page did not load right)",
    follow_unconfirmed: "the Follow click never confirmed, even after reopening the profile",
    no_post_to_like: "no post found on that profile to like",
    no_like_button: "no Like button found on that page",
    like_unconfirmed: "the Like click did not confirm on the page",
    aborted: "stopped before anything happened (Stop pressed, or the server said no)",
    login_required: "Instagram is logged out in that browser",
    blocked: "Instagram showed a rate-limit or warning",
    checkpoint: "Instagram asked for a security check",
    cancelled: "cancelled from the dashboard before it ran"
  };
  function testResult(account, task, b) {
    const p = j(task.payload, {}), t = now(), code = str(b.code, 40);
    /* Maison One: deliverability tests report per-check outcomes through their own module. */
    if (p.kind === "deliverability") {
      db.run("UPDATE tasks SET status = 'done', result_code = 'sent', done_at = ?, account_id = ? WHERE id = ?", t, account.id, task.id);
      const r = ctx.deliverability ? ctx.deliverability.testResult(account, { ...b, payload: p }) : { ok: false };
      db.run("UPDATE accounts SET last_action = 'test', last_action_at = ? WHERE id = ?", t, account.id);
      bus?.publish({ t: "task", accountId: account.id });
      return { ok: !!r.ok };
    }
    const ok = !!b.ok && code !== "unconfirmed";
    db.run("UPDATE tasks SET status = ?, result_code = ?, done_at = ?, account_id = ? WHERE id = ?", ok ? "done" : "failed", ok ? code || "sent" : code || "error", t, account.id, task.id);
    const what = p.kind === "follow" ? `follow @${p.username || "?"}`
      : p.kind === "like" ? (p.postUrl ? `like ${String(p.postUrl).replace(/^https?:\/\/(www\.)?instagram\.com\//, "")}` : `like @${p.username || "?"}'s latest post`)
      : `message @${p.username || "?"}`;
    const failVerdict = TEST_FAIL[code] || `${code || "failed"}${b.error ? " (" + str(b.error, 80) + ")" : ""}`;
    const verdict = ok ? (TEST_OK[p.kind]?.[code] || str(b.detail, 60) || "done")
      : failVerdict + (b.detail && !failVerdict.includes(str(b.detail, 40)) ? ` - ${str(b.detail, 100)}` : "");
    accounts.note(account, ok ? "good" : "warn", `Test on ${account.label}: tried to ${what} - ${verdict}.${ok ? "" : " Nothing was retried."}`, "test");
    /* v3.10: a test DM that really went out also reports the thread id it landed in (parsed from the
       /direct/t/ URL). Save it here so the live chat test's AI replies - which need the
       conversation's thread before they can be served - start flowing at once instead of waiting
       for the next inbox sweep to discover the conversation. */
    if (ok && p.kind === "dm" && str(b.threadIg || "", 80) && p.username && account.client_id) {
      const l = db.get("SELECT * FROM leads WHERE client_id = ? AND username = ?", account.client_id, String(p.username).toLowerCase().replace(/^@/, ""));
      if (l && l.thread_ig !== str(b.threadIg, 80)) leads.touch(l.id, { thread_ig: str(b.threadIg, 80) });
    }
    db.run("UPDATE accounts SET last_action = 'test', last_action_at = ? WHERE id = ?", t, account.id);
    bus?.publish({ t: "task", accountId: account.id }); bus?.publish({ t: "account", id: account.id });
    return { ok: true };
  }
  function result(account, b) {
    if (account.kind !== "sender") throw new HttpError(403, "Only sender accounts report results.");
    const task = db.get("SELECT * FROM tasks WHERE id = ?", num(b.id));
    if (!task) throw new HttpError(404, "Unknown task.");
    if (task.account_id && task.account_id !== account.id) throw new HttpError(403, "That task belongs to another account.");
    if (["done", "skipped", "failed"].includes(task.status)) return { ok: true, ignored: true };
    if (task.type === "test") return testResult(account, task, b);   // a test is pass/fail once: never retried, no lead side-effects
    const code = str(b.code, 40), t = now();
    /* v5.1 voice clips: when the task carried a clip, the extension reports back what happened to it
       ({voice: {code, verified, detail}}). The verdict is stored on the once-per-lead row; failures
       and unverified sends flag the operator with the text version ready to send instead. */
    if (b.voice && typeof b.voice === "object" && ctx.voice) {
      try { ctx.voice.taskResult({ taskId: task.id, code: str(b.voice.code, 40), verified: b.voice.verified, detail: b.voice.detail }); } catch { /* a voice bookkeeping error never changes the send result */ }
    }
    /* v5: the extension can report the Instagram message id it just sent; keep it on the payload. */
    if (str(b.igMessageId || "", 80)) {
      const p0 = j(task.payload, {});
      if (p0.igMessageId !== str(b.igMessageId, 80)) db.run("UPDATE tasks SET payload = ? WHERE id = ?", JSON.stringify({ ...p0, igMessageId: str(b.igMessageId, 80) }), task.id);
    }
    /* v5 follow-back stop: the result body can carry followsYou = 1 (the extension sees we follow them
       back). Whatever came of the task, the follow-up sequence stops for that lead right here. */
    if (num(b.followsYou) === 1 && task.lead_id && ["dm", "followup", "warm", "touch"].includes(task.type)) {
      const fl = leads.get(task.lead_id);
      if (fl && !fl.no_followup) {
        leads.touch(fl.id, { no_followup: 1, next_follow_at: null, notes: (fl.notes ? fl.notes + "\n" : "") + "Follows us back: sequence cancelled." });
        leads.cancelTasks(fl.id, ["followup"]);
        db.run("INSERT INTO activity(at, lead_id, account_id, level, kind, text) VALUES(?,?,?,?,?,?)", t, fl.id, account.id, "good", "follow_back", `@${fl.username} follows us: follow-ups cancelled.`);
        bus?.publish({ t: "lead", id: fl.id });
      }
    }
    /* v5 story-reply openers: the result of reacting to a story decides whether the DM fallback waits
       a beat longer, goes out as a normal DM, or is cancelled because the story reply started the chat. */
    if (task.type === "story_reply") {
      const p = j(task.payload, {});
      if (!b.ok || b.storyResult === "missing" || code === "story_missing") {
        db.run("UPDATE tasks SET status = 'skipped', result_code = 'story_missing', done_at = ?, account_id = ? WHERE id = ?", t, account.id, task.id);
        db.run("UPDATE tasks SET not_before = ? WHERE lead_id = ? AND type = 'dm' AND status = 'pending'", t + rand(TOUCH_MIN, TOUCH_MAX + 1) * MIN, task.lead_id);
        const l = leads.get(task.lead_id);
        if (l) accounts.note(account, "info", `${account.label} could not react to @${l.username}'s story (none was up). The opener goes out as a DM instead, a few minutes out.`, "story");
        bus?.publish({ t: "task", accountId: account.id }); bus?.publish({ t: "account", id: account.id });
        return { ok: true };
      }
      db.run("UPDATE tasks SET status = 'done', result_code = 'sent', done_at = ?, account_id = ? WHERE id = ?", t, account.id, task.id);
      const l = leads.get(task.lead_id);
      if (l) {
        const text = str(b.text || p.text || task.text, 500);
        /* the DM fallback must never double-send: the story reply IS the opener now */
        db.run("UPDATE tasks SET status = 'skipped', result_code = 'superseded_by_story', done_at = ? WHERE lead_id = ? AND type = 'dm' AND status = 'pending'", t, l.id);
        leads.afterSent({ type: "dm", text, lead_id: l.id, client_id: task.client_id }, account);   // books the follow-up chain + stage contacted
        accounts.note(account, "good", `${account.label} replied to @${l.username}'s story, so the plain DM opener was cancelled (the conversation is started).`, "story");
      }
      db.run("UPDATE accounts SET last_action = 'story_reply', last_action_at = ? WHERE id = ?", t, account.id);
      bus?.publish({ t: "task", accountId: account.id }); bus?.publish({ t: "account", id: account.id });
      return { ok: true };
    }
    if (task.type === "warm" && Array.isArray(b.followed)) for (const u of (b.followed || []).slice(0, 5)) { const name = String(u || "").toLowerCase().replace(/^@/, ""); if (/^[a-z0-9._]{1,30}$/.test(name)) db.run("INSERT OR IGNORE INTO follows(account_id, username, at) VALUES(?,?,?)", account.id, name, t); }
    if (task.type === "warm" && Array.isArray(b.discovered) && b.discovered.length) { try { noteDiscovered(account, b.discovered); } catch { /* discovery is a bonus, never a failure */ } }
    if (task.type === "warm" && Number(b.followedCount) > 0) accounts.note(account, "info", `${account.label} followed ${b.followedCount} account${b.followedCount === 1 ? "" : "s"} during its warm-up session.`, "follow");
    /* v3.9: competitor comment harvest. The browser read a competitor's post and came back with the
       handles of everyone who commented. They go through the same door as an import: the checks
       qualify them, Review (or the campaign's auto-approve) turns them into approved leads, and the
       existing follow -> warm-touch -> DM machinery takes over. */
    if (task.type === "harvest") {
      const url = j(task.payload, {}).url || "";
      if (b.ok) {
        db.run("UPDATE tasks SET status = 'done', result_code = 'sent', done_at = ?, account_id = ? WHERE id = ?", t, account.id, task.id);
        const names = (Array.isArray(b.discovered) ? b.discovered : []).map((u) => String(u || "").toLowerCase().replace(/^@/, "").replace(/\/.*/, "")).filter((u) => /^[a-z0-9._]{1,30}$/.test(u));
        let added = null;
        if (names.length && account.client_id) {
          try { added = leads.importBatch({ clientId: account.client_id, records: names.slice(0, 40).map((u) => ({ username: u })), sourceType: "competitor_comment", via: "harvest" }); }
          catch { added = null; }
        }
        accounts.note(account, "good", url ? `${account.label} scouted ${String(url).replace(/^https?:\/\/(www\.)?instagram\.com\//, "")} and found ${names.length} commenter${names.length === 1 ? "" : "s"}${added ? ` - ${added.queued} new lead${added.queued === 1 ? "" : "s"} queued (${added.duplicates} already known).` : ", all already known."}` : `${account.label} finished a scouting run.`, "harvest");
      } else {
        if (code === "blocked" || code === "checkpoint") db.run("UPDATE tasks SET not_before = ? WHERE id = ?", t + 12 * HOUR, task.id);
        else if (b.safeToRetry && (task.tries || 0) < 2) db.run("UPDATE tasks SET tries = tries + 1, not_before = ? WHERE id = ?", t + 15 * MIN * ((task.tries || 0) + 1), task.id);
        else db.run("UPDATE tasks SET status = 'failed', result_code = ?, done_at = ?, account_id = ? WHERE id = ?", code || "error", t, account.id, task.id);
        accounts.note(account, "warn", `${account.label} could not scout ${url ? String(url).replace(/^https?:\/\/(www\.)?instagram\.com\//, "") : "the post"} (${code || "failed"}).`, "harvest");
      }
      db.run("UPDATE accounts SET last_action = 'harvest', last_action_at = ? WHERE id = ?", t, account.id);
      bus?.publish({ t: "task", accountId: account.id }); bus?.publish({ t: "account", id: account.id });
      return { ok: true };
    }
    if (task.type === "touch" && !["blocked", "checkpoint", "login_required"].includes(code)) {
      db.run("UPDATE tasks SET status = ?, result_code = ?, done_at = ?, account_id = ? WHERE id = ?", b.ok ? "done" : "failed", b.ok ? "sent" : code || "skipped", t, account.id, task.id);
      touchFinished(task, t);
      const l = leads.get(task.lead_id);
      if (l) accounts.note(account, b.ok ? "info" : "info", b.ok ? `${account.label} warmed up @${l.username} (${str(b.detail, 40) || "touch"}).` : `${account.label} could not warm up @${l.username} (${code || "skipped"}). The opener still goes out later.`, "touch");
      bus?.publish({ t: "task", accountId: account.id });
      return { ok: true };
    }
    if (b.ok) {
      db.run("UPDATE tasks SET status = 'done', result_code = 'sent', done_at = ?, account_id = ? WHERE id = ?", t, account.id, task.id);
      /* v3.10: the extension reports the thread id it just sent in. Saving it here means follow-ups
         and replies never have to wait for an inbox read to discover the conversation - the very
         next scheduling pass can book the follow-up sequence or serve the AI reply. */
      const igThread = str(b.threadIg || "", 80);
      if (igThread && task.lead_id) { const l = leads.get(task.lead_id); if (l && l.thread_ig !== igThread) leads.touch(task.lead_id, { thread_ig: igThread }); }
      if (task.lead_id && ["dm", "followup", "reply"].includes(task.type)) {
        leads.afterSent({ ...task, text: task.text }, account);
        /* v5: per-IP send counter for the hourly_ip_burst pacing gate. */
        if (account.ip_hash) db.run("INSERT INTO ip_sends(ip_hash, hour_start, count) VALUES(?,?,1) ON CONFLICT(ip_hash, hour_start) DO UPDATE SET count = count + 1", account.ip_hash, Math.floor(t / HOUR) * HOUR);
        const l = leads.get(task.lead_id);
        accounts.note(account, "good", `${account.label} sent ${{ dm: "a first message", followup: "a follow-up", reply: "a reply" }[task.type]} to @${l ? l.username : "someone"}.`, "sent");
        /* v6: tell the InstantDM side who we just messaged and what we said, so its AI knows WE
           started the thread. Fire-and-forget: a bridge hiccup never changes a send result.
           v6.1: the sender account rides along, so the send lands on the business THIS sender is
           linked to (each sender can have its own InstantDM business). */
        if (l && ctx.instantdm) ctx.instantdm.noteOutboundSend(l, task.text, str(b.igMessageId, 120) || "", t, account).catch(() => {});
      }
      db.run("UPDATE accounts SET last_action = ?, last_action_at = ? WHERE id = ?", task.type, t, account.id);
      bus?.publish({ t: "task", accountId: account.id }); bus?.publish({ t: "account", id: account.id });
      return { ok: true };
    }
    if (TERMINAL_CODES.includes(code)) {
      db.run("UPDATE tasks SET status = 'failed', result_code = ?, done_at = ? WHERE id = ?", code, t, task.id);
      if (task.lead_id) leads.afterFailed(task, code);
    } else if (code === "blocked" || code === "checkpoint") {
      db.run("UPDATE tasks SET not_before = ? WHERE id = ?", t + 12 * HOUR, task.id);
    } else if (code === "login_required") {
      db.run("UPDATE tasks SET not_before = ? WHERE id = ?", t + 30 * MIN, task.id);
    } else if (b.safeToRetry && task.tries < 3) {
      db.run("UPDATE tasks SET tries = tries + 1, not_before = ? WHERE id = ?", t + 15 * MIN * (task.tries + 1), task.id);
    } else {
      db.run("UPDATE tasks SET status = 'failed', result_code = ?, done_at = ? WHERE id = ?", code || "error", t, task.id);
      if (task.lead_id && task.type !== "warm" && task.type !== "touch") { const l = leads.get(task.lead_id); if (l) leads.touch(l.id, { needs_human: 1, notes: (l.notes ? l.notes + "\n" : "") + `Sending failed (${code || "error"}). Check by hand.` }); }
    }
    bus?.publish({ t: "task", accountId: account.id });
    return { ok: true };
  }

  /* Runs every minute: follow-ups that are due, stale tasks, optional auto-pause of weak sources. */
  function maintain() {
    const t = now();
    expireStaleTests(t);
    const due = db.all(`SELECT l.*, c.followups AS seq_json FROM leads l JOIN clients c ON c.id = l.client_id
      WHERE l.review = 'approved' AND l.stage = 'contacted' AND l.no_followup = 0 AND l.next_follow_at IS NOT NULL AND l.next_follow_at <= ? LIMIT 200`, t);
    for (const l of due) {
      const seq = j(l.seq_json, []);
      if (l.follow_step >= seq.length) { leads.touch(l.id, { stage: "cold", next_follow_at: null }); continue; }
      if (!l.thread_ig) continue;                       // wait until the inbox sync has seen the conversation
      if (db.get("SELECT 1 AS x FROM tasks WHERE lead_id = ? AND type = 'followup' AND status IN ('pending','draft')", l.id)) continue;
      const client = db.get("SELECT * FROM clients WHERE id = ?", l.client_id);
      /* v5 seen-no-reply waterfall: they read our last message and stayed quiet past the campaign's
         wait window. Either switch the angle once (an alternate variant), or stop the sequence. */
      const wf = { skipIfSeen: true, seenWaitH: 48, angleChange: true, ...j(client?.waterfall, {}) };
      if (wf.skipIfSeen && seenNoReply(l, client, t, wf)) {
        const wfpools = j(client?.followup_variants, []);
        const wpool = (Array.isArray(wfpools[l.follow_step]) ? wfpools[l.follow_step] : []).filter(Boolean);
        const prevTask = db.get("SELECT payload FROM tasks WHERE lead_id = ? AND type = 'followup' ORDER BY id DESC LIMIT 1", l.id);
        const prevP = j(prevTask?.payload, {});
        const prevIdx = prevP?.ab?.index;
        /* the angle changes once: a follow-up that was itself already the alternate angle means the
           next quiet read stops the sequence instead of rotating arms for ever. */
        if (wf.angleChange && wpool.length > 1 && !prevP.angleSwitch) {
          const idx = Number.isInteger(prevIdx) ? (prevIdx + 1) % wpool.length : 0;
          const sendText2 = leads.cleanText(fill(wpool[idx], leads.vars(l, client)), client, true);
          db.run("INSERT INTO tasks(account_id, client_id, lead_id, type, text, payload, status, not_before, created_at) VALUES(?,?,?,?,?,?,?,?,?)",
            l.sender_account_id, l.client_id, l.id, "followup", sendText2, JSON.stringify({ ab: { step: l.follow_step + 1, index: idx }, angleSwitch: true }), "pending", l.next_follow_at, t);
          continue;
        }
        const quietHours = Math.max(1, Math.floor((t - (l.last_seen_at || 0)) / HOUR));
        leads.touch(l.id, { no_followup: 1, next_follow_at: null, notes: (l.notes ? l.notes + "\n" : "") + `Seen our message, no reply after ${quietHours} hours: sequence stopped.` });
        leads.cancelTasks(l.id, ["followup"]);
        db.run("INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,?,?,?,?)", t, l.id, "info", "waterfall", `@${l.username} saw our message and stayed quiet for ${quietHours} hours: the rest of the sequence was stopped.`);
        continue;
      }
      const text = leads.cleanText(fill(seq[l.follow_step].text || "Hey {first_name}, just checking in!", leads.vars(l, client)), client, true);
      /* Maison One: follow-up A/B variants - step N's pool picks a sticky arm per lead.
         v5: with 20+ tagged sends for this step, the bandit (pickVariantSmart) picks the best arm. */
      let sendText = text, ab = null;
      const pools = j(client?.followup_variants, []);
      const pool = Array.isArray(pools[l.follow_step]) ? pools[l.follow_step] : [];
      if (pool.length > 1) {
        const stats = ctx.deliverability?.armStats ? ctx.deliverability.armStats(l.client_id, l.follow_step + 1) : null;
        const smart = ctx.deliverability?.pickVariantSmart ? ctx.deliverability.pickVariantSmart(pool, String(l.id), stats) : null;
        const idx = smart ? smart.index : Math.abs((l.username || "").split("").reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7)) % pool.length;
        sendText = leads.cleanText(fill(smart ? smart.text : pool[idx], leads.vars(l, client)), client, true);
        ab = { step: l.follow_step + 1, index: smart ? smart.index : idx };
      }
      /* v5 booking-link attribution (campaign opt-in via waterfall.linkAttribution). */
      if (ctx.deliverability?.attributionLink && j(client?.waterfall, {}).linkAttribution === true) sendText = ctx.deliverability.attributionLink(sendText, { clientId: l.client_id, accountId: null, variantIndex: ab ? ab.index : null, leadId: l.id });
      db.run("INSERT INTO tasks(account_id, client_id, lead_id, type, text, payload, status, not_before, created_at) VALUES(?,?,?,?,?,?,?,?,?)",
        l.sender_account_id, l.client_id, l.id, "followup", sendText, JSON.stringify(ab ? { ab } : {}), "pending", l.next_follow_at, t);
    }
    db.run(`UPDATE tasks SET status = 'skipped', done_at = ? WHERE type = 'dm' AND status = 'pending' AND lead_id IN (SELECT id FROM leads WHERE review != 'approved' OR stage != 'new')`, t);
    db.run("DELETE FROM tasks WHERE type = 'warm' AND status IN ('done','skipped') AND done_at < ?", t - 14 * DAY);
    db.run("DELETE FROM events WHERE at < ?", t - 90 * DAY);
    db.run("DELETE FROM activity WHERE at < ?", t - 14 * DAY);
    // a warm-touch that never ran (browser closed) must not hold its opener back for ever
    db.run("UPDATE tasks SET status = 'skipped', done_at = ? WHERE type = 'touch' AND status = 'pending' AND created_at < ?", t, t - 60 * MIN);
  }
  return { nextTask, nextTest, nextLiveReply, nextReply, expireStaleTests, result, maintain, ensureDailyWarm, variantFor, followsFor, noteDiscovered, TOUCH_MIN, TOUCH_MAX };
}
module.exports = { createScheduler };
