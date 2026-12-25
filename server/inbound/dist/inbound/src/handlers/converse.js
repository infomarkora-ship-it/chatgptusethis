import * as repo from '../repo.js';
import { isAttachmentOnly, runTurn } from '../ai/converse.js';
import { draftHandoffReply, triageDm } from '../ai/classify.js';
import { DbToolHost } from '../host.js';
import { inQuietHours, nextQuietEnd, replyDelayMs } from '../pacing.js';
import { aiMayAct } from '../guard.js';
import { effectiveMode } from '../modes.js';
import { notifyClient } from '../notify.js';
import { detectIntentSignals } from '../scoring.js';
const nowLocal = (tz, now = new Date()) => new Intl.DateTimeFormat('en-CA', { dateStyle: 'full', timeStyle: 'short', timeZone: tz }).format(now);
const DEFAULT_AWAY = "Got your message! We're offline right now, back to you first thing when we're on.";
/** True when the client's away-hours feature is on and `now` sits inside the away window. */
function awayActive(client, now) {
    return client.awayHoursStart !== null && client.awayHoursEnd !== null && client.awayHoursStart !== client.awayHoursEnd
        && inQuietHours(now, client.timezone, client.awayHoursStart, client.awayHoursEnd);
}
export async function converseJob(deps, conversationId, now = new Date()) {
    const conv = await repo.getConversation(conversationId);
    if (!conv)
        return;
    const [client, contact] = await Promise.all([repo.getClient(conv.clientId), repo.getContact(conv.contactId)]);
    if (!client || !contact || client.status === 'paused')
        return;
    const opMode = effectiveMode(conv, client);
    if (!aiMayAct({ state: conv.state, humanTakeover: conv.humanTakeover, pausedUntil: conv.pausedUntil, mode: opMode, contactDnc: contact.doNotContact }, now).ok)
        return;
    // A newer message arrived after a reply was already queued: that reply no longer fits, regenerate it with the whole burst.
    await repo.cancelPendingReplies(conv.id);
    const history = await repo.loadHistory(conv.id, 30);
    const first = history.find((h) => h.direction === 'in');
    const attachmentOnly = isAttachmentOnly(history);
    // The last speaker was US. Usually that means an echo slipped through or the job double-fired, and
    // a real setter never answers their own message. ONE exception: the away-hours ack. If the last
    // thing we sent was "got it, back to you in the morning" and the lead has not spoken since, we still
    // owe them the real reply, and this run (scheduled for the moment away hours ended) delivers it.
    const lastMsg = history[history.length - 1];
    if (lastMsg && lastMsg.direction === 'out') {
        const ack = await repo.latestThreadEvent(conv.id, 'away_ack_sent');
        const ackIsLatest = ack && new Date(ack.at).getTime() >= new Date(lastMsg.createdAt).getTime() - 2000;
        if (!ackIsLatest) {
            await repo.addThreadEvent(client.id, conv.id, 'converse_skipped', { reason: 'last_message_is_ours' });
            console.warn(`[converse] ${conv.id}: skipped, the last message in the thread is ours`);
            return;
        }
    }
    // ---------- away hours (v3.3) ----------
    // Outside the client's hours a lead gets a short natural ack right away, and the real reply is
    // scheduled for the moment the hours open. Once per burst (the ack event guards re-entry).
    if (awayActive(client, now) && lastMsg && lastMsg.direction === 'in') {
        const alreadyAcked = await repo.latestThreadEvent(conv.id, 'away_ack_sent');
        if (alreadyAcked && new Date(alreadyAcked.at).getTime() > new Date(lastMsg.createdAt).getTime())
            return; // this burst is already handled
        const body = (client.awayMessage?.trim() || DEFAULT_AWAY);
        await repo.enqueueSend({ clientId: client.id, kind: 'reply', conversationId: conv.id, body, priority: 130, delayMs: replyDelayMs(body) });
        await repo.addThreadEvent(client.id, conv.id, 'away_ack_sent', { preview: body.slice(0, 100) }, now);
        const open = nextQuietEnd(now, client.timezone, client.awayHoursStart, client.awayHoursEnd);
        if (open)
            await repo.scheduleConverseAt(conv.id, client.id, open);
        return;
    }
    // First DM from someone who messaged us: triage before spending a full conversation turn.
    // Media-only openers (voice note, shared post) skip triage: there are no words to classify.
    if (!conv.triaged && first && !attachmentOnly && conv.source !== 'comment_opener' && conv.source !== 'ad_comment') {
        const t = await triageDm(deps.llm, client, first.body);
        await repo.setTriaged(conv.id);
        if (t && (t.category === 'spam' || t.category === 'vendor_pitch')) {
            await repo.setState(conv.id, 'disqualified');
            await repo.setNotes(conv.id, `triage:${t.category}`);
            return;
        }
        if (t && t.category === 'personal_or_complaint') {
            await repo.setState(conv.id, 'needs_human');
            await notifyClient(client, `Personal/complaint DM from @${contact.username ?? contact.platformUserId}: "${first.body.slice(0, 140)}". Not auto-replied.`);
            return;
        }
    }
    // Per-turn extras: the team's saved replies as phrasing examples, plus the returning-lead flag.
    const [savedReplies, returningEvent] = await Promise.all([
        repo.listSavedReplies(client.id),
        conv.returningLead ? repo.latestThreadEvent(conv.id, 'returning_lead') : Promise.resolve(null),
    ]);
    const returning = returningEvent && typeof returningEvent.data?.daysAway === 'number'
        ? { daysAway: returningEvent.data.daysAway }
        : (conv.returningLead ? { daysAway: 14 } : null);
    const host = new DbToolHost(client, conv, contact);
    const result = await runTurn({
        llm: deps.llm, client, history, host, opMode, attachmentOnly,
        context: {
            nowLocal: nowLocal(client.timezone, now), source: conv.source, state: conv.state, notes: conv.leadNotes,
            callStatus: conv.callStatus, goal: conv.conversationGoal, returning,
            tags: conv.tags ?? undefined,
        },
        extras: { savedReplies: savedReplies.slice(0, 10).map((s) => ({ title: s.title, body: s.body })), returning },
    });
    // Lead-score transparency (v3.3): record WHICH signals the lead's recent messages fired, so the
    // dashboard can show "why this score" instead of a bare number.
    const burst = [];
    for (let i = history.length - 1; i >= 0; i--) {
        const t = history[i];
        if (!t || t.direction !== 'in')
            break;
        burst.push(t.body);
    }
    const signals = detectIntentSignals(burst);
    if (signals.length) {
        const merged = [...new Set([...(conv.scoreSignals?.signals ?? []), ...signals])].slice(0, 12);
        await repo.setScoreSignals(conv.id, merged);
    }
    // Send hold (dashboard pause button): the analysis, tools and status updates above still
    // happened; only the outbound message is held back.
    if (client.sendHold) {
        if (result.text)
            await repo.addThreadEvent(client.id, conv.id, 'send_hold_skipped', { preview: result.text.slice(0, 120) });
        return;
    }
    if (result.text) {
        await repo.enqueueSend({ clientId: client.id, kind: 'reply', conversationId: conv.id, body: result.text, priority: 100, delayMs: replyDelayMs(result.text) });
    }
    // Handoff draft (v3.3): when the AI stepped back, leave the human a ready-to-send suggestion
    // next to the handoff, so "needs you" never means "start from a blank page".
    if (result.handedOff) {
        const draft = await draftHandoffReply(deps.llm, client, history).catch(() => null);
        if (draft?.draft) {
            await repo.addThreadEvent(client.id, conv.id, 'handoff_draft', { draft: draft.draft.slice(0, 400) }, now);
            await repo.insertNotification(client.id, 'handoff', `Handoff: @${contact.username ?? contact.platformUserId}`, `The AI stepped back. Suggested reply: ${draft.draft.slice(0, 300)}`);
        }
    }
}
