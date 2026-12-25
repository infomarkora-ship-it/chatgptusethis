import Fastify, { type FastifyReply } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { authorizeWebhook } from './platform/signature.js';
import { calendarEventKey, applyCallStatus } from './booking.js';
import { approveReviewedComment } from './handlers/comments.js';
import { askAboutThread, loadBotThread } from './handlers/contextbot.js';
import { buildMilestones } from './contextbot.js';
import { createLlm, type Llm } from './ai/llm.js';
import { isCallStatus } from './state.js';
import { isOperatingMode, MODE_PROFILES, OPERATING_MODES } from './modes.js';
import { dashboardHtml } from './dashboard/page.js';
import { registerDashboardAssets } from './dashboard/assets.js';
import { buildOverview } from './api/overview.js';
import { buildAnalytics, buildAllOverview, exportCsv, pinFaq } from './api/analytics.js';
import { stopAllClients } from './safelock.js';
import { askAi, confirmProposal, conversationBelongsTo } from './api/askai.js';
import { buildHealth } from './api/health.js';
import { createClient, updateClient, fullClient, CreateClientInput, EditClientInput } from './api/clientsAdmin.js';
import { describeChanges, applyFieldValues, describeError } from './api/describe.js';
import { testChatTurn } from './api/testchat.js';
import { aiErrorMessage } from './api/friendly.js';
import { commentDmCap } from './scoring.js';
import { rampCap } from './pacing.js';
import { z } from 'zod';
import { config } from './config.js';
import * as repo from './repo.js';
import { enqueue } from './jobs.js';
import { eventKey } from './platform/instantdm.js';
import { q, q1 } from './db.js';
import { applySchema } from './db/migrate.js';

const app = Fastify({ logger: true, bodyLimit: 1_000_000 });

declare module 'fastify' { interface FastifyRequest { rawBody?: string } }

// Keep the exact bytes of every JSON body: the HMAC signature is computed over the raw body, never a re-serialized one.
app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
  const text = typeof body === 'string' ? body : body.toString('utf8');
  req.rawBody = text;
  if (!text) return done(null, {});
  try { done(null, JSON.parse(text)); } catch (e) { (e as Error & { statusCode?: number }).statusCode = 400; done(e as Error, undefined); }
});

const safeEq = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

// Tiny TTL cache so each webhook doesn't need its own DB round-trip for the secret.
const secretCache = new Map<string, { secret: string; signingSecret: string; paused: boolean; at: number }>();
async function clientAuth(id: string) {
  const hit = secretCache.get(id);
  if (hit && Date.now() - hit.at < 60_000) return hit;
  const c = await repo.getClient(id);
  if (!c) return null;
  const v = { secret: c.webhookSecret, signingSecret: c.instantdmWebhookSecret || config.instantDmWebhookSecret, paused: c.status === 'paused', at: Date.now() };
  secretCache.set(id, v);
  return v;
}

app.get('/health', async () => {
  await q('SELECT 1');
  return { ok: true };
});

/**
 * InstantDM calls this for every event. Bare minimum here: authenticate (HMAC signature over the raw body when a
 * secret is configured, else the per-client URL token), store the raw payload (deduped by event id), queue a job, return 200.
 * Nothing slow happens here: LLM, calendar and notification work all run in the worker.
 */
app.post<{ Params: { clientId: string }; Querystring: { token?: string } }>('/webhooks/instantdm/:clientId', async (req, reply) => {
  const { clientId } = req.params;
  if (!z.string().uuid().safeParse(clientId).success) return reply.code(404).send({ ok: false });
  const auth = await clientAuth(clientId);
  if (!auth) return reply.code(404).send({ ok: false });
  const sig = req.headers['x-webhook-signature'];
  const verdict = authorizeWebhook({
    rawBody: req.rawBody, signatureHeader: Array.isArray(sig) ? sig[0] : sig, token: req.query.token,
    urlToken: auth.secret, signingSecret: auth.signingSecret || undefined,
  });
  if (!verdict.ok) { req.log.warn({ reason: verdict.reason }, 'instantdm webhook rejected'); return reply.code(401).send({ ok: false }); }

  const items: unknown[] = Array.isArray(req.body) ? req.body : [req.body];
  for (const item of items) {
    const id = await repo.insertRawEvent(clientId, eventKey(item), item);      // null = duplicate delivery: nothing queued
    if (id !== null && !auth.paused) await enqueue('process_event', { rawEventId: id }, { clientId });
  }
  return { ok: true };
});

