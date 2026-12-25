# v5.1 + Extension v7.1.0: the fix round

Everything here is additive on top of v5.0.0 / v7.0.0: no route, function, export or behavior was
removed or rewritten. All four suites pass from `server/` with `DATABASE_URL= node scripts/<name>.js`:
`smoke-one.js` (all pass), `feats-outbound.js` (all pass), `feats-inbound.js` (all pass),
`feats-v6.js` (42 checks, all pass — the new suite for this round).

## 1. The AI spending limit stopped leaking (the "cost per booked call reads too low" fix)

Three separate leaks, all closed:

- **Normal replies to leads were never counted.** Reply drafting (both the inbound engine and the
  compatibility drafter) called the model without a campaign, so the per-campaign ledger
  (`ai_usage_ledger`) never saw them. Now every reply carries `{clientId, kind: "reply"}` and rides
  the ledger and the budget gate exactly like openers already did. First-touch triage is ledgered
  too (`kind: "triage"`). When a campaign is over its budget, replies do what the documented
  fallback always said: the thread becomes a handoff and waits for a human.
- **Cache tokens were billed by the provider but invisible to the app.** The daily cap counted only
  `input + output`; cached prompt reads and writes (often the bigger half on cached systems) were
  counted nowhere. The cap, the per-campaign budget gate, the ledger, and the cost-per-booked math
  all count all four columns now. Token pricing gained cache multipliers (`readMul` 0.1, `writeMul`
  1.25 of input price by default, editable in Settings).
- **Operator tools never hit the ledger either.** The interview, the builder chat, brief rules, the
  AI Lab, live chat tests, the weekly audit, the supervisor and vision calls now write ledger rows
  (`interview`, `chat`, `brief_rules`, `lab_*`, `livechat_test`, `audit`, `supervisor`, `vision`)
  with `gate: false`: counted, but never blocked by money, because a safety review or an operator
  fixing an over-budget campaign must keep working.

## 2. Long business notes can no longer skip the pricing part (the "how much" fix)

`brain.retrieveKb` scored chunks by raw word overlap of 3+ letter words, so "how much" contained no
scoring words at all and the pricing chunk fell out of the prompt on long KBs. Three guarantees now:

1. **Critical chunks always ride**: any chunk whose layer title matches pricing, fees, packages,
   rates, quotes, policies, refunds, cancellation, booking, appointments, hours, location, address,
   schedule or availability is included on every retrieved prompt, even with zero overlap.
2. **Money questions boost pricing**: "how much", "$", "price", "deposit", "discount" and friends in
   the conversation force pricing chunks to the top. Scoring also skips stopwords now and gives
   layer-title hits extra weight.
3. **A KB that fits the 6000-char budget is never chunked at all**: the full block rides exactly as
   it did before retrieval existed, so nothing can be missed. Above the budget, retrieval returns
   critical + top hits only (unrelated chunks stay out; if retrieval would carry nearly the whole
   KB anyway, the full block wins outright). The two v5 I6 tests were updated for the new contract
   (their seeded KB now has to be genuinely long to exercise retrieval) and the new `feats-v6` suite
   covers "how much" + pricing directly.

## 3. Voice clips (the feature from your message, end to end)

Exactly the flow you described:

- **Upload and name clips in the dashboard** (new "Voice clips" page): short audio files up to
  1.5MB, named intro / follow-up / booking (any names work). Stored in the database (SQLite and
  PostgreSQL both), served to the browser through the extension's own authenticated route
  (`GET /ext/voice-clip/:taskId`) with the fallback text riding along.
- **Choose which step uses which clip**: four steps — opener (first DM), follow-up, booking
  (appointment reminders / confirmations), re-engage (the snooze check-back). Voice is opt-in per
  campaign; a step without a clip stays plain text.
- **Or the AI suggests one and you approve it**: one button proposes a mapping (AI when a key is
  set, name matching otherwise), shows the reasons per step, and nothing changes until you press
  "Approve and apply".
- **The browser presses Instagram's mic**: the extension clicks the real mic button, records a real
  short snippet (so the flow looks human), stops it, and presses send. At upload time the injected
  hook swaps the recorded audio blob for your saved clip (FormData and raw-audio-body paths both
  covered), so what lands in the chat is your recording, not room tone.
