import { q, q1 } from './db.js';
import * as repo from './repo.js';
import { alertOperator, notifyClient } from './notify.js';
import { SAFELOCK_DEFAULTS, type Client, type QueueKind, type SafeLockConfig } from './types.js';

// =====================================================================================
// Safe Lock (v3.3): the last hard stop between the AI and a real person.
//
// Three layers, all enforced server-side (the dashboard toggles can never bypass them):
//   1. Hard caps at the moment of send (hourly, daily, per-lead, duplicate-text window).
//   2. Quiet hours: automated sends wait until they end instead of going out at 3am.
//   3. The circuit breaker: when the numbers look wrong (error storm, send spike, the same
//      text repeating), everything freezes automatically until a human resumes it.
//
// Every blocked send is written to thread_events (the Safety Log page reads those) and, when
// the breaker trips, a notification lands in the bell + the operator webhook.
// =====================================================================================

const num = (v: unknown, def: number, min: number, max: number) => {
  const n = typeof v === 'number' && isFinite(v) ? Math.round(v) : def;
  return Math.min(max, Math.max(min, n));
};

/** Merge the client's safelock jsonb over the defaults; junk in the DB can never disable the lock. */
export function safeLockOf(c: Pick<Client, 'safelock'>): SafeLockConfig {
  const s = (c.safelock ?? {}) as Partial<SafeLockConfig>;
  return {
    maxPerHour: num(s.maxPerHour, SAFELOCK_DEFAULTS.maxPerHour, 1, 10_000),
    maxPerDay: num(s.maxPerDay, SAFELOCK_DEFAULTS.maxPerDay, 1, 50_000),
    maxPerLeadPerDay: num(s.maxPerLeadPerDay, SAFELOCK_DEFAULTS.maxPerLeadPerDay, 1, 200),
    duplicateWindowHours: num(s.duplicateWindowHours, SAFELOCK_DEFAULTS.duplicateWindowHours, 1, 168),
    breaker: s.breaker !== false,
  };
}

/** Hard pre-send gate. The sender calls this right before each queued message actually goes out. */
export async function sendAllowed(
  c: Client,
  conversationId: string | null,
  kind: QueueKind,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const cfg = safeLockOf(c);
  const counters = await repo.sendCounters(c.id, c.timezone);
  if (counters.lastHour >= cfg.maxPerHour) return { ok: false, reason: 'safe_lock_hourly_cap' };
  const today = await repo.sentToday(c.id, c.timezone);
  if (today >= cfg.maxPerDay) return { ok: false, reason: 'safe_lock_daily_cap' };
  // One person should never get a wall of automated messages, no matter what the planner thinks.
  if (conversationId) {
    const perLead = await repo.outboundTodayForConversation(conversationId, c.timezone);
    if (perLead >= cfg.maxPerLeadPerDay) return { ok: false, reason: 'safe_lock_per_lead_cap' };
  }
  void kind;
  return { ok: true };
}

/** Duplicate-text window for the sender, in minutes, from the client's config. */
export function duplicateWindowMinutes(c: Pick<Client, 'safelock'>): number {
  return safeLockOf(c).duplicateWindowHours * 60;
}

// ---------- circuit breaker ----------

interface ClientCtor { id: string; name: string; timezone: string; sendHold: boolean; safelock: Partial<SafeLockConfig>; notifyWebhookUrl: string | null }

async function tripBreaker(c: ClientCtor, reason: string, detail: string): Promise<void> {
  await repo.createBrake(c.id, `safelock_breaker:${reason}`, 24);
  // Freeze EVERYTHING (the brake alone only slows openers). Resuming is a deliberate human
  // action in the dashboard, and resuming throws out the stale queued replies first.
  await repo.setSendHold(c.id, true);
  await repo.insertNotification(
    c.id, 'breaker',
    `Safe Lock stopped ${c.name}`,
    `${detail} All sending is frozen until you press Resume in the dashboard. Nothing was lost: the AI keeps reading and planning.`,
  );
  await alertOperator(`Safe Lock tripped on ${c.name}: ${detail}. Sending paused until a human resumes it.`);
  console.warn(`[safelock] breaker tripped on ${c.name}: ${reason} (${detail})`);
}

