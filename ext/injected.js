// Runs in the page's own JS world. v7.2: SEND CONFIRMATIONS ONLY.
// The extension no longer reads the Instagram inbox (inbound replies live 100% on InstantDM), so
// the old inbox forwarding is gone: no raw JSON relay, no replay buffer, no dashboard capture
// patterns, no WebSocket sniffing, no thread/participant distillation. What remains is one thing
// the OUTBOUND side needs: when this tab sends a DM, Instagram's send response carries the new
// message's item id. The hook distils just that (id + text + timestamp of message-shaped items)
// and posts it as source "magnet-dm"; content.js matches its own just-sent text against it, so a
// send report carries the Instagram message id. That id is what lets InstantDM's own echo check
// recognise our later bubbles as ours - never a human takeover. Nothing here reads conversations
// or reports anyone else's messages anywhere.
(() => {
  if (window.__magnetHooked) return;
  window.__magnetHooked = true;
  const BASE = /\/api\/|\/graphql|\/direct\/|\/ds_|doc_id=|query_hash=|web_profile_info|direct_v2/;
  const want = (url) => BASE.test(String(url || ""));
  const MAX_BODY = 6e6;
  const parseBody = (text) => {
    if (!text || text.length > MAX_BODY) return null;
    let t = String(text).replace(/^\uFEFF/, "").trim();
    if (t.startsWith("for (;;);")) t = t.slice(9).trim();
    if (!t || !/^[[{]/.test(t)) return null;
    try { return JSON.parse(t); } catch { return null; }
  };
  const DM_ENUMS = new Set(["text", "link", "media", "raven", "reaction", "animated_media", "like", "share", "profile", "video_call", "voice_media", "story_share", "reel_share"]);
  const dmTextOf = (o) => {
    if (!o || typeof o !== "object") return "";
    for (const k of ["text", "text_body", "message", "body", "content"]) {
      const x = o[k];
      if (typeof x === "string" && x.trim() && !DM_ENUMS.has(x.trim().toLowerCase()) && x.length <= 2000) return x.trim();
    }
    return "";
  };
  const dmTsOf = (v) => {
    if (typeof v === "string" && !/^[0-9]+$/.test(v.trim())) { const d = Date.parse(v); return Number.isFinite(d) ? Math.floor(d / 1000) : 0; }
    let n = Number(v); if (!n || !Number.isFinite(n)) return 0;
    if (n >= 1e17) n /= 1e9; else if (n >= 1e15) n /= 1e6; else if (n >= 1e12) n /= 1e3;
    return Math.floor(n);
  };
  function extractSent(json) {
    const messages = [], seen = new Set();
    let count = 0;
    const walk = (node, depth) => {
      if (!node || typeof node !== "object" || depth > 10 || count > 4000) return;
      count++;
      if (Array.isArray(node)) { for (const x of node.slice(0, 300)) walk(x, depth + 1); return; }
      const txt = dmTextOf(node), ts = dmTsOf(node.timestamp ?? node.ts ?? node.created_at);
      const itemId = node.item_id != null ? String(node.item_id) : (typeof node.id === "string" && /^[0-9]+$/.test(node.id)) ? node.id : node.message_id != null ? String(node.message_id) : "";
      if (txt && ts > 0 && itemId && !seen.has("m" + itemId)) {
        seen.add("m" + itemId);
        messages.push({ itemId, text: txt.slice(0, 500), ts });
      }
      for (const k of Object.keys(node).slice(0, 80)) walk(node[k], depth + 1);
    };
    try { walk(json, 0); } catch { /* best effort */ }
    return messages;
  }
  const forward = (url, text) => {
    url = String(url || "");
    if (!text || text.length > MAX_BODY) return;
    if (!want(url)) return;
    const json = parseBody(text);
    if (!json) return;
    try {
      const msgs = extractSent(json);
      if (msgs.length) window.postMessage({ source: "magnet-dm", url, messages: msgs }, "*");
    } catch { /* best effort */ }
  };
  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);
    try {
      const url = typeof args[0] === "string" ? args[0] : args[0]?.url || "";
      if (want(String(url))) res.clone().text().then((t) => forward(url, t)).catch(() => {});
    } catch {}
    return res;
  };
  const dec = new TextDecoder("utf-8", { fatal: false });
  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, url, ...rest) {
    this.addEventListener("load", () => {
      try {
        const rt = this.responseType, u = String(url);
        if (!rt || rt === "text") forward(u, this.responseText);
        else if (rt === "json") forward(u, JSON.stringify(this.response));
        else if (rt === "blob" && this.response && this.response.size <= MAX_BODY) this.response.text().then((t) => forward(u, t)).catch(() => {});
        else if (rt === "arraybuffer" && this.response && this.response.byteLength <= MAX_BODY) forward(u, dec.decode(this.response));
      } catch {}
    });
    return origOpen.call(this, m, url, ...rest);
  };
})();