/** Calendar / CRM webhook (Cal.com style or generic). Auth: the same per-client ?token=. Heavy work is queued. */
app.post<{ Params: { clientId: string }; Querystring: { token?: string } }>('/webhooks/calendar/:clientId', async (req, reply) => {
  const { clientId } = req.params;
  if (!z.string().uuid().safeParse(clientId).success) return reply.code(404).send({ ok: false });
  const auth = await clientAuth(clientId);
  if (!auth) return reply.code(404).send({ ok: false });
  if (!req.query.token || !safeEq(req.query.token, auth.secret)) return reply.code(401).send({ ok: false });
  const id = await repo.insertRawEvent(clientId, calendarEventKey(req.body), req.body);
  if (id !== null) await enqueue('calendar_event', { rawEventId: id }, { clientId });
  return { ok: true };
});

// ---------------- dashboard (static page; every data call below needs the bearer token) ----------------
app.get('/dashboard', async (_req, reply) =>
  reply.header('content-type', 'text/html; charset=utf-8')
    .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
    .header('x-content-type-options', 'nosniff').header('referrer-policy', 'no-referrer')
    .send(dashboardHtml()));

// Old /test page now lives in AI Studio (the sandboxed test chat). Redirect so old bookmarks keep working.
app.get('/test', async (_req, reply) => reply.code(302).header('location', '/dashboard#studio').send());

registerDashboardAssets(app);

let botLlm: Llm | null | undefined;
const getBotLlm = () => {
  // The dashboard's own model calls are logged to usage_log too, so the Health page's
  // free-limit counter sees Ask AI / describe / test chat alongside the worker's calls.
  if (botLlm === undefined) { try { botLlm = createLlm((u) => { repo.logUsage(u).catch(() => undefined); }); } catch { botLlm = null; } }
  return botLlm;
};

// Tiny per-token throttle for the dashboard's AI features: keeps free-tier Gemini happy
// (the worker's own pace is unchanged — this only guards the interactive buttons).
const aiCalls = new Map<string, number[]>();
const AI_WINDOW_MS = 60_000, AI_MAX_PER_WINDOW = 20;
const aiThrottled = (token: string): boolean => {
  const now = Date.now();
  const hits = (aiCalls.get(token) ?? []).filter((t) => now - t < AI_WINDOW_MS);
  if (hits.length >= AI_MAX_PER_WINDOW) return true;
  hits.push(now); aiCalls.set(token, hits);
  return false;
};
const ai429 = (reply: FastifyReply) =>
  reply.code(429).send({ error: 'slow_down', message: 'You are going fast! Wait a few seconds and try again — this keeps the free AI tier happy.' });
const aiFailed = (reply: FastifyReply, e: unknown) => {
  const { error, message } = aiErrorMessage(e);
  return reply.code(error === 'slow_down' ? 429 : 502).send({ error, message });
};

// ---------------- admin API (bearer token) ----------------
app.addHook('onRequest', async (req, reply) => {
  if (!req.url.startsWith('/api/')) return;
  const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  if (!token || !safeEq(token, config.adminToken)) return reply.code(401).send({ error: 'unauthorized' });
});

const uuid = z.string().uuid();

app.post<{ Params: { id: string } }>('/api/conversations/:id/takeover', async (req) => {
  const id = uuid.parse(req.params.id);
  await repo.setTakeover(id, true); await repo.setPausedUntil(id, null);   // manual takeover: indefinite until handback
  await repo.cancelPendingSends(id); await repo.cancelPendingFollowups(id, 'manual_takeover');
  const conv = await repo.getConversation(id);
  if (conv) await repo.addThreadEvent(conv.clientId, id, 'human_takeover', { manual: true });
  return { ok: true };
});
app.post<{ Params: { id: string } }>('/api/conversations/:id/handback', async (req) => {
  const id = uuid.parse(req.params.id);
  const conv = await repo.getConversation(id);
  if (!conv) return { ok: false };
  await repo.setTakeover(id, false); await repo.setPausedUntil(id, null);
  if (conv.state === 'needs_human') await repo.setState(id, 'qualifying');
  await repo.addThreadEvent(conv.clientId, id, 'ai_resumed', { manual: true });
  await enqueue('plan_followup', { conversationId: id }, { clientId: conv.clientId, dedupeKey: `plan:${id}` });
  return { ok: true };
});

