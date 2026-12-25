import { q, q1 } from './db.js';
// ---------- clients ----------
export const getClient = (id) => q1(`SELECT * FROM clients WHERE id = $1`, [id]);
export const listLiveClients = () => q(`SELECT * FROM clients WHERE status IN ('pilot','active')`);
// ---------- raw events ----------
export async function insertRawEvent(clientId, dedupeKey, payload) {
    const r = await q1(`INSERT INTO raw_events (client_id, dedupe_key, payload) VALUES ($1, $2, $3)
     ON CONFLICT (client_id, dedupe_key) DO NOTHING RETURNING id`, [clientId, dedupeKey, JSON.stringify(payload)]);
    return r?.id ?? null;
}
export const getRawEvent = (id) => q1(`SELECT id, client_id, payload FROM raw_events WHERE id = $1`, [id]);
export const markRawProcessed = (id, error) => q(`UPDATE raw_events SET processed_at = now(), error = $2 WHERE id = $1`, [id, error ?? null]);
// ---------- contacts & conversations ----------
export async function upsertContact(clientId, platformUserId, username) {
    const r = await q1(`INSERT INTO contacts (client_id, platform_user_id, username) VALUES ($1, $2, $3)
     ON CONFLICT (client_id, platform_user_id) DO UPDATE SET username = COALESCE(EXCLUDED.username, contacts.username)
     RETURNING *`, [clientId, platformUserId, username ?? null]);
    return r;
}
export const findContact = (clientId, platformUserId) => q1(`SELECT * FROM contacts WHERE client_id = $1 AND platform_user_id = $2`, [clientId, platformUserId]);
export const getContact = (id) => q1(`SELECT * FROM contacts WHERE id = $1`, [id]);
export const markContactDnc = (id) => q(`UPDATE contacts SET do_not_contact = true WHERE id = $1`, [id]);
export async function upsertConversation(clientId, contactId, source, triaged = false) {
    const r = await q1(`INSERT INTO conversations (client_id, contact_id, source, triaged) VALUES ($1, $2, $3, $4)
     ON CONFLICT (client_id, contact_id) DO UPDATE SET client_id = EXCLUDED.client_id
     RETURNING *`, [clientId, contactId, source, triaged]);
    return r;
}
export const getConversation = (id) => q1(`SELECT * FROM conversations WHERE id = $1`, [id]);
export const findConversationByContact = (clientId, contactId) => q1(`SELECT * FROM conversations WHERE client_id = $1 AND contact_id = $2`, [clientId, contactId]);
export const setState = (id, state) => q(`UPDATE conversations SET state = $2 WHERE id = $1`, [id, state]);
export const setNotes = (id, notes) => q(`UPDATE conversations SET lead_notes = $2 WHERE id = $1`, [id, notes.slice(0, 600)]);
export const setTriaged = (id) => q(`UPDATE conversations SET triaged = true WHERE id = $1`, [id]);
export const setTakeover = (id, on) => q(`UPDATE conversations SET human_takeover = $2 WHERE id = $1`, [id, on]);
export const touchInbound = (id, at) => q(`UPDATE conversations SET last_inbound_at = $2 WHERE id = $1`, [id, at]);
export const touchOutbound = (id, at, followup = false) => q(`UPDATE conversations SET last_outbound_at = $2, followups_sent = followups_sent + $3 WHERE id = $1`, [id, at, followup ? 1 : 0]);
// ---------- messages ----------
/** Returns false when the platform message id was already stored (duplicate delivery). */
export async function insertMessage(m) {
    const r = await q1(`INSERT INTO messages (client_id, conversation_id, direction, body, platform_message_id, prompt_version, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7, now()))
     ON CONFLICT (client_id, platform_message_id) WHERE platform_message_id IS NOT NULL DO NOTHING RETURNING id`, [m.clientId, m.conversationId, m.direction, m.body, m.platformMessageId ?? null, m.promptVersion ?? null, m.at ?? null]);
    return r !== null;
}
export const loadHistory = (conversationId, limit = 30) => q(`SELECT direction, body, created_at FROM (
             SELECT direction, body, created_at, id FROM messages WHERE conversation_id = $1 ORDER BY id DESC LIMIT $2
           ) t ORDER BY id ASC`, [conversationId, limit]);
