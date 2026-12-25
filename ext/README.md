# Maison Setter extension (v7.2)

The Chrome extension behind Maison Setter. One sender account per browser profile: it warms the account up, sends approved messages at a human pace, and stops itself the moment Instagram shows a warning — while staying linked to the Maison Setter command center in real time. (Since v7.2 it no longer reads the Instagram inbox: inbound replies live 100% on InstantDM.)

Install it unpacked (chrome://extensions → Developer mode → Load unpacked). **Pick the folder that directly contains `manifest.json`** — the same folder you are reading this README from. If Chrome says "Manifest file is missing or unreadable", you selected a folder one level too high or too low. Pair it by pasting the account's pairing code from the dashboard (Settings tab). Codes start `ms1.` — older `me1.` codes from previous versions still work.

## v7.2.0 — the inbox sweep is gone (extension side)

The server stopped reading the Instagram inbox in v6.0 (inbound replies live 100% on InstantDM). This release
removes the reading machinery from the extension itself, so no Instagram DM content ever reaches the extension
at all. **Warm-up, outbound sending, warnings and account protection are untouched.** What was removed:

- **The periodic inbox sweep** (`syncInbox`, the inbox/requests folder reads, the screen reader sweep,
  the unread-badge watcher on the inbound tab, `UNREAD_SPOTTED`/`OPEN_UNREAD`/`READ_INBOX`/`INBOX_DEBUG`
  plumbing). The extension no longer opens unread conversations, no longer parses message bubbles and no
  longer posts conversations or message text to the server. The popup's "Inbox debug" button stays where it
  is (no UI change) and now answers with the retirement notice.
- **The network capture of DM traffic** (injected.js). The hook keeps exactly one job: recognising the
  just-SENT message's Instagram item id in the send response, so a send report carries `igMessageId`. That
  id is what lets InstantDM's own echo check classify our later bubbles as ours — never a human takeover.
  The id buffer lives in the tab's memory, is never reported, and only ever matches our own outgoing text.
- **Read-receipt reporting** (`SEEN_STATE` / `/ext/readstate`) and the per-thread DM cache (`DM_CAPTURE`,
  `noteDmCapture`), which fed the sweep. The server's seen-no-reply waterfall simply never skips a
  follow-up on seen-and-quiet any more (it only ever acted on data the sweep collected).
- **The old client-side "did they reply in the meantime" check** in follow-ups. The stand-down decision
  is the server's now: the InstantDM bridge marks a lead replied the moment their thread answers, and the
  scheduler refuses to serve them another cold task.

What deliberately stays: the three permanent helper tabs (same count, same URLs, same popup text — the
"inbound" tab now just hosts follow-up sends and the selector canary, "camp" is pure presence), the
"inbox-feed" warm-up routine (presence on a page, nothing read or reported), and the **selector canary**
(`dom_canary`): it opens the inbox page and counts thread rows to verify Instagram's markup still matches
our selector library. It opens no conversation, reads no message and reports nothing but `rows=N,
selectors OK` — account protection, not inbox reading.

Version: 7.1.0 → **7.2.0**.

## New in 6.14.3 — the bot finally READS: straight off the screen

Built from the field report that would not die: DMs send fine, but every check logs "N conversations
in view but 0 messages parsed" while the message text is plainly visible on the page. Root cause: the
reader only ever eavesdropped on Instagram's network traffic, and that traffic stopped carrying
readable message bodies (new field names / a live socket). The old tests passed because they fed the
OLD network format — proof of nothing. The fix reads the PAGE itself, the way a person does.

- **The screen is the primary reader now.** In an open chat, every message bubble is an
  `article` marked `aria-roledescription="message"` (accessibility attributes — far more stable
  than Instagram's hashed class names). The text is the first `span[dir="auto"]` inside it: the
  real page wraps the text TWICE (span then div, both `dir="auto"`), and reading only spans means
  each message is read exactly once, never doubled. If a bubble has no span at all, the deepest
  `div[dir="auto"]` layer is read instead — still exactly once. Media, stickers and voice notes
  (no text) are skipped but counted, so the diary says so honestly.
- **Who sent it is written on the page.** The hover actions beside every bubble say
  "Reply to message from <username>" — that names the sender, and comparing it with the account's
  own handle (already known from the server config) decides "me" vs "them". If the labels are
  missing (another Instagram language), the old left/right position rule takes over and the
  fallback is logged, never silent.
- **New people can no longer hide.** Every sweep still walks the inbox AND the requests folder.
  Any unread row — or any row whose last-message preview changed — gets its chat opened, read off
  the screen, and left again. The chat header names the @username a display name hides; if the
  header says nothing, the name already known for that thread id is used, and the thread is still
  reported by id + display name rather than dropped.
- **No endless reply loop.** The screen has no timestamps, but the server dedupes inbound by time.
  So the extension keeps a small ledger in its own storage: per conversation, how many times each
  message text was already seen. Only NEW occurrences are reported, stamped with the moment they
  were first seen — running the sweep twice reports a message exactly once. On the very first run
  after install, everything already on screen is marked seen; only unread messages count as new.
- **The sweep log names its reader.** "Inbox checked via screen - 1 new message from @username"
  means the page was read; "via rest" / "via network" mean the backup capture came through. The
  inbox debug now also dumps the raw text of the first list rows, every bubble read in an opened
  chat with its detected sender, and which selector/strategy worked — paste that back if
  Instagram's layout differs from what the code expects.
- **Fixable from the dashboard, not a republish.** Every screen selector lives in the ONE
  selectors object (Settings → "Advanced: Instagram page selectors" → Selectors JSON): add or
  override `msgArticle`, `msgText`, `msgActionWord`, `threadRow`, `threadLink`, `headerLink` there
  and every sender picks it up on its next config pull.
- **Sending code untouched.** `sendInThread` / `runDM` / `runDMDirect` / `runDMComposer` are byte-
  for-byte the same as 6.14.2, and the network capture + REST reader remain as the backup path.
- **Tests now feed a fake DOM**, built from the real page sample (including the double
  `dir="auto"` wrap, sibling hover actions, media bubbles and the dedupe ledger) — 20 checks, all
  green.

## New in 6.14.2 — the brain remembers, the tab speaks, the reader un-blinds

Built from three field reports: a message typed halfway through the tab jumped to warm-up and then
stood on /direct/new doing nothing; "3 conversations in view but 0 messages parsed (0 message-shaped
items)"; and a chat opened BY HAND still counted as nothing. Four changes, all tested.

- **The tab itself is the task lock.** The worker can die mid-task (Chrome suspends it), and the old
  recovery only saw a stale timestamp — 90 seconds into a long human-paced typing session the
  scheduler declared the tab free and navigated it away. Now a running task marks itself in the tab
  (sessionStorage), beats the worker every 15s (each beat also keeps the worker alive — the root
  cause is gone), and every navigation through a shared surface ASKS THE TAB FIRST (`TASK_STATE`).
  A live task defers the newcomer — the diary says so — instead of interrupting it. Sweeps stand
  down with an honest line too, and a finished task clears the lock no matter how it ended.
- **The capture survives navigation.** Threads, participants, usernames and message bodies mirror
  into `chrome.storage.session` and re-hydrate on boot, so the sweep's own tab navigation (and any
  reload) no longer erases what was read — including chats you opened by hand before a sweep.