/** Record a closed sale. Commission = client.commission_rate x amount, only inside the attribution window. */
app.post('/api/sales', async (req, reply) => {
  const b = z.object({ conversationId: uuid, amountCents: z.number().int().positive(), note: z.string().optional() }).parse(req.body);
  const r = await repo.recordSale(b.conversationId, b.amountCents, b.note);
  if (!r) return reply.code(422).send({ error: 'conversation not found or outside the attribution window' });
  return { ok: true, saleId: r.id, commissionCents: Number(r.commissionCents) };
});

app.post<{ Params: { id: string } }>('/api/appointments/:id/outcome', async (req) => {
  const id = uuid.parse(req.params.id);
  const b = z.object({ status: z.enum(['confirmed', 'showed', 'no_show', 'cancelled']) }).parse(req.body);
  await q(`UPDATE appointments SET status = $2 WHERE id = $1`, [id, b.status]);
  // Keep the call monitor in step with manual outcomes.
  const map = { showed: 'call_completed', no_show: 'call_no_show', cancelled: 'call_canceled' } as const;
  const to = b.status === 'confirmed' ? null : map[b.status];
  const appt = await q1<{ conversationId: string }>(`SELECT conversation_id FROM appointments WHERE id = $1`, [id]);
  const conv = appt ? await repo.getConversation(appt.conversationId) : null;
  const client = conv ? await repo.getClient(conv.clientId) : null;
  if (to && conv && client) await applyCallStatus(conv, client, to, { source: 'dashboard', force: true });
  return { ok: true };
});

app.get<{ Params: { id: string }; Querystring: { days?: string } }>('/api/clients/:id/funnel', async (req) =>
  repo.funnel(uuid.parse(req.params.id), Number(req.query.days ?? 30)));

app.get<{ Params: { id: string } }>('/api/clients/:id/usage', async (req) =>
  q(`SELECT kind, count(*)::int AS calls, sum(input_tokens)::int AS input, sum(output_tokens)::int AS output, round(sum(cost_usd)::numeric, 4) AS cost_usd
     FROM usage_log WHERE client_id = $1 AND created_at > now() - interval '30 days' GROUP BY kind ORDER BY cost_usd DESC`, [uuid.parse(req.params.id)]));


// ---------------- dashboard API ----------------
const hourOrNull = z.number().int().min(0).max(23).nullable();

const safelockSchema = z.object({
  maxPerHour: z.number().int().min(1).max(10_000).optional(),
  maxPerDay: z.number().int().min(1).max(50_000).optional(),
  maxPerLeadPerDay: z.number().int().min(1).max(200).optional(),
  duplicateWindowHours: z.number().int().min(1).max(168).optional(),
  breaker: z.boolean().optional(),
}).optional();

const objectionSchema = z.object({ objection: z.string().min(1).max(300), response: z.string().min(1).max(2000) });

const controlsSchema = z.object({
  defaultMode: z.enum(OPERATING_MODES as [string, ...string[]]).optional(),
  minCommentDmScore: z.number().int().min(0).max(100).optional(),
  maxCommentDmsPerDay: z.number().int().min(0).max(1000).nullable().optional(),
  commentDmMinGapMinutes: z.number().int().min(2).max(240).optional(),
  lowScoreAction: z.enum(['review', 'public_reply_only', 'skip']).optional(),
  humanPauseHours: z.number().int().min(1).max(168).optional(),
  // v3.3: quiet hours, away hours, objection playbook, safe lock limits.
  quietHoursStart: hourOrNull.optional(),
  quietHoursEnd: hourOrNull.optional(),
  awayHoursStart: hourOrNull.optional(),
  awayHoursEnd: hourOrNull.optional(),
  awayMessage: z.string().max(300).nullable().optional(),
  objections: z.array(objectionSchema).max(20).optional(),
  safelock: safelockSchema,
});

const publicClient = (c: NonNullable<Awaited<ReturnType<typeof repo.getClient>>>) => ({
  id: c.id, name: c.name, status: c.status, timezone: c.timezone, defaultMode: c.defaultMode,
  minCommentDmScore: c.minCommentDmScore, maxCommentDmsPerDay: c.maxCommentDmsPerDay, commentDmMinGapMinutes: c.commentDmMinGapMinutes,
  lowScoreAction: c.lowScoreAction, humanPauseHours: c.humanPauseHours, openerDailyMax: c.openerDailyMax,
  sendHold: !!c.sendHold,
  quietHoursStart: c.quietHoursStart, quietHoursEnd: c.quietHoursEnd,
  awayHoursStart: c.awayHoursStart, awayHoursEnd: c.awayHoursEnd, awayMessage: c.awayMessage,
  objections: c.objections ?? [], safelock: c.safelock ?? {},
});