/* v5.1: THE VOICE CLIP SWAP. When the extension runs a voice task it arms a clip here (magnet-voice-set),
   clicks Instagram's mic so a real short recording starts, then stops it and presses send. At the
   moment Instagram packages the upload, any audio blob it hands to FormData (or sends as a raw
   audio body) is replaced with the saved clip: Instagram uploads the operator's recording, not the
   few seconds of room tone the browser captured. A swapped upload reports itself on
   magnet-voice-result so the extension can honestly verify "the clip left the composer" even when
   the thread DOM cannot be read. Every hook is guarded: without an armed clip the page behaves
   exactly as Instagram built it. */
(() => {
  if (window.__magnetVoiceHooked) return;
  window.__magnetVoiceHooked = true;
  let VOICE = null;                                     // {bytes: Uint8Array, mime, name} while a voice task runs
  window.addEventListener("message", (e) => {
    if (e.source !== window || !e.data || e.data.source !== "magnet-voice-set") return;
    try {
      const v = e.data.voice;
      if (v && v.bytes) {
        const bytes = v.bytes instanceof Uint8Array ? v.bytes : new Uint8Array(v.bytes);
        VOICE = { bytes, mime: String(v.mime || "audio/ogg"), name: String(v.name || "voice-note").replace(/[^\w.-]/g, "_").slice(0, 60), base: window.__msVoiceSwapped || 0 };
      } else VOICE = null;
    } catch { VOICE = null; }
  });
  const swapBlob = (blob) => {
    try {
      if (!VOICE || !(blob instanceof Blob) || !/^audio\//i.test(blob.type || "")) return null;
      const f = new File([new Blob([VOICE.bytes], { type: VOICE.mime })], VOICE.name + (VOICE.mime.includes("ogg") ? ".ogg" : VOICE.mime.includes("webm") ? ".webm" : VOICE.mime.includes("mp4") || VOICE.mime.includes("m4a") ? ".m4a" : ".audio"), { type: VOICE.mime, lastModified: Date.now() });
      window.__msVoiceSwapped = (window.__msVoiceSwapped || 0) + 1;
      return f;
    } catch { return null; }
  };
  const reportIfSwapped = (ok) => {
    try {
      if (VOICE && (window.__msVoiceSwapped || 0) > (VOICE.base || 0) && ok !== false) window.postMessage({ source: "magnet-voice-result", ok: true, swapped: true }, "*");
    } catch { /* reporting is best effort */ }
  };
  const origAppend = FormData.prototype.append;
  FormData.prototype.append = function (name, value, ...rest) {
    const f = swapBlob(value);
    if (f) return rest.length ? origAppend.call(this, name, f, rest[0]) : origAppend.call(this, name, f);
    return origAppend.call(this, name, value, ...rest);
  };
  const origFetch = window.fetch;
  window.fetch = function (...args) {
    try {
      if (VOICE && args[1] && args[1].body instanceof Blob && /^audio\//i.test(args[1].body.type || "")) {
        args[1] = { ...args[1], body: swapBlob(args[1].body) || args[1].body };
      }
    } catch { /* a raw-body swap is best effort */ }
    const out = origFetch.apply(this, args);
    if (out instanceof Promise) out.then((r) => reportIfSwapped(r ? !(r.ok === false) : true)).catch(() => {});
    else reportIfSwapped(out ? !(out.ok === false) : true);
    return out;
  };
  const origXSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (body) {
    try { if (VOICE && body instanceof Blob && /^audio\//i.test(body.type || "")) { const f = swapBlob(body); if (f) body = f; } } catch { /* best effort */ }
    this.addEventListener("load", () => { try { reportIfSwapped(this.status >= 200 && this.status < 300); } catch {} });
    return origXSend.call(this, body);
  };
})();
