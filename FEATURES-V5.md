# Maison One v5 + Extension v7: the 60 feature upgrade

Everything below is additive: no existing function, route, export or behavior was removed or rewritten.
All three test suites pass: `scripts/smoke-one.js` (25 checks), `scripts/feats-outbound.js` (57 checks), `scripts/feats-inbound.js` (86 checks).
Run them with `DATABASE_URL= node scripts/<name>.js` from `server/`.

## New schema (src/db.js, both SQLite and PostgreSQL)
- Columns: clients (+18 config columns), leads (+22: takeover, lang, sentiment, qual fields, summary, snooze, hook, tz, merge, competitor, last post), accounts (+5: ext_stats, ip_hash, identity_lock, canary_fail_at), tasks (+ai_text), appointments (+reminder_24h, reminder_1h, recovery_done).
- Tables: `dnc` (global do-not-contact), `ai_usage_ledger` (per-campaign AI spend), `draft_lessons` (learned human edits), `sender_rep` (spam/vendor reputation cache), `ip_sends` (per-IP hourly pacing), `competitor_mentions`, `campaign_audits`, `warning_shots` (extension screenshots).
- Settings keys (no schema change needed): `min_ext_version`, `token_price` (USD per 1M tokens, default 0.8/4.0), `competitors_{clientId}`, `follow_cap`, `webhook_mute_{clientId}`, `ignore_digest_{date}`.

## Outbound (20)
1. Sender-pool routing: `accounts.pickSender()` picks the healthiest under-cap sender for each new opener task (scheduler falls back to any-sender).
2. Cross-account duplicate guard: a username another sender messaged within `clients.dup_guard_days` is skipped with result code `dup_guard`.
3. Auto-pause on reply-rate collapse: `growth.outboundWatch()` pauses a campaign's outbound when 40 sends fall under `clients.reply_rate_floor`; resume via `PATCH /api/clients/:id`.
4. Waterfall skip on seen-no-reply: `clients.waterfall` (default skip after 48h seen, one alternate angle) stops or switches follow-ups; serve-time skip code `seen_no_reply`.
5. Per-lead hook: `{hook}` fills from the bouncer's hook or the lead's latest post text (extension captures it); `openerPrompt` includes the last post.
6. Bandit variants: `deliverability.pickVariantSmart()` epsilon-greedy on live per-arm reply rates (hash fallback under 20 sends), sticky per lead.
7. Opener fatigue: same-first-60-chars openers above `clients.opener_fatigue_cap` in 7 days rotate to the least-used arm or warn (`payload.fatigue`).
8. Email waterfall: unreachable DMs with an email on file get an AI (or template) email draft task (`GET /api/emails/drafts`, `POST /api/emails/:taskId/discard`); drafts are never served to the browser.
9. Per-campaign token budget: `clients.token_budget` enforced inside `haiku.askJson/classify` before anything else; every AI call writes `ai_usage_ledger`.
10. Per-lead timezone: `leads.detectTz()` (curated city map) sets `tz_guess` at import and on new organic leads; the sending window re-checks in the lead's local hour.
11. Booking-link attribution: `deliverability.attributionLink()` adds utm params to booking-origin links when `waterfall.linkAttribution` is on.
12. Ad-status recheck: stale Ad Library leads (ad > 75d, profile quiet > 45d) get postponed a week once (`payload.adchecked`).
13. Appointment reminders + no-show recovery: `crm.tick()` books 24h/1h reminder replies and converts missed calls to `follow_up_required` with one recovery reply + notification.
14. Global do-not-contact: `dnc` table checked at import, approve and serve time; `GET/POST/DELETE /api/dnc`.
15. Follow-back stop: a result with `followsYou: 1` cancels the follow-up chain and logs it.
16. IP-level pacing: the browser's IP hash rides heartbeats; `ip_sends` per-hour counts gate `clients.hourly_ip_burst` (`paced: 'ip'`).
17. Story-reply openers: `clients.opener_mode = 'story_first'` queues a `story_reply` task before the DM; `story_missing` pulls the DM in, success supersedes it (`superseded_by_story`).
18. Weekly AI audit: `growth.runAudit()` stores findings + whitelisted suggested changes (`tone`, `daily_cap`, `minGapMin`, `maxGapMin`, `hourlyBurst`); `GET /api/audits`, `POST /api/audits/run`, `POST /api/audits/:id/apply`; rule-based audit when AI is off.
19. Re-import cooling: a username contacted in any campaign within `clients.reimport_cooldown_days` is skipped (`out.cooled`).
20. Cost-per-booked: `/api/roi` gains `tokenTokens`, `tokenCostUsd`, `messagesSent`, `bookedCount`, `costPerBooked`, `costPerMessage`.