app.get('/api/modes', async () => OPERATING_MODES.map((m) => ({ id: m, label: MODE_PROFILES[m].label, description: MODE_PROFILES[m].description })));

app.get('/api/clients', async () => {
  const rows = await q<{ id: string }>(`SELECT id FROM clients ORDER BY name`);
  const out = [];
  for (const r of rows) { const c = await repo.getClient(r.id); if (c) out.push(publicClient(c)); }
  return out;
});

app.get<{ Params: { id: string } }>('/api/clients/:id', async (req, reply) => {
  const c = await repo.getClient(uuid.parse(req.params.id));
  if (!c) return reply.code(404).send({ error: 'not_found' });
  const [today, review] = await Promise.all([repo.commentDmsToday(c.id, c.timezone), repo.listReviewComments(c.id, 500)]);
  const cap = commentDmCap(rampCap((Date.now() - new Date(c.launchedAt).getTime()) / 86_400_000, c.openerDailyMax), c.maxCommentDmsPerDay);
  return { ...publicClient(c), commentDmsToday: today, commentDmCapToday: cap, reviewQueue: review.length };
});

app.patch<{ Params: { id: string } }>('/api/clients/:id/controls', async (req, reply) => {
  const id = uuid.parse(req.params.id);
  const b = controlsSchema.parse(req.body);
  if (!(await repo.getClient(id))) return reply.code(404).send({ error: 'not_found' });
  await repo.updateClientControls(id, b as Parameters<typeof repo.updateClientControls>[1]);
  // v3.3 fields ride along in the same PATCH when they are present (one Settings form, one request).
  // Absent = untouched, so older forms that PATCH fewer fields never wipe these.
  const v33 = {
    quietHoursStart: b.quietHoursStart, quietHoursEnd: b.quietHoursEnd,
    awayHoursStart: b.awayHoursStart, awayHoursEnd: b.awayHoursEnd,
    awayMessage: b.awayMessage, objections: b.objections, safelock: b.safelock,
  };
  const touched = Object.values(v33).some((v) => v !== undefined);
  if (touched) await repo.updateClientControlsV33(id, v33);
  secretCache.delete(id);
  return { ok: true };
});

app.get<{ Params: { id: string } }>('/api/clients/:id/conversations', async (req) => repo.listConversations(uuid.parse(req.params.id), 200));

app.get<{ Params: { id: string } }>('/api/clients/:id/review-comments', async (req) => repo.listReviewComments(uuid.parse(req.params.id), 200));

/** Full comment history for the Comments page. ?status= filters, ?limit= caps (default 200). */
app.get<{ Params: { id: string }; Querystring: { status?: string; limit?: string } }>('/api/clients/:id/comments', async (req) => {
  const id = uuid.parse(req.params.id);
  const status = req.query.status && req.query.status !== 'all' ? req.query.status : null;
  const limit = Math.min(Math.max(Number(req.query.limit ?? 200) || 200, 1), 500);
  const [rows, counts] = await Promise.all([repo.listComments(id, status, limit), repo.countCommentsByStatus(id)]);
  return { rows, counts };
});

/** Dashboard pause button: true = the AI keeps reading, scoring and planning but sends nothing. */
app.post<{ Params: { id: string } }>('/api/clients/:id/send-hold', async (req, reply) => {
  const id = uuid.parse(req.params.id);
  const b = z.object({ on: z.boolean() }).parse(req.body);
  const c = await repo.getClient(id);
  if (!c) return reply.code(404).send({ error: 'not_found' });
  await repo.setSendHold(id, b.on);
  if (!b.on) {
    // Hold lifted: anything that queued up before or during the pause is stale. Replies and
    // follow-ups get re-decided from fresh context; time-sensitive reminders still go out.
    await q(`UPDATE send_queue SET status = 'cancelled', error = 'send_hold_lifted'
             WHERE client_id = $1 AND status = 'pending' AND kind IN ('reply','followup')`, [id]);
  }
  return { ok: true, sendHold: b.on };
});
app.post<{ Params: { id: string } }>('/api/comments/:id/approve', async (req, reply) =>
  (await approveReviewedComment(uuid.parse(req.params.id))) ? { ok: true } : reply.code(409).send({ error: 'not_in_review' }));
