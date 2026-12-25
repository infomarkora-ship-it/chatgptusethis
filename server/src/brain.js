/* The company brain and the layered knowledge base.
   Three layers feed every prompt that talks to a lead:
     1. the built-in playbook (src/playbook.js): always on, ships with the app
     2. the global company knowledge (one per workspace, edited on the "Knowledge & script" page)
     3. per-campaign knowledge + script (onboarding slide "Business context & knowledge")
   On top sits the company brain: the structured profile the 8-question AI interview produces
   and the operator approves. Everything here is plain text in, plain text out; nothing in this
   file calls the model. */
const { j, str, noEmDash, num, clamp, lc } = require("./util");

const KB_FIELDS = ["overview", "faqs", "pricing", "objections", "policies", "proof", "script", "extra"];
const BRAIN_FIELDS = ["company", "market", "offer", "pricingApproach", "differentiators", "proof", "tone", "doNotSay", "bookingProcess"];
const ICP_FIELDS = ["industries", "businessTypes", "size", "geography", "decisionMakers", "needs", "painPoints", "positiveSignals", "excludedIndustries", "excludedTypes"];
const KB_MAX = { overview: 2000, faqs: 4000, pricing: 2000, objections: 4000, policies: 2000, proof: 3000, script: 6000, extra: 3000 };
const BRAIN_MAX = 900;