- **Once per lead, ever**: the lock is written the moment a clip is served. A lead that received a
  clip never gets a second one. An outdated browser (< 7.1.0) gets plain text and does NOT burn the
  lead's one shot: after the extension updates, that lead can still receive the clip.
- **It checks that it appeared in the chat**: a send only counts as `voice_ok` when the upload was
  confirmed by the page hook or an audio bubble is visible in the thread. "Sent but unverifiable" is
  reported honestly as `voice_sent_unverified`.
- **If it fails, it is flagged with the text version ready**: failures and unverified sends raise a
  notification (dashboard bell, webhook, Telegram) and appear on the Voice clips page with the exact
  text version of that message and a "Send as text instead" button that requeues it. Nothing is
  ever silently dropped.

Honest limits (the ones you already accepted): this rides Instagram's composer DOM, so a layout
change can break the mic flow (it fails safe to the text version, never a broken send); voice
sending needs microphone permission in that browser; and automating media sends carries the same
account-restriction exposure as any other sending.

## 4. The dashboard can finally change the new settings (the "no new buttons" fix)

- **New "Voice clips" page** (Workspace section of the sidebar): upload, name, assign steps, AI
  suggestion + approval, the send log with verdicts, and the failures list with the text fallback.
- **New "Feature controls" page**: every v5/v5.1 dial that existed only as an API call, in one place.
  Campaign level: per-campaign AI token budget, cross-account duplicate guard days, re-import
  cooling, reply-rate floor, hourly per-IP burst, opener fatigue cap, opener style (DM first or
  story first), the seen-no-reply waterfall (skip, wait hours, one alternate angle, booking-link
  attribution), email fallback, auto-book, SLA minutes, pricing policy, sentiment-aware tone, quiet
  hours for replies, webhook + Telegram push with minimum priority and a test button, outbound
  pause/resume with the reason. Workspace level: minimum extension version floor, token pricing
  (including cache multipliers), competitor watch lists, the global do-not-contact list, and the
  weekly AI audit (run now, read findings, apply suggested changes one by one).
- **The PATCH endpoint learned the fields too**: `PATCH /api/clients/:id` now accepts `tokenBudget`,
  `dupGuardDays`, `reimportCooldownDays`, `replyRateFloor`, `hourlyIpBurst`, `openerFatigueCap`,
  `openerMode`, `emailFallback` and `waterfall` — these existed as database columns the engine read,
  but nothing could set them before, from the dashboard or from the API. `PUT /api/settings` gained
  `minExtVersion` and `tokenPrice` the same way.

## 5. Extension v7.1.0 (details also in `ext/README-v7.md`)

- `injected.js`: the voice swap hooks (armed clip, FormData/raw-body audio swap, upload
  confirmation reporting). Without an armed clip every hook is pass-through.
- `content.js`: `trySendVoiceClip` (mic flow + three-way verification + honest result codes). The
  v7 live-record voice path is untouched and still works for tasks that carry `voice:true` without
  clip bytes.
- `background.js`: fetches the clip for a served voice task (falls back to text on any failure),
  passes the voice verdict to `/ext/tasks/result`, and treats `voice_failed` / `voice_no_mic` as
  benign outcomes (they degrade to text; they are not automation failures).
- `manifest.json`: version 7.1.0, no new permissions (the swap rides the existing MAIN-world
  content script; the clip download rides the same server fetch every other call uses).

## 6. The zip with the manifest actually loading this time

The extension zip now has `manifest.json` and every other file **at the root of the zip** (no
`ext-v7/` wrapper folder): unzip anywhere, Chrome → Load unpacked → pick the unzipped folder, done.
The bundled `ext/` folder inside the server zip is the same v7.1.0 build.

## 7. Test results

```
smoke-one.js      ALL PASS
feats-outbound.js ALL PASS
feats-inbound.js  ALL PASS   (I6 retrieval tests updated for the v5.1 retrieval contract)
feats-v6.js       42/42 PASS (new: metering, RAG guarantees, voice end to end, new settings)
```