app.post<{ Params: { id: string } }>('/api/comments/:id/dismiss', async (req) => {
  await repo.setCommentStatus(uuid.parse(req.params.id), 'skipped', 'dismissed_in_review');
  return { ok: true };
});

app.get<{ Params: { id: string } }>('/api/conversations/:id', async (req, reply) => {
  const thread = await loadBotThread(uuid.parse(req.params.id));
  const conv = await repo.getConversation(uuid.parse(req.params.id));
  if (!thread || !conv) return reply.code(404).send({ error: 'not_found' });
  return {
    conversation: { id: conv.id, state: conv.state, mode: conv.mode, callStatus: conv.callStatus, leadScore: conv.leadScore, goal: conv.conversationGoal,
      nextFollowUpAt: conv.nextFollowUpAt, followUpRationale: conv.followUpRationale, followUpAngle: conv.followUpAngle, humanTakeover: conv.humanTakeover,
      pausedUntil: conv.pausedUntil, bookingLinkSentAt: conv.bookingLinkSentAt, commentDmSentAt: conv.commentDmSentAt,
      commentDmCommentId: conv.commentDmCommentId, commentDmPostId: conv.commentDmPostId, username: thread.username, source: conv.source, followupsSent: conv.followupsSent,
      tags: conv.tags ?? [], returningLead: conv.returningLead,
      scoreSignals: conv.scoreSignals?.signals ?? [] },
    // Handoff draft (v3.3): the AI's suggested reply, so "needs you" never means a blank page.
    handoffDraft: (await repo.latestThreadEvent(conv.id, 'handoff_draft').catch(() => null))?.data?.draft ?? null,
    milestones: buildMilestones(thread),
    messages: thread.messages.map((m) => ({ direction: m.direction, body: m.body, at: m.at.toISOString() })),
  };
});

app.post<{ Params: { id: string } }>('/api/conversations/:id/mode', async (req, reply) => {
  const id = uuid.parse(req.params.id);
  const b = z.object({ mode: z.string().nullable() }).parse(req.body);
  if (b.mode !== null && !isOperatingMode(b.mode)) return reply.code(400).send({ error: 'bad_mode' });
  const conv = await repo.getConversation(id);
  if (!conv) return reply.code(404).send({ error: 'not_found' });
  await repo.setMode(id, b.mode);
  await repo.addThreadEvent(conv.clientId, id, 'mode_changed', { to: b.mode ?? 'default', source: 'dashboard' });
  if (b.mode === 'paused_human') { await repo.cancelPendingSends(id); await repo.cancelPendingFollowups(id, 'mode_paused_human'); await repo.clearPlan(id, conv.conversationGoal); }
  else await enqueue('plan_followup', { conversationId: id }, { clientId: conv.clientId, dedupeKey: `plan:${id}` });
  return { ok: true };
});

app.post<{ Params: { id: string } }>('/api/conversations/:id/call-status', async (req, reply) => {
  const id = uuid.parse(req.params.id);
  const b = z.object({ status: z.string() }).parse(req.body);
  if (!isCallStatus(b.status)) return reply.code(400).send({ error: 'bad_status' });
  const conv = await repo.getConversation(id);
  const client = conv ? await repo.getClient(conv.clientId) : null;
  if (!conv || !client) return reply.code(404).send({ error: 'not_found' });
  if (b.status === 'no_booking_link_sent') { await repo.setCallStatus(id, b.status); await repo.addThreadEvent(client.id, id, 'call_status_changed', { from: conv.callStatus, to: b.status, source: 'dashboard' }); return { ok: true }; }
  const r = await applyCallStatus(conv, client, b.status, { source: 'dashboard', force: true });
  return { ok: true, changed: r.changed };
});

/** Context Bot: ask anything about one lead; answers carry real quotes, timestamps, style and milestones. */
app.post<{ Params: { id: string } }>('/api/conversations/:id/ask', async (req, reply) => {
  const id = uuid.parse(req.params.id);
  const b = z.object({ question: z.string().trim().min(2).max(500) }).parse(req.body);
  const out = await askAboutThread(getBotLlm(), id, b.question);
  return out ?? reply.code(404).send({ error: 'not_found' });
});

// ---------------- new dashboard API: home, pipeline, clients, AI Studio, Ask AI, health ----------------

const clientOr404 = async (req: { params: { id: string } }, reply: FastifyReply) => {
  const c = await repo.getClient(uuid.parse(req.params.id));
  if (!c) { reply.code(404).send({ error: 'not_found' }); return null; }
  return c;
};