export async function recentOutboundWithBody(conversationId, body, minutes = 5) {
    // Normalized comparison: whitespace and case differences must not sneak a duplicate through.
    const norm = body.toLowerCase().replace(/\s+/g, ' ').trim();
    const r = await q1(`SELECT 1 AS x FROM messages WHERE conversation_id = $1 AND direction = 'out'
                      AND created_at > now() - ($3::text || ' minutes')::interval
                      AND lower(regexp_replace(body, '\\s+', ' ', 'g')) = $2 LIMIT 1`, [conversationId, norm, String(minutes)]);
    return r !== null;
}
export async function messageIdKnown(clientId, platformMessageId) {
    return (await q1(`SELECT 1 AS x FROM messages WHERE client_id = $1 AND platform_message_id = $2`, [clientId, platformMessageId])) !== null;
}
// ---------- comments ----------
export async function insertComment(c) {
    return q1(`INSERT INTO comments (client_id, platform_comment_id, post_id, post_caption, is_ad, author_id, author_username, text, like_count, commented_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (client_id, platform_comment_id) DO NOTHING RETURNING *`, [c.clientId, c.platformCommentId, c.postId ?? null, c.postCaption ?? null, c.isAd ?? false, c.authorId, c.authorUsername ?? null, c.text, c.likeCount ?? 0, c.commentedAt]);
}
export const getComment = (id) => q1(`SELECT * FROM comments WHERE id = $1`, [id]);
export const setCommentVerdict = (id, v) => q(`UPDATE comments SET decision=$2, intent_score=$3, fit_score=$4, reason=$5, priority_score=$6, status=$7, lead_score=$8 WHERE id=$1`, [id, v.decision, v.intent, v.fit, v.reason, v.priority ?? null, v.status, v.leadScore ?? null]);
export const setCommentStatus = (id, status, reason) => q(`UPDATE comments SET status = $2, reason = COALESCE($3, reason) WHERE id = $1`, [id, status, reason ?? null]);
// ---------- send hold (dashboard pause button) ----------
export const setSendHold = (id, on) => q(`UPDATE clients SET send_hold = $2 WHERE id = $1`, [id, on]);
// ---------- send queue ----------
export async function enqueueSend(s) {
    await q(`INSERT INTO send_queue (client_id, kind, conversation_id, comment_id, body, priority, scheduled_for, goal)
     VALUES ($1,$2,$3,$4,$5,$6, now() + ($7::text || ' milliseconds')::interval, $8)`, [s.clientId, s.kind, s.conversationId ?? null, s.commentId ?? null, s.body ?? null, s.priority ?? 0, String(s.delayMs ?? 0), s.goal ?? null]);
}
export const cancelPendingSends = (conversationId) => q(`UPDATE send_queue SET status = 'cancelled' WHERE conversation_id = $1 AND status = 'pending'`, [conversationId]);
export const hasPendingSend = async (conversationId) => (await q1(`SELECT 1 AS x FROM send_queue WHERE conversation_id = $1 AND status = 'pending' LIMIT 1`, [conversationId])) !== null;
export const dueCandidates = (clientId, now) => q(`SELECT id, kind, priority, scheduled_for FROM send_queue
     WHERE client_id = $1 AND status = 'pending' AND scheduled_for <= $2
     ORDER BY CASE kind WHEN 'reply' THEN 0 WHEN 'reminder' THEN 1 WHEN 'followup' THEN 2 ELSE 3 END, priority DESC, scheduled_for
     LIMIT 50`, [clientId, now]);
export const claimQueueItem = (id) => q1(`UPDATE send_queue SET attempts = attempts + 1, last_attempt_at = now()
                 WHERE id = $1 AND status = 'pending' RETURNING *`, [id]);
