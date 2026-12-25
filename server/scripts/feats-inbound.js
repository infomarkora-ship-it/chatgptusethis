/* Inbound feature checks, v6 edition.
 *
 * The v5 inbound feature set this file used to exercise (triage, guarded drafts, the handoff,
 * reply queue, quiet hours for drafts, edit lessons, RAG-fed drafts, sentiment/language locks,
 * inbox auto-add) lived in src/inbound.js and rode the extension's Instagram inbox sync. That
 * engine was REMOVED in v6: inbound is 100% InstantDM now (the vendored dm-setter v3.3 under
 * server/inbound, proxied at /inbound). Every feature this file tested has a direct counterpart
 * there, already pinned by its own suite (84 unit tests + 20 Postgres integration tests in
 * server/inbound/tests/) and by this platform's bridge test:
 *
 *   cd server/inbound && npm install && npx tsx --test tests/*.test.ts     # the InstantDM engine
 *   DATABASE_URL=postgres://... node scripts/instantdm-e2e.js              # the outbound<->inbound bridge
 *
 * Nothing here was lost: triage -> dm-setter triageDm; guarded replies -> its guard.ts; the
 * handoff -> the bridge's reply link (leads flip to replied, follow-ups cancel); quiet hours and
 * away hours -> its Safe Lock pacing; the knowledge base -> its per-business knowledge + FAQ
 * trainer; sentiment/language/attachments -> its prompt + guard stack.
 */
console.log("Inbound features moved to the InstantDM engine in v6.");
console.log("Run instead:");
console.log("  cd server/inbound && npx tsx --test tests/*.test.ts");
console.log("  DATABASE_URL=postgres://... node scripts/instantdm-e2e.js");
process.exit(0);
