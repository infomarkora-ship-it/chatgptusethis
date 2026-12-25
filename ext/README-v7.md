# What v7.2.0 changes (removal, not addition)

The Instagram inbox reading is gone from the extension — see README.md ("v7.2.0") for the full list of
what was removed and what deliberately stayed. Everything in the v7.0.0 list below still works; two
entries changed shape:

- **#5 GraphQL-first data** — injected.js still distils DM-shaped responses, but only to find the
  JUST-SENT message's item id (the send confirmation behind `igMessageId`). The thread/participant
  distillation, the raw JSON relay, the replay buffer, the dashboard capture patterns and the
  WebSocket sniffing are gone; content.js no longer forwards `DM_CAPTURE`.
- **#10 seen-state** — the capture that fed `SEEN_STATE` is gone with the sweep, so read receipts are
  no longer reported and the server's seen-no-reply waterfall has nothing to act on (it degrades to
  "never skip", the safe default). The batching code on the server still answers for old extensions.

# What v7.0.0 adds

Twenty features, all additive. Nothing was removed; the few places that touch an existing function
are noted as "hook" and keep the original path byte-identical in behaviour. Pairs with the server's
`/ext/readstate`, `/ext/lead-posts`, `/ext/warning-shot`, extended heartbeat/result bodies, and the
`blocked` handshake.