function createBrain(ctx) {
  const { db } = ctx;
  const KEY = "company_kb";
  const empty = () => Object.fromEntries(KB_FIELDS.map((f) => [f, ""]));

  const getGlobal = () => {
    const out = empty(), v = db.setting(KEY, null);
    if (v && typeof v === "object" && !Array.isArray(v)) for (const f of KB_FIELDS) out[f] = str(v[f] || "", KB_MAX[f]);
    return out;
  };
  const saveGlobal = (k) => {
    const out = empty();
    if (k && typeof k === "object" && !Array.isArray(k)) for (const f of KB_FIELDS) out[f] = noEmDash(str(k[f] || "", KB_MAX[f]));
    db.setSetting(KEY, out);
    bumpRev();                                            // v5: KB content changed, drop the chunk cache
    return out;
  };
  const hasGlobal = () => KB_FIELDS.some((f) => getGlobal()[f]);

  const onboardingData = (clientId) => {
    if (!clientId) return {};
    const r = db.get("SELECT data FROM onboarding WHERE client_id = ?", clientId);
    return j(r?.data, {});
  };
  /* The campaign's own layer: the onboarding "knowledge" section plus the script field. */
  const campaignKB = (clientId) => {
    const k = onboardingData(clientId).knowledge || {};
    const o = k && typeof k === "object" && !Array.isArray(k) ? k : {};
    return { faqs: str(o.faqs || "", KB_MAX.faqs), objections: str(o.objections || "", KB_MAX.objections), caseStudies: str(o.caseStudies || "", KB_MAX.proof),
      policies: str(o.policies || "", KB_MAX.policies), reference: str(o.reference || "", KB_MAX.extra), script: str(o.script || "", KB_MAX.script) };
  };
  /* The approved company brain (interview output). */
  const brainOf = (clientId) => {
    const b = onboardingData(clientId).brain;
    return b && typeof b === "object" && !Array.isArray(b) ? b : {};
  };
  const brainBlock = (clientId) => {
    const b = brainOf(clientId);
    const rows = BRAIN_FIELDS.map((f) => (b[f] ? `${f}: ${noEmDash(str(b[f], BRAIN_MAX))}` : "")).filter(Boolean);
    return rows.join("\n");
  };
  const kbBlock = (clientId) => {
    const g = getGlobal(), c = clientId ? campaignKB(clientId) : null;
    const sec = (label, v) => (v && String(v).trim() ? `## ${label}\n${noEmDash(str(v, 8000).trim())}` : "");
    const gRows = [sec("Company overview (global)", g.overview), sec("FAQs (global)", g.faqs), sec("Pricing guidance (global)", g.pricing),
      sec("Objection notes (global)", g.objections), sec("Policies (global)", g.policies), sec("Proof and results (global)", g.proof),
      sec("Script (global)", g.script), sec("Extra notes (global)", g.extra)].filter(Boolean);
    const cRows = c ? [sec("Campaign FAQs", c.faqs), sec("Campaign objection notes", c.objections), sec("Campaign proof and case studies", c.caseStudies),
      sec("Campaign policies", c.policies), sec("Campaign reference", c.reference), sec("Campaign script", c.script)].filter(Boolean) : [];
    const body = [...gRows, ...cRows].join("\n\n");
    return body || "(none provided yet: never invent facts, pivot to the call instead)";
  };
  /* ---------- v5: chunked KB retrieval for long knowledge ----------
     Small KBs keep the old full-block behavior byte for byte. When the combined block gets long and a
     conversation is available, contextBlocks retrieves only the chunks that matter (word-overlap
     scoring, words of 3+ letters), each emitted under its layer title as provenance. Chunks are
     cached per campaign and rebuilt whenever the kb_rev setting moves.
     v5.1 retrieval fix: raw word overlap alone let the pricing chunk fall out of the prompt when a
     lead asked "how much" (both words were too common to score). Three additive guarantees now hold
     on every retrieved prompt: (1) CRITICAL chunks (pricing, policies, booking, hours, location)
     always ride along no matter what the query is, (2) money words in the query boost pricing
     chunks to the top, (3) a knowledge base that fits inside the retrieval budget is never cut up
     at all: the full block goes out exactly as before. */
  const CHUNK_CHARS = 400;
  const KB_FULL_BUDGET = 6000;                         // at or under this many chars the whole KB is sent
  const RETRIEVE_BUDGET = 6000;                        // retrieved blocks never get longer than this either
  const STOP = new Set(("the and you your yours for are was were has have had this that with from they them their there here " +
    "will would can could should shall our ours about into over under than then when where why how what which who whom whose " +
    "much many any all not but its just only also very more most some such because while again once during before after above below " +
    "between both each few other own same too yes okay ok hey hello hi thanks thank please one two get got getting got does doing done").split(" "));
  const MONEY_RE = /\b(price|prices|pricing|cost|costs|rate|rates|fee|fees|charge|charges|package|packages|quote|budget|pay|payment|deposit|expensive|cheap|discount|trial|afford|instal?lment|down\s?payment)\b|how much|how many|\$|\b€|\b£/i;
  const CRITICAL_TITLE_RE = /\b(pricing|price|prices|cost|fee|fees|package|packages|rate|rates|quote|polic(?:y|ies)|refund|cancel|cancellation|booking|book|appointment|hours|location|address|schedule|availability|script)\b/i;
  const kbChunks = new Map();                          // "clientId:rev" -> [{title, text}]
  const revOf = () => Number(db.setting("kb_rev", 0)) || 0;
  const bumpRev = () => db.setSetting("kb_rev", revOf() + 1);   // call wherever KB content is written
  const words3 = (s) => lc(s).replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w.length >= 3);
  const qwOf = (s) => { const w = words3(s); return { set: new Set(w), money: MONEY_RE.test(s) }; };
  function chunkText(text) {
    const parts = String(text || "").replace(/\s+/g, " ").split(/(?<=[.!?])\s+/).filter(Boolean), out = [];
    let cur = "";
    for (const s of parts) {
      if (cur && (cur + " " + s).length > CHUNK_CHARS) { out.push(cur); cur = s; } else cur = cur ? cur + " " + s : s;
      while (cur.length > CHUNK_CHARS * 1.6) { out.push(cur.slice(0, CHUNK_CHARS)); cur = cur.slice(CHUNK_CHARS); }   // one monster sentence
    }
    if (cur) out.push(cur);
    return out;
  }
  function chunksFor(clientId) {
    const key = `${clientId || 0}:${revOf()}`;
    if (kbChunks.has(key)) return kbChunks.get(key);
    const g = getGlobal(), c = clientId ? campaignKB(clientId) : null;
    const layers = [
      ["Company overview (global)", g.overview], ["FAQs (global)", g.faqs], ["Pricing guidance (global)", g.pricing],
      ["Objection notes (global)", g.objections], ["Policies (global)", g.policies], ["Proof and results (global)", g.proof],
      ["Script (global)", g.script], ["Extra notes (global)", g.extra],
      ...(c ? [["Campaign FAQs", c.faqs], ["Campaign objection notes", c.objections], ["Campaign proof and case studies", c.caseStudies],
        ["Campaign policies", c.policies], ["Campaign reference", c.reference], ["Campaign script", c.script]] : [])
    ];
    const out = [];
    for (const [title, body] of layers) for (const text of chunkText(String(body || "").trim())) out.push({ title, text });
    if (kbChunks.size > 64) kbChunks.clear();            // a tiny cache never grows a grudge
    kbChunks.set(key, out);
    return out;
  }
  /* The top chunks for one query, each with its layer title as provenance.
     v5.1: scoring skips stopwords, weights title hits, and always carries the critical chunks
     (pricing, policies, booking, hours, location) even when the query overlaps none of them.
     Each returned row keeps {title, text, score} and adds critical:true when it rode along
     because of the guarantee rather than the score. */
  function retrieveKb(client, queryText, topK = 5) {
    const id = client && typeof client === "object" ? client.id : client;
    const chunks = chunksFor(id);
    if (!chunks.length) return [];
    const q = qwOf(queryText), qw = q.set;
    const scored = chunks.map((ch) => {
      const seen = new Set(); let hit = 0;
      for (const w of words3(ch.text)) if (qw.has(w) && !STOP.has(w) && !seen.has(w)) { seen.add(w); hit++; }
      for (const w of words3(ch.title)) if (qw.has(w) && !STOP.has(w)) hit += 2;      // the layer title matching the question is a strong signal
      const critical = CRITICAL_TITLE_RE.test(ch.title) || (q.money && MONEY_RE.test(ch.text));
      return { ...ch, score: hit + (critical && q.money ? 3 : 0), critical };
    });
    const k = clamp(Math.round(num(topK, 5)), 1, 12);
    const hits = scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, k);
    /* the guarantee: critical chunks are never dropped, whatever the query said */
    const missing = scored.filter((x) => x.critical && !hits.some((h) => h.title === x.title && h.text === x.text));
    return [...missing, ...hits].map(({ title, text, score, critical }) => ({ title, text, score, critical }));
  }
  /* The two prompt blocks every drafting and review call gets. Pass a client row or a client id.
     v5: an optional conversation history turns long KBs into retrieval (I6); every existing caller
     that passes only the client keeps the exact old full-block behavior.
     v5.1: a KB at or under KB_FULL_BUDGET chars is never chunked at all (the full block rides, so
     nothing can be missed); above that, retrieval returns the critical chunks (pricing, policies,
     booking, hours, location: guaranteed, whatever the question is) plus the top-scoring ones, and
     if that assembled block would carry nearly the whole KB anyway, the full block wins outright. */
  const contextBlocks = (client, history = null) => {
    const id = client && typeof client === "object" ? client.id : client;
    const kb = kbBlock(id);
    if (Array.isArray(history) && history.length && kb.length > 1200) {
      if (kb.length <= KB_FULL_BUDGET) return { brainBlock: brainBlock(id), kbBlock: kb };   // fits: read it all
      const convo = history.map((m) => `${m.direction === "in" ? "THEM" : "US"}: ${str(m.text, 400)}`).join("\n");
      const offer = client && typeof client === "object" ? str(client.offer, 400) : "";
      const picks = retrieveKb(id, `${convo}\n${offer}`, 5);
      /* keep the assembled block inside the budget: critical chunks ride first, hits after */
      const trimmed = [];
      let size = 0;
      for (const p of picks) { if (size + p.text.length > RETRIEVE_BUDGET) continue; trimmed.push(p); size += p.text.length; }
      if (!trimmed.length) return { brainBlock: brainBlock(id), kbBlock: kb };
      const assembled = trimmed.map((h) => `## ${h.title}\n${h.text}`).join("\n\n");
      if (assembled.length >= kb.length * 0.9) return { brainBlock: brainBlock(id), kbBlock: kb };   // retrieval would carry it all anyway: send the real thing
      return { brainBlock: brainBlock(id), kbBlock: assembled };
    }
    return { brainBlock: brainBlock(id), kbBlock: kb };
  };
  return { KB_FIELDS, BRAIN_FIELDS, ICP_FIELDS, empty, getGlobal, saveGlobal, hasGlobal, campaignKB, brainOf, brainBlock, kbBlock, contextBlocks, retrieveKb, chunksFor, bumpRev, CHUNK_CHARS, KB_FULL_BUDGET, RETRIEVE_BUDGET };
}
module.exports = { createBrain, KB_FIELDS, BRAIN_FIELDS, ICP_FIELDS };
