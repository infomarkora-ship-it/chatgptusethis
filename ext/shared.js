/* Shared by background.js (importScripts) and popup.html (script tag). */
const Shared = (() => {
  const DEFAULT_PREFS = {
    startHour: 9,        // local time the sending window opens
    endHour: 20,         // local time the sending window closes
    maxDmsPerDay: 20,    // local ceiling on cold DMs + follow-ups from this browser (the server's cap still applies)
    maxPerHour: 3,       // local ceiling per rolling hour - a real person never fires a burst of messages
    replyDelayMin: 5,    // minutes to wait before answering someone who replied
    replyDelayMax: 30,
    warmJitterMin: 20,   // warm-up sessions start up to this many minutes later than scheduled
    minGapMin: 4,        // minimum minutes between two outbound DMs
    maxGapMin: 11,
    permanentTabs: true, // v6.12: keep the three helper tabs open (inbox duty, warm-up, camp)
    typeRealism: "on",   // v7: content.js types with variable speed and self-corrected typos ("off" keeps the classic typing)
    voiceNotes: "off",   // v7: experimental voice-note sends; the mic permission is asked once from the popup
    userDeferral: "on"   // v7: hold the campaign queue for ~45 s while the user is using the browser
  };
  const QUARANTINE_HOURS = 48;

  const dayKey = (d = new Date()) => d.toLocaleDateString("en-CA");

  // The window shifts a little every day (0-39 min at each end) so it never lines up to the same minute.
  function windowBounds(p, d = new Date()) {
    let h = 0;
    for (const c of dayKey(d)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return { start: p.startHour * 60 + (h % 40), end: p.endHour * 60 - ((h >>> 8) % 40) };
  }
  const inWindow = (p, d = new Date()) => { const m = d.getHours() * 60 + d.getMinutes(), b = windowBounds(p, d); return m >= b.start && m < b.end; };
  const fmtMin = (m) => { const d = new Date(); d.setHours(Math.floor(m / 60), m % 60, 0, 0); return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); };
  const toMs = (v) => { const n = Number(v); if (!n) return 0; return n < 1e12 ? n * 1000 : n; };

  // Pairing code: "ms1." (or legacy "me1.") + base64url(JSON {s: serverUrl, t: token}). The dashboard generates it.
  function parsePairing(v) {
    v = (v || "").trim();
    const i = v.startsWith("ms1.") ? 4 : v.startsWith("me1.") ? 4 : -1;
    if (i < 0) return null;
    try {
      const j = JSON.parse(atob(v.slice(i).replace(/-/g, "+").replace(/_/g, "/")));
      const server = j.s || j.server, token = j.t || j.token;
      return server && token ? { server, token } : null;
    } catch { return null; }
  }
  const ago = (ms) => { if (!ms) return "never"; const s = Math.round((Date.now() - ms) / 1000); return s < 5 ? "just now" : s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`; };

  // FNV-1a, identical to screen.js's message hash. The popup and the background use it for the
  // IP guard's public-IP fingerprint (v7 feature 9).
  const fnv = (s) => { let h = 2166136261; for (const c of String(s || "")) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; } return (h >>> 0).toString(36); };

  return { DEFAULT_PREFS, QUARANTINE_HOURS, dayKey, windowBounds, inWindow, fmtMin, toMs, parsePairing, ago, fnv };
})();
