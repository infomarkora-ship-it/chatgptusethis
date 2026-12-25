/* ==================================================================
   Maison Setter v6.14.3 - THE SCREEN READER.
   ==================================================================
   For months the only way the bot could see a DM was by eavesdropping
   on Instagram's network traffic. When Instagram changed field names /
   moved the traffic, the bot went blind while the message text sat right
   there on the page. This module reads the PAGE itself:

   - an open chat at /direct/t/<id>/  -> the message bubbles (role="article"
     + aria-roledescription="message"), their text and their sender;
   - the inbox / requests lists       -> the conversation rows (id, name,
     last-message preview, unread flag);
   - the chat header                  -> the partner's @username.

   Rules this module lives by:
   - NO hashed class names. Only accessibility attributes (role,
     aria-roledescription, aria-label, dir="auto") and plain structure.
   - NO vision API, no screenshots, no server dependency.
   - Everything the page might render differently is configurable through
     the ONE selectors object (server Settings -> Selectors JSON), and the
     reader logs which selector/strategy worked so a layout change names
     itself in the diary.
   - This file is PURE: no chrome.* calls, so the same functions run in a
     jsdom test harness with a fake DOM built from the real page sample.
   ================================================================== */
(() => {
  const clean = (s) => String(s || "").replace(/[\u200e\u200f\u200b\uFEFF]/g, "").replace(/\s+/g, " ").trim();
  const normish = (s) => clean(s).toLowerCase();

  /* FNV-1a: the message-identity hash for the dedupe bookkeeping (short,
     stable, no crypto dependency). */
  const fnv = (s) => { let h = 2166136261; for (const c of String(s || "")) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; } return (h >>> 0).toString(36); };

  /* The screen selectors. content.js carries the SAME keys inside its ONE
     DEFAULT_SEL object (so the server's Selectors JSON overrides them);
     these fallbacks exist so this module also works standalone (tests). */
  const DEFAULT_SCREEN_SEL = {
    msgArticle: 'div[role="article"][aria-roledescription="message"]',  // one message bubble
    msgText: 'span[dir="auto"]',                                        // FIRST matching span inside a bubble holds the text
    msgActionWord: "message from ",                                     // substring of the hover action labels ("Reply to message from x")
    threadRow: 'div[role="row"]',                                       // one conversation row in the list
    threadLink: 'a[href^="/direct/t/"]',                                // the row's link into the chat
    headerLink: 'header a[href^="/"]'                                   // the chat header's profile link
  };

  const HEADER_DENY = /^(explore|reels|direct|accounts|p|reel|challenge|stories|your_profile|settings|terms|privacy|web)\/?$/;
  const USERNAME_HREF = /^\/([A-Za-z0-9._]{1,30})\/$/;

  /* ---------- pure text helpers (shared by rows and tests) ---------- */
  /* A row's trailing age looks like " · 2m", " · 3h", " · 12m", " · 1w". Display names can be
     anything, so only a dot-separated age-shaped tail is stripped - never a name-like word. */
  const AGE_TAIL = /(?:\s*·|\s*\|)?\s*\d+\s*(?:s|m|h|d|w|mo|y|sec|secs|min|mins|minute|minutes|hr|hrs|hour|hours|day|days|wk|wks|week|weeks|mon|month|months|yr|yrs|year|years)\s*$/i;
  const stripAge = (s) => { let out = clean(s); while (AGE_TAIL.test(out)) out = clean(out.replace(AGE_TAIL, "")); return out; };
  /* "You: " in front of the preview when the last message is mine. Also the "You sent" and
     "You replied to a message" shape Instagram uses for those variants. */
  const stripYouPrefix = (s) => clean(s).replace(/^you\s*sent\s*(a|an|[^:]*?)?\s*(typing|voice|video|photo)?\s*:?\s*/i, "").replace(/^you\s*replied[^:]*:\s*/i, "").replace(/^you:\s*/i, "");
  /* Row innerText -> { name, preview }. The layout is UNVERIFIED (the code logs raw rows for
     exactly this reason), so the parser is defensive: line 1 is the name, the preview is
     everything after it with ages and "You: " prefixes stripped, status lines removed. */
  function parseRowText(raw) {
    const lines = String(raw || "").split("\n").map(clean).filter(Boolean);
    if (!lines.length) return { name: "", preview: "" };
    let name = stripAge(lines[0]);
    const rest = lines.slice(1).filter((x) => !/^(verified|active now|active \d+[mhd]|·|\d+ new)$/i.test(x));
    let preview = stripAge(stripYouPrefix(rest.join(" ")));
    if (!rest.length && /\s·\s/.test(lines[0])) {                 // flattened layout: "Name · 2m\n..." -> the name line carried the age only
      const parts = lines[0].split(/\s·\s/); name = stripAge(parts[0]);
    }
    return { name, preview };
  }
  const normPreview = (s) => normish(stripAge(stripYouPrefix(s)));

  /* ---------- geometry (patchable in tests; jsdom has no layout) ---------- */
  const rectOf = (el) => { try { return el.getBoundingClientRect(); } catch { return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }; } };

  /* ---------- open chat (/direct/t/<id>/) ---------- */

  /* The hover action labels ("React to message from x", "Reply to message from x", "See more
     options for message from x") name the message's SENDER. They are siblings/ancestors of the
     bubble, not children, so the label is searched in the bubble first and then in the nearest
     ancestor that contains one. Returns { label, el } or null. */
  function findActionLabel(root, word) {
    if (!root) return null;
    const needle = normish(word || DEFAULT_SCREEN_SEL.msgActionWord);
    const cands = root.querySelectorAll("[aria-label]");
    for (const el of cands) {
      const lbl = el.getAttribute("aria-label") || "";
      if (normish(lbl).includes(needle)) return { label: lbl, el };
    }
    return null;
  }
  function usernameFromLabel(label) {
    const m = normish(label).match(/message from\s+(.+?)\.?$/);
    if (!m) return null;
    let u = clean(m[1]).replace(/\.+$/, "");
    if (!u || /\s/.test(u) || u === "the last message") return null;   // a sentence, not a handle
    return u;
  }
  function labelHost(article, word) {
    if (findActionLabel(article, word)) return article;
    let el = article.parentElement;
    for (let i = 0; el && i < 8 && el !== document.body; i++, el = el.parentElement)
      if (findActionLabel(el, word)) return el;
    return article;
  }

  /* One bubble's text: the FIRST span[dir="auto"] that has text. The sample proves the text is
     wrapped twice (span[dir=auto] containing a div[dir=auto]) - reading only spans means the
     body is read EXACTLY ONCE, never doubled. Spans inside buttons (reaction pills etc.) are
     skipped, and a span with no text is passed over, so a message with decorations still
     yields its body. If a bubble carries NO span at all (the incoming shape was NOT verified
     against the sample), the DEEPEST div[dir="auto"] with text is read instead - deepest, never
     both layers, so the exactly-once rule survives the fallback too. */
  function textOfArticle(article, sel) {
    const spans = article.querySelectorAll(sel.msgText);
    for (const sp of spans) {
      if (sp.closest('[role="button"], [aria-label]')) continue;
      const t = clean(sp.textContent);
      if (t) return t;
    }
    const divs = [...article.querySelectorAll('div[dir="auto"]')].filter((d) => !d.closest('[role="button"], [aria-label]') && clean(d.textContent) && ![...d.querySelectorAll('div[dir="auto"]')].some((x) => clean(x.textContent)));
    for (const d of divs) { const t = clean(d.textContent); if (t) return t; }
    return "";
  }

  /* Sender: username from the action labels when present; otherwise the left/right position of
     the bubble (right = me, left = them) - and the fallback is LOGGED, never silent. */
  function senderOf(article, sel, mine, log) {
    const host = labelHost(article, sel.msgActionWord);
    const found = findActionLabel(host, sel.msgActionWord);
    if (found) {
      const u = usernameFromLabel(found.label);
      if (u) {
        if (!mine) return { from: null, username: u, via: "label" };
        return { from: u === mine ? "me" : "them", username: u, via: "label" };
      }
    }
    // position fallback: the bubble's center vs the center of its container row
    const a = rectOf(article); const p = rectOf(article.parentElement || article);
    const rightSide = (a.left + a.right) / 2 > (p.left + p.right) / 2;
    log(`sender label missing (English aria-labels not found?) - used the left/right position fallback for a message${mine ? "" : " (own handle unknown too)"}`);
    return { from: rightSide ? "me" : "them", username: null, via: "position" };
  }

  /* Scroll the conversation to the bottom so the newest ~20 bubbles are on screen. The chat's
     scroll container is the nearest ancestor of the last bubble that actually scrolls. */
  function scrollChatToBottom(doc, sel) {
    const s = { ...DEFAULT_SCREEN_SEL, ...(sel || {}) };
    const arts = doc.querySelectorAll(s.msgArticle);
    const last = arts[arts.length - 1];
    if (!last) return null;
    let el = last.parentElement, container = null;
    for (let i = 0; el && i < 10 && el !== doc.body; i++, el = el.parentElement) {
      if (el.scrollHeight > el.clientHeight + 4) { container = el; break; }
    }
    try { if (container) { container.scrollTop = container.scrollHeight; return container; } } catch { /* keep the natural position */ }
    try { last.scrollIntoView({ block: "end" }); } catch { /* not implemented everywhere */ }
    return null;
  }

  /* Read an OPEN chat. Returns { messages: [{ from, text, username, via }], mediaSkipped,
     fallbackUsed, articles }. Order = on-screen order (oldest first). Media / sticker / voice
     bubbles (no text span) are skipped but COUNTED, so the diary can say so honestly. */
  function readOpenChat(doc, opts = {}) {
    const sel = { ...DEFAULT_SCREEN_SEL, ...(opts.sel || {}) };
    const log = opts.log || (() => {});
    const mine = normish(opts.expected);
    const max = Math.max(1, Math.min(40, opts.maxMessages || 20));
    const articles = [...doc.querySelectorAll(sel.msgArticle)];
    const windowed = articles.slice(-max);
    const messages = [];
    let mediaSkipped = 0, fallbackUsed = false;
    for (const art of windowed) {
      const text = textOfArticle(art, sel);
      if (!text) { mediaSkipped++; continue; }                      // image / sticker / voice / shared post
      const s = senderOf(art, sel, mine, log);
      if (s.via === "position") fallbackUsed = true;
      messages.push({ from: s.from, text, username: s.username, via: s.via });
    }
    if (mediaSkipped) log(`${mediaSkipped} bubble${mediaSkipped === 1 ? "" : "s"} had no text (media, sticker or voice note) and ${mediaSkipped === 1 ? "was" : "were"} skipped`);
    return { messages, mediaSkipped, fallbackUsed, articles: articles.length };
  }

  /* The chat header's @username: the profile link in the header. Selector + shape are
     UNVERIFIED, so several strategies run in order and the winner is logged. */
  function headerUsername(doc, sel, log) {
    const s = { ...DEFAULT_SCREEN_SEL, ...(sel || {}) };
    const log2 = log || (() => {});
    const tryLink = (el, via) => {
      if (!el) return null;
      const href = el.getAttribute("href") || "";
      const m = href.match(USERNAME_HREF);
      if (!m || HEADER_DENY.test(m[1].toLowerCase())) return null;
      log2(`chat header username @${m[1].toLowerCase()} via ${via}`);
      return { username: m[1].toLowerCase(), via };
    };
    // 1. the header's own profile link
    let r = tryLink(doc.querySelector(s.headerLink), "header profile link");
    if (r) return r;
    // 2. any username-shaped link near the top of the page (the header bar), skipping nav routes
    const cands = [...doc.querySelectorAll('a[href^="/"]')]
      .filter((a) => { const rc = rectOf(a); return rc.top >= 0 && rc.top < 160; });
    for (const a of cands) { r = tryLink(a, "top-of-page profile link"); if (r) return r; }
    log2("chat header showed no @username link - falling back to the known name for this thread");
    return null;
  }

  /* ---------- inbox / requests list ---------- */

  /* v7 feature 10: the "Seen" marker. Instagram writes "Seen" (sometimes "Seen · 2m") as its own
     line inside a conversation row when the other person has seen our last message. Only a line
     of its own counts - the word "seen" inside a message preview must never match. */
  const SEEN_LINE = /^\s*seen\s*(·.*)?$/i;
  function rowSeenFlag(raw) {
    try { return String(raw || "").split("\n").some((l) => SEEN_LINE.test(l.trim())); } catch { return false; }
  }

  /* Read the conversation rows on the list page. Unread detection is injected (content.js's
     rowUnread - blue dot / bold / badge), so this module stays layout-honest. Returns the rows
     plus the RAW innerText of the first 3 rows for the debug dump. v7 adds the seen flag. */
  function readInboxRows(doc, opts = {}) {
    const sel = { ...DEFAULT_SCREEN_SEL, ...(opts.sel || {}) };
    const unreadOf = opts.unreadOf || (() => false);
    const out = [];
    for (const row of doc.querySelectorAll(sel.threadRow)) {
      const raw = row.innerText || row.textContent || "";
      if (!clean(raw)) continue;
      const link = row.querySelector(sel.threadLink);
      if (!link) continue;
      const href = link.getAttribute("href") || "";
      const tid = ((href.match(/\/direct\/t\/([^\/?#]+)/) || [])[1]) || "";
      if (!tid) continue;
      const p = parseRowText(raw);
      out.push({ tid, name: p.name, preview: p.preview, unread: !!unreadOf(row), seen: rowSeenFlag(raw), el: row });
    }
    return { rows: out, raw: out.slice(0, 3).map((r) => (r.el.innerText || r.el.textContent || "").trim()) };
  }

  /* ---------- dedupe bookkeeping (pure, persisted by content.js) ----------
     The screen has NO timestamps, but the server dedupes inbound by ts
     (ts > last_inbound_ts). So the reader keeps its own ledger: per thread,
     how many times each message text (by hash) has already been seen, and
     only NEW occurrences are reported - stamped with the time they were
     FIRST seen, never re-stamped.

     fresh thread  -> only the trailing run of consecutive "them" messages is
                      reported (an unread badge means they spoke last); the
                      rest of the visible history is marked seen.
     known thread  -> per text, (onScreen - alreadySeen) newest occurrences
                      are reported.
     In both cases the ledger ends up holding the full on-screen counts. */
  function planReports(messages, prev, opts = {}) {
    const occ = new Map();
    for (const m of messages) { const h = fnv(normish(m.text)); occ.set(h, (occ.get(h) || 0) + 1); }
    const seen = (prev && prev.msgs) || {};
    const nowMs = opts.now || Date.now();
    const ts0 = Math.floor(nowMs / 1000);
    const report = [];
    if (opts.fresh) {
      let i = messages.length - 1;
      while (i >= 0 && messages[i].from === "them") i--;
      for (const m of messages.slice(i + 1)) if (m.from === "them") report.push({ from: "them", text: m.text, ts: ts0 });
    } else {
      for (const [h, n] of occ) {
        const prevN = seen[h] || 0;
        let toTake = n - prevN;
        for (let i = messages.length - 1; i >= 0 && toTake > 0; i--)
          if (fnv(normish(messages[i].text)) === h) { report.unshift({ from: messages[i].from, text: messages[i].text, ts: ts0 }); toTake--; }
      }
    }
    const msgs = {};
    for (const [h, n] of occ) msgs[h] = Math.max(n, seen[h] || 0);
    if (prev && prev.msgs) for (const [h, n] of Object.entries(prev.msgs)) if (!(h in msgs)) msgs[h] = n;  // older texts scrolled off screen: never forget them
    return { report, msgs, newThem: report.filter((r) => r.from === "them").length };
  }

  const api = { ok: true, fnv, clean, normish, parseRowText, stripAge, stripYouPrefix, normPreview, readOpenChat, readInboxRows, rowSeenFlag, headerUsername, scrollChatToBottom, planReports, textOfArticle, senderOf, usernameFromLabel, findActionLabel, DEFAULT_SCREEN_SEL };
  (typeof window !== "undefined" ? window : globalThis).MagnetScreen = api;
})();