/** Home page: today's numbers, the "needs you" list and comment-engine results. */
app.get<{ Params: { id: string } }>('/api/clients/:id/overview', async (req, reply) => {
  const c = await clientOr404(req, reply);
  if (!c) return reply;
  return buildOverview(c.id, c.timezone);
});

/** Pipeline + inbox list with each thread's newest message for the card preview. */
app.get<{ Params: { id: string } }>('/api/clients/:id/pipeline', async (req, reply) => {
  const c = await clientOr404(req, reply);
  if (!c) return reply;
  return repo.listConversationsWithPreview(c.id, 200);
});

/** Comments page: every opportunity a comment has created so far, with its live status. */
app.get<{ Params: { id: string } }>('/api/clients/:id/opportunities', async (req, reply) => {
  const c = await clientOr404(req, reply);
  if (!c) return reply;
  return repo.listOpportunities(c.id, 200);
});

/** Clients page + AI Studio: the full editable business (settings, facts, keys, webhook URLs). */
app.get<{ Params: { id: string } }>('/api/clients/:id/settings', async (req, reply) => {
  const full = await fullClient(uuid.parse(req.params.id));
  return full ?? reply.code(404).send({ error: 'not_found' });
});

app.post('/api/clients', async (req, reply) => {
  const input = CreateClientInput.parse(req.body);
  const r = await createClient(input);
  if ('error' in r && r.error) return reply.code(400).send({ error: 'bad_request', message: r.error });
  const base = config.publicBaseUrl;
  return {
    ok: true, id: r.id,
    webhookUrl: `${base}/webhooks/instantdm/${r.id}?token=${r.webhookSecret}`,
    calendarWebhookUrl: `${base}/webhooks/calendar/${r.id}?token=${r.webhookSecret}`,
  };
});

app.patch<{ Params: { id: string } }>('/api/clients/:id/settings', async (req) => {
  const id = uuid.parse(req.params.id);
  const input = EditClientInput.parse(req.body);
  const r = await updateClient(id, input);
  secretCache.delete(id);
  return r;
});

/** Ask AI (full page + Home box): answers from real data only; may propose, never act. */
app.post<{ Params: { id: string } }>('/api/clients/:id/ask', async (req, reply) => {
  const c = await clientOr404(req, reply);
  if (!c) return;
  const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  if (aiThrottled(token)) return ai429(reply);
  const b = z.object({
    question: z.string().trim().min(2).max(800),
    history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(4000) })).max(20).default([]),
  }).parse(req.body);
  try {
    return await askAi(getBotLlm(), c, b.question, b.history);
  } catch (e) { return aiFailed(reply, e); }
});

/** Confirm an Ask AI proposal. Runs locally, no model involved. */
app.post('/api/ask-ai/confirm', async (req, reply) => {
  const b = z.object({ clientId: uuid, proposal: z.unknown() }).parse(req.body);
  const p = (b.proposal as { conversationId?: string } | null);
  if (p?.conversationId && !(await conversationBelongsTo(b.clientId, p.conversationId))) return reply.code(403).send({ error: 'forbidden' });
  try {
    return await confirmProposal(b.clientId, b.proposal);
  } catch (e) {
    if (e instanceof z.ZodError) return reply.code(400).send({ error: 'bad_request', issues: e.issues });
    throw e;
  }
});

/** Describe-it box: propose exact setting changes from a plain-words request. */
app.post<{ Params: { id: string } }>('/api/clients/:id/describe', async (req, reply) => {
  const c = await clientOr404(req, reply);
  if (!c) return;
  const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  if (aiThrottled(token)) return ai429(reply);
  const b = z.object({ request: z.string().trim().min(3).max(2000) }).parse(req.body);
  try {
    return await describeChanges(getBotLlm(), c, b.request);
  } catch (e) { return aiFailed(reply, e); }
});

/** Apply the shown changes: one write path, settings only. */
app.post<{ Params: { id: string } }>('/api/clients/:id/describe/apply', async (req, reply) => {
  const c = await clientOr404(req, reply);
  if (!c) return;
  const b = z.object({ changes: z.array(z.object({
    field: z.string().max(40),
    value: z.union([z.string().max(100_000), z.array(z.string().max(2000)).max(40), z.null()]),
  })).max(9) }).parse(req.body);
  return applyFieldValues(c.id, b.changes);
});