- **The reader un-blinds.** The message text no longer has one fixed name: bodies are read from a
  ranked list of fields (text, text_body, message, body, content — one nesting level deep, enum
  labels refused), a real body wins whatever `item_type` it rides under (link/media showcases are
  messages too), and the REST self-heal now also runs in the HALF-BLIND case — hook saw list
  traffic but "0 message-shaped items" — pulling the inbox directly with the bodies the list omits.
  Inbound also goes INTO unread conversations when it learned nothing textual while unread messages
  sit on screen: it opens and reads them like a person, so their detail responses land.
- **The send step stopped guessing.** The send button is found by any send-shaped label in any
  layer (aria-label, title, nested svg label, text) instead of an exact "send", and a message that
  stays in the composer is not a failed send — the snippet appearing in the thread is the proof.
  The message box finder gained a wide net (any on-screen editor or message-labelled box, bottom-most
  preferred) for the "/message stood there and said no box" case.

## New in 6.14.1 — the sweep can no longer go blind

Built from the field report: "the page was open but the capture saw 0 DM responses", every sweep.
That line meant the network hook had forwarded nothing at all — and the old code could not tell you
WHY, let alone help itself. Pairs with server 3.11.2.

- **The capture hook has four doors now, not one.** It used to match a hard-coded list of endpoint
  names, so the day Instagram renamed or moved the DM endpoints the hook matched nothing and every
  sweep went blind. It now forwards anything that looks like the app's own JSON API (the reader
  still decides what counts as DM data), strips response-body prefixes it cannot parse, reads XHR
  answers by their declared type (a `responseType` of "json" or "blob" used to throw and be
  swallowed silently), and sniffs WebSocket text frames too — so a move of the DMs onto a push
  socket still lands in the capture.