export const markSent = (id) => q(`UPDATE send_queue SET status = 'sent', sent_at = now(), error = NULL WHERE id = $1`, [id]);
export const markQueue = (id, status, error) => q(`UPDATE send_queue SET status = $2, error = $3 WHERE id = $1`, [id, status, error?.slice(0, 500) ?? null]);
export const rescheduleQueue = (id, delayMs, error) => q(`UPDATE send_queue SET scheduled_for = now() + ($2::text || ' milliseconds')::interval, error = $3 WHERE id = $1`, [id, String(delayMs), error.slice(0, 500)]);
export async function sendCounters(clientId, tz) {
    const r = await q1(`SELECT
       count(*) FILTER (WHERE kind = 'opener' AND sent_at >= date_trunc('day', now() AT TIME ZONE $2) AT TIME ZONE $2)::int AS openers_today,
       count(*) FILTER (WHERE sent_at >= now() - interval '1 hour')::int AS last_hour
     FROM send_queue WHERE client_id = $1 AND status = 'sent' AND sent_at >= now() - interval '2 days'`, [clientId, tz]);
    return { openersToday: r?.openersToday ?? 0, lastHour: r?.lastHour ?? 0, commentDmsToday: await commentDmsToday(clientId, tz) };
}
/** Comment-triggered DMs sent since local midnight. Counted from the conversations that recorded comment_dm_sent_at. */
export async function commentDmsToday(clientId, tz) {
    const r = await q1(`SELECT count(*)::int AS n FROM conversations
     WHERE client_id = $1 AND comment_dm_sent_at >= date_trunc('day', now() AT TIME ZONE $2) AT TIME ZONE $2`, [clientId, tz]);
    return r?.n ?? 0;
}
export const setNextOpenerAt = (clientId, at) => q(`UPDATE clients SET next_opener_at = $2 WHERE id = $1`, [clientId, at]);
// ---------- brakes & signals ----------
export const activeBrake = (clientId) => q1(`SELECT id, reason, until FROM brakes WHERE client_id = $1 AND until > now() ORDER BY until DESC LIMIT 1`, [clientId]);
export const createBrake = (clientId, reason, hours) => q(`INSERT INTO brakes (client_id, reason, until) VALUES ($1, $2, now() + ($3::text || ' hours')::interval)`, [clientId, reason, String(hours)]);
export const addSignal = (clientId, kind, contactId) => q(`INSERT INTO signals (client_id, kind, contact_id) VALUES ($1, $2, $3)`, [clientId, kind, contactId ?? null]);
export async function brakeStats(clientId) {
    const opener = await q1(`WITH last AS (
       SELECT conversation_id, sent_at FROM send_queue
       WHERE client_id = $1 AND kind = 'opener' AND status = 'sent' AND sent_at < now() - interval '6 hours'
       ORDER BY sent_at DESC LIMIT 50)
     SELECT count(*)::int AS sent,
            count(*) FILTER (WHERE EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = last.conversation_id AND m.direction = 'in' AND m.created_at > last.sent_at))::int AS replied
     FROM last`, [clientId]);
    const att = await q1(`WITH r AS (SELECT status FROM send_queue WHERE client_id = $1 AND last_attempt_at IS NOT NULL AND status IN ('sent','failed') ORDER BY last_attempt_at DESC LIMIT 20)
     SELECT count(*)::int AS attempts, count(*) FILTER (WHERE status = 'failed')::int AS errors FROM r`, [clientId]);
    const sig = await q1(`SELECT count(*)::int AS n FROM signals WHERE client_id = $1 AND created_at > now() - interval '24 hours'`, [clientId]);
    return {
        openersSent: opener?.sent ?? 0, openersReplied: opener?.replied ?? 0,
        recentAttempts: att?.attempts ?? 0, recentErrors: att?.errors ?? 0, negativeSignals24h: sig?.n ?? 0,
    };
}
// ---------- appointments, sales, usage ----------
export async function insertAppointment(a) {
    await q(`INSERT INTO appointments (client_id, conversation_id, starts_at, attendee_name, attendee_email, external_id) VALUES ($1,$2,$3,$4,$5,$6)`, [a.clientId, a.conversationId, a.startsAt, a.name ?? null, a.email ?? null, a.externalId ?? null]);
}
export async function recordSale(conversationId, amountCents, note) {
    return q1(`INSERT INTO sales (client_id, conversation_id, amount_cents, commission_cents, note)
     SELECT c.client_id, c.id, $2::bigint, round($2::bigint * cl.commission_rate), $3::text
     FROM conversations c JOIN clients cl ON cl.id = c.client_id
     WHERE c.id = $1
       AND c.first_touch_at > now() - (cl.attribution_days::text || ' days')::interval
     RETURNING id, commission_cents`, [conversationId, amountCents, note ?? null]);
}
export const logUsage = (u) => q(`INSERT INTO usage_log (client_id, kind, input_tokens, output_tokens, cache_read, cache_write, cost_usd) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [u.clientId ?? null, u.kind, u.input, u.output, u.cacheRead, u.cacheWrite, u.costUsd]);
/** Funnel by first-touch source: the numbers you show clients and use to get paid. */
export const funnel = (clientId, days = 30) => q(`SELECT c.source,
        count(*)::int AS conversations,
        count(*) FILTER (WHERE c.last_inbound_at IS NOT NULL AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.direction='in'))::int AS replied,
        count(*) FILTER (WHERE c.state IN ('qualified','scheduling','booked'))::int AS qualified,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM appointments a WHERE a.conversation_id = c.id))::int AS booked,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM sales s WHERE s.conversation_id = c.id))::int AS closed,
        COALESCE(sum((SELECT sum(amount_cents) FROM sales s WHERE s.conversation_id = c.id)), 0)::text AS revenue_cents,
        COALESCE(sum((SELECT sum(commission_cents) FROM sales s WHERE s.conversation_id = c.id)), 0)::text AS commission_cents
     FROM conversations c WHERE c.client_id = $1 AND c.first_touch_at > now() - ($2::text || ' days')::interval GROUP BY c.source`, [clientId, String(days)]);
// =====================================================================================
// v2: modes, call status, pauses, planned follow-ups, milestones
// =====================================================================================
export const setMode = (id, mode) => q(`UPDATE conversations SET mode = $2 WHERE id = $1`, [id, mode]);
export const setCallStatus = (id, status) => q(`UPDATE conversations SET call_status = $2 WHERE id = $1`, [id, status]);
export const setPausedUntil = (id, at) => q(`UPDATE conversations SET paused_until = $2 WHERE id = $1`, [id, at]);
export const setLeadScore = (id, score) => q(`UPDATE conversations SET lead_score = $2 WHERE id = $1`, [id, Math.round(score)]);
export const resetUnansweredFollowups = (id) => q(`UPDATE conversations SET followups_sent = 0 WHERE id = $1`, [id]);
/** Human takeover with a cooldown. Each new human message pushes paused_until out again. */
export const startHumanPause = (id, until) => q(`UPDATE conversations SET human_takeover = true, paused_until = $2 WHERE id = $1`, [id, until]);
export const setPlan = (id, p) => q(`UPDATE conversations SET next_follow_up_at = $2, conversation_goal = $3, follow_up_rationale = $4, follow_up_angle = $5,
       lead_score = COALESCE($6, lead_score) WHERE id = $1`, [id, p.at, p.goal, p.rationale.slice(0, 400), p.angle.slice(0, 400), p.leadScore ?? null]);
export const clearPlan = (id, goal) => q(`UPDATE conversations SET next_follow_up_at = NULL, follow_up_rationale = NULL, follow_up_angle = NULL, conversation_goal = $2 WHERE id = $1`, [id, goal ?? null]);
export const markBookingLinkSent = (id, at) => q(`UPDATE conversations SET booking_link_sent_at = $2 WHERE id = $1`, [id, at]);
export const markCommentDmSent = (id, o) => q(`UPDATE conversations SET comment_dm_sent_at = $2, comment_dm_comment_id = $3, comment_dm_post_id = $4, lead_score = COALESCE($5, lead_score)
     WHERE id = $1`, [id, o.at, o.platformCommentId, o.postId ?? null, o.leadScore ?? null]);
export async function addThreadEvent(clientId, conversationId, kind, data = {}, at) {
    await q(`INSERT INTO thread_events (client_id, conversation_id, kind, data, at) VALUES ($1,$2,$3,$4, COALESCE($5, now()))`, [clientId, conversationId, kind, JSON.stringify(data), at ?? null]);
}
export const listThreadEvents = (conversationId) => q(`SELECT id, kind, data, at FROM thread_events WHERE conversation_id = $1 ORDER BY at, id`, [conversationId]);
/** Pending "book a call" style sends and jobs for a thread: stale once the call is confirmed, or when the lead opts out. */
export async function cancelPendingFollowups(conversationId, why = 'stale') {
    await q(`UPDATE send_queue SET status = 'cancelled', error = $2 WHERE conversation_id = $1 AND status = 'pending' AND kind = 'followup'`, [conversationId, why]);
    await q(`UPDATE jobs SET status = 'done', last_error = $2 WHERE status = 'pending' AND type IN ('followup','plan_followup') AND payload->>'conversationId' = $1`, [conversationId, `cancelled:${why}`]);
}
/** A newer inbound message makes any queued (not yet sent) AI reply stale: it gets regenerated with the full burst. */
export const cancelPendingReplies = (conversationId) => q(`UPDATE send_queue SET status = 'cancelled', error = 'superseded_by_newer_message' WHERE conversation_id = $1 AND status = 'pending' AND kind = 'reply'`, [conversationId]);
export const countOutboundSince = async (conversationId, since) => (await q1(`SELECT count(*)::int AS n FROM messages WHERE conversation_id = $1 AND direction = 'out' AND created_at >= $2`, [conversationId, since]))?.n ?? 0;
export const latestAppointment = (conversationId) => q1(`SELECT * FROM appointments WHERE conversation_id = $1 ORDER BY created_at DESC LIMIT 1`, [conversationId]);
export const findAppointmentByExternalId = (clientId, externalId) => q1(`SELECT * FROM appointments WHERE client_id = $1 AND external_id = $2 LIMIT 1`, [clientId, externalId]);
export const findConversationByEmail = (clientId, email) => q1(`SELECT c.* FROM conversations c JOIN appointments a ON a.conversation_id = c.id
                    WHERE c.client_id = $1 AND lower(a.attendee_email) = lower($2) ORDER BY a.created_at DESC LIMIT 1`, [clientId, email]);
export const findContactByUsername = (clientId, username) => q1(`SELECT * FROM contacts WHERE client_id = $1 AND lower(username) = lower($2) LIMIT 1`, [clientId, username.replace(/^@/, '')]);
export const setAppointmentStatus = (id, status) => q(`UPDATE appointments SET status = $2 WHERE id = $1`, [id, status]);
export const rescheduleAppointment = (id, startsAt) => q(`UPDATE appointments SET starts_at = $2, status = 'booked', reminder24_sent = false, reminder2_sent = false WHERE id = $1`, [id, startsAt]);
export async function updateClientControls(id, c) {
    const sets = [];
    const vals = [id];
    const add = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if (c.defaultMode !== undefined)
        add('default_mode', c.defaultMode);
    if (c.minCommentDmScore !== undefined)
        add('min_comment_dm_score', c.minCommentDmScore);
    if (c.maxCommentDmsPerDay !== undefined)
        add('max_comment_dms_per_day', c.maxCommentDmsPerDay);
    if (c.commentDmMinGapMinutes !== undefined)
        add('comment_dm_min_gap_minutes', c.commentDmMinGapMinutes);
    if (c.lowScoreAction !== undefined)
        add('low_score_action', c.lowScoreAction);
    if (c.humanPauseHours !== undefined)
        add('human_pause_hours', c.humanPauseHours);
    if (!sets.length)
        return;
    await q(`UPDATE clients SET ${sets.join(', ')} WHERE id = $1`, vals);
}
/** Write the settings blob the AI reads (tone, offer, rules, facts) + the knowledge file. One write path for the Clients form, AI Studio and the describe-it box. */
export const updateClientSettings = (id, settings, knowledge) => q(`UPDATE clients SET settings = $2, knowledge = COALESCE($3, knowledge) WHERE id = $1`, [id, JSON.stringify(settings), knowledge ?? null]);
export const listConversations = (clientId, limit = 100) => q(`SELECT c.id, c.client_id, ct.username, ct.platform_user_id, c.source, c.state, c.mode, c.call_status, c.lead_score, c.conversation_goal,
            c.next_follow_up_at, c.booking_link_sent_at, c.comment_dm_sent_at, c.human_takeover, c.paused_until,
            c.last_inbound_at, c.last_outbound_at, ct.do_not_contact, c.tags, c.returning_lead AS "returningLead"
     FROM conversations c JOIN contacts ct ON ct.id = c.contact_id
     WHERE c.client_id = $1 ORDER BY GREATEST(c.last_inbound_at, c.last_outbound_at, c.created_at) DESC LIMIT $2`, [clientId, limit]);
/** Same as listConversations plus each thread's newest message (used for pipeline cards and inbox previews). */
export const listConversationsWithPreview = (clientId, limit = 200) => q(`SELECT c.id, c.client_id, ct.username, ct.platform_user_id, c.source, c.state, c.mode, c.call_status, c.lead_score, c.conversation_goal,
            c.next_follow_up_at, c.booking_link_sent_at, c.comment_dm_sent_at, c.human_takeover, c.paused_until,
            c.last_inbound_at, c.last_outbound_at, ct.do_not_contact, c.tags, c.returning_lead AS "returningLead",
            m.body AS last_message, m.direction AS last_direction
     FROM conversations c JOIN contacts ct ON ct.id = c.contact_id
     LEFT JOIN LATERAL (SELECT body, direction FROM messages WHERE conversation_id = c.id ORDER BY id DESC LIMIT 1) m ON true
     WHERE c.client_id = $1 ORDER BY GREATEST(c.last_inbound_at, c.last_outbound_at, c.created_at) DESC LIMIT $2`, [clientId, limit]);
export const listReviewComments = (clientId, limit = 100) => q(`SELECT * FROM comments WHERE client_id = $1 AND status = 'review' ORDER BY commented_at DESC LIMIT $2`, [clientId, limit]);
export const listComments = (clientId, status, limit = 200) => {
    const sel = `SELECT c.*, cv.id AS opp_id, cv.state AS opp_state, cv.call_status AS opp_call_status, cv.lead_score AS opp_lead_score
               FROM comments c
               LEFT JOIN conversations cv ON cv.client_id = c.client_id AND cv.comment_dm_comment_id = c.platform_comment_id`;
    return status
        ? q(`${sel} WHERE c.client_id = $1 AND c.status = $2 ORDER BY c.commented_at DESC LIMIT $3`, [clientId, status, limit])
        : q(`${sel} WHERE c.client_id = $1 ORDER BY c.commented_at DESC LIMIT $2`, [clientId, limit]);
};
export const countCommentsByStatus = (clientId) => q(`SELECT status, count(*)::int AS n FROM comments WHERE client_id = $1 GROUP BY status`, [clientId]);
export const setCommentQueued = (id) => q(`UPDATE comments SET status = 'queued' WHERE id = $1 AND status = 'review'`, [id]);
/** Every opportunity created from a comment DM, newest activity first, with how it is going right now. */
export const listOpportunities = (clientId, limit = 200) => q(`SELECT cv.id, ct.username, cv.state, cv.call_status, cv.lead_score, cv.comment_dm_sent_at, cv.last_inbound_at, cv.last_outbound_at, cv.first_touch_at,
            cm.text AS comment_text,
            a.status AS appointment_status, a.starts_at AS appointment_starts_at,
            (SELECT sum(amount_cents) FROM sales s WHERE s.conversation_id = cv.id)::text AS sale_cents,
            m.body AS last_message, m.direction AS last_direction
     FROM conversations cv
     JOIN contacts ct ON ct.id = cv.contact_id
     LEFT JOIN comments cm ON cm.client_id = cv.client_id AND cm.platform_comment_id = cv.comment_dm_comment_id
     LEFT JOIN LATERAL (SELECT status, starts_at FROM appointments WHERE conversation_id = cv.id ORDER BY created_at DESC LIMIT 1) a ON true
     LEFT JOIN LATERAL (SELECT body, direction FROM messages WHERE conversation_id = cv.id ORDER BY id DESC LIMIT 1) m ON true
     WHERE cv.client_id = $1 AND cv.comment_dm_sent_at IS NOT NULL
     ORDER BY GREATEST(cv.last_inbound_at, cv.last_outbound_at, cv.comment_dm_sent_at) DESC LIMIT $2`, [clientId, limit]);
// =====================================================================================
// v3.3: Safe Lock counters, notifications, saved replies, tags, score signals, search,
// analytics series, sending calendar, FAQ trainer, safety log, exports, adaptive pause.
// =====================================================================================
// ---------- Safe Lock counters ----------
/** All automated sends since local midnight (Safe Lock daily cap). */
export async function sentToday(clientId, tz) {
    const r = await q1(`SELECT count(*)::int AS n FROM send_queue
     WHERE client_id = $1 AND status = 'sent' AND sent_at >= date_trunc('day', now() AT TIME ZONE $2) AT TIME ZONE $2`, [clientId, tz]);
    return r?.n ?? 0;
}
/** Automated messages sent to ONE lead since local midnight (Safe Lock per-lead cap). */
export async function outboundTodayForConversation(conversationId, tz) {
    const r = await q1(`SELECT count(*)::int AS n FROM messages m
     WHERE m.conversation_id = $1 AND m.direction = 'out'
       AND m.created_at >= date_trunc('day', now() AT TIME ZONE $2) AT TIME ZONE $2`, [conversationId, tz]);
    return r?.n ?? 0;
}
/** Failed sends in the last N minutes (circuit breaker: error storm). */
export async function failedSendsRecent(clientId, minutes) {
    const r = await q1(`SELECT count(*)::int AS n FROM send_queue
     WHERE client_id = $1 AND status = 'failed' AND last_attempt_at > now() - ($2::text || ' minutes')::interval`, [clientId, String(minutes)]);
    return r?.n ?? 0;
}
/** One lead that got the exact same bubble 4+ times in 24h (circuit breaker: repeat text). */
export async function repeatedText24h(clientId) {
    return q1(`SELECT conversation_id AS "conversationId", body, count(*)::int AS n FROM messages
     WHERE client_id = $1 AND direction = 'out' AND created_at > now() - interval '24 hours'
     GROUP BY conversation_id, body HAVING count(*) >= 4 ORDER BY n DESC LIMIT 1`, [clientId]);
}
export async function last24hStats(clientId) {
    const r = await q1(`SELECT
       (SELECT count(*)::int FROM send_queue WHERE client_id = $1 AND status = 'sent' AND sent_at > now() - interval '24 hours') AS sent,
       (SELECT count(*)::int FROM messages WHERE client_id = $1 AND direction = 'in' AND created_at > now() - interval '24 hours') AS replies,
       (SELECT count(*)::int FROM appointments WHERE client_id = $1 AND created_at > now() - interval '24 hours') AS booked,
       (SELECT COALESCE(sum(amount_cents), 0)::bigint FROM sales WHERE client_id = $1 AND reported_at > now() - interval '24 hours') AS revenue`, [clientId]);
    return { sent: Number(r?.sent ?? 0), replies: Number(r?.replies ?? 0), booked: Number(r?.booked ?? 0), revenue: Number(r?.revenue ?? 0) };
}
// ---------- notifications (the bell) ----------
export const insertNotification = (clientId, kind, title, body = '') => q(`INSERT INTO notifications (client_id, kind, title, body) VALUES ($1, $2, $3, $4)`, [clientId, kind, title.slice(0, 300), body.slice(0, 2000)]);
export const listNotifications = (clientId, limit = 40) => clientId
    ? q(`SELECT id, client_id, kind, title, body, read, created_at FROM notifications WHERE client_id = $1 ORDER BY created_at DESC LIMIT $2`, [clientId, limit])
    : q(`SELECT id, client_id, kind, title, body, read, created_at FROM notifications ORDER BY created_at DESC LIMIT $2`, [limit]);
export const unreadNotificationCount = async (clientId) => {
    const r = clientId
        ? await q1(`SELECT count(*)::int AS n FROM notifications WHERE read = false AND client_id = $1`, [clientId])
        : await q1(`SELECT count(*)::int AS n FROM notifications WHERE read = false`);
    return r?.n ?? 0;
};
export const markNotificationRead = (id) => q(`UPDATE notifications SET read = true WHERE id = $1`, [id]);
export const markAllNotificationsRead = (clientId) => clientId ? q(`UPDATE notifications SET read = true WHERE read = false AND client_id = $1`, [clientId])
    : q(`UPDATE notifications SET read = true WHERE read = false`);
export const listSavedReplies = (clientId) => q(`SELECT * FROM saved_replies WHERE client_id = $1 ORDER BY created_at`, [clientId]);
export const createSavedReply = (clientId, title, body) => q1(`INSERT INTO saved_replies (client_id, title, body) VALUES ($1, $2, $3) RETURNING *`, [clientId, title.slice(0, 120), body.slice(0, 1000)]);
export const updateSavedReply = (id, title, body) => q1(`UPDATE saved_replies SET title = $2, body = $3 WHERE id = $1 RETURNING *`, [id, title.slice(0, 120), body.slice(0, 1000)]);
export const deleteSavedReply = (id) => q(`DELETE FROM saved_replies WHERE id = $1`, [id]);
// ---------- lead tags & score signals ----------
export const setConversationTags = (id, tags) => q(`UPDATE conversations SET tags = $2 WHERE id = $1`, [id, tags.slice(0, 12).map((t) => t.slice(0, 30).toLowerCase())]);
export const setScoreSignals = (id, signals) => q(`UPDATE conversations SET score_signals = jsonb_build_object('signals', $2::jsonb, 'at', now()) WHERE id = $1`, [id, JSON.stringify([...new Set(signals)].slice(0, 12))]);
export const setReturningLead = (id, on) => q(`UPDATE conversations SET returning_lead = $2 WHERE id = $1`, [id, on]);
export const latestThreadEvent = (conversationId, kind) => q1(`SELECT id, kind, data, at FROM thread_events WHERE conversation_id = $1 AND kind = $2 ORDER BY at DESC, id DESC LIMIT 1`, [conversationId, kind]);
/** Away hours: schedule the real reply attempt for the moment the away window opens. */
export const scheduleConverseAt = (conversationId, clientId, at) => q(`INSERT INTO jobs (type, client_id, payload, run_at, dedupe_key) VALUES ('converse', $2, $3, $4, $5)
     ON CONFLICT (dedupe_key) WHERE status = 'pending' AND dedupe_key IS NOT NULL DO NOTHING`, [conversationId, clientId, JSON.stringify({ conversationId }), at, `converse:${conversationId}:away`]);
export const searchMessages = (clientId, query, limit = 40) => q(`SELECT m.conversation_id AS "conversationId", ct.username, ct.platform_user_id AS "platformUserId", m.direction, m.body, m.created_at AS "createdAt"
     FROM messages m
     JOIN conversations cv ON cv.id = m.conversation_id
     JOIN contacts ct ON ct.id = cv.contact_id
     WHERE m.client_id = $1 AND m.body ILIKE '%' || $2 || '%'
     ORDER BY m.created_at DESC LIMIT $3`, [clientId, query.replace(/[%_]/g, ' ').slice(0, 80), limit]);
/** Daily series for the Analytics page. One query per metric is boring but fast and obvious. */
export async function analyticsSeries(clientId, days = 14) {
    const span = `now() - ($2::text || ' days')::interval`;
    const sent = await q(`SELECT date_trunc('day', sent_at AT TIME ZONE 'UTC') AS day, count(*)::int AS n FROM send_queue
     WHERE client_id = $1 AND status = 'sent' AND sent_at > ${span} GROUP BY 1`, [clientId, String(days)]);
    const received = await q(`SELECT date_trunc('day', created_at AT TIME ZONE 'UTC') AS day, count(*)::int AS n FROM messages
     WHERE client_id = $1 AND direction = 'in' AND created_at > ${span} GROUP BY 1`, [clientId, String(days)]);
    const leads = await q(`SELECT date_trunc('day', first_touch_at AT TIME ZONE 'UTC') AS day, count(*)::int AS n FROM conversations
     WHERE client_id = $1 AND first_touch_at > ${span} GROUP BY 1`, [clientId, String(days)]);
    const booked = await q(`SELECT date_trunc('day', created_at AT TIME ZONE 'UTC') AS day, count(*)::int AS n FROM appointments
     WHERE client_id = $1 AND created_at > ${span} GROUP BY 1`, [clientId, String(days)]);
    const sales = await q(`SELECT date_trunc('day', reported_at AT TIME ZONE 'UTC') AS day, count(*)::int AS n, COALESCE(sum(amount_cents), 0)::int AS cents FROM sales
     WHERE client_id = $1 AND reported_at > ${span} GROUP BY 1`, [clientId, String(days)]);
    const byDay = new Map();
    const today = new Date();
    for (let i = days - 1; i >= 0; i--) {
        const d = new Date(today.getTime() - i * 86_400_000);
        const key = d.toISOString().slice(0, 10);
        byDay.set(key, { day: key, sent: 0, received: 0, newLeads: 0, booked: 0, sales: 0, revenueCents: 0 });
    }
    const bump = (rows, f) => {
        for (const r of rows) {
            const key = new Date(r.day).toISOString().slice(0, 10);
            const slot = byDay.get(key);
            if (slot)
                f(slot, Number(r.n), r.cents);
        }
    };
    bump(sent, (a, n) => { a.sent += n; });
    bump(received, (a, n) => { a.received += n; });
    bump(leads, (a, n) => { a.newLeads += n; });
    bump(booked, (a, n) => { a.booked += n; });
    bump(sales, (a, n, cents) => { a.sales += n; a.revenueCents += Number(cents ?? 0); });
    return [...byDay.values()];
}
/** Sending calendar: what went out and what is queued, per local-ish day (UTC day buckets). */
export async function sendingCalendar(clientId, days = 7) {
    const past = await q(`SELECT date_trunc('day', sent_at AT TIME ZONE 'UTC') AS day, kind, count(*)::int AS n FROM send_queue
     WHERE client_id = $1 AND status = 'sent' AND sent_at > now() - ($2::text || ' days')::interval GROUP BY 1, 2`, [clientId, String(days)]);
    const future = await q(`SELECT date_trunc('day', scheduled_for AT TIME ZONE 'UTC') AS day, kind, count(*)::int AS n FROM send_queue
     WHERE client_id = $1 AND status = 'pending' AND scheduled_for < now() + interval '7 days' GROUP BY 1, 2`, [clientId]);
    const byDay = new Map();
    const slot = (key) => {
        let s = byDay.get(key);
        if (!s) {
            s = { day: key, sent: {}, pending: {} };
            byDay.set(key, s);
        }
        return s;
    };
    for (const r of past)
        slot(new Date(r.day).toISOString().slice(0, 10)).sent[r.kind] = Number(r.n);
    for (const r of future)
        slot(new Date(r.day).toISOString().slice(0, 10)).pending[r.kind] = Number(r.n);
    return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
}
/** The most repeated inbound messages: real questions worth pinning perfect answers for. */
export const topInboundQuestions = (clientId, limit = 8) => q(`SELECT lower(regexp_replace(trim(body), '\\s+', ' ', 'g')) AS q, count(*)::int AS n, max(created_at) AS "lastAt"
     FROM messages
     WHERE client_id = $1 AND direction = 'in' AND created_at > now() - interval '45 days'
       AND length(trim(body)) BETWEEN 8 AND 160 AND body NOT LIKE '[%' AND body NOT LIKE 'http%'
     GROUP BY 1 HAVING count(*) >= 2
     ORDER BY n DESC, 3 DESC LIMIT $2`, [clientId, limit]);
/** Everything the lock deliberately blocked or held, newest first — the "why didn't it send" page. */
export const safetyLog = (clientId, limit = 80) => q(`SELECT e.kind, e.data, e.at, ct.username, e.conversation_id AS "conversationId"
     FROM thread_events e
     JOIN conversations cv ON cv.id = e.conversation_id
     JOIN contacts ct ON ct.id = cv.contact_id
     WHERE e.client_id = $1 AND e.kind = ANY($2::text[])
     ORDER BY e.at DESC LIMIT $3`, [clientId,
    ['safelock_blocked', 'duplicate_suppressed', 'send_blocked_window', 'partial_send', 'quiet_hours_deferred',
        'send_hold_skipped', 'converse_skipped', 'followup_not_planned', 'followup_cancelled', 'away_ack_sent', 'opt_out', 'human_takeover'],
    limit]);
export const recentBrakes = (clientId, limit = 5) => q(`SELECT reason, started_at AS "startedAt", until FROM brakes WHERE client_id = $1 ORDER BY started_at DESC LIMIT $2`, [clientId, limit]);
// ---------- exports ----------
export const exportLeads = (clientId) => q(`SELECT ct.username, ct.platform_user_id, c.source, c.state, c.call_status, c.lead_score, c.tags,
            c.first_touch_at, c.last_inbound_at, c.last_outbound_at, ct.do_not_contact
     FROM conversations c JOIN contacts ct ON ct.id = c.contact_id
     WHERE c.client_id = $1 ORDER BY c.first_touch_at DESC`, [clientId]);
export const exportMessages = (clientId) => q(`SELECT m.created_at, ct.username, m.direction, m.body
     FROM messages m
     JOIN conversations cv ON cv.id = m.conversation_id
     JOIN contacts ct ON ct.id = cv.contact_id
     WHERE m.client_id = $1 ORDER BY m.created_at DESC`, [clientId]);
export const exportComments = (clientId) => q(`SELECT commented_at, author_username, text, status, lead_score, intent_score, fit_score, reason
     FROM comments WHERE client_id = $1 ORDER BY commented_at DESC`, [clientId]);
// ---------- smarter takeover cooldown ----------
/** Typical minutes the lead takes to reply (avg gap between their own messages, recent ones only). */
export async function leadReplyGapMinutes(conversationId) {
    const r = await q1(`SELECT round(avg(extract(epoch from gap) / 60))::int AS mins FROM (
       SELECT created_at - lag(created_at) OVER (ORDER BY created_at) AS gap
       FROM messages
       WHERE conversation_id = $1 AND direction = 'in' AND created_at > now() - interval '14 days'
     ) x WHERE gap IS NOT NULL AND gap < interval '48 hours'`, [conversationId]);
    return r?.mins ?? null;
}
export async function updateClientControlsV33(id, c) {
    const sets = [];
    const vals = [id];
    const add = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if (c.quietHoursStart !== undefined)
        add('quiet_hours_start', c.quietHoursStart);
    if (c.quietHoursEnd !== undefined)
        add('quiet_hours_end', c.quietHoursEnd);
    if (c.awayHoursStart !== undefined)
        add('away_hours_start', c.awayHoursStart);
    if (c.awayHoursEnd !== undefined)
        add('away_hours_end', c.awayHoursEnd);
    if (c.awayMessage !== undefined)
        add('away_message', c.awayMessage);
    if (c.objections !== undefined)
        add('objections', JSON.stringify(c.objections));
    if (c.safelock !== undefined)
        add('safelock', JSON.stringify(c.safelock));
    if (!sets.length)
        return;
    await q(`UPDATE clients SET ${sets.join(', ')} WHERE id = $1`, vals);
}