1. **Enforced offline kill switch** - background.js `offlineKillSwitch()` (called from `tick()`),
   fed by `noteConn()`, which now also derives `conn.okAt` (the last SUCCESSFUL server contact,
   preserved across failed attempts) and `conn.failSince` (when the current failure streak began).
   If a server URL + token are configured and the server has said nothing for over 2 hours (no
   `okAt` yet: the failure streak's start counts instead), the browser enters
   `lock("no server contact for over 2 hours", 1h)` with a rolling 1h renewal and a diary line,
   logged once per episode. The first successful server call in `tick()` lifts the pause and logs it.

2. **Hard identity allowlist** - background.js `checkIdentity()`. When the logged-in username does
   not match `expectedUsername`: all running tasks are ABORTed, the warning goes to
   `/ext/quarantine` with trigger `rate_limit` and detail `identity mismatch` (the same door an
   Instagram warning uses; a best-effort `/ext/event` with kind `identity_mismatch` still rides
   along for dashboards that keep one), the browser locks for 24 hours with "wrong Instagram
   account is signed in", and the persistent flag `identityLock` is set. A matching WHOAMI clears
   the flag (and logs it); the flag also forces an identity check on every tick while it is set.

3. **Composer crash recovery** - content.js `saveDraftSnapshot` / `restoreDraftHere` /
   `clearDraftSnapshot` / `taskLiveHere`, wired around `sendInThread` (the original body is now
   `sendInThreadInner` with unchanged behaviour; `sendInThread` is a thin wrapper). Before typing,
   `{taskId, threadIg, text, at}` is mirrored into `chrome.storage.session`. If that thread is
   opened later while the snapshot's task is not live, the composer is filled with the text WITHOUT
   sending, narrated as "restored an unsent draft, review and send by hand", and the snapshot is
   cleared. Result code `draft_restored` (in the BENIGN list).

4. **Human typing realism** - content.js `typeHuman()` + `typeLikePerson()` (dispatcher). 35-140 ms
   per character, longer pauses at `.!?,`, ~2% wrong character + backspace correction (never in the
   last 3 characters), a small overshoot pause every ~8 words. Used for dm / followup / reply /
   story replies. Pref `typeRealism` (default "on"); "off" keeps the original `typeInto` path
   unchanged. Narrates "typing like a human".

5. **GraphQL-first data** - injected.js `extractDm()` distils DM-shaped responses (thread ids,
   usernames, latest message text + timestamp + sender + message ids) and posts them as
   `source: "magnet-dm"`; content.js forwards them as `DM_CAPTURE`; background.js `noteDmCapture()`
   keeps a per-thread cache in `chrome.storage.session` (`msDmCache`, max ~100 threads, TTL 5 min).
   content.js's `READ_INBOX` reads that cache first when it is younger than 60 s (method "cache")
   and falls back to the screen/network readers exactly as before when it is empty or stale.
   A confirmed send reports `igMessageId` (content.js `findSentMessageId()`, attached in
   `sendInThreadInner`; background passes it in the task result body).

6. **Story-reply + comment tasks** - content.js `runStoryReply()` / `runComment()`, dispatched in
   the `RUN_TASK` chain. Both respect ABORT, warning detection and the pre-send server check
   (`preSendGate()`), type with the human pacing, and narrate. Codes: `sent`, `story_missing`
   (no story; safeToRetry false so the server falls back to a warm touch + DM), `no_post` (a
   comment task found nothing to comment on; added to BENIGN so it never builds a fail streak),
   `comments_off`, plus the usual `unconfirmed`/`aborted` paths. background.js counts both as
   outbound (`work()`), labels them in `TASK_LABEL`, and reports `storyResult`
   ("replied"/"missing") for story replies.

7. **Voice-note sending** - content.js `voicePrefOn()` / `recordVoiceBlob()` / `trySendVoice()`.
   With pref `voiceNotes` (default "off") and a task payload `{voice: true}`: records 2-4 s of real
   microphone audio via `getUserMedia` + `MediaRecorder`, attaches through the composer's
   file-input door and presses send. Mic refused, MediaRecorder missing, or no drivable attachment
   flow -> result `voice_unsupported` (safeToRetry false) so the server falls back to the text DM.
   The whole attempt stays inside a ~28 s budget. The popup's Settings section explains the one
   microphone permission.

8. **Warning screenshot evidence** - manifest gains the `activeTab` permission; background.js
   `warningShot()` runs inside `reportWarning()` before the abort: the first Instagram tab is made
   active, after ~400 ms `chrome.tabs.captureVisibleTab` runs, and the shot is downscaled to max
   640 px wide JPEG ~0.6 with `createImageBitmap` + `OffscreenCanvas` in the service worker, then
   POSTed to `/ext/warning-shot` (queued in the outbox when offline). Any failure leaves the
   existing abort/quarantine path untouched, and the diary line names the screenshot state
   ("screenshots: ...").

9. **IP guard (opt-in)** - popup.js `ipBtn` handler + `paintIp()`; background.js `ipHashNow()`
   (fnv hash identical to screen.js's). The Settings card requests the optional
   `https://api.ipify.org/*` permission, fetches the IP, stores `lastIpHash`, and every heartbeat
   carries `ipHash`. On a change: diary + warn log, `ipChangedAt` stored, `/ext/event`
   `{kind:"ip_changed"}` (falling back to a `/ext/log` note), no lock. The popup shows an
   "IP changed recently" chip for 24 h.

10. **Seen-state reporting** - screen.js `rowSeenFlag()` flags a "Seen" marker line in
    `readInboxRows()` rows; content.js `screenSweep()` sends `{type:"SEEN_STATE", threads:[...]}` for
    threads whose last message is ours; background.js `queueSeenStates()` + `flushSeen()` POST
    `/ext/readstate` (batch up to 50) at most once per minute from `tick()`, queued offline.

11. **Popup telemetry** - popup.js `paintStats()` + the Stats card in popup.html. Sends today
    (`sentLocal`), a 12-bar sparkline of the last hour from `sendTimes` (plain inline divs),
    average gap between sends, `failStreak`, warnings count and last warning text from the log
    (levels mirrored into the new `logLevels` key by `log()`), and the IP guard state. Zero new
    permissions.

12. **Desktop notifications** - manifest gains the `notifications` permission; background.js
    `notify()` (max 1 per 5 minutes per category) fires on `reportWarning`, `lock()` (account label
    in the title via `accountLabel()`) and the `failStreak >= 3` branch in `work()`.

13. **Version handshake** - every heartbeat already carries `version`; background.js `applyBlocked()`
    / `clearBlocked()`. A pulse or heartbeat answer with `{blocked: true, message}` locks for 24 h
    with "upgrade required: <message>", stores `blockedMsg`, and the popup shows a red banner
    (`blockedNote`). An answer without `blocked` clears the upgrade lock and logs it.

14. **Persistent offline outbox** - background.js `queueReport()` / `flushReportQueue()` (storage
    key `outbox`, cap 50). Failures for task results, readstate, lead-posts, warning-shot, log and
    event calls are queued as `{path, body, at}` (pulse/config are never queued). `tick()` flushes
    oldest-first, max 10 per tick, dropping entries older than 48 h, with a diary line
    "flushed N queued reports". Works with the CURRENT server too: a 400/404 from an endpoint it
    does not know yet (`isPermRej()` + `notePermRej()`) is logged ONCE and the entry dropped, so
    the outbox can never block its own queue head; network/timeout failures keep queueing.

15. **Multi-profile guidance** - popup.html `multiProfileHelp` (static instructions) and popup.js
    pairing detection: when the browser is already paired to a different identity, the Connect
    button warns first and pairing only proceeds when pressed again. No behaviour change to
    pairing itself.

16. **User-activity deferral** - content.js `userPing()` (passive mousemove/keydown/scroll, max one
    ping per 2 s, never for our own automation); background.js `USER_ACTIVE` handler +
    `lastUserActiveAt` (memory + session mirror). `tick()` defers the regular campaign fetch for
    45 s after the last activity (reason "user is using this browser", diary at most once per 10
    min). Pref `userDeferral` (default "on"). Inbox reading and abort handling are never delayed,
    and the test doors that run under a local pause or outside the sending window run before the
    deferral check too (a test fetched through the regular active-queue does wait it out).

17. **Selector canary** - background.js `work()` runs a `dom_canary` test on the inbox surface via
    the new `DOM_CANARY` message; content.js `domCanary()` self-tests the selectors (readInboxRows
    rows, or findActionLabel on an open chat) and reports `{check:"dom_canary", ok, detail}` in the
    task result's `checks` array. It fires as its own task type, as the test kind, as a
    dom_canary-only `kinds` list, and rides along in the same result when `dom_canary` is mixed
    into a kinds list with a real kind (dm / follow / like).

18. **Keyboard commands** - manifest `commands`: `pause` (Ctrl+Shift+9) -> `lock("paused from
    keyboard", 1h)`; `panic` (Ctrl+Shift+0) -> `localKill = true`, ABORT all Instagram tabs, badge
    "OFF", diary + log. background.js `chrome.commands.onCommand` listener; documented in the
    popup's Home footer (`kbdHelp`).

19. **Media capture for hooks** - content.js `captureLeadPost()` / `captureLeadPostOnProfile()`
    read the latest post's caption and canonical URL during warm touches (inside the existing post
    visits), VERIFY_FOLLOW and story_reply, and send `{type:"LEAD_POST", username, text, url}`;
    background.js `queueLeadPost()` / `flushLeadPosts()` batch to `/ext/lead-posts` (max 20 per
    call, one report per profile per day via a `chrome.storage.session` dedupe map). Only posts and
    reels are read - never stories, never DM content. Results also carry `followsYou` when a
    profile read detected it (`profileSignals()`).

20. **Fleet stats** - background.js `fleetStats()` / `heartbeatExtras()`: every heartbeat body adds
    `uptimeMs` (since worker start), `windowCount` (`myWindows` length + 1), `tasksDoneToday`
    (`sentLocal` + today's done warm/test results tracked in `fleetDone`), `memMb`
    (`performance.memory`, 0 when unavailable) and `userActive`. The popup's Status card shows one
    line ("Browser: up 3h, 2 windows, 14 tasks today") from the stored `fleet` snapshot.


## v7.1.0: voice clips you upload in the dashboard

When a task carries a saved clip (fetched from the server through the account's own authenticated
route), the browser presses Instagram's real mic button, records a genuine short snippet, stops it
and presses send. At upload time the injected hook (MAIN world) swaps the recorded audio blob for
the saved clip, so what lands in the chat is your recording. Verification is honest, three ways:
the upload hook confirms the swap, an audio bubble is visible in the thread, or the send is
reported as unverifiable. A clip goes out once per lead, ever; the server holds the lock and the
verdicts. Any failure (no mic button, no send, no verification) reports honestly and the server
flags the lead with the text version of that exact message ready to send instead. No new
permissions: the swap rides the existing MAIN-world script and the clip download rides the same
server fetch every other call uses. The v7 live-record voice path is untouched for tasks without
clip bytes.