- **The sweep has its own door.** If the hook really saw 0 DM responses since the page loaded, the
  reader now pulls the inbox itself, same-origin, over the legacy REST endpoints — and feeds the
  result through the same parser. A broken hook costs a warning line, never the data.
- **The log line names the failure.** The hook now answers a presence ping, so "hook not running in
  this tab" (the tab gets reloaded automatically, at most once every 2 hours) reads differently from
  "hook running, Instagram moved the endpoints", and the latter names the exact API routes the page
  loaded so the fix can start from the URL instead of a guess.
- **Endpoint fixes can ship from the dashboard.** New Settings field `capturePatterns` (server
  3.11.2): extra URL patterns the hook should also watch, passed to every sweep — no republish
  needed when Instagram renames something again.

## New in 6.14 — the message bodies, not just the conversation shells

Built from the field log: "3 conversations parsed, 0 messages, last from ?" — the reader found the
conversations but saw none of the messages inside them. Pairs with server 3.11.1.

- **Messages are now found by shape, not by label.** Any object that carries a real text body, a
  parseable stamp and a sender id, sitting anywhere under a conversation's id, counts as a message —
  whatever key Instagram hides it under this month. The reader no longer needs to know the wrapper's
  name in advance. (The stamp itself now accepts every format Instagram has used: seconds,
  milliseconds, microseconds and real date strings.)
- **If conversations parse but every one is empty, the reader opens a few chats** (unread ones
  first) so Instagram resends the per-conversation message data, then reads again — instead of
  reporting an inbox it believes is empty.
- **The counters went into the feed.** Every check can now say how many message-shaped items the
  traffic held and how many were kept, so "saw 12, kept 0" and "held 0" are tellable apart.

## New in 6.13 — the last blind spot, and nothing fails silently anymore

Built from the field report: "it still camps in DMs, went from messages to requests, and the reply was RIGHT there." Pairs with server 3.11.0.