/** Test chat (AI Studio): pretend to be a lead. Same prompt + guard, sandbox tools, nothing saved. */
app.post<{ Params: { id: string } }>('/api/clients/:id/test-chat', async (req, reply) => {
  const c = await clientOr404(req, reply);
  if (!c) return;
  const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  if (aiThrottled(token)) return ai429(reply);
  const b = z.object({
    message: z.string().trim().min(1).max(1000),
    history: z.array(z.object({ direction: z.enum(['in', 'out']), body: z.string().max(2000) })).max(40).default([]),
  }).parse(req.body);
  const r = await testChatTurn(getBotLlm(), c, b.history.map((h) => ({ direction: h.direction, body: h.body, createdAt: new Date() })), b.message);
  return r;
});

/** Health and help page. */
app.get<{ Querystring: { clientId?: string } }>('/api/health', async (req) =>
  buildHealth(req.query.clientId && z.string().uuid().safeParse(req.query.clientId).success ? req.query.clientId : null));

// ---------------- v3.3 API: analytics, notifications, saved replies, search, FAQ, safety log, exports ----------------

/** Analytics page: daily series, funnel, sending calendar. ?days=3..90 */
app.get<{ Params: { id: string }; Querystring: { days?: string } }>('/api/clients/:id/analytics', async (req, reply) => {
  const c = await clientOr404(req, reply);
  if (!c) return;
  return buildAnalytics(c.id, Number(req.query.days ?? 14) || 14);
});

/** Home page "All campaigns" view: every business's rolling-24h numbers in one call. */
app.get('/api/overview/all', async () => {
  const rows = await q<{ id: string; name: string; status: string; sendHold: boolean }>(
    `SELECT id, name, status, send_hold AS "sendHold" FROM clients ORDER BY name`);
  return buildAllOverview(rows);
});

/** Sending calendar (what went out / what is queued, per day) — also powers the Settings quiet-hours preview. */
app.get<{ Params: { id: string }; Querystring: { days?: string } }>('/api/clients/:id/calendar', async (req, reply) => {
  const c = await clientOr404(req, reply);
  if (!c) return;
  return repo.sendingCalendar(c.id, Math.min(30, Math.max(3, Number(req.query.days ?? 7) || 7)));
});

/** Safety Log: every send the lock blocked, deferred or held, with the reason. */
app.get<{ Params: { id: string } }>('/api/clients/:id/safety-log', async (req, reply) => {
  const c = await clientOr404(req, reply);
  if (!c) return;
  const [events, brakes] = await Promise.all([repo.safetyLog(c.id, 80), repo.recentBrakes(c.id, 5)]);
  return { events, brakes };
});

/** Full-text search over every message in this business. ?q= */
app.get<{ Params: { id: string }; Querystring: { q?: string } }>('/api/clients/:id/search', async (req, reply) => {
  const c = await clientOr404(req, reply);
  if (!c) return;
  const query = (req.query.q ?? '').trim();
  if (query.length < 2) return { hits: [] };
  return { hits: await repo.searchMessages(c.id, query) };
});

/** FAQ trainer: the most repeated inbound messages. Pin an answer to add it to the knowledge base. */
app.get<{ Params: { id: string } }>('/api/clients/:id/faq', async (req, reply) => {
  const c = await clientOr404(req, reply);
  if (!c) return;
  return { rows: await repo.topInboundQuestions(c.id) };
});
app.post<{ Params: { id: string } }>('/api/clients/:id/faq/pin', async (req, reply) => {
  const c = await clientOr404(req, reply);
  if (!c) return;
  const b = z.object({ question: z.string().min(2).max(300), answer: z.string().min(2).max(2000) }).parse(req.body);
  await pinFaq(c.id, b.question, b.answer);
  return { ok: true };
});

/** Saved replies: the team's go-to answers. The AI reads them as phrasing examples. */
app.get<{ Params: { id: string } }>('/api/clients/:id/saved-replies', async (req, reply) => {
  const c = await clientOr404(req, reply);
  if (!c) return;
  return repo.listSavedReplies(c.id);
});
app.post<{ Params: { id: string } }>('/api/clients/:id/saved-replies', async (req, reply) => {
  const c = await clientOr404(req, reply);
  if (!c) return;
  const b = z.object({ title: z.string().min(1).max(120), body: z.string().min(1).max(1000) }).parse(req.body);
  return repo.createSavedReply(c.id, b.title, b.body);
});
app.patch<{ Params: { id: string } }>('/api/saved-replies/:id', async (req, reply) => {
  const id = uuid.parse(req.params.id);
  const b = z.object({ title: z.string().min(1).max(120), body: z.string().min(1).max(1000) }).parse(req.body);
  const r = await repo.updateSavedReply(id, b.title, b.body);
  if (!r) return reply.code(404).send({ error: 'not_found' });
  return { ok: true };
});
app.delete<{ Params: { id: string } }>('/api/saved-replies/:id', async (req) => {
  await repo.deleteSavedReply(uuid.parse(req.params.id));
  return { ok: true };
});

