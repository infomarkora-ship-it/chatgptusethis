/* Boot smoke test for the merged Maison One server: creates the app on a temp SQLite DB,
   hits the new endpoints, prints results. Run: node scripts/smoke-one.js (from server/). */
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

process.env.ADMIN_PASSWORD = "smoke-test";
process.env.DB_PATH = path.join(os.tmpdir(), "maison-one-smoke-" + Date.now() + ".db");

const { createApp } = require(path.join(__dirname, "..", "src", "server"));

async function main() {
  const app = createApp();
  const port = await app.listen(0);
  const base = "http://127.0.0.1:" + port;
  let cookie = "";
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const setC = r.headers.get("set-cookie");
    if (setC && setC.includes("me_session=")) cookie = setC.split(";")[0];
    let j; try { j = await r.json(); } catch { j = null; }
    return { status: r.status, body: j };
  };

  const results = [];
  const check = (name, r, ok = (x) => x.status < 400) => { results.push([name, ok(r) ? "PASS" : "FAIL " + JSON.stringify(r.body || r.status).slice(0, 120)]); return r; };

  await check("login", await call("POST", "/api/login", { password: "smoke-test" }));
  await check("session", await call("GET", "/api/session"));

  const c = check("create campaign", await call("POST", "/api/clients", { name: "Smoke Campaign", offer: "test offer" }));
  const cid = c.body?.client?.id || c.body?.id;
  results.push(["campaign id", cid ? "PASS (" + cid + ")" : "FAIL"]);

  const v = await check("set variants", await call("PUT", `/api/clients/${cid}/variants`, { openerVariants: ["Hey A!", "Hey B!"], followupVariants: [["bump A", "bump B"]] }));
  await check("get variants", await call("GET", `/api/clients/${cid}/variants`), (r) => Array.isArray(r.body?.openerVariants) && r.body.openerVariants.length === 2);

  await check("set mode client", await call("PATCH", `/api/clients/${cid}`, { mode: "client" }));
  await check("get clients has mode", await call("GET", "/api/clients"), (r) => r.body?.clients?.[0]?.mode === "client");

  const g = await check("set dm gap", await call("PUT", "/api/deliverability/gap", { clientId: cid, minGapMin: 5, maxGapMin: 12 }));
  await check("get dm gap", await call("GET", `/api/deliverability/gap?clientId=${cid}`), (r) => r.body?.gap?.minGapMin === 5);

  const b = await check("bulk add accounts", await call("POST", "/api/accounts/bulk", { usernames: "acc_one, acc_two, @acc_three", clientId: cid }));
  const accId = b.body?.pairingCodes?.[0] ? (await call("GET", "/api/accounts")).body.accounts[0].id : null;
  results.push(["bulk accounts added", b.body?.added === 3 ? "PASS" : "FAIL " + JSON.stringify(b.body).slice(0, 100)]);
  results.push(["pairing codes", b.body?.pairingCodes?.length === 3 ? "PASS" : "FAIL"]);

  await check("workspace get", await call("GET", "/api/workspace"));
  await check("workspace put", await call("PUT", "/api/workspace", { mode: "client" }));

  const dt = await check("deliverability run", await call("POST", "/api/deliverability/run", { accountId: accId }));
  await check("deliverability tests list", await call("GET", "/api/deliverability/tests"));
  await check("ab stats", await call("GET", `/api/deliverability/ab?clientId=${cid}`));

  await check("copilot snapshot", await call("GET", "/api/copilot/summary"));
  const cp = await call("POST", "/api/copilot/chat", { messages: [{ role: "user", content: "hi" }] });
  results.push(["copilot chat (no AI key: expect 503)", cp.status === 503 ? "PASS (503, no key)" : cp.status === 200 ? "PASS (200)" : "FAIL " + cp.status]);

  const imp = await check("import lead", await call("POST", "/api/leads/import", { clientId: cid, records: [{ username: "lead_one", fullName: "Lead One" }] }));
  await check("leads list", await call("GET", `/api/leads?clientId=${cid}`));

  /* inbound ingest: simulate what the extension posts on inbox sync */
  const acc = (await call("GET", "/api/accounts")).body.accounts[0];
  const sync = await fetch(base + "/ext/inbox/sync", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer nope" }, body: "{}" });
  results.push(["ext inbox sync rejects bad token", sync.status === 401 ? "PASS" : "FAIL " + sync.status]);

  await check("overview", await call("GET", "/api/overview"));

  /* v6: the reply-draft queue is gone (inbound lives on InstantDM). The bridge status endpoint
     takes its place; without PostgreSQL it reports a clean, explained state. */
  const inboundStatus = await check("inbound status", await call("GET", "/api/inbound/status"));
  if (inboundStatus.ok) {
    const st = inboundStatus.body;
    results.push(["inbound status explains itself (off/error without Postgres)", ["off", "error", "starting", "on"].includes(st.state) ? "PASS" : "FAIL " + st.state]);
  }
  const inboxSync2 = await fetch(base + "/ext/inbox/sync", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer nope" }, body: "{}" });
  results.push(["ext inbox sync still answers (401 without a token)", inboxSync2.status === 401 ? "PASS" : "FAIL " + inboxSync2.status]);

  console.log(results.map(([n, s]) => `${s.startsWith("PASS") ? "ok" : "XX"}  ${n}: ${s}`).join("\n"));
  const fails = results.filter(([, s]) => !s.startsWith("PASS")).length;
  console.log(fails ? `\n${fails} FAILURES` : "\nALL PASS");
  await app.close();
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error("smoke crashed:", e); process.exit(1); });
