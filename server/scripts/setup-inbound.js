/* v6: install script for the vendored InstantDM app (server/inbound = dm-setter v3.3).
 *
 * RULE 1: this script never modifies anything inside server/inbound. It only makes sure the
 * vendored app has its own dependencies installed so `node inbound/dist/server.js` can run.
 * The compiled dist/ ships with the platform; no build step is needed at deploy time.
 * Called from package.json's postinstall, so `cd server && npm install` is still the whole setup.
 */
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const dir = path.join(__dirname, "..", "inbound");
if (!fs.existsSync(path.join(dir, "package.json"))) {
  console.log("[inbound] no vendored InstantDM app found - skipping (outbound still works).");
  process.exit(0);
}
if (fs.existsSync(path.join(dir, "node_modules", "fastify", "package.json"))) {
  console.log("[inbound] InstantDM dependencies already present.");
  process.exit(0);
}
console.log("[inbound] installing InstantDM runtime dependencies (fastify, pg, zod, sdk)...");
const r = spawnSync("npm", ["install", "--omit=dev", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, stdio: "inherit" });
if (r.status !== 0) {
  console.error("[inbound] npm install inside server/inbound failed. The outbound engine is unaffected, but the InstantDM inbound host will not start until it succeeds (run: npm install --prefix inbound).");
  process.exit(0);   // never break the platform install over the vendored app
}
console.log("[inbound] InstantDM dependencies installed.");