/** Notification bell. ?clientId= scopes to one business; unread count comes along. */
app.get<{ Querystring: { clientId?: string; unread?: string } }>('/api/notifications', async (req) => {
  const clientId = req.query.clientId && z.string().uuid().safeParse(req.query.clientId).success ? req.query.clientId : null;
  const [rows, unread] = await Promise.all([repo.listNotifications(clientId, 40), repo.unreadNotificationCount(clientId)]);
  return { rows, unread };
});
app.post<{ Params: { id: string } }>('/api/notifications/:id/read', async (req) => {
  await repo.markNotificationRead(Number(req.params.id));
  return { ok: true };
});
app.post<{ Querystring: { clientId?: string } }>('/api/notifications/read-all', async (req) => {
  const clientId = req.query.clientId && z.string().uuid().safeParse(req.query.clientId).success ? req.query.clientId : null;
  await repo.markAllNotificationsRead(clientId);
  return { ok: true };
});

/** Lead tags on a conversation. */
app.post<{ Params: { id: string } }>('/api/conversations/:id/tags', async (req, reply) => {
  const id = uuid.parse(req.params.id);
  const b = z.object({ tags: z.array(z.string().min(1).max(30)).max(12) }).parse(req.body);
  const conv = await repo.getConversation(id);
  if (!conv) return reply.code(404).send({ error: 'not_found' });
  await repo.setConversationTags(id, b.tags);
  await repo.addThreadEvent(conv.clientId, id, 'tags_changed', { tags: b.tags });
  return { ok: true, tags: b.tags };
});

/** Safe Lock: STOP EVERYTHING (all businesses) and clear a tripped breaker on one business. */
app.post('/api/safelock/stop-all', async (req) => {
  const b = z.object({ on: z.boolean() }).parse(req.body);
  const changed = await stopAllClients(b.on);
  return { ok: true, changed };
});
app.post<{ Params: { id: string } }>('/api/clients/:id/safelock/clear', async (req, reply) => {
  const id = uuid.parse(req.params.id);
  if (!(await repo.getClient(id))) return reply.code(404).send({ error: 'not_found' });
  await q(`DELETE FROM brakes WHERE client_id = $1 AND reason LIKE 'safelock_breaker:%'`, [id]);
  await repo.setSendHold(id, false);
  return { ok: true };
});

/** CSV exports: ?what=leads | conversations | comments | analytics */
app.get<{ Params: { id: string; what: string } }>('/api/clients/:id/export/:what', async (req, reply) => {
  const c = await clientOr404(req, reply);
  if (!c) return;
  const file = await exportCsv(c.id, req.params.what);
  if (!file) return reply.code(404).send({ error: 'unknown_export' });
  return reply.header('content-type', 'text/csv; charset=utf-8')
    .header('content-disposition', `attachment; filename="${c.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${file.filename}"`)
    .send(file.body);
});

app.setErrorHandler((err, _req, reply) => {
  if (err instanceof z.ZodError) return reply.code(400).send({ error: 'bad_request', issues: err.issues });
  app.log.error(err);
  return reply.code(500).send({ error: 'internal' });
});

// Run the job worker in this process by default: one Railway service runs the whole app.
// (A webhook only stores the raw event and queues a job — without a worker nothing ever
// turns it into a conversation. Set WORKER_INLINE=0 and run `npm run start:worker` separately to split.)
// Auto-migrate on every boot: the schema file is idempotent (CREATE TABLE IF NOT EXISTS /
// ADD COLUMN IF NOT EXISTS), so a deploy can never come up against a stale database —
// this is what kept the Health page (and everything reading worker_status) on "Loading".
try { await applySchema(); app.log.info('schema applied (auto-migrate on boot)'); }
catch (e) { app.log.error(`auto-migrate FAILED (${(e as Error).message}) — run npm run migrate manually`); }

if (config.workerInline) {
  const { startWorker } = await import('./worker.js');
  startWorker();
  app.log.info('worker running inline (WORKER_INLINE=1)');
}

app.listen({ port: config.port, host: '0.0.0.0' }).catch((e) => { app.log.error(e); process.exit(1); });