- **The thread id and the messages no longer live in the same package.** Instagram now wraps every recent message as a separate wrapper item, each carrying the message and a nested thread block — the parent has an id but no messages, the wrapper has messages but no id. The 6.12 reader only accepted conversations where both sat together, so on this shape it parsed nothing: inbox open, reply on screen, bot blind. The reader now collects messages from every wrapping (wrapper items included), merges the nested thread blocks into one conversation, and pulls participant names from a running list of every name-id pair it sees anywhere, so threads whose participant list comes through nameless still resolve.
- **The server links by conversation id when the name is missing.** Every send saves the conversation's id now, so a known chat matches even if this read couldn't name it. A fresh conversation nobody could be named for is called out in the account feed instead of being dropped.
- **"Inbox debug" button** (popup → Home). It reads the inbox + requests folder and lists every conversation it saw — who, how many messages, last message and who sent it — straight into the Activity tab. If a reply is on screen and the bot stays quiet, this tells you in one glance at which stage it died: page gave nothing, responses but no parse, or parsed but not linked.
- **Every sweep logs what it saw.** Each check now ends with one honest line — how many page responses the capture saw, how many conversations were parsed, what the badge showed — so a quiet failure is a thing of the past.

## New in 6.12 — it can SEE the inbox now, and it never closes its tabs

Built from a field report: "it camps in the DMs, shows 2 new messages, but never opens them, never replies, never follows up — it just can't see them." Pairs with server 3.10.0.

- **The blindness barrier is fixed.** The inbox reader never scraped the page — it listened to Instagram's own network responses, but only understood the legacy `direct_v2` JSON shape. Instagram now serves DMs over GraphQL, so every check "worked" and parsed nothing: the server never learned anyone wrote, so no reply, no follow-up and no live-chat-test answer could ever fire. The capture now deep-walks any response that mentions threads and understands the legacy, GraphQL and requests-folder shapes, merging partial threads by id — message direction is decided by username, not brittle id fields.
- **Three permanent helper tabs** (created the moment Chrome starts, pinned, reopened if closed): `?job=inbound` parks in the DM inbox, watches the unread indicators and answers replies + follow-ups from there; `?job=warm` hosts warm-up sessions, cold DMs, follows and likes; `?job=camp` just sits in the inbox with an occasional small scroll — presence, never clicks. Tasks reuse these tabs instead of opening a throwaway window per action. Off switch: popup → Settings → "Keep the three helper tabs open".
- **The message-requests folder is checked on every sweep** (was every other one), with an in-page fallback that clicks the Requests entry when Instagram redirects the route back into the inbox. That folder is where setter DMs live — skipping it was skipping conversations.
- **Replies in 60–120 seconds** (was 1–5 minutes). The unread watcher reports the badge the moment it changes, so inbound lands on the server in seconds and the answer goes out while it's still warm.
- **Follow-ups never wait for an inbox read again.** Every send now reports the thread id it landed in (`threadIg`), and the server saves it immediately — the follow-up sequence books on the next pass.
- **Honest diagnostics.** If Instagram's badge shows unread but the read still comes back empty, the Activity feed says so with capture numbers instead of pretending the inbox was quiet.

## New in 6.11 — it never goes quiet, and replies go out at any hour

Built from a field report: "test DMs only work the first time I try, replies never go out, and it checks the inbox nowhere near often enough." Pairs with server 3.9.1.

- **Chrome can no longer kill a task in progress.** Manifest V3 suspends this background worker after ~30 quiet seconds — and a human-paced message types for 30–60 seconds without touching an extension API, so Chrome killed it mid-send. Now a keepalive beat runs while a task is in progress, so the worker survives to the end.
- **No more 15-minute dead zones.** If the worker is ever killed anyway, the old "busy" flag sat in storage and every check skipped for 15 minutes. A busy flag without a fresh beat is now stale after 90 seconds, so the next minute's tick takes over.
- **The inbox is really checked every 2–3 minutes** (about every minute during a live chat test), and the check now runs **before** the pause and window gates — so the inbox stays current even while the account is paused locally or the sending window is shut. The Home card shows when the next check happens.
- **Replies go out 24/7 for real.** The server always served replies at any hour; the extension never asked for them outside the sending hours. Now it does (through the test door with `&replies=1`), and the final send gate lets a conversation reply through at any hour. A dashboard pause still holds everything but tests, and a local safety pause holds replies too.
- **Tests stop jamming.** A test the browser never reported back used to sit `pending` on the server forever and blocked every new test with "already has a test waiting." The server (3.9.1) now expires zombie tests after 20 minutes — and instantly if the browser has been offline for over two minutes. Nothing to cancel by hand any more.
- **The identity check retries.** One slow page load used to fail the whole check, which aborted the test you were running and blocked the inbox check behind it. The probe now retries three times inside the same window before it gives up.
- **No orphan Instagram windows.** Windows the extension opens are tracked; if the worker ever dies mid-task, the next startup closes the leftovers instead of leaving stray Instagram windows around.

