/* v5.1: the voice clip library. The operator uploads a few short clips in the dashboard, names them
   (intro, follow-up, booking), and decides which conversation step uses which clip (or lets the AI
   propose a mapping and approves it). When a task for that step is served, the payload carries the
   clip reference; the browser clicks Instagram's mic, the injected hook swaps the recorded blob for
   the saved clip at upload time, and the result is verified before it counts.

   The guarantees, exactly as specified:
     - a clip goes out ONCE per lead, ever (voice_sends row written at serve time, checked before);
     - after every attempt the extension verifies the audio really appeared in the chat and the
       server stores that verdict;
     - a failed or unverified attempt is flagged to the operator with the text version of that
       message ready to send instead (one click, no re-drafting).
   Voice is a bonus layer: every failure degrades to the ordinary text flow, never a broken send. */
const { now, str, num, HttpError, j } = require("./util");

const STEPS = ["opener", "followup", "booking", "reengage"];
const STEP_LABEL = {
  opener: "First DM (cold opener)",
  followup: "Follow-ups in the sequence",
  booking: "Appointment reminders / booking confirmations",
  reengage: "Snooze check-backs (re-engagement)"
};
/* Which task shapes map to which step at serve time. */
const STEP_FOR_TYPE = { dm: "opener", followup: "followup" };
const MAX_BYTES = 1_500_000;                       // ~1.5MB per clip: a short voice note
const MIN_VERSION = [7, 1, 0];                     // the extension must understand voice payloads
const semverAtLeast = (v, min) => {
  const p = String(v || "").split(/[.-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) { if ((p[i] || 0) > (min[i] || 0)) return true; if ((p[i] || 0) < (min[i] || 0)) return false; }
  return true;
};
/* Result codes the extension may report for a voice attempt. ok=true means the audio left the
   composer; verified means we saw it appear in the thread. */
const VOICE_OK_CODES = ["voice_ok", "voice_sent_unverified"];

function createVoice(ctx) {
  const { db, haiku, growth, bus } = ctx;

  /* ---- per-campaign configuration: settings key voice_map_<clientId> ----
     { enabled: bool, steps: { opener: clipId | null, followup: ..., booking: ..., reengage: ... } } */
  const mapOf = (clientId) => {
    const m = db.setting(`voice_map_${clientId}`, null);
    const steps = m && typeof m === "object" && m.steps && typeof m.steps === "object" && !Array.isArray(m.steps) ? m.steps : {};
    return { enabled: !!(m && m.enabled), steps: Object.fromEntries(STEPS.map((s) => [s, Number(steps[s]) || null])) };
  };
  const saveMap = (clientId, m) => {
    const steps = m && typeof m === "object" ? m.steps || {} : {};
    db.setSetting(`voice_map_${clientId}`, { enabled: !!(m && m.enabled), steps: Object.fromEntries(STEPS.map((s) => [s, Number(steps[s]) || null])) });
    return mapOf(clientId);
  };

  const clipOut = (r, withData = false) => r ? ({ id: r.id, clientId: r.client_id, name: r.name, step: r.step, mime: r.mime, bytes: r.bytes,
    durationMs: r.duration_ms || 0, createdAt: r.created_at, ...(withData ? { dataB64: r.data } : {}) }) : null;

  const list = (clientId) => ({ clips: db.all("SELECT * FROM voice_clips WHERE client_id = ? OR client_id IS NULL ORDER BY created_at DESC, id DESC", clientId).map((r) => clipOut(r)), map: mapOf(clientId) });
  const clip = (id) => db.get("SELECT * FROM voice_clips WHERE id = ?", id);

  /* Upload: base64 in JSON (the dashboard and the API are JSON-only), decoded size is the truth. */
  function add({ clientId, name, mime, dataB64, durationMs }) {
    const b64 = String(dataB64 || "").replace(/^data:[^,]+,/, "").replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+/=]+$/.test(b64)) throw new HttpError(400, "The clip data is not valid base64 audio.");
    const bytes = Buffer.from(b64, "base64");
    if (!bytes.length) throw new HttpError(400, "The clip came through empty.");
    if (bytes.length > MAX_BYTES) throw new HttpError(413, "The clip is over the 1.5MB limit. Trim it to a short voice note and try again.");
    const m = /^audio\//.test(String(mime || "")) ? String(mime) : "audio/ogg";
    const id = db.run("INSERT INTO voice_clips(client_id, name, step, mime, bytes, data, duration_ms, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
      clientId ? Number(clientId) : null, str(name, 60).trim() || "Clip", "", m, bytes.length, b64, Math.max(0, Math.round(num(durationMs, 0))), now(), now()).id;
    bus?.publish({ t: "voice", id });
    return clipOut(clip(id));
  }
  function update(id, { name, step }) {
    const r = clip(id); if (!r) throw new HttpError(404, "Clip not found.");
    const o = {};
    if (name !== undefined) { const n = str(name, 60).trim(); if (!n) throw new HttpError(400, "Give the clip a name."); o.name = n; }
    if (step !== undefined) { if (step !== "" && !STEPS.includes(step)) throw new HttpError(400, "That step is not one of the four."); o.step = str(step, 20); }
    const k = Object.keys(o); if (k.length) db.run(`UPDATE voice_clips SET ${k.map((x) => x + " = ?").join(", ")}, updated_at = ? WHERE id = ?`, ...k.map((x) => o[x]), now(), id);
    return clipOut(clip(id));
  }
  /* Delete also clears every step mapping that pointed at it, so no dead reference can ever serve. */
  function remove(id) {
    const r = clip(id); if (!r) throw new HttpError(404, "Clip not found.");
    db.run("DELETE FROM voice_clips WHERE id = ?", id);
    for (const c of db.all("SELECT id FROM clients WHERE id IS NOT NULL")) {
      const m = mapOf(c.id);
      let dirty = false;
      for (const s of STEPS) if (m.steps[s] === Number(id)) { m.steps[s] = null; dirty = true; }
      if (dirty) saveMap(c.id, m);
    }
    return { ok: true };
  }
  const assign = ({ clientId, step, clipId }) => {
    if (!STEPS.includes(step)) throw new HttpError(400, "That step is not one of the four.");
    const m = mapOf(clientId);
    if (clipId === null || clipId === "" || clipId === undefined) m.steps[step] = null;
    else { if (!clip(Number(clipId))) throw new HttpError(404, "Clip not found."); m.steps[step] = Number(clipId); }
    return saveMap(clientId, m);
  };

  /* ---- AI suggestion (or rule-based fallback): propose a step mapping, approve before it applies ----
     The AI sees only clip names, sizes, durations and the campaign's own words. Never the audio. */
  async function suggest({ clientId }) {
    const c = db.get("SELECT * FROM clients WHERE id = ?", clientId); if (!c) throw new HttpError(404, "Campaign not found.");
    const clips = db.all("SELECT id, name, bytes, duration_ms, mime FROM voice_clips WHERE client_id = ? OR client_id IS NULL ORDER BY created_at DESC", clientId);
    if (!clips.length) throw new HttpError(400, "Upload at least one clip first.");
    const stepsDesc = STEPS.map((s) => `${s}: ${STEP_LABEL[s]}`).join("; ");
    let picks = null, why = {}, by = "rules";
    if (haiku.enabled()) {
      try {
        const r = await haiku.askJson({ maxTokens: 400, temperature: 0,
          system: `You match pre-recorded voice clips to conversation steps for an Instagram setter. Reply with only JSON: {"steps":{"opener":clipId or null,"followup":clipId or null,"booking":clipId or null,"reengage":clipId or null},"why":{"opener":"one short reason","followup":"...","booking":"...","reengage":"..."}}. Choose the clip whose name best fits each step; a clip may be used for more than one step only if nothing fits better; use null when nothing fits.`,
          user: `<steps>\n${stepsDesc}\n</steps>\n<clips>\n${clips.map((x) => `id ${x.id}: name "${str(x.name, 60)}", ${(x.duration_ms / 1000).toFixed(1)}s`).join("\n")}\n</clips>\n<campaign>\noffer: ${str(c.offer, 400)}\ntone: ${str(c.tone, 200)}\n</campaign>` }, { clientId, kind: "voice_suggest", gate: false });
        if (r && r.steps && typeof r.steps === "object") {
          picks = STEPS.map((s) => [s, Number(r.steps[s]) || null]);
          why = r.why && typeof r.why === "object" ? r.why : {};
          by = "ai";
        }
      } catch { /* rule-based below keeps the flow moving */ }
    }
    if (!picks) {
      /* rule-based: name keywords map to steps, first clip covers whatever is left */
      const pat = { opener: /intro|hello|first|open|hi\b|greet/i, followup: /follow|check|nudge|bump/i, booking: /book|appointment|schedule|call|confirm/i, reengage: /reengage|come back|check back|no rush|later/i };
      picks = STEPS.map((s) => {
        const hit = clips.find((x) => pat[s].test(str(x.name, 60)));
        return [s, hit ? hit.id : null];
      });
      const used = new Set(picks.map(([, id]) => id).filter(Boolean));
      for (const [s, id] of picks) if (!id) { const free = clips.find((x) => !used.has(x.id)); if (free) { picks[picks.findIndex((p) => p[0] === s)] = [s, free.id]; used.add(free.id); } }
    }
    const suggestion = { clientId, at: now(), by, steps: Object.fromEntries(picks), why: Object.fromEntries(STEPS.map((s) => [s, str(why[s] || (picks.find((p) => p[0] === s)[1] ? "fits this step by name" : "nothing fits: left empty"), 200)])) };
    db.setSetting(`voice_suggest_${clientId}`, suggestion);
    return suggestion;
  }
  const suggestionOf = (clientId) => db.setting(`voice_suggest_${clientId}`, null);
  /* Approval: the suggestion becomes the live mapping only through this call. */
  const applySuggest = (clientId) => {
    const s = suggestionOf(clientId);
    if (!s || !s.steps) throw new HttpError(404, "No suggestion waiting. Ask for one first.");
    return { map: saveMap(clientId, { enabled: mapOf(clientId).enabled, steps: s.steps }), suggestion: s };
  };

  /* ---- serve time: does this task carry a clip? ---- */
  function stepFor(task) {
    if (STEP_FOR_TYPE[task.type]) return STEP_FOR_TYPE[task.type];
    const p = j(task.payload, {});
    if (task.type === "reply" && (p.reminder || p.reminder24h || p.reminder1h)) return "booking";
    if (task.type === "reply" && p.snooze) return "reengage";
    return null;
  }
  /* Returns the payload block or null. A null means: send it as plain text, exactly like before. */
  function servePayload({ task, lead, client, account }) {
    if (!task || !lead || !client || !account) return null;
    const step = stepFor(task);
    if (!step) return null;
    const m = mapOf(client.id);
    if (!m.enabled) return null;
    const clipId = m.steps[step]; if (!clipId) return null;
    const row = clip(clipId); if (!row || (row.client_id && row.client_id !== client.id)) return null;
    /* once per lead, ever: any previous attempt (even a failed one) means text-only from now on */
    if (db.get("SELECT 1 AS x FROM voice_sends WHERE lead_id = ?", lead.id)) return null;
    /* an extension older than the voice protocol gets plain text; noOutbound-style gating stays intact */
    if (!semverAtLeast(account.last_version, MIN_VERSION)) return null;
    return { clipId: row.id, step, name: row.name, mime: row.mime, url: `/ext/voice-clip/${task.id}`, text: str(task.text, 500) };
  }
  /* Written the moment the task is served with a clip: the once-per-lead lock. */
  function recordServe({ clientId, leadId, clipId, taskId, step }) {
    try {
      db.run("INSERT INTO voice_sends(client_id, lead_id, clip_id, task_id, step, at, verified, result) VALUES(?,?,?,?,?,?,0,'served')",
        clientId, leadId, clipId, taskId, str(step, 20), now());
    } catch { /* a duplicate insert can never break the send */ }
  }

  /* ---- results: verification, flagging, the text fallback ---- */
  function taskResult({ taskId, code, verified, detail }) {
    const row = db.get("SELECT * FROM voice_sends WHERE task_id = ?", taskId);
    if (!row) return null;
    const ok = VOICE_OK_CODES.includes(String(code || ""));
    const v = ok && (verified === true || verified === 1 || String(code) === "voice_ok") ? 1 : 0;
    db.run("UPDATE voice_sends SET verified = ?, result = ? WHERE id = ?", v, str(code, 40), row.id);
    const l = db.get("SELECT id, username, client_id FROM leads WHERE id = ?", row.lead_id);
    if (!ok || !v) {
      /* the flag: the clip did not (verifiably) land; the text version of this exact message is ready */
      const t = db.get("SELECT text FROM tasks WHERE id = ?", taskId);
      db.run("INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,?,?,?,?)", now(), row.lead_id, "warn", "voice_failed",
        `@${l?.username || row.lead_id}: the voice clip for the ${row.step} step did not ${v ? "verify" : "send"} (${str(code, 40)}). The text version is ready to send instead.`);
      growth?.notify?.({ kind: "voice_failed", priority: "warn", title: `Voice clip to @${l?.username || "?"} ${v ? "could not be verified" : "failed"}`,
        body: `Step: ${row.step}. Reason: ${str(detail || code || "unknown", 120)}. The text version of that message is ready: open Voice clips to send it as text.`,
        leadId: row.lead_id, clientId: row.client_id || l?.client_id });
      bus?.publish({ t: "voice", id: row.id });
    } else {
      db.run("INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,?,?,?,?)", now(), row.lead_id, "info", "voice_sent",
        `@${l?.username || row.lead_id}: the ${row.step} voice clip was sent and verified in the thread.`);
      bus?.publish({ t: "voice", id: row.id });
    }
    return { ok: true, verified: v };
  }
  /* The voice usage view: every attempt with its verdict, plus the failures with the text ready. */
  function usage(clientId) {
    const sends = db.all(`SELECT s.*, l.username, t.text AS task_text, c.name AS clip_name FROM voice_sends s
      LEFT JOIN leads l ON l.id = s.lead_id LEFT JOIN tasks t ON t.id = s.task_id LEFT JOIN voice_clips c ON c.id = s.clip_id
      ${clientId ? "WHERE s.client_id = ?" : ""} ORDER BY s.at DESC LIMIT 200`, ...(clientId ? [clientId] : []));
    const fails = sends.filter((s) => !s.verified).map((s) => ({ id: s.id, taskId: s.task_id, leadId: s.lead_id, username: s.username || "", clipName: s.clip_name || "", step: s.step, at: s.at, result: s.result, text: str(s.task_text || "", 500) }));
    return { sends, fails, verifiedCount: sends.filter((s) => s.verified).length, failedCount: fails.length };
  }
  /* The one-click fallback: requeue the very same message as plain text (no clip attached).
     The source task itself is excluded from the duplicate check: it is the one being replaced. */
  function retryText(taskId) {
    const t = db.get("SELECT * FROM tasks WHERE id = ?", taskId); if (!t) throw new HttpError(404, "Task not found.");
    if (!str(t.text, 500).trim()) throw new HttpError(400, "This task has no text version to send.");
    if (db.get("SELECT 1 AS x FROM tasks WHERE lead_id = ? AND type = ? AND status = 'pending' AND text = ? AND id != ?", t.lead_id, t.type, t.text, taskId)) return { ok: true, already: true };
    const id = db.run("INSERT INTO tasks(account_id, client_id, lead_id, type, text, payload, status, not_before, created_at) VALUES(?,?,?,?,?,?,?,?,?)",
      t.account_id, t.client_id, t.lead_id, t.type, t.text, JSON.stringify({ voiceTextRetry: 1 }), "pending", now(), now()).id;
    db.run("UPDATE voice_sends SET result = 'text_fallback_queued' WHERE task_id = ? AND verified = 0", taskId);
    db.run("INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,?,?,?,?)", now(), t.lead_id, "info", "voice_retry", `The text version of the failed voice message was requeued (task ${id}).`);
    bus?.publish({ t: "task", accountId: t.account_id });
    return { ok: true, taskId: id };
  }
  const status = (clientId) => {
    const m = clientId ? mapOf(clientId) : null;
    const u = usage(clientId);
    const clips = clientId ? db.get("SELECT COUNT(*) AS n FROM voice_clips WHERE client_id = ? OR client_id IS NULL", clientId).n : db.get("SELECT COUNT(*) AS n FROM voice_clips").n;
    return { enabled: !!m?.enabled, steps: m?.steps || {}, clips, ...u };
  };

  return { STEPS, STEP_LABEL, mapOf, saveMap, list, add, update, remove, assign, suggest, suggestionOf, applySuggest,
    servePayload, recordServe, taskResult, usage, retryText, status, clip, stepFor, MAX_BYTES, VOICE_OK_CODES };
}
module.exports = { createVoice, STEPS, STEP_LABEL, VOICE_OK_CODES };