/** Runs every minute from the worker. Trips the breaker when the numbers look wrong. */
export async function safelockScan(): Promise<void> {
  const clients = await q<ClientCtor>(
    `SELECT id, name, timezone, send_hold AS "sendHold", safelock, notify_webhook_url AS "notifyWebhookUrl"
     FROM clients WHERE status IN ('pilot','active')`);
  for (const c of clients) {
    try {
      if (c.sendHold) continue;                       // already stopped by a human or an earlier trip
      if (!safeLockOf(c).breaker) continue;           // breaker explicitly disabled for this business

      // 1. Error storm: many failed sends in a short window means the platform is rejecting us
      //    (bad key, blocked account, wrong endpoint). Retry loops must not hammer it.
      const errs = await repo.failedSendsRecent(c.id, 15);
      if (errs >= 6) { await tripBreaker(c, 'error_storm', `${errs} failed sends in the last 15 minutes.`); continue; }

      // 2. Send spike: twice the configured hourly cap inside an hour is never normal pacing.
      const counters = await repo.sendCounters(c.id, c.timezone);
      const cfg = safeLockOf(c);
      if (counters.lastHour > cfg.maxPerHour * 2) { await tripBreaker(c, 'send_spike', `${counters.lastHour} messages went out in the last hour (cap is ${cfg.maxPerHour}).`); continue; }

      // 3. Repeat text: the exact same bubble sent 4+ times to the same lead in 24h is the spam bug
      //    coming back in some new shape. Freeze and let a human look.
      const dup = await repo.repeatedText24h(c.id);
      if (dup) { await tripBreaker(c, 'repeat_text', `The same message was sent ${dup.n} times to one lead in 24 hours.`); continue; }
    } catch (e) {
      console.error('[safelock] scan failed for', c.name, (e as Error).message);
    }
  }
}

// ---------- daily digest ----------

const localHourNow = (tz: string, now = new Date()) =>
  Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: tz }).format(now));

/** Runs hourly from the worker. Once per local morning (9am) per client, drops a digest in the bell + webhook. */
export async function digestScan(now = new Date()): Promise<void> {
  for (const c of await repo.listLiveClients()) {
    try {
      if (localHourNow(c.timezone, now) !== 9) continue;
      const recent = await q1(`SELECT 1 AS x FROM notifications WHERE client_id = $1 AND kind = 'digest' AND created_at > now() - interval '20 hours'`, [c.id]);
      if (recent) continue;
      const s = await repo.last24hStats(c.id);
      const text = `Last 24 hours: ${s.sent} messages sent, ${s.replies} replies from leads, ${s.booked} calls booked, $${(Number(s.revenue) / 100).toFixed(2)} in sales.`;
      await repo.insertNotification(c.id, 'digest', `Daily digest — ${c.name}`, text);
      await notifyClient(c, text);
    } catch (e) {
      console.error('[digest] failed for', c.name, (e as Error).message);
    }
  }
  // Housekeeping: the bell is not an archive; everything older than 30 days goes away.
  await q(`DELETE FROM notifications WHERE created_at < now() - interval '30 days'`);
}

/** Dashboard STOP EVERYTHING / resume-all: sets or clears send_hold on every live client at once. */
export async function stopAllClients(on: boolean): Promise<number> {
  const rows = await q<{ id: string }>(
    `UPDATE clients SET send_hold = $1 WHERE status IN ('pilot','active') AND send_hold <> $1 RETURNING id`, [on]);
  if (on) await alertOperator('STOP EVERYTHING pressed in the dashboard: sending is frozen for all businesses.');
  return rows.length;
}
