(() => {
  if (window.__magnetLoaded) return;
  window.__magnetLoaded = true;

  let ABORT = false;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = (a, b) => Math.floor(a + Math.random() * (b - a));
  const norm = (s) => (s || "").replace(/\s+/g, " ").trim().toLowerCase();
  const waitFor = async (fn, timeout = 12000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { if (ABORT) return null; const v = fn(); if (v) return v; await sleep(250); }
    return null;
  };
  const inView = (el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.width > 0; };

  /* Narration: every micro-step this browser takes gets sent to the background worker, which shows it
     on the dashboard's Senders live card and in the Day diary, in plain English, the moment it happens. */
  const say = (text) => { try { chrome.runtime.sendMessage({ type: "STEP", text: String(text).slice(0, 190) }); } catch { /* the worker is gone; nothing to narrate to */ } };

  /* v6.12: the permanent helper tabs. The background opens three Instagram tabs that stay open for as
     long as Chrome runs, each with its job in the URL (?job=...): "inbound" hosts conversation work
     (follow-ups, live-chat-test replies) and the selector canary, "warm" hosts the warm-up sessions,
     "camp" just sits in the inbox like a person who left the app open - it never clicks anything.
     v7.2: NO tab watches the inbox or reads conversations any more - inbound replies live 100% on
     InstantDM. A tab without a ?job= parameter (your own Instagram tabs, the throwaway windows of
     older versions) behaves exactly like before. */
  const JOB = (new URLSearchParams(location.search).get("job") || "").toLowerCase();
  const ROLE = ["inbound", "warm", "camp"].includes(JOB) ? JOB : "";

  /* Defaults are fallbacks only. The server's config overrides them, so a layout change on Instagram
     can be fixed from the server without republishing the extension. */
  const DEFAULT_SEL = {
    textbox: 'div[role="textbox"][contenteditable="true"]',
    threadRow: 'div[role="row"]',
    messageButtonText: "Message",
    likeSvg: 'svg[aria-label="Like"]',
    profileHeader: "header",
    /* v6.14.3: the screen reader. The server's Settings -> "Selectors (JSON)" box overrides any
       of these (the values flow through /ext/config), so a layout change on Instagram's side is
       a dashboard fix, not a republish. */
    msgArticle: 'div[role="article"][aria-roledescription="message"]',
    msgText: 'span[dir="auto"]',
    msgActionWord: "message from ",
    threadLink: 'a[href^="/direct/t/"]',
    headerLink: 'header a[href^="/"]'
  };
  const DEFAULT_BLOCK = ["try again later", "action blocked", "we restrict certain activity", "temporarily blocked", "we suspect automated behavior", "suspect automated", "confirm it's you", "suspicious activity"];
  const sel = (cfg) => ({ ...DEFAULT_SEL, ...(cfg?.selectors || {}) });
  const blockList = (cfg) => (cfg?.blockPhrases?.length ? cfg.blockPhrases : DEFAULT_BLOCK).map((x) => x.toLowerCase());

  /* ---------------- who is logged in? ---------------- */
  async function whoami() {
    try {
      const r = await fetch("/api/v1/accounts/current_user/?edit=true", { credentials: "include",
        headers: { "x-ig-app-id": "936619743392459", "x-requested-with": "XMLHttpRequest" } });
      if (r.status === 401 || r.status === 403) return "__login__";
      const j = await r.json().catch(() => ({}));
      if (j?.message === "checkpoint_required" || j?.checkpoint_url) return "__checkpoint__";
      if (j?.user?.username) return j.user.username;
    } catch {}
    if (location.pathname.startsWith("/accounts/login")) return "__login__";
    const a = [...document.querySelectorAll('a[href^="/"]')].find((x) => /^\/[A-Za-z0-9._]+\/$/.test(x.getAttribute("href")) && /profile/i.test(x.textContent + (x.querySelector("img")?.alt || "")));
    return a ? a.getAttribute("href").replace(/\//g, "") : null;
  }

  /* ---------------- page state and warning detection ---------------- */
  /* What Instagram's warnings look like. A warning is reported as a trigger:
       rate_limit         "Try Again Later", "Action Blocked", "We restrict certain activity"
       automation_warning "We suspect automated behavior"
       checkpoint         /challenge/ pages, "Confirm it's you", "suspicious activity"
       suspended          /accounts/suspended/ and /accounts/disabled/
     Words are only searched inside dialogs and alerts, so a bio that says "try again later" cannot cause a false alarm. */
  const triggerFor = (phrase) => /automat/.test(phrase) ? "automation_warning" : /confirm|suspicious|security/.test(phrase) ? "checkpoint" : "rate_limit";
  let lastWarning = null;
  function detectWarning(cfg) {
    const p = location.pathname;
    if (/^\/accounts\/(suspended|disabled)/.test(p)) return { trigger: "suspended", matched: p };
    if (p.startsWith("/challenge")) return { trigger: "checkpoint", matched: p };
    const overlays = [...document.querySelectorAll('[role="dialog"], [role="alert"]')].map((e) => (e.innerText || "").toLowerCase()).join("\n|\n");
    if (overlays) {
      const lines = overlays.split("\n").map((x) => x.trim());
      // "Try Again Later" is the heading of the real block dialog. As a phrase inside a sentence ("Something went wrong, try again later")
      // it is an ordinary glitch, so it only counts as a line of its own.
      const hit = blockList(cfg).find((ph) => (ph === "try again later" ? lines.includes(ph) : overlays.includes(ph)));
      if (hit) return { trigger: triggerFor(hit), matched: hit };
    }
    return null;
  }
  function pageState(cfg) {
    if (location.pathname.startsWith("/accounts/login") || (document.querySelector('input[name="username"]') && document.querySelector('input[name="password"]'))) return "login_required";
    const w = detectWarning(cfg);
    if (w) { lastWarning = w; return w.trigger === "checkpoint" || w.trigger === "suspended" ? "checkpoint" : "blocked"; }
    const body = (document.body?.innerText || "").toLowerCase();
    if (body.includes("sorry, this page isn't available") || body.includes("the link you followed may be broken")) return "invalid_profile";
    return "ok";
  }
  const dismissNags = () => {
    for (const b of document.querySelectorAll('[role="dialog"] button, [role="dialog"] div[role="button"]'))
      if (/^(not now|cancel)$/i.test(b.textContent.trim())) { b.click(); return true; }
    return false;
  };

  /* ---------------- typing + sending ---------------- */
  const clearBox = (box) => { box.focus(); document.execCommand("selectAll"); document.execCommand("delete"); };

  /* Human typing: every account has its own stable "persona" (speed and typo rate derived from its
     username, so it never changes between messages), with a little drift per message. Typos land on
     qwerty neighbours, get noticed and fixed with a backspace; thinking pauses at punctuation. Same
     emoji safety as before: Array.from keeps surrogate pairs intact. Narrates its progress. */
  const KEYNEIGH = { a: "s", b: "v", c: "x", d: "s", e: "w", f: "d", g: "f", h: "g", i: "u", j: "h", k: "j", l: "k", m: "n", n: "b", o: "i", p: "o", q: "w", r: "e", s: "a", t: "r", u: "y", v: "c", w: "q", x: "z", y: "t", z: "a" };
  const hashStr = (s) => { let h = 2166136261; for (const c of String(s || "x")) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; };
  const personaFor = (seed) => {
    const h = hashStr(seed);
    return { wpm: 38 + (h % 34), err: 0.015 + ((h >>> 6) % 35) / 1000 };   // 38-71 wpm, 1.5-5% typo rate, stable per account
  };
  const skill = (seed) => {
    const per = personaFor(seed);
    const wpm = per.wpm * (0.88 + Math.random() * 0.24);                   // this message runs a bit slow or quick
    return { base: Math.max(34, 60000 / (wpm * 5)), err: per.err, think: 0.02 + Math.random() * 0.02 };
  };
  async function typeInto(box, text, seed, narrate) {
    const sk = skill(seed);
    box.focus(); await sleep(rand(500, 1200));
    const total = Math.max(1, Array.from(text).length);
    for (const [i, ch] of Array.from(text).entries()) {
      if (ABORT) return false;
      if (narrate && (i === Math.floor(total * 0.33) || i === Math.floor(total * 0.66) || i === total - 1)) narrate(i === total - 1 ? "finished typing" : `typing the message... about ${Math.round((i / total) * 100)}% done`);
      if (/[.!?,:;]/.test(ch) && Math.random() < 0.55) await sleep(rand(220, 850));   // thinking at punctuation
      if (Math.random() < sk.think) await sleep(rand(400, 2100));                     // lost the thread for a second
      if (Math.random() < sk.err && /[a-z]/i.test(ch)) {                              // fat-finger a neighbour, notice, fix
        const wrong = KEYNEIGH[ch.toLowerCase()] || ch;
        document.execCommand("insertText", false, ch === ch.toUpperCase() ? wrong.toUpperCase() : wrong);
        await sleep(rand(140, 420));
        box.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", code: "Backspace", keyCode: 8, which: 8, bubbles: true }));
        document.execCommand("delete");
        box.dispatchEvent(new KeyboardEvent("keyup", { key: "Backspace", code: "Backspace", keyCode: 8, which: 8, bubbles: true }));
        await sleep(rand(90, 260));
      }
      document.execCommand("insertText", false, ch);
      await sleep(Math.round(sk.base * (0.55 + Math.random())));
    }
    return true;
  }

  /* v7 feature 4: HUMAN TYPING REALISM. typeHuman types at 35-140 ms per character, pauses longer
     at .!?, makes a ~2% wrong-character mistake (never in the last 3 characters) and fixes it with
     a backspace like typeInto does, and takes a tiny overshoot pause at word boundaries every ~8
     words. Used for dm / followup / reply / story replies when the typeRealism pref is on; the
     pref "off" keeps the classic typeInto path unchanged. */
  async function typeHuman(box, text, narrate) {
    say("typing like a human");
    box.focus(); await sleep(rand(400, 1000));
    const chars = Array.from(text);
    const total = Math.max(1, chars.length);
    let words = 0;
    for (let i = 0; i < total; i++) {
      if (ABORT) return false;
      const ch = chars[i];
      if (narrate && (i === Math.floor(total * 0.33) || i === Math.floor(total * 0.66) || i === total - 1)) narrate(i === total - 1 ? "finished typing" : `typing like a human... about ${Math.round((i / total) * 100)}% done`);
      let delay = rand(35, 140);                                                    // variable pace per character
      if (/[.!?]/.test(ch)) delay += rand(180, 900);                                // longer pauses at sentence ends
      else if (/[,;:]/.test(ch)) delay += rand(90, 300);
      if (ch === " ") { words++; if (words % 8 === 0) delay += rand(250, 700); }     // overshoot pause every ~8 words
      if (Math.random() < 0.02 && i < total - 3 && /[a-z]/i.test(ch)) {             // a wrong char, noticed and fixed
        const wrong = KEYNEIGH[ch.toLowerCase()] || ch;
        document.execCommand("insertText", false, ch === ch.toUpperCase() ? wrong.toUpperCase() : wrong);
        await sleep(rand(140, 420));
        box.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", code: "Backspace", keyCode: 8, which: 8, bubbles: true }));
        document.execCommand("delete");
        box.dispatchEvent(new KeyboardEvent("keyup", { key: "Backspace", code: "Backspace", keyCode: 8, which: 8, bubbles: true }));
        await sleep(rand(90, 260));
      }
      document.execCommand("insertText", false, ch);
      await sleep(delay);
    }
    return true;
  }
  /* The realism switch. Default ("on") uses typeHuman; "off" falls back to the original typeInto,
     byte-for-byte the old behaviour. */
  async function typeLikePerson(box, text, seed, narrate) {
    let p = {};
    try { p = (await chrome.storage.local.get({ prefs: {} })).prefs || {}; } catch { /* no prefs: default on */ }
    if (p.typeRealism === "off") return typeInto(box, text, seed, narrate);
    return typeHuman(box, text, narrate);
  }

  /* The message box can look different per surface (thread view, profile dialog, direct composer).
     The configured selector is tried first, then every editable element that is actually on screen. */
  const findBox = (S) => () => {
    const primary = document.querySelector(S.textbox);
    if (primary && primary.getBoundingClientRect().width > 0) return primary;
    const onScreen = (b) => b.getBoundingClientRect().width > 0 && b.getBoundingClientRect().height > 0;
    // v6.14.2: layered finder. The configured + dialog/main scope first (unchanged behaviour), then
    // a wide net - any on-screen editor, or a box labelled "message", wherever Instagram moved the
    // composer to this week (the "/message stood there and said no box" case).
    const scoped = [...document.querySelectorAll('[role="dialog"] div[contenteditable="true"], [role="dialog"] textarea, main div[contenteditable="true"], main textarea')].find(onScreen);
    if (scoped) return scoped;
    const wide = [...document.querySelectorAll('div[role="textbox"], div[contenteditable="true"], textarea, [aria-label*="message" i][role="textbox"], [aria-label*="message" i][contenteditable="true"]')].filter(onScreen);
    if (!wide.length) return null;
    // the composer lives at the bottom of a thread, a search box at the top - prefer the bottom one
    return wide.reduce((a, b) => (b.getBoundingClientRect().top > a.getBoundingClientRect().top ? b : a));
  };

  async function sendInThreadInner(task, cfg, { checkExisting }) {
    const S = sel(cfg);
    const box = await waitFor(findBox(S), 15000);
    if (!box) return { ok: false, code: pageState(cfg) !== "ok" ? pageState(cfg) : "no_textbox", safeToRetry: true };
    // v7 feature 3: a previous run that crashed mid-message left an unsent draft for this thread -
    // it is restored into the composer for a human, never auto-sent, and the snapshot is cleared.
    try { const restored = await restoreDraftHere(box, task); if (restored) return restored; } catch { /* the draft store is best effort */ }
    if (checkExisting) {
      say("checking whether we already have a conversation going");
      await sleep(1200);
      const rows = [...document.querySelectorAll(S.threadRow)].filter((r) => r.innerText.trim().length > 0);
      if (rows.length > 0) { say("we already talked before, standing down"); return { ok: false, code: "existing_thread", threadIg: threadIdFromUrl() }; }   // never cold-DM the same person twice
    }
    // Final gate: ask again right before the first keystroke. A conversation reply is marked as
    // such so the gate lets it through at any hour (24/7 replies) - tests always could.
    const gate = await chrome.runtime.sendMessage({ type: "PRE_SEND_CHECK", taskId: task.id, test: !!task.payload?.test || !!task.payload?.testChat, reply: task.type === "reply" }).catch(() => ({ allowed: false }));
    if (!gate?.allowed || ABORT) return { ok: false, code: "aborted", safeToRetry: true };

    // v7 feature 7: a voice-note task records a short clip and attaches it; when that is not
    // possible the task reports voice_unsupported and the server falls back to the text DM.
    // v5.1: when the task carries a saved clip from the dashboard, that clip replaces the recording
    // at upload time (the mic is still clicked, so the flow looks human); the old live-record path
    // stays for tasks that carry voice:true without clip bytes.
    if (task.payload && task.payload.voice) {
      if (task.payload.voice.dataB64) return trySendVoiceClip(task, cfg, box, 28_000);
      if (await voicePrefOn()) return trySendVoice(task, cfg, box, 28_000);
    }
    // v7 feature 3: mirror the composer text before typing, so a crash can restore it later.
    const dkey = draftKeyFor(task);
    if (dkey) await saveDraftSnapshot({ taskId: String(task.id || ""), threadIg: dkey, text: String(task.text || ""), at: Date.now() });

    say(`typing the message to @${task.username || "them"} like a person would`);
    const typed = await typeLikePerson(box, task.text, (cfg && cfg.expectedUsername) || task.username || "", (t) => say(t));
    if (!typed) { clearBox(box); return { ok: false, code: "aborted", safeToRetry: true }; }
    await sleep(rand(900, 2600));
    const gate2 = await chrome.runtime.sendMessage({ type: "PRE_SEND_CHECK", taskId: task.id, test: !!task.payload?.test || !!task.payload?.testChat, reply: task.type === "reply" }).catch(() => ({ allowed: false }));
    if (!gate2?.allowed || ABORT) { clearBox(box); return { ok: false, code: "aborted", safeToRetry: true }; }

    /* Send it the way a person does: press the Send button when it is there, tap Enter only as fallback. */
    say("pressing send");
    /* v6.14.2: label-agnostic send. The old matcher demanded a button whose whole label was exactly
       "send"; the icon-only send button carries "Send message" / "Send" in an aria-label or a
       nested svg label, and any wording change silently killed the send (typed, then nothing).
       Now: a send-shaped word in ANY label layer, past-tense words excluded. */
    const sendLabel = (b) => ((b.getAttribute("aria-label") || "") + " " + (b.getAttribute("title") || "") + " " + (b.querySelector("svg[aria-label]")?.getAttribute("aria-label") || "") + " " + (b.textContent || "").trim());
    const findSendBtn = () => [...document.querySelectorAll('div[role="button"], button')].find((b) => {
      const lab = sendLabel(b).trim();
      return /\bsend\b/i.test(lab) && !/\bsent\b|\bsender\b|\bsenders\b/i.test(lab);
    });
    const pressSend = async () => {
      const btn = findSendBtn();
      if (btn) { btn.click(); return true; }
      for (const type of ["keydown", "keypress", "keyup"])
        box.dispatchEvent(new KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
      return false;
    };
    const snippet = norm(task.text).slice(0, 24);
    const seen = () => [...document.querySelectorAll('div[dir="auto"], span[dir="auto"]')].some((e) => !box.contains(e) && norm(e.textContent).includes(snippet));
    const emptied = async () => waitFor(() => norm(box.textContent) === "", 6000);
    const byButton = await pressSend();
    let gone = await emptied();
    // v6.14.2: a composer that keeps its text after sending is not a failed send - the message
    // appearing in the thread is the real proof. Check it before declaring "did not send".
    if (!gone) gone = await waitFor(seen, 4000);
    if (!gone) {                                          // first path failed: try the other one
      if (byButton) { for (const type of ["keydown", "keypress", "keyup"]) box.dispatchEvent(new KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true })); gone = (await emptied()) || (await waitFor(seen, 3000)); }
      else { const btn = findSendBtn(); if (btn) { btn.click(); gone = (await emptied()) || (await waitFor(seen, 3000)); } }
    }
    if (!gone) { clearBox(box); return { ok: false, code: "error", error: "message did not send", safeToRetry: true }; }
    await sleep(1500);
    const st = pageState(cfg);
    if (st === "blocked" || st === "checkpoint") return { ok: false, code: st };
    if (await waitFor(seen, 5000)) { say("message is out and visible in the thread"); return { ok: true, code: "sent", threadIg: threadIdFromUrl(), igMessageId: findSentMessageId(task.text) }; }   // v7: igMessageId from the network send confirmation
    return { ok: false, code: "unconfirmed" };           // box cleared but not visible: might have sent, a human decides
  }

  /* v7 feature 3: composer crash recovery. The original sendInThread body (now sendInThreadInner,
     behaviour unchanged) is wrapped by sendInThread, which clears the crash snapshot once the task
     has resolved - at that point its result is on its way back to the worker for reporting. Only
     a run that never resolves (worker or tab killed mid-typing) leaves the snapshot behind. */
  const DRAFT_KEY = "msDrafts";
  const draftKeyFor = (task) => {
    const tid = threadIdFromUrl();
    if (tid) return tid;
    if (task.threadIg) return String(task.threadIg);
    if (task.username) return "u:" + String(task.username).toLowerCase();
    return "";
  };
  async function saveDraftSnapshot(snap) {
    try {
      if (!chrome.storage?.session) return;
      const o = (await chrome.storage.session.get(DRAFT_KEY))[DRAFT_KEY] || {};
      if (snap.threadIg && snap.text) o[snap.threadIg] = snap;
      await chrome.storage.session.set({ [DRAFT_KEY]: o });
    } catch { /* no session storage: the snapshot stays page-local or is skipped */ }
  }
  async function clearDraftSnapshot(threadIg, taskId) {
    try {
      if (!chrome.storage?.session || !threadIg) return;
      const o = (await chrome.storage.session.get(DRAFT_KEY))[DRAFT_KEY] || {};
      const s = o[threadIg];
      if (s && (!taskId || s.taskId === taskId)) { delete o[threadIg]; await chrome.storage.session.set({ [DRAFT_KEY]: o }); }
    } catch { /* cleanup is best effort */ }
  }
  async function taskLiveHere(taskId) {
    try {
      const t = JSON.parse(sessionStorage.getItem("__magnetTask") || "null");
      return !!(t && (!taskId || t.id === taskId) && Date.now() - (t.beat || t.startedAt || 0) < 45_000);
    } catch { return false; }
  }
  async function restoreDraftHere(box, task) {
    const key = draftKeyFor(task);
    if (!key || !chrome.storage?.session) return null;
    const o = (await chrome.storage.session.get(DRAFT_KEY))[DRAFT_KEY] || {};
    const snap = o[key];
    if (!snap || !snap.text) return null;
    if (await taskLiveHere(snap.taskId)) return null;             // still running somewhere: leave it alone
    clearBox(box);
    document.execCommand("insertText", false, String(snap.text));
    say("restored an unsent draft, review and send by hand");
    const n = { ...o }; delete n[key];
    await chrome.storage.session.set({ [DRAFT_KEY]: n });
    return { ok: false, code: "draft_restored", safeToRetry: false, detail: "restored an unsent draft from an earlier run that never reported back - it sits in the composer for a human to review and send by hand" };
  }
  async function sendInThread(task, cfg, opts) {
    const r = await sendInThreadInner(task, cfg, opts);
    // Clean up every key the snapshot could sit under: the URL may have changed between the save
    // (before typing) and the resolution (the composer can turn into a thread URL), so all three
    // candidates are tried - only the ones carrying THIS task's id are cleared.
    try {
      const ids = new Set([threadIdFromUrl(), String(task.threadIg || ""), task.username ? "u:" + String(task.username).toLowerCase() : ""]);
      for (const dk of ids) if (dk) await clearDraftSnapshot(dk, String(task.id || ""));
    } catch { /* cleanup is best effort */ }
    return r;
  }

  async function runDM(task, cfg) {
    const S = sel(cfg);
    say(`opening @${task.username || "the lead"}'s profile`);
    await sleep(rand(2000, 5000));
    let st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
    dismissNags();
    window.scrollBy({ top: rand(150, 500), behavior: "smooth" }); await sleep(rand(1500, 4000));   // look at the profile first
    say("having a look at the profile first");
    st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
    const sig = profileSignals();
    if (sig.isPrivate && sig.followState === "none") say("their account is private and we are not following them yet - the message will land in their message requests");
    else if (sig.isPrivate && sig.followState === "requested") say("they have not accepted the follow request yet - the message will wait in their message requests");
    /* The Message button: exact text first, then labelled buttons (aria-label / title / the svg
       label icon-only buttons carry). Many layouts hide it behind an icon, so the label pass matters. */
    const btnCandidates = () => [...document.querySelectorAll('header div[role="button"], header button, main div[role="button"], main button, [role="dialog"] div[role="button"], [role="dialog"] button')];
    const labelOf = (b) => ((b.getAttribute("aria-label") || b.getAttribute("title") || "").trim());
    const svgLabelOf = (b) => ((b.querySelector("svg[aria-label]")?.getAttribute("aria-label") || "").trim());
    const exactMsg = (b) => (b.textContent || "").trim() === S.messageButtonText
      || /^(message|send message|message again|new message)$/i.test(labelOf(b))
      || /^(message|send message)$/i.test(svgLabelOf(b));
    const findMsgBtn = () => btnCandidates().find(exactMsg);
    const btn = await waitFor(findMsgBtn, 12000);
    if (!btn) {
      st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
      // Give it one more honest look after dismissing any popup that covered the button.
      dismissNags(); await sleep(1500);
      const retry = findMsgBtn();
      if (!retry) {
        const t = (document.body.innerText || "").toLowerCase();
        if (t.includes("this account is private") || headerBtn(FOLLOW_TXT)) {
          // No Message button (private, or the layout just has none): a person opens the direct
          // composer instead. Hand the job back to the background worker, which navigates there
          // without losing this conversation.
          say("no Message button here - opening the direct message composer instead");
          return { ok: false, code: "no_message_button", composer: true, private: sig.isPrivate, safeToRetry: true };
        }
        const seen = [...new Set(btnCandidates().map((b) => ((labelOf(b) || (b.textContent || "").trim()).replace(/\s+/g, " ")).slice(0, 24)).filter(Boolean))].slice(0, 8).join(", ");
        say("no Message button found - trying the direct message composer instead");
        return { ok: false, code: "no_message_button", composer: true, safeToRetry: true, detail: seen ? `no Message button (page showed: ${seen})` : "" };
      }
      var btnFinal = retry;
    } else var btnFinal = btn;
    say("opening the message box");
    await sleep(rand(600, 1800)); btnFinal.click();
    await sleep(1500); dismissNags();
    // A test-bench message is told to send even if we already have a thread with this person: the
    // user picked them on purpose, and seeing it land is the whole point of the test.
    const r = await sendInThread(task, cfg, { checkExisting: !task.payload?.test });
    if (!r.ok && r.code === "no_textbox") {
      const dialog = (document.querySelector('[role="dialog"]')?.innerText || "").toLowerCase();
      if (/can'?t receive|isn'?t available|unable to message|not accepting/.test(dialog)) return { ok: false, code: "cant_message" };
    }
    return { ...r, followsYou: sig.followsYou ? 1 : 0 };   // v7: followsYou detected on the profile visit
  }

  /* The direct composer (instagram.com/direct/new): type the username, pick them from the list,
     open the thread and send. This is the route that works for private accounts the account does
     not follow yet - the message simply lands in their message requests until they accept. */
  async function runDMComposer(task, cfg) {
    const S = sel(cfg);
    say("in the new-message composer, searching for them");
    let st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
    dismissNags();
    const search = await waitFor(() => [...document.querySelectorAll('div[role="dialog"] input')].find((i) => /search/i.test(i.getAttribute("aria-label") || "") || /search/i.test(i.placeholder || "") || i.type === "text"), 10000);
    if (!search) return { ok: false, code: pageState(cfg) !== "ok" ? pageState(cfg) : "no_textbox", safeToRetry: true };
    await sleep(rand(800, 1800));
    search.focus();
    document.execCommand("insertText", false, String(task.username || "").replace(/^@/, ""));
    say(`picked @${task.username} from the list`);
    const row = await waitFor(() => [...document.querySelectorAll('div[role="dialog"] div[role="button"], div[role="dialog"] button')].find((b) => {
      const t = (b.textContent || "").toLowerCase();
      return t.includes("@" + String(task.username || "").replace(/^@/g, "").toLowerCase()) || t.includes(String(task.username || "").replace(/^@/g, "").toLowerCase());
    }), 9000);
    if (!row) { const t = (document.body.innerText || "").toLowerCase(); if (t.includes("no results") || t.includes("not found")) return { ok: false, code: "invalid_profile" }; return { ok: false, code: "no_textbox", safeToRetry: true }; }
    await sleep(rand(900, 2200));
    row.click();
    const go = await waitFor(() => [...document.querySelectorAll('div[role="dialog"] button, div[role="dialog"] div[role="button"]')].find((b) => /^(chat|send message|next|send)$/i.test((b.textContent || "").trim())), 6000);
    if (go) { say("opening the conversation"); await sleep(rand(700, 1600)); go.click(); }
    await sleep(1500); dismissNags();
    st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
    const r = await sendInThread(task, cfg, { checkExisting: false });
    if (r.ok) { say("the message is out - it sits in their message requests until they accept (private account)"); return { ...r, code: "sent_requests", detail: "sent - lands in their message requests (private account)" }; }
    return r;
  }

  /* v6.9: the deep-link route. ig.me/m/username is Instagram's own "message me" link - it lands
     straight in a conversation with that person: no profile visit, no Message button, nothing a
     layout change can hide. If the person cannot be messaged at all, the page says so and it is
     reported honestly instead of guessed at. */
  async function runDMDirect(task, cfg) {
    say("the dm deep link landed - looking for the message box");
    await sleep(rand(1500, 3000));                        // the redirect into the thread settles
    dismissNags();
    let st = pageState(cfg); if (st !== "ok") return { ok: false, code: st, safeToRetry: true };
    const page = ((document.querySelector('[role="dialog"]')?.innerText) || document.body.innerText || "").toLowerCase();
    if (/isn'?t available|unable to message|not accepting|can'?t receive/.test(page)) return { ok: false, code: "cant_message" };
    const r = await sendInThread(task, cfg, { checkExisting: false });
    if (r.ok) say("the message is out through the deep link");
    return r;
  }

  async function runReply(task, cfg) {
    say("opening the conversation to reply");
    await sleep(rand(2500, 6000));                         // reading time
    say("reading what they wrote");
    const st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
    dismissNags();
    return sendInThread(task, cfg, { checkExisting: false });
  }

  /* Follow-up. v7.2: the old client-side "did they reply in the meantime" check read the inbox
     capture and is gone with it. The stand-down decision is the server's now: the bridge knows the
     moment a lead answers on InstantDM and the scheduler never serves another follow-up to them. */
  async function runFollowup(task, cfg) {
    say("opening the conversation for the follow-up");
    await sleep(rand(2500, 6000));
    say("checking the thread before writing");
    const st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
    dismissNags();
    return sendInThread(task, cfg, { checkExisting: false });
  }

  /* ---------------- warm-up browsing (one page per call; background chains the pages) ----------------
     v6.4: likes happen on the feed AND on explore (explore posts are opened and liked inside their
     dialog), each like and pause is narrated, and the page harvests profile handles it sees so the
     server can build a fresh pool of accounts to follow later. */
  const USER_LINK_RE = /^[A-Za-z0-9._]{1,30}$/;
  function harvestAuthors(cfg) {
    const mine = ((cfg && cfg.expectedUsername) || "").toLowerCase();
    const out = new Set();
    for (const a of document.querySelectorAll('a[href^="/"]')) {
      const seg = (a.getAttribute("href") || "").replace(/^\//, "").replace(/\/$/, "").split("?")[0];
      if (!USER_LINK_RE.test(seg) || ["p", "reel", "explore", "direct", "accounts", "stories", "tv", mine].includes(seg.toLowerCase())) continue;
      if (a.closest("header") && !a.closest("[role=\"dialog\"]")) continue;      // the top bar links to the viewer's own profile
      out.add(seg.toLowerCase());
      if (out.size >= 12) break;
    }
    return [...out];
  }
  async function likeVisibleFeedPost(S) {
    const svg = [...document.querySelectorAll(S.likeSvg)].find(inView);
    const btn = svg?.closest('[role="button"], button');
    if (!btn) return false;
    btn.click(); return true;
  }
  async function likeExplorePost(S) {
    const post = [...document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')].find(inView) || document.querySelector('a[href*="/p/"]');
    if (!post) return false;
    post.click();
    await sleep(rand(2500, 4500));
    const svg = [...document.querySelectorAll(S.likeSvg)].find((x) => x.closest('[role="dialog"], article, main') && inView(x));
    const btn = svg?.closest('[role="button"], button');
    let liked = false;
    if (btn) { await sleep(rand(1200, 2800)); btn.click(); liked = true; }
    const closeBtn = document.querySelector('[role="dialog"] [aria-label="Close"]');
    if (closeBtn) { closeBtn.click(); } else if (location.pathname !== "/explore/") history.back();
    await sleep(rand(1200, 2400));
    return liked;
  }
  async function runWarm(task, cfg) {
    if (task.payload?.reels) return runReels(task, cfg);
    if (task.payload?.stories) return watchStories(cfg);
    const S = sel(cfg);
    const { minutes = 3, likes = 0, pace = 1 } = task.payload || {};
    const end = Date.now() + minutes * 60_000; let liked = 0;
    const onExplore = location.pathname.startsWith("/explore");
    say(onExplore ? "browsing explore like a person" : "browsing the feed like a person");
    await sleep(rand(2000, 4000) * pace);
    while (Date.now() < end && !ABORT) {
      const st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
      dismissNags();
      window.scrollBy({ top: rand(250, 800), behavior: "smooth" });
      await sleep(rand(1800, 6000) * pace);
      if (liked < likes) {
        const chance = onExplore ? 0.14 : 0.22;
        if (Math.random() < chance && (onExplore || location.pathname === "/")) {
          const did = onExplore ? await likeExplorePost(S) : await likeVisibleFeedPost(S);
          if (did) { liked++; say(`liked a post${liked === 1 ? "" : " (" + liked + " this session)"}`); await sleep(rand(1500, 4000) * pace); }
        }
      }
      if (Math.random() < 0.12) window.scrollBy({ top: -rand(100, 400), behavior: "smooth" });
      if (Math.random() < 0.08) { say("pausing on a post like a person would"); await sleep(rand(6000, 15000) * pace); }
    }
    const discovered = harvestAuthors(cfg);
    return { ok: true, code: "sent", liked, discovered };
  }

  /* v6.10: the reels binge. A real account WATCHES videos - it sits through a reel, sometimes likes
     it, taps next. Instagram's algorithm scores watch behaviour heavily: an account that binges
     reels the way a teenager does looks human and reaches more people. Pure watching is also the
     safest action there is - no buttons pressed except a like every few reels. */
  async function runReels(task, cfg) {
    const S = sel(cfg);
    const { minutes = 2, likes = 0, pace = 1 } = task.payload || {};
    const end = Date.now() + minutes * 60_000; let liked = 0, watched = 0;
    say("watching reels like a person");
    await sleep(rand(2000, 4500) * pace);
    const likeVisibleReel = async () => {
      const svg = [...document.querySelectorAll('article ' + S.likeSvg + ', main ' + S.likeSvg)].find(inView);
      const btn = svg?.closest('[role="button"], button');
      if (!btn) return false;
      await sleep(rand(900, 2200)); btn.click(); return true;
    };
    const nextReel = async () => {
      const nxt = [...document.querySelectorAll('button, [role="button"]')].find((b) => /^next$/i.test(b.getAttribute("aria-label") || ""));
      if (nxt) { nxt.click(); return; }
      for (const type of ["keydown", "keyup"]) document.body.dispatchEvent(new KeyboardEvent(type, { key: "ArrowDown", code: "ArrowDown", keyCode: 40, which: 40, bubbles: true }));
      window.scrollBy({ top: Math.round(window.innerHeight * 0.9), behavior: "smooth" });
    };
    while (Date.now() < end && !ABORT) {
      const st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
      dismissNags();
      watched++;
      say(`watching a reel (${watched} so far)`);
      await sleep(rand(5000, 16000) * pace);              // dwell: actually watching it
      if (liked < likes && Math.random() < 0.18) {
        const did = await likeVisibleReel();
        if (did) { liked++; say(`liked the reel (${liked} this session)`); await sleep(rand(1500, 4000) * pace); }
      }
      if (Math.random() < 0.08) await sleep(rand(4000, 9000));   // sometimes a rewatch
      await nextReel();
      await sleep(rand(1500, 3500) * pace);
    }
    const discovered = harvestAuthors(cfg);
    return { ok: true, code: "sent", liked, watched, discovered };
  }

  /* v6.10: story views. A person watches what the people they follow posted. Open the first story
     in the tray, sit through a few, leave politely. No tray or nothing loads: fine, move on - this
     is a bonus, never a failure. */
  async function watchStories(cfg) {
    const S = sel(cfg);
    say("checking out the stories");
    let st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
    dismissNags();
    const tray = await waitFor(() => [...document.querySelectorAll('a[href*="/stories/"], [aria-label^="Story by"]')].find(inView), 8000);
    if (!tray) { say("no stories in the tray right now"); return { ok: true, code: "sent", detail: "no stories to watch" }; }
    await sleep(rand(1200, 2600)); tray.click();
    const viewer = await waitFor(() => document.querySelector('[role="dialog"] video, [role="dialog"] img'), 8000);
    if (!viewer) { say("the story viewer did not open"); return { ok: true, code: "sent", detail: "no stories to watch" }; }
    let watched = 0;
    const count = rand(3, 6);
    for (let i = 0; i < count && !ABORT; i++) {
      st = pageState(cfg); if (st !== "ok") break;
      say(`watching a story (${i + 1})`);
      await sleep(rand(4500, 11000));                     // sit through it
      watched++;
      const next = [...document.querySelectorAll('[role="dialog"] button, [role="dialog"] div[role="button"]')].find((b) => /^next$/i.test(b.getAttribute("aria-label") || ""));
      if (next) { next.click(); await sleep(rand(900, 2000)); }
      else { for (const type of ["keydown", "keyup"]) document.body.dispatchEvent(new KeyboardEvent(type, { key: "ArrowRight", code: "ArrowRight", keyCode: 39, which: 39, bubbles: true })); await sleep(rand(900, 2000)); }
      if (!document.querySelector('[role="dialog"] video, [role="dialog"] img')) break;   // the viewer closed by itself
    }
    const close = document.querySelector('[role="dialog"] [aria-label="Close"]');
    if (close) close.click();
    else for (const type of ["keydown", "keyup"]) document.body.dispatchEvent(new KeyboardEvent(type, { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true }));
    say(`watched ${watched} stor${watched === 1 ? "y" : "ies"}`);
    return { ok: true, code: "sent", detail: `watched ${watched} stories` };
  }

  /* ---------------- competitor comment harvest (v6.10) ----------------
     The server points the browser at a competitor's post. The page scrolls the comment section and
     collects the handles of everyone who commented - people already proven to engage with this
     kind of content. They go back to the server, which checks them and drops them into the normal
     pipeline: qualify -> review -> follow -> touch -> DM. Read-only: nothing is liked or followed. */
  async function runHarvest(task, cfg) {
    const S = sel(cfg);
    say("scouting the comments on this post");
    await sleep(rand(2500, 5000));
    let st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
    dismissNags();
    const mine = ((cfg && cfg.expectedUsername) || "").toLowerCase();
    const found = new Set();
    const collect = () => {
      const scope = document.querySelector('article') || document.querySelector('main') || document.body;
      for (const a of scope.querySelectorAll('a[href^="/"]')) {
        const seg = (a.getAttribute("href") || "").replace(/^\//, "").replace(/\/$/, "").split("?")[0].split("/")[0];
        if (!USER_LINK_RE.test(seg) || ["p", "reel", "tv", "explore", "direct", "accounts", "stories", mine].includes(seg.toLowerCase())) continue;
        if (a.closest("header")) continue;
        found.add(seg.toLowerCase());
      }
    };
    const scrollMore = () => {
      const box = document.querySelector('[role="dialog"]') || document.scrollingElement;
      if (box && box.scrollHeight > box.clientHeight) box.scrollBy({ top: rand(700, 1400), behavior: "smooth" });
      else window.scrollBy({ top: rand(700, 1400), behavior: "smooth" });
    };
    const rounds = Math.max(3, Math.min(20, Math.round(Number(task.payload?.rounds) || 10)));
    for (let i = 0; i < rounds && !ABORT; i++) {
      st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
      collect();
      say(`reading the comments - ${found.size} people so far`);
      scrollMore();
      await sleep(rand(1800, 4200));
    }
    collect();
    const discovered = [...found].slice(0, 40);
    say(`collected ${discovered.length} commenter${discovered.length === 1 ? "" : "s"} - sending them to the server`);
    return { ok: true, code: "sent", discovered, detail: `${discovered.length} commenters found` };
  }

  /* ---------------- v7 feature 6: story replies and comments ----------------
     Two new task kinds the server can hand out. Both walk the same gates as a DM: ABORT, warning
     detection and the pre-send server check; both type with the human pacing; both narrate every
     step. story_reply reports "story_missing" (safeToRetry false) when no story is up so the
     server falls back to a warm touch + DM; comment reports "comments_off" when the composer is
     unavailable and "no_post" when there is nothing to comment on. */

  /* The same final gate the DM flow uses, for story replies and comments. */
  async function preSendGate(task) {
    try {
      const g = await chrome.runtime.sendMessage({ type: "PRE_SEND_CHECK", taskId: task.id, test: !!task.payload?.test || !!task.payload?.testChat, reply: false });
      return !!(g && g.allowed);
    } catch { return false; }
  }
  const closeStoryViewer = async () => {
    try {
      const close = document.querySelector('[role="dialog"] [aria-label="Close"]');
      if (close) close.click();
      else for (const type of ["keydown", "keyup"]) document.body.dispatchEvent(new KeyboardEvent(type, { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true }));
      await sleep(rand(800, 1600));
      if (/\/stories\//.test(location.pathname) && history.length > 1) history.back();
    } catch { /* best effort */ }
  };
  const closePostDialog = async () => {
    try {
      const closeBtn = document.querySelector('[role="dialog"] [aria-label="Close"]');
      if (closeBtn) closeBtn.click(); else if (history.length > 1) history.back();
      await sleep(rand(1000, 2200));
    } catch { /* best effort */ }
  };
  const pressStorySend = async (box, snippet) => {
    const lab = (b) => ((b.getAttribute("aria-label") || "") + " " + (b.textContent || "").trim());
    const btn = [...document.querySelectorAll('[role="dialog"] div[role="button"], [role="dialog"] button')].find((b) => /\bsend\b/i.test(lab(b)) && !/\bsent\b|\bsender\b/i.test(lab(b)));
    if (btn) btn.click();
    else for (const type of ["keydown", "keypress", "keyup"]) box.dispatchEvent(new KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
    if (await waitFor(() => norm(box.textContent) === "", 6000)) return true;
    return !!(await waitFor(() => [...document.querySelectorAll('div[dir="auto"], span[dir="auto"]')].some((e) => !box.contains(e) && norm(e.textContent).includes(snippet)), 4000));
  };

  async function runStoryReply(task, cfg) {
    const u = String(task.username || "").replace(/^@/, "");
    say(`opening @${u}'s profile to reply to their story`);
    await sleep(rand(2000, 4500));
    let st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
    dismissNags();
    window.scrollBy({ top: rand(120, 350), behavior: "smooth" }); await sleep(rand(1200, 2600));
    st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
    const sig = profileSignals();
    await captureLeadPostOnProfile(u);                             // v7 feature 19: the profile visit feeds the post hook
    st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
    // the story ring: a canvas or a story-labelled button around the profile picture
    const header = document.querySelector(sel(cfg).profileHeader);
    const ring = header && [...header.querySelectorAll('[role="button"], canvas, a')].find((el) =>
      /story/i.test(el.getAttribute("aria-label") || "") || el.tagName === "CANVAS" || /story/i.test(el.closest("[aria-label]")?.getAttribute("aria-label") || "") || /\/stories\//.test(el.getAttribute("href") || ""));
    if (!ring) { say(`@${u} has no story up right now`); return { ok: false, code: "story_missing", safeToRetry: false, followsYou: sig.followsYou ? 1 : 0, detail: "no story on the profile - the server falls back to a warm touch and a normal DM" }; }
    say(`opening @${u}'s story`);
    (ring.closest('[role="button"]') || ring).click();
    const viewer = await waitFor(() => document.querySelector('[role="dialog"] video, [role="dialog"] img'), 8000);
    if (!viewer) { say("the story viewer did not open"); return { ok: false, code: "story_missing", safeToRetry: false, followsYou: sig.followsYou ? 1 : 0 }; }
    await sleep(rand(2500, 5000));                                 // watch it like a person first
    st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
    // the "Reply to story" composer inside the viewer
    const replyBox = await waitFor(() => {
      const dlg = document.querySelector('[role="dialog"]');
      if (!dlg) return null;
      return [...dlg.querySelectorAll('div[role="textbox"][contenteditable="true"], div[contenteditable="true"], textarea')].find((b) => b.getBoundingClientRect().width > 0) || null;
    }, 8000);
    if (!replyBox) { say("no reply box on the story"); await closeStoryViewer(); return { ok: false, code: "no_textbox", safeToRetry: true, followsYou: sig.followsYou ? 1 : 0 }; }
    say("typing the story reply like a person would");
    if (!(await preSendGate(task))) { await closeStoryViewer(); return { ok: false, code: "aborted", safeToRetry: true }; }
    const typed = await typeLikePerson(replyBox, task.text, (cfg && cfg.expectedUsername) || u, (t) => say(t));
    if (!typed || ABORT) { await closeStoryViewer(); return { ok: false, code: "aborted", safeToRetry: true }; }
    await sleep(rand(700, 1600));
    if (!(await preSendGate(task))) { await closeStoryViewer(); return { ok: false, code: "aborted", safeToRetry: true }; }
    say("sending the story reply");
    const went = await pressStorySend(replyBox, norm(task.text).slice(0, 24));
    await sleep(1500);
    st = pageState(cfg); if (st === "blocked" || st === "checkpoint") return { ok: false, code: st };
    await closeStoryViewer();
    if (went) { say("the story reply is out"); return { ok: true, code: "sent", detail: "story reply sent", followsYou: sig.followsYou ? 1 : 0 }; }
    return { ok: false, code: "unconfirmed", followsYou: sig.followsYou ? 1 : 0 };
  }

  async function runComment(task, cfg) {
    const u = String(task.username || "").replace(/^@/, "");
    say(`opening @${u}'s profile to comment on their latest post`);
    await sleep(rand(2000, 4500));
    let st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
    dismissNags();
    window.scrollBy({ top: rand(120, 350), behavior: "smooth" }); await sleep(rand(1200, 2600));
    st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
    const sig = profileSignals();
    const post = await waitFor(() => [...document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')].find(inView) || document.querySelector('a[href*="/p/"]'), 8000);
    if (!post) { say(`@${u} has no post to comment on`); return { ok: false, code: "no_post", safeToRetry: false, followsYou: sig.followsYou ? 1 : 0, detail: "no post on the profile to comment on - the server falls back to a warm touch or a DM" }; }
    say("opening their latest post");
    post.click();
    await sleep(rand(2500, 4500));
    st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
    captureLeadPost(u);                                            // v7 feature 19: the post dialog is open, read its caption
    const pageTxt = ((document.querySelector('[role="dialog"]')?.innerText) || document.body.innerText || "").toLowerCase();
    if (/commenting (are |have been )?(turned )?off|comments (are |have been )?(turned )?off/.test(pageTxt)) {
      say("commenting is turned off on this post"); await closePostDialog();
      return { ok: false, code: "comments_off", safeToRetry: false, followsYou: sig.followsYou ? 1 : 0 };
    }
    const box = await waitFor(() => {
      const scope = document.querySelector('[role="dialog"]') || document;
      return [...scope.querySelectorAll('div[role="textbox"][contenteditable="true"], div[contenteditable="true"], textarea')].find((b) =>
        /comment/i.test(b.getAttribute("aria-label") || "") || (b.placeholder && /add a comment/i.test(b.placeholder)) || (b.getBoundingClientRect().width > 0 && b.closest('[role="dialog"], article'))) || null;
    }, 8000);
    if (!box) { say("the comment box is not available here"); await closePostDialog(); return { ok: false, code: "comments_off", safeToRetry: false, followsYou: sig.followsYou ? 1 : 0 }; }
    say("typing the comment like a person would");
    if (!(await preSendGate(task))) { await closePostDialog(); return { ok: false, code: "aborted", safeToRetry: true }; }
    const typed = await typeLikePerson(box, task.text, (cfg && cfg.expectedUsername) || u, (t) => say(t));
    if (!typed || ABORT) { await closePostDialog(); return { ok: false, code: "aborted", safeToRetry: true }; }
    await sleep(rand(700, 1600));
    if (!(await preSendGate(task))) { clearBox(box); await closePostDialog(); return { ok: false, code: "aborted", safeToRetry: true }; }
    say("posting the comment");
    const postBtn = [...document.querySelectorAll('[role="dialog"] div[role="button"], [role="dialog"] button, article button, article div[role="button"]')].find((b) => /^(post|comment|publish)$/i.test((b.getAttribute("aria-label") || b.textContent || "").trim()));
    if (postBtn) postBtn.click();
    else for (const type of ["keydown", "keypress", "keyup"]) box.dispatchEvent(new KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
    let gone = await waitFor(() => norm(box.textContent) === "", 6000);
    if (!gone) gone = !!(await waitFor(() => {
      const snippet = norm(task.text).slice(0, 24);
      return [...document.querySelectorAll('[role="dialog"], article, main')].some((sc) => !sc.contains(box) && norm(sc.textContent).includes(snippet));
    }, 4000));
    await sleep(1200);
    st = pageState(cfg); if (st === "blocked" || st === "checkpoint") return { ok: false, code: st };
    await closePostDialog();
    if (gone) { say("the comment is up"); return { ok: true, code: "sent", detail: "comment posted", followsYou: sig.followsYou ? 1 : 0 }; }
    return { ok: false, code: "unconfirmed", followsYou: sig.followsYou ? 1 : 0 };
  }

  /* ---------------- v5.1: sending a SAVED clip from the dashboard ----------------
     The task carries the clip bytes (fetched by the background worker from the server). The flow:
     arm the swap in the page world, press the final pre-send gate, click Instagram's mic so a real
     short recording starts (human-looking), stop it, press send. At upload time the injected hook
     replaces the recorded audio blob with the saved clip, so what lands in the chat is the
     operator's recording, named intro / follow-up / booking. Verification is honest, three ways:
     the upload hook reports the swap, the thread shows an audio bubble, or neither (unverified).
     A clip goes out once per lead; every failure flags the operator on the server with the text
     version of this exact message ready to send instead. */
  function threadHasAudioBubble() {
    try {
      if ([...document.querySelectorAll("audio")].length) return true;
      const labels = [...document.querySelectorAll("[aria-label], svg[aria-label]")].map((e) => (e.getAttribute("aria-label") || "").toLowerCase());
      if (labels.some((l) => /play.*voice|voice message|audio message|voice clip|audio clip|sent a voice/.test(l))) return true;
      const rows = [...document.querySelectorAll('div[role="row"], div[role="listitem"]')];
      for (const r of rows) {
        const l = ((r.getAttribute("aria-label") || "") + " " + (r.querySelector("svg[aria-label]")?.getAttribute("aria-label") || "") + " " + (r.querySelector("[aria-label]")?.getAttribute("aria-label") || "")).toLowerCase();
        if (/voice message|audio message|voice clip|audio clip/.test(l)) return true;
      }
    } catch { /* reading the thread is best effort */ }
    return false;
  }
  async function trySendVoiceClip(task, cfg, box, budgetMs) {
    const t0 = Date.now();
    const v = task.payload.voice || {};
    let bytes = null;
    try {
      const bin = atob(String(v.dataB64 || ""));
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } catch { bytes = null; }
    if (!bytes || !bytes.length) return { ok: false, code: "voice_failed", safeToRetry: false, detail: "the clip bytes did not decode - the text version is ready", voice: { code: "voice_failed", verified: false, detail: "clip bytes undecodable" } };
    /* arm the swap, and listen for the upload confirmation while the attempt runs */
    window.postMessage({ source: "magnet-voice-set", voice: { bytes, mime: String(v.mime || "audio/ogg"), name: String(v.name || "clip").slice(0, 40) } }, "*");
    let swappedResult = null;
    const onResult = (e) => { if (e.source === window && e.data && e.data.source === "magnet-voice-result") swappedResult = { ok: true, swapped: true }; };
    window.addEventListener("message", onResult);
    const disarm = () => { try { window.removeEventListener("message", onResult); window.postMessage({ source: "magnet-voice-set", voice: null }, "*"); } catch {} };

    const micLabel = (b) => ((b.getAttribute("aria-label") || "") + " " + (b.querySelector("svg[aria-label]")?.getAttribute("aria-label") || "")).trim();
    const sendable = (b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const findMic = () => [...document.querySelectorAll('div[role="button"], button')].filter((b) => /microphone|audio message|voice message|voice clip|audio clip/i.test(micLabel(b))).find(sendable);
    const findStop = () => [...document.querySelectorAll('div[role="button"], button')].filter((b) => { const l = micLabel(b); return /\bstop\b|end recording|done recording|stop recording/i.test(l) && !/cancel|delete|discard|close/i.test(l); }).find(sendable);
    const findSendBtn = () => [...document.querySelectorAll('div[role="button"], button')].filter((b) => { const l = (micLabel(b) + " " + (b.textContent || "").trim()); return /\bsend\b/i.test(l) && !/\bsent\b|\bsender\b|\bsenders\b/i.test(l); }).find(sendable);

    const gate = await preSendGate(task);
    if (!gate || ABORT) { disarm(); return { ok: false, code: "aborted", safeToRetry: true }; }
    say("pressing the mic to send the saved clip");
    const mic = await waitFor(findMic, 8000);
    if (!mic || ABORT) { disarm(); return { ok: false, code: "voice_no_mic", safeToRetry: false, detail: "no microphone button on the composer - the text version is ready", voice: { code: "voice_no_mic", verified: false, detail: "mic button not found" } }; }
    mic.click();
    await sleep(rand(1400, 2400));                      // a real, short recording happens first: it gets swapped at upload
    if (ABORT) { disarm(); try { findStop()?.click(); } catch {} return { ok: false, code: "aborted", safeToRetry: true }; }
    const stop = await waitFor(findStop, 3000);
    say("stopping the recording");
    if (stop) stop.click(); else mic.click();           // some layouts toggle the same button
    await sleep(rand(900, 1800));
    const sendBtn = await waitFor(findSendBtn, 6000);
    if (!sendBtn || ABORT) {
      /* the clip never became sendable: fail honestly, the text version is waiting on the server */
      disarm();
      const st = pageState(cfg);
      if (st === "blocked" || st === "checkpoint") return { ok: false, code: st };
      return { ok: false, code: "voice_failed", safeToRetry: false, detail: "the recording could not be sent - the text version is ready", voice: { code: "voice_failed", verified: false, detail: "no send button after recording" } };
    }
    say("sending the voice clip");
    sendBtn.click();
    await sleep(rand(1800, 3200));
    const st = pageState(cfg);
    if (st === "blocked" || st === "checkpoint") { disarm(); return { ok: false, code: st }; }
    const audioSeen = await waitFor(threadHasAudioBubble, 8000);
    disarm();
    if (swappedResult || audioSeen) {
      const how = swappedResult && audioSeen ? "uploaded and visible in the thread" : swappedResult ? "upload confirmed by the page" : "visible in the thread";
      say(`the clip is out (${how})`);
      return { ok: true, code: "voice_ok", detail: `voice clip sent (${how})`, threadIg: threadIdFromUrl(),
        voice: { code: "voice_ok", verified: true, detail: how } };
    }
    return { ok: true, code: "sent", detail: "voice note went out but could not be verified - flagged for review", threadIg: threadIdFromUrl(),
      voice: { code: "voice_sent_unverified", verified: false, detail: "no upload confirmation and no audio bubble seen" } };
  }

  /* ---------------- v7 feature 7: voice notes (best effort, honest fallback) ----------------
     When a task carries voice:true and the pref is on: record 2-4 s of real microphone audio with
     MediaRecorder and attach it through the composer's file-input door. Mic refused, MediaRecorder
     missing, or no drivable attachment flow -> the task reports "voice_unsupported" and the server
     falls back to the text DM. The whole attempt stays inside a ~28 s budget. */
  async function voicePrefOn() {
    try { const o = await chrome.storage.local.get({ prefs: {} }); return ((o && o.prefs) || {}).voiceNotes === "on"; } catch { return false; }
  }
  async function recordVoiceBlob(budgetMs) {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === "undefined") return null;
      const stream = await Promise.race([
        navigator.mediaDevices.getUserMedia({ audio: true }),
        sleep(Math.max(1500, budgetMs - 1500)).then(() => null)
      ]);
      if (!stream) return null;                                    // refused or timed out: honest fallback
      const chunks = [];
      const rec = new MediaRecorder(stream);
      const stopped = new Promise((res) => { rec.onstop = res; rec.onerror = res; });
      rec.ondataavailable = (ev) => { try { if (ev.data && ev.data.size) chunks.push(ev.data); } catch { /* a lost chunk is nothing */ } };
      rec.start();
      await sleep(rand(2000, 4000));                               // 2-4 seconds of real microphone audio
      try { rec.stop(); } catch { /* already stopped */ }
      await Promise.race([stopped, sleep(2000)]);
      try { for (const t of stream.getTracks()) t.stop(); } catch { /* best effort */ }
      if (!chunks.length) return null;
      return new Blob(chunks, { type: rec.mimeType || "audio/webm" });
    } catch { return null; }
  }
  async function trySendVoice(task, cfg, box, budgetMs) {
    const t0 = Date.now();
    say("recording a short voice note (a few seconds)");
    const blob = await recordVoiceBlob(budgetMs);
    if (ABORT) return { ok: false, code: "aborted", safeToRetry: true };
    if (!blob) return { ok: false, code: "voice_unsupported", safeToRetry: false, detail: "the microphone is unavailable or was refused - the server falls back to the text DM" };
    if (budgetMs - (Date.now() - t0) < 4000) return { ok: false, code: "voice_unsupported", safeToRetry: false, detail: "the voice note took too long to record - the server falls back to the text DM" };
    say("attaching the voice note");
    let input = null;
    try {
      const inputs = [...document.querySelectorAll('input[type="file"]')].filter((i) => { const r = i.getBoundingClientRect(); return r.width > 0 || r.height > 0 || i.closest('[role="dialog"], main, form'); });
      input = inputs.find((i) => /audio/i.test(i.accept || "")) || inputs[0] || null;
    } catch { /* the attachment door is best effort */ }
    if (!input) return { ok: false, code: "voice_unsupported", safeToRetry: false, detail: "no attachment door on the composer - the server falls back to the text DM" };
    try {
      const file = new File([blob], "voice-note.webm", { type: blob.type || "audio/webm" });
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    } catch { return { ok: false, code: "voice_unsupported", safeToRetry: false, detail: "the attachment flow could not be driven - the server falls back to the text DM" }; }
    const sendBtn = await waitFor(() => [...document.querySelectorAll('div[role="button"], button')].find((b) => {
      const lab = ((b.getAttribute("aria-label") || "") + " " + (b.textContent || "").trim());
      return /\bsend\b/i.test(lab) && !/\bsent\b|\bsender\b/i.test(lab);
    }), Math.min(8000, Math.max(1500, budgetMs - (Date.now() - t0))));
    const gate = await preSendGate(task);
    if (!gate || ABORT) return { ok: false, code: "aborted", safeToRetry: true };
    if (sendBtn) { say("sending the voice note"); sendBtn.click(); }
    else if (box) { for (const type of ["keydown", "keypress", "keyup"]) box.dispatchEvent(new KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true })); }
    else return { ok: false, code: "voice_unsupported", safeToRetry: false, detail: "no way to press send for the attachment - the server falls back to the text DM" };
    await sleep(rand(1500, 2600));
    const st = pageState(cfg);
    if (st === "blocked" || st === "checkpoint") return { ok: false, code: st };
    say("the voice note is out (best effort)");
    return { ok: true, code: "sent", detail: "voice note sent", threadIg: threadIdFromUrl() };
  }

  /* ---------------- v7 feature 19: lead post capture ----------------
     During profile visits (warm touches, VERIFY_FOLLOW, story_reply) the latest post's caption and
     canonical URL are read off the open post dialog and handed to the worker, which batches them
     to /ext/lead-posts (max 20 per call, once per profile per day). Only posts and reels are read -
     never stories, never DM content. */
  function captureLeadPost(username) {
    try {
      const scope = document.querySelector('[role="dialog"]') || document;
      const href = [...scope.querySelectorAll('a[href*="/p/"], a[href*="/reel/"], a[href*="/tv/"]')].map((a) => a.getAttribute("href") || "").find((h) => /\/(p|reel|tv)\/[A-Za-z0-9_-]+/.test(h));
      if (!href) return;
      const url = "https://www.instagram.com" + href.split("?")[0];
      const art = scope.querySelector("article") || scope;
      const stop = /^(like|comment|comments off|share|save|send|reply|follow|following|followed|message|more|see translation|view all \d+ comments?|original audio|\.+)$/i;
      const u = String(username || "").replace(/^@/, "").toLowerCase();
      let text = "";
      for (const el of art.querySelectorAll('div[dir="auto"], span[dir="auto"], h1')) {
        const t = (el.textContent || "").trim();
        if (!t || t.length < 3 || t.length > 2200) continue;
        if (el.querySelector('div[dir="auto"], span[dir="auto"]')) continue;      // leaf runs only, so nothing is read twice
        const low = t.toLowerCase();
        if (stop.test(low) || (u && low === u) || /^[\d,.]+[smhdw]?$/i.test(low) || /^\d+[\d,.]*\s*(likes?|comments?|views?)$/i.test(low) || /^view all/.test(low)) continue;
        text = t; break;
      }
      if (!text) return;
      chrome.runtime.sendMessage({ type: "LEAD_POST", username: String(username || "").replace(/^@/, ""), text: String(text).slice(0, 800), url }).catch(() => {});
    } catch { /* capture is best effort */ }
  }
  async function captureLeadPostOnProfile(username) {
    try {
      const post = [...document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')].find(inView) || document.querySelector('a[href*="/p/"]');
      if (!post) return;
      say("having a quick look at their latest post");
      post.click();
      await sleep(rand(2200, 3800));
      if (pageState({}) !== "ok") { await closePostDialog(); return; }
      captureLeadPost(username);
      await closePostDialog();
    } catch { /* capture is best effort */ }
  }


  /* ---------------- following (real accounts, real people) ----------------
     A real account follows people. followHere() presses the Follow button on the profile that is
     currently open and verifies the state flipped; runFollow() is one full profile visit.
     Private accounts flip the button to "Requested" instead of "Following" - that is a success
     (the request is out, DMs unlock when they accept), never a failure. */
  const FOLLOW_TXT = /^(follow|follow back)$/i, FOLLOWED_TXT = /^(following|requested)$/i;
  const headerBtn = (re) => [...document.querySelectorAll('header button, header div[role="button"]'), ...document.querySelectorAll('main button, main div[role="button"]')]
    .find((b) => re.test((b.textContent || "").trim()));
  function profileSignals() {
    const body = (document.body?.innerText || "").toLowerCase();
    return {
      isPrivate: body.includes("this account is private"),
      followsYou: body.includes("follows you"),   // v7: detected on profile visits, reported with the task result
      followState: headerBtn(FOLLOWED_TXT) ? (/requested/i.test(headerBtn(FOLLOWED_TXT).textContent) ? "requested" : "following") : headerBtn(FOLLOW_TXT) ? "none" : "unknown",
      hasMessageButton: !![...document.querySelectorAll('header div[role="button"], header button, main div[role="button"], main button')].find((b) => {
        const t = (b.textContent || "").trim(), a = (b.getAttribute("aria-label") || "").trim();
        return t === "Message" || /^message$/i.test(a);
      })
    };
  }
  async function followHere() {
    const btn = headerBtn(FOLLOW_TXT);
    if (!btn) {
      const f = headerBtn(FOLLOWED_TXT);
      if (f) return /requested/i.test(f.textContent) ? "already_requested" : "already_following";
      return "no_follow_button";
    }
    await sleep(rand(800, 2200));
    btn.click();
    const flipped = await waitFor(() => headerBtn(FOLLOWED_TXT), 12000);
    if (flipped) return /requested/i.test(flipped.textContent) ? "requested" : "followed";
    await sleep(rand(1500, 3200));
    return "follow_unconfirmed";
  }
  async function runFollow(task, cfg) {
    say(`visiting @${task.username || "the profile"} to follow`);
    await sleep(rand(2000, 4500));
    let st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
    dismissNags();
    window.scrollBy({ top: rand(120, 350), behavior: "smooth" }); await sleep(rand(1200, 2600));   // glance at the profile first
    const r = await followHere();
    if (r === "followed") { say(`followed @${task.username}`); return { ok: true, code: "sent", detail: "followed", followed: [task.username] }; }
    if (r === "requested") { say(`pressed Follow on @${task.username} - their account is private, so it became a follow request`); return { ok: true, code: "requested", detail: "follow request sent (private account)", followed: [] }; }
    if (r === "already_following") { say(`already following @${task.username}`); return { ok: true, code: "sent", detail: "already following", followed: [] }; }
    if (r === "already_requested") { say(`a follow request to @${task.username} was already pending`); return { ok: true, code: "already_requested", detail: "already requested", followed: [] }; }
    say(`could not follow @${task.username} (${r.replace(/_/g, " ")})`);
    return { ok: false, code: r, safeToRetry: r === "no_follow_button" };
  }

  /* ---------------- test bench: like one specific post, or a profile's latest post ----------------
     Opened straight onto the post (a /p/, /reel/ or /tv/ link) or onto the profile. Like it the way
     the warm-touch does, then verify Instagram actually flipped the state to Unlike. */
  async function likeOnOpenPost(cfg) {
    const S = sel(cfg);
    if ([...document.querySelectorAll('svg[aria-label="Unlike"]')].some((x) => x.closest('[role="dialog"], article, main'))) return { ok: true, code: "already_liked" };
    const svg = await waitFor(() => [...document.querySelectorAll(S.likeSvg)].find((x) => x.closest('[role="dialog"], article, main') && inView(x)), 8000);
    const btn = svg?.closest('[role="button"], button');
    if (!btn) return { ok: false, code: pageState(cfg) !== "ok" ? pageState(cfg) : "no_like_button" };
    say("pressing Like on the post");
    await sleep(rand(1200, 2800));
    btn.click();
    const done = await waitFor(() => [...document.querySelectorAll('svg[aria-label="Unlike"]')].some((x) => x.closest('[role="dialog"], article, main')), 6000);
    await sleep(rand(1200, 2600));
    return done ? { ok: true, code: "liked" } : { ok: false, code: "like_unconfirmed" };
  }
  async function runLike(task, cfg) {
    let st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
    dismissNags();
    const onPost = /\/(p|reel|tv)\//.test(location.pathname);
    if (onPost) {
      say("opened the post to like it");
      await sleep(rand(2000, 4200));
      const r = await likeOnOpenPost(cfg);
      say(r.ok ? (r.code === "already_liked" ? "this post was already liked" : "the post is liked now") : `could not like the post (${String(r.code).replace(/_/g, " ")})`);
      return r;
    }
    // A profile instead of a post link: open the latest post in the grid and like that one.
    say(`visiting @${task.username || "the profile"} to like their latest post`);
    await sleep(rand(2000, 4500));
    st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
    dismissNags();
    window.scrollBy({ top: rand(150, 450), behavior: "smooth" }); await sleep(rand(1200, 2600));   // glance at the profile first
    const post = await waitFor(() => [...document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')].find(inView), 8000);
    if (!post) { say("no post found on this profile to like"); return { ok: false, code: pageState(cfg) !== "ok" ? pageState(cfg) : "no_post_to_like" }; }
    post.click();
    await sleep(rand(2500, 4500));
    st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
    const r = await likeOnOpenPost(cfg);
    say(r.ok ? (r.code === "already_liked" ? "their latest post was already liked" : "their latest post is liked now") : `could not like the post (${String(r.code).replace(/_/g, " ")})`);
    const closeBtn = document.querySelector('[role="dialog"] [aria-label="Close"]');
    if (closeBtn) closeBtn.click(); else history.back();
    await sleep(rand(1000, 2200));
    return r;
  }

  /* ---------------- warm-touch before a cold opener: follow (optional), view their story, like 1-2 recent posts ---------------- */
  async function runTouch(task, cfg) {
    const S = sel(cfg);
    say(`opening @${task.username || "the lead"}'s profile to warm it up before the first message`);
    await sleep(rand(2500, 6000));
    let st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
    dismissNags();
    window.scrollBy({ top: rand(150, 400), behavior: "smooth" }); await sleep(rand(1500, 3500));
    const parts = [];
    // 0. when the campaign wants it, follow the lead, so the DM arrives from a familiar face
    if (task.payload?.followLead) {
      const fr = await followHere();
      if (fr === "followed") { parts.push("followed them"); say(`followed @${task.username} before the first message`); }
      else if (fr === "already_following") parts.push("already following them");
    }
    // 1. an active story ring around the profile picture
    const header = document.querySelector(S.profileHeader);
    const ring = header && [...header.querySelectorAll('[role="button"], canvas')].find((el) => /story/i.test(el.getAttribute("aria-label") || el.closest("[aria-label]")?.getAttribute("aria-label") || "") || el.tagName === "CANVAS");
    if (ring) {
      say(`watching @${task.username || "their"} story`);
      (ring.closest('[role="button"]') || ring).click();
      await sleep(rand(3500, 7000));                              // watch it for a few seconds like a person would
      st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
      const close = [...document.querySelectorAll('[aria-label="Close"], [role="button"][aria-label="Close"]')][0];
      if (close) close.click(); else history.back();
      await sleep(rand(800, 1800));
      if (!/\/stories\//.test(location.pathname)) parts.push("viewed their story");
    }
    // 2. like up to two recent posts in the grid
    const wantLikes = Math.max(0, Math.min(3, Math.round(Number(task.payload?.likes ?? 2))));
    for (let i = 0; i < wantLikes; i++) {
      if (ABORT || pageState(cfg) !== "ok") break;
      const post = [...document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')].find((a) => inView(a)) || document.querySelector('a[href*="/p/"]');
      if (!post) break;
      post.click(); await sleep(rand(2500, 5000));
      st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
      captureLeadPost(task.username);                              // v7 feature 19: the post dialog is open, read its caption
      const svg = [...document.querySelectorAll(S.likeSvg)].find((x) => x.closest('[role="dialog"], article, main') && inView(x));
      const btn = svg?.closest('[role="button"], button');
      if (!btn) { history.back(); await sleep(rand(800, 1600)); break; }
      say(`liking a recent post on their profile${i === 0 ? "" : ` (${i + 1})`}`);
      await sleep(rand(1500, 3500)); btn.click(); await sleep(rand(1500, 3000));
      parts.push(`liked a recent post${i === 0 ? "" : " (" + (i + 1) + ")"}`);
      st = pageState(cfg); if (st !== "ok") return { ok: false, code: st };
      const closeBtn = document.querySelector('[role="dialog"] [aria-label="Close"]'); if (closeBtn) closeBtn.click(); else history.back();
      await sleep(rand(1000, 2200));
    }
    if (!parts.length) return { ok: false, code: "no_story_or_post" };
    const detail = parts.join(", ");
    say(`warmed up @${task.username || "the lead"}: ${detail}`);
    return { ok: true, code: "sent", detail, followsYou: profileSignals().followsYou ? 1 : 0 };   // v7: followsYou read off the profile we are on
  }

  /* ---------------- v7.2: send confirmations only ----------------
     The inbox capture (threads, participants, message bodies, the REST self-heal, the screen
     reader sweep, the unread watch and the read-receipt ledger) is GONE: the extension no longer
     reads the Instagram inbox - inbound replies live 100% on InstantDM. What stays is the
     OUTBOUND piece: the page hook (injected.js) distils every DM-shaped response it sees, and
     the just-SENT message carries its item id. findSentMessageId matches our own task text
     against that memory-only buffer so a send report carries the Instagram message id - which is
     what lets InstantDM's own echo check recognise our later bubbles as ours (never a human
     takeover). The buffer stays in this tab's memory, is never reported anywhere, and is only
     ever matched against the text of the message this tab itself just sent. */
  const netMsgs = [];                                              // recent just-sent confirmations
  const findSentMessageId = (text) => {
    try {
      const n = norm(String(text || "")).slice(0, 80);
      if (!n) return "";
      const now = Date.now();
      for (let i = netMsgs.length - 1; i >= 0; i--) {
        const m = netMsgs[i];
        if (!m.itemId || now - m.at > 120_000) continue;
        if (norm(m.text).slice(0, 80) === n) return m.itemId;
      }
    } catch { /* best effort */ }
    return "";
  };
  window.addEventListener("message", (e) => {
    if (e.source !== window || !e.data || typeof e.data !== "object") return;
    if (e.data.source === "magnet-dm") {                           // just-sent confirmations from the page hook
      try {
        const msgs = Array.isArray(e.data.messages) ? e.data.messages : [];
        for (const m of msgs) {
          if (!m || !m.text) continue;
          if (m.itemId && netMsgs.some((x) => x.itemId === m.itemId)) continue;
          netMsgs.push({ itemId: String(m.itemId || ""), text: String(m.text), ts: Number(m.ts) || 0, at: Date.now() });
        }
        while (netMsgs.length > 200) netMsgs.shift();
      } catch { /* the confirmation buffer is best effort */ }
    }
  });
  const threadIdFromUrl = () => ((location.pathname.match(/\/direct\/t\/([^\/?#]+)/) || [])[1] || "");
  const MS = () => window.MagnetScreen || null;                    // selector library (the canary reads it)

  /* ---------------- v6.14.2: the task lock - the tab itself proves what it is doing ----------------
     The worker can die mid-task (Chrome suspends it), and the old recovery only saw a stale
     timestamp, so 90 seconds into a long human-paced typing session the scheduler declared the
     tab free and navigated it away - warm-up, then /direct/new, while the message was half typed.
     The tab holds the truth now: a task marks itself in sessionStorage (lives as long as the tab,
     survives a worker death), beats the worker every 15s (each beat also keeps the worker alive),
     and answers TASK_STATE to any dispatcher that is about to navigate here. Whatever way the task
     ends - success, failure, crash - the marker is cleared, so a stale lock can never wedge work. */
  let taskBeatTimer = null;
  const beginTask = (task) => {
    const startedAt = Date.now();
    const capMin = task.type === "warm" ? 45 : 20;                 // a warm-up legitimately runs long; nothing human runs longer
    const mark = { id: String(task.id || ""), type: task.type || "", startedAt, capMin, beat: startedAt };
    try { sessionStorage.setItem("__magnetTask", JSON.stringify(mark)); } catch { /* marker storage off: the lock just cannot prove itself here */ }
    chrome.runtime.sendMessage({ type: "TASK_HEARTBEAT", taskId: mark.id, start: startedAt }).catch(() => {});
    if (taskBeatTimer) clearInterval(taskBeatTimer);
    taskBeatTimer = setInterval(() => {
      try {
        const t = JSON.parse(sessionStorage.getItem("__magnetTask") || "null");
        if (!t) return;
        t.beat = Date.now();
        if (Date.now() - t.startedAt > t.capMin * 60_000) ABORT = true;   // safety valve: stop the task, never hold the tab hostage
        sessionStorage.setItem("__magnetTask", JSON.stringify(t));
        chrome.runtime.sendMessage({ type: "TASK_HEARTBEAT", taskId: t.id, start: t.startedAt }).catch(() => {});
      } catch { /* a dead interval tick is nothing */ }
    }, 15_000);
  };
  const endTask = (task) => {
    if (taskBeatTimer) { clearInterval(taskBeatTimer); taskBeatTimer = null; }
    try { sessionStorage.removeItem("__magnetTask"); } catch { /* already gone */ }
    chrome.runtime.sendMessage({ type: "TASK_HEARTBEAT", done: true, taskId: String(task.id || "") }).catch(() => {});
  };

  /* ---------------- messages from the background worker ---------------- */
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg.type === "PING") { reply({ ok: true }); return; }
    if (msg.type === "ABORT") { ABORT = true; reply({ ok: true }); return; }
    if (msg.type === "WHOAMI") { whoami().then((u) => reply({ username: u })); return true; }
    /* v7.2: READ_INBOX and OPEN_UNREAD are gone - the extension no longer reads the Instagram
       inbox and no badge watcher fires. Nothing else changed: sending, warm-up, warnings, the
       canary and the task lock all keep their handlers below. */
    if (msg.type === "VERIFY_FOLLOW") {
      // The truth check after an unconfirmed Follow: whatever the page says NOW is what happened.
      sleep(rand(1500, 3000)).then(async () => {
        const st = pageState(msg.config);
        const sig = st === "ok" ? profileSignals() : { followState: "unknown", isPrivate: false };
        /* v7 feature 19: while the profile is open, the latest post's caption and URL are fed to
           the worker (best effort; the worker dedupes one report per profile per day). */
        if (st === "ok") {
          try {
            const m = MS();
            const hv = m && m.ok ? ((m.headerUsername(document, sel(msg.config)) || {}).username || "") : "";
            await captureLeadPostOnProfile(hv);
          } catch { /* capture is best effort */ }
        }
        reply({ state: st === "ok" ? sig.followState : st, isPrivate: sig.isPrivate });
      });
      return true;
    }
    if (msg.type === "TASK_STATE") {                               // a dispatcher asks before navigating onto this tab
      let st = { running: false };
      try {
        const t = JSON.parse(sessionStorage.getItem("__magnetTask") || "null");
        if (t && Date.now() - t.beat < 45_000 && Date.now() - t.startedAt < (t.capMin || 45) * 60_000) st = { running: true, taskId: t.id, type: t.type, ageMs: Date.now() - t.startedAt };
      } catch { /* unreadable marker: treat as idle */ }
      reply(st);
      return;
    }
    if (msg.type === "DOM_CANARY") {                             // v7 feature 17: the selector self-test
      sleep(rand(2500, 4500)).then(() => reply(domCanary(msg.config)));
      return true;
    }
    if (msg.type === "RUN_TASK") {
      if (ROLE === "camp") return reply({ ok: false, code: "camp_readonly", error: "the camp tab never acts on anything" });   // presence only, by design
      ABORT = false;
      const { task, config } = msg;
      const run = task.type === "warm" ? runWarm : task.type === "touch" ? runTouch : task.type === "follow" ? runFollow : task.type === "like" ? runLike : task.type === "reply" ? runReply : task.type === "followup" ? runFollowup : task.type === "dm_new" ? runDMComposer : task.type === "dm_direct" ? runDMDirect : task.type === "harvest" ? runHarvest : task.type === "story_reply" ? runStoryReply : task.type === "comment" ? runComment : runDM;   // v7: story_reply + comment added before the dm fallback
      beginTask(task);
      const answer = (r) => { endTask(task); try { reply(r); } catch { /* the worker died before answering - the lock marker proved the task lived */ } };
      run(task, config).then((r) => answer(r && !r.ok && (r.code === "blocked" || r.code === "checkpoint") && lastWarning ? { ...r, trigger: lastWarning.trigger } : r))
        .catch((e) => answer({ ok: false, code: "error", error: String(e), safeToRetry: task.type === "warm" || task.type === "touch" || task.type === "follow" }));
      return true;
    }
  });

  /* ---------------- v7 feature 17: the selector canary ----------------
     A deliverability check with "dom_canary" among its kinds runs this self-test on the inbox
     page: readInboxRows returns rows, or findActionLabel works on an open chat. It rides the
     existing test result reporting as a per-check object. */
  function domCanary(cfg) {
    try {
      const S = sel(cfg);
      const m = MS();
      let rows = 0;
      if (m && m.ok) rows = m.readInboxRows(document, { sel: S, unreadOf: () => false }).rows.length;   // v7.2: the canary counts rows, it never reads conversations
      else rows = [...document.querySelectorAll(S.threadRow)].filter((r) => (r.innerText || "").trim() && r.querySelector(S.threadLink)).length;
      if (rows > 0) return { check: "dom_canary", ok: true, detail: `rows=${rows} selectors OK` };
      const art = document.querySelector(S.msgArticle);
      const labelOk = !!(art && m && m.ok && m.findActionLabel(art, S.msgActionWord));
      if (labelOk) return { check: "dom_canary", ok: true, detail: "rows=0 but the open-chat selector works - selectors OK" };
      return { check: "dom_canary", ok: false, detail: "rows=0 - Instagram markup changed?" };
    } catch (e) {
      return { check: "dom_canary", ok: false, detail: "rows=0 - Instagram markup changed? (" + String(e).slice(0, 60) + ")" };
    }
  }

  /* ---------------- passive watcher: reports a warning the moment it appears, even outside a task ---------------- */
  let lastReport = 0;
  function watch() {
    if (ABORT && Date.now() - lastReport < 60_000) return;
    const w = detectWarning(null);
    if (!w || Date.now() - lastReport < 60_000) return;
    lastReport = Date.now(); lastWarning = w; ABORT = true;
    chrome.runtime.sendMessage({ type: "IG_WARNING", trigger: w.trigger, matched: w.matched, url: location.href }).catch(() => {});
  }
  let watchTimer = null;
  new MutationObserver(() => { clearTimeout(watchTimer); watchTimer = setTimeout(watch, 400); }).observe(document.documentElement, { childList: true, subtree: true });
  setInterval(watch, 4000);                                          // also catches a change of address (/challenge/, /accounts/suspended/)
  watch();

  /* ---------------- v7 feature 16: the user-activity ping ----------------
     Passive listeners tell the worker a human is driving this tab, so it can hold the queue for a
     moment instead of acting while you are using the browser. Throttled to one ping per 2 s. Our
     own automation never pings: synthetic input is skipped, a running task's typing and scrolling
     are skipped via the task marker, and the helper tabs' self-scrolls are skipped by role. */
  let lastUserPing = 0;
  const userPing = (e) => {
    try {
      if (e && e.isTrusted === false) return;                    // our own synthetic input is not a human
      if (e && e.type === "scroll" && ROLE) return;              // the helper tabs scroll themselves
      try { if (sessionStorage.getItem("__magnetTask")) return; } catch { /* no marker storage */ }   // a running task's own typing and scrolling
      const n = Date.now();
      if (n - lastUserPing < 2000) return;
      lastUserPing = n;
      chrome.runtime.sendMessage({ type: "USER_ACTIVE" }).catch(() => {});
    } catch { /* the ping is best effort */ }
  };
  window.addEventListener("mousemove", userPing, { passive: true });
  window.addEventListener("keydown", userPing, { passive: true });
  window.addEventListener("scroll", userPing, { passive: true });

  /* ---------------- permanent-tab behaviour ---------------- */
  if (ROLE === "inbound") {
    /* v7.2: this tab no longer watches the inbox badge, opens no conversation and reports nothing -
       inbound replies live 100% on InstantDM. It stays open because it still HOSTS conversation
       work (follow-ups, live-chat-test replies) and the selector canary, and so the browser simply
       "has Instagram open" like a person does. */
  } else if (ROLE === "camp") {
    /* The camp tab is presence, not action: it sits in the inbox and every few minutes gives the
       list a small scroll, like a person who left the app open. It never clicks, never navigates,
       never sends, and refuses any task the worker might hand it by mistake. */
    setInterval(() => {
      if (document.hidden || !/direct/.test(location.pathname)) return;
      window.scrollBy({ top: rand(60, 220), behavior: "smooth" });
      if (Math.random() < 0.5) setTimeout(() => window.scrollBy({ top: -rand(40, 160), behavior: "smooth" }), rand(4000, 9000));
    }, rand(4, 7) * 60_000);
  } else if (ROLE === "warm") {
    /* Between warm-up sessions the warm tab stays open and breathes: a slow scroll now and then.
       The worker navigates it when a task runs; in between it just exists. */
    setInterval(() => {
      if (document.hidden || Math.random() < 0.6) return;
      window.scrollBy({ top: rand(120, 380), behavior: "smooth" });
    }, rand(8, 14) * 60_000);
  }
})();
