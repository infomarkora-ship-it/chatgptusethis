import { createLlm } from './ai/llm.js';
import { InstantDmAdapter } from './platform/instantdm.js';
import { claimJobs, completeJob, deadJobCount, failJob, recoverStuckJobs } from './jobs.js';
import { classifyCommentJob } from './handlers/comments.js';
import { converseJob } from './handlers/converse.js';
import { processEvent } from './handlers/events.js';
import { brakeScan, followupJob, followupScan, pauseExpiryScan, planJob, reminderScan, silenceCheck } from './handlers/schedulers.js';
import { processCalendarEvent } from './booking.js';
import { sendTick } from './sender.js';
import { safelockScan, digestScan } from './safelock.js';
import { logUsage } from './repo.js';
import { q } from './db.js';
import { alertOperator } from './notify.js';
const deps = {
    llm: createLlm((u) => { logUsage(u).catch(() => undefined); }),
    adapter: new InstantDmAdapter(), // swap here to change platforms
};
async function run(job) {
    try {
        const p = job.payload;
        switch (job.type) {
            case 'process_event':
                await processEvent(deps, Number(p.rawEventId));
                break;
            case 'classify_comment':
                await classifyCommentJob(deps, String(p.commentId));
                break;
            case 'converse':
                await converseJob(deps, String(p.conversationId));
                break;
            case 'followup':
                await followupJob(deps, String(p.conversationId), Number(p.n ?? 1));
                break;
            case 'plan_followup':
                await planJob(deps, String(p.conversationId));
                break;
            case 'calendar_event':
                await processCalendarEvent(Number(p.rawEventId));
                break;
        }
        await completeJob(job.id);
    }
    catch (e) {
        console.error(`[job ${job.id} ${job.type}]`, e.message);
        await failJob(job.id, e.message);
    }
}
let running = true;
async function jobLoop() {
    while (running) {
        const jobs = await claimJobs(5).catch((e) => { console.error('[claim]', e.message); return []; });
        if (!jobs.length) {
            await new Promise((r) => setTimeout(r, 1000));
            continue;
        }
        await Promise.all(jobs.map(run));
    }
}
const every = (ms, name, fn) => setInterval(() => { fn().catch((e) => console.error(`[${name}]`, e.message)); }, ms);
/** Starts the job loop + every background timer. Safe to call once per process; the web server calls this
 *  in-process (WORKER_INLINE, default on) so a single Railway service runs the whole app. */
export function startWorker() {
    every(10_000, 'sender', () => sendTick(deps));
    // Dashboard heartbeat: the Health page reads worker_status to show "is the worker running".
    every(30_000, 'heartbeat', () => q(`INSERT INTO worker_status (name, at) VALUES ('worker', now()) ON CONFLICT (name) DO UPDATE SET at = now()`));
    every(60_000, 'brakes', brakeScan);
    every(60_000, 'recover', recoverStuckJobs);
    every(10 * 60_000, 'followups', () => followupScan());
    every(10 * 60_000, 'reminders', reminderScan);
    every(60_000, 'pause-expiry', () => pauseExpiryScan());
    every(60 * 60_000, 'silence', silenceCheck);
    // Safe Lock circuit breaker + the daily digest in the notification bell (v3.3).
    every(60_000, 'safelock', safelockScan);
    every(60 * 60_000, 'digest', () => digestScan());
    let lastDeadAlert = 0;
    every(10 * 60_000, 'dead-jobs', async () => {
        const n = await deadJobCount();
        if (n > 0 && Date.now() - lastDeadAlert > 3_600_000) {
            lastDeadAlert = Date.now();
            await alertOperator(`${n} job(s) failed permanently in the last 24h. Check the jobs table (status = 'dead').`);
        }
    });
    for (const sig of ['SIGINT', 'SIGTERM'])
        process.on(sig, () => { running = false; setTimeout(() => process.exit(0), 3000); });
    console.log('[worker] started');
    void jobLoop();
}
// Auto-start only when run directly (`npm run start:worker`), never when imported for in-process mode.
if (process.argv[1]?.endsWith('worker.ts'))
    startWorker();