## What it does

- **Home** — connection state in plain words ("Live link to your command center"), the account's warm-up day, sending window and health, what this browser sent today, and a small **pipeline snapshot** of the account's campaign (interested / booking pending / booked / won counts) with the number of leads scoring 75+.
- **Leads** — the approved leads of this account's campaign with their pipeline stage, follow-up position, next follow-up time and **score** out of 100.
- **Activity** — everything this browser did, also streamed to the dashboard's live feed.
- **Settings** — pairing, local safety limits (daily cap, gaps, reply delays, warm-up jitter) that can only make sending slower, and display preferences.

## Safety behaviour

- Local stop button kills everything in progress instantly.
- If Instagram shows "Try Again Later", a challenge page or a suspension, the extension quarantines the account with the server and aborts the running task. Unsent first messages move to healthy senders.
- Identity check: before sending, the extension confirms the logged-in Instagram account is the one it is paired to.
- Every message is re-checked with the server (`/ext/config?task=…`) right before sending, so two senders can never double-send the same first message.

## New in 6.5 — the test bench

The dashboard's **Sender test** page can now drive this browser directly: follow a profile, like a post, or send a real DM — immediately, on demand, to prove the account works.

- A queued test wakes this browser through the live long-poll and runs the moment it is fetched: no sending window, no daily/hourly caps, no warm-up gating, no human-gap hold. One test at a time.
- The test runs even when the account is paused in the dashboard or outside the sending hours (it is fetched through `/ext/tasks/next?test=1`). The local Stop switch and a quarantined/restricted state still block everything, tests included.
- Before acting, the extension re-verifies which Instagram account is logged in, so a test can never act as the wrong account.
- A like test opens the exact post/reel link you gave (or the profile's latest post) and verifies the Like really flipped; a follow verifies the button changed to Following; a test message sends even into an existing thread and is typed like a person, same as always.
- Results are pass/fail, once — never retried, never counted toward the three-failure pause, no campaign side effects. A real Instagram warning during a test still quarantines the account instantly.

## New in 6.4 — narrated, follows, likes more

**Every move is narrated.** The extension reports each micro-step in plain English the moment it happens: "opened @x's profile", "watched their story", "typing the message... 66%", "pressing send", "message is out and visible in the thread". Every wait carries its reason ("daily cap reached 12/12", "resting between messages: the next one goes out in about 6 min"). The dashboard's **Senders live** cards and the new **Day diary** page show it live; the popup shows the same narration under "Doing right now".

**It follows people now.** A warm-up session can end with a couple of real profile visits and Follows: targets come from the campaign's follow pool **plus fresh accounts the browser discovered while browsing** (it harvests handles on explore/feed; the server filters out leads, sender accounts, duplicates and anything already followed, and stores up to 300 per campaign). Never the same account twice, caps unchanged (default 3/day, hard 10/day).

**It likes like a person.** Like ranges per warm session are now 1-2 (careful), 2-4 (gentle), 3-8 (steady) and 5-12 (settled), on the feed and on explore. The pre-DM warm-touch can also follow the lead first (campaign switch "Follow the lead before the first message") and likes up to two of their recent posts.

Nothing changes about pacing, caps or safety: the reporting is read-only, follows still respect the daily caps and the warm-up plan, and every Instagram warning still quarantines the account instantly.