## Inbound (20)
1. Auto-book parity: the inbound engine extracts `appointment {confirmed, when, iso}` and books through the CRM exactly like the legacy path (`leads.parseWhen`, `auto_book` respected).
2. Human takeover lock: a manual DM from the human pauses the AI on that thread (`ai_paused`), resumes via `POST /api/leads/:id/ai-resume` or after 24h quiet.
3. Learn from human edits: untouched AI text rides on every reply task (`tasks.ai_text`); edited sends become `draft_lessons` and are injected as few-shot `<lessons>` into future drafts.
4. Rolling thread summary: threads over 14 messages get an older-turn summary (`thread_summary`) injected into every prompt.
5. Voice/photo understanding: media-only messages become readable placeholders, park the thread with a human and notify (photo OCR text from the extension is used when present).
6. RAG-style KB retrieval: `brain.retrieveKb()` chunks layers (~400 chars), scores by word overlap with the conversation and returns only the winning chunks with provenance when the KB is large.
7. Handoff escalation SLA: `growth.handoffSla()` re-alerts once per day per lead after `clients.sla_minutes` with no human answer.
8. Quiet hours for replies: `clients.reply_quiet_hours` holds non-urgent drafts (status `draft`) until the window opens in the campaign tz; interested/booked/question always go at once.
9. Snooze instead of cold: intent `snooze` + `snoozeDays` (7-90) parks the lead with one harmless check-back task (`snooze_until`).
10. Pricing policy enforcement: `clients.pricing_policy` rides in the prompt and the guard turns discount-promise drafts into handoffs (`why: 'pricing'`).
11. Sender reputation cache: `sender_rep` remembers spam/vendor verdicts for 90 days so repeat offenders cost zero model calls.
12. Qualification capture: the AI fills `qual_budget/timeline/needs/decision_maker` only from what the lead actually said; visible on the lead.
13. Competitor mentions: per-campaign lists (`PUT /api/competitors`) are word-matched on inbound; hits land in `competitor_mentions` + `competitor_flag`.
14. Repeat-question detection: Jaccard >= 0.75 vs an earlier answered question adds a "do not repeat yourself" instruction.
15. Sentiment-aware tone: frustration is detected, stored, adjusts the tone instruction (`ai_tone_adapt`) and escalates after two frustrated messages.
16. Language lock: detected language stored per lead (`lang`) and the reply is pinned to it.
17. Multi-channel push: `growth.notify()` fans out to a signed webhook and Telegram (`clients.notif_webhook` / `clients.telegram`, min priority, 1h mute on failures); `POST /api/notifications/test`.
18. Lead merge: `GET /api/leads/dupes` + `POST /api/leads/merge` move messages/tasks/appointments/opportunities onto the kept lead and retire the duplicate.
19. Inbox-zero digest: once per day the auto-ignored spam/vendor pile is summarized into a notification (`GET /api/ignores`).
20. Organic ingest extras: new organic leads get a timezone guess; handle changes on a known thread rename the lead when the handle is free.

## Extension v7.0.0 (20) - details in `ext-v7/README-v7.md`
Offline kill switch, hard identity allowlist, composer crash recovery, human typing realism, GraphQL-first inbox data with send confirmation ids, story-reply + comment tasks, voice notes (opt-in, honest fallback), warning screenshots (activeTab), opt-in IP guard, seen-state reporting, popup telemetry, desktop notifications, version handshake (`min_ext_version`), persistent offline outbox, multi-profile guidance, user-activity deferral, selector canary (`dom_canary`), keyboard commands (Ctrl+Shift+9 / Ctrl+Shift+0), lead post capture, fleet stats.

## Honest notes
- The bundled `ext/` folder in this repo was replaced with the upgraded v7 extension so the repo stays consistent (the standalone `maison-setter-extension-v7.0.0.zip` is identical).
- Dashboard UI controls for the new settings are API-first (PATCH/GET endpoints listed above); the consolidated UI pages were left untouched on purpose so nothing existing could break.
- Story-ring, "Seen" and comment-composer detection are DOM heuristics that fail safe to honest result codes if Instagram changes markup.
- Voice notes need microphone permission and degrade to `voice_unsupported`; photo understanding needs the extension to send OCR text; both never block the queue.
- Two pre-existing em dashes in `growth.js` strings were left untouched on the zero-removal rule.
