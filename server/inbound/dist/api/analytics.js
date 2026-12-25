import { q } from '../db.js';
import * as repo from '../repo.js';
export async function buildAnalytics(clientId, days = 14) {
    const d = Math.min(90, Math.max(3, days));
    const [series, funnel, calendar, brakes] = await Promise.all([
        repo.analyticsSeries(clientId, d),
        repo.funnel(clientId, d),
        repo.sendingCalendar(clientId, Math.max(d, 7)),
        repo.recentBrakes(clientId, 5),
    ]);
    const totals = series.reduce((a, r) => ({
        sent: a.sent + r.sent, received: a.received + r.received, newLeads: a.newLeads + r.newLeads,
        booked: a.booked + r.booked, sales: a.sales + r.sales, revenueCents: a.revenueCents + r.revenueCents,
    }), { sent: 0, received: 0, newLeads: 0, booked: 0, sales: 0, revenueCents: 0 });
    const replyRate = totals.sent > 0 ? Math.round((totals.received / totals.sent) * 100) / 100 : null;
    return { days: d, series, funnel, totals, replyRate, calendar, brakes };
}
/** Every business at a glance, for the "All campaigns" Home view. */
export async function buildAllOverview(clients) {
    const out = [];
    for (const c of clients) {
        const [stats, needs, brake] = await Promise.all([
            repo.last24hStats(c.id),
            q(`SELECT count(*)::int AS n FROM conversations WHERE client_id = $1 AND state = 'needs_human'`, [c.id]),
            repo.activeBrake(c.id).catch(() => null),
        ]);
        out.push({
            id: c.id, name: c.name, status: c.status, sendHold: c.sendHold,
            sent: stats.sent, replies: stats.replies, booked: stats.booked, revenueCents: stats.revenue,
            needsYou: needs[0]?.n ?? 0,
            braked: !!brake,
        });
    }
    return out;
}
// ---------- CSV exports ----------
const csvCell = (v) => {
    const s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
export function toCsv(rows) {
    const first = rows[0];
    if (!first)
        return 'no data yet\n';
    const cols = Object.keys(first);
    const head = cols.join(',');
    const body = rows.map((r) => cols.map((c) => csvCell(r[c])).join(',')).join('\n');
    return head + '\n' + body + '\n';
}
export async function exportCsv(clientId, what) {
    if (what === 'leads')
        return { filename: 'leads.csv', body: toCsv(await repo.exportLeads(clientId)) };
    if (what === 'conversations')
        return { filename: 'conversations.csv', body: toCsv(await repo.exportMessages(clientId)) };
    if (what === 'comments')
        return { filename: 'comments.csv', body: toCsv(await repo.exportComments(clientId)) };
    if (what === 'analytics') {
        const a = await buildAnalytics(clientId, 30);
        return {
            filename: 'analytics.csv',
            body: toCsv(a.series.map((s) => ({ day: s.day, sent: s.sent, received: s.received, new_leads: s.newLeads, booked: s.booked, sales: s.sales, revenue_cents: s.revenueCents }))),
        };
    }
    return null;
}
// ---------- FAQ trainer ----------
/** Pin a question + the perfect answer into the knowledge base (one section per pin). */
export async function pinFaq(clientId, question, answer) {
    const c = await repo.getClient(clientId);
    if (!c)
        return;
    const section = `\n\nFAQ (pinned from the dashboard): Q: ${question.slice(0, 300)}\nA: ${answer.slice(0, 2000)}`;
    await repo.updateClientSettings(clientId, c.settings, c.knowledge.slice(0, 190_000) + section);
}
