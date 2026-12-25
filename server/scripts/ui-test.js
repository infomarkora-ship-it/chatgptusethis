/* UI render test: boots the merged server, logs in with a real browser, walks the merged pages,
   screenshots them, and prints what it saw. Uses the sandbox's python playwright from node via
   child_process? No - use the python playwright directly (run via python3). */
const { spawn } = require("node:child_process");
const path = require("node:path");
const os = require("node:os");

const serverRoot = __dirname + "/..";
process.env.ADMIN_PASSWORD = "uitest";
process.env.DB_PATH = path.join(os.tmpdir(), "maison-one-ui-" + Date.now() + ".db");

const { createApp } = require(path.join(serverRoot, "src", "server"));

async function main() {
  const app = createApp();
  const port = await app.listen(0);
  const base = "http://127.0.0.1:" + port;
  console.log("server on", base);

  /* seed: one campaign, one account, two leads (inbound + outbound), messages */
  const login = await fetch(base + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "uitest" }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const api = async (method, p, body) => (await fetch(base + p, { method, headers: { "content-type": "application/json", cookie }, body: body ? JSON.stringify(body) : undefined })).json();
  const c = await api("POST", "/api/clients", { name: "Gym/Fitness", offer: "We build gym member pipelines" });
  const cid = c.id;
  await api("PUT", `/api/clients/${cid}/variants`, { openerVariants: ["Hey! Quick question about your gym", "Hi! Saw your page, mind if I ask something?"], followupVariants: [["Just bumping this!", "Circling back once more"]] });
  await api("POST", "/api/accounts/bulk", { usernames: "gym_sender_one", clientId: cid });
  const imp = await api("POST", "/api/leads/import", { clientId: cid, records: [{ username: "warm_lead_jim", fullName: "Jim Halpert" }, { username: "cold_lead_pam", fullName: "Pam Beesly" }] });
  const leads = (await api("GET", `/api/leads?clientId=${cid}&review=pending`)).leads;
  for (const l of leads) { await api("POST", `/api/leads/${l.id}/approve`, { clientId: cid }); }
  /* make jim inbound: direct messages insert */
  const db = app.ctx.db;
  const jim = db.get("SELECT * FROM leads WHERE username = 'warm_lead_jim'");
  db.run("UPDATE leads SET source_type='organic_inbound', stage='replied', review='approved', reviewed_at=?, thread_ig='t_123', sender_account_id=1 WHERE id=?", Date.now(), jim.id);
  db.run("INSERT INTO messages(lead_id, direction, text, ts) VALUES(?, 'in', 'hey, do you guys do outreach for gyms?', ?)", jim.id, Math.floor(Date.now() / 1000) - 300);
  db.run("INSERT INTO messages(lead_id, direction, text, ts) VALUES(?, 'in', 'we run a small gym in Toronto', ?)", jim.id, Math.floor(Date.now() / 1000) - 240);
  const pam = db.get("SELECT * FROM leads WHERE username = 'cold_lead_pam'");
  db.run("INSERT INTO messages(lead_id, direction, text, ts) VALUES(?, 'out', 'Hey Pam! Saw your page and love your work. Are you open to new customers right now?', ?)", pam.id, Math.floor(Date.now() / 1000) - 86400);

  console.log(JSON.stringify({ campaign: cid, leads: imp.queued }));

  /* now the browser part, via python playwright */
  const py = spawn("python3", ["-c", `
import asyncio, json
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        pg = await b.new_page(viewport={"width": 1400, "height": 900})
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.on("console", lambda m: errors.append("console." + m.type + ": " + m.text) if m.type == "error" else None)
        await pg.goto("${base}")
        await pg.fill("#pw", "uitest")
        await pg.click("#loginForm button[type=submit]")
        await pg.wait_for_selector("#app:not([hidden])", timeout=8000)
        await pg.wait_for_timeout(1200)
        out = {}
        out["title"] = await pg.title()
        out["brand"] = await pg.text_content(".brand-name")
        out["navItems"] = await pg.eval_on_selector_all("#nav a span", "els => els.map(e => e.textContent)")
        out["orbPresent"] = await pg.locator("#orb").count()
        out["wsSwitch"] = await pg.locator(".ws-btn").count()
        # threads page
        await pg.goto("${base}/#/threads")
        await pg.wait_for_timeout(1500)
        out["threadRows"] = await pg.locator(".thread-row").count()
        out["bubbles"] = await pg.locator(".bubbles .msg").count()
        out["initiatorLabel"] = (await pg.locator(".chat-head .muted").text_content() or "").strip() if await pg.locator(".chat-head .muted").count() else ""
        await pg.screenshot(path="/tmp/mo-threads.png")
        # inbound home
        await pg.goto("${base}/#/inboundHome")
        await pg.wait_for_timeout(1200)
        out["inboundKpis"] = await pg.locator("#main .kpi").count()
        await pg.screenshot(path="/tmp/mo-inbound.png")
        # orb open
        await pg.click("#orb")
        await pg.wait_for_timeout(400)
        out["orbPanel"] = await pg.locator("#orbPanel:not([hidden])").count()
        out["orbChips"] = await pg.locator(".orb-chip").count()
        await pg.screenshot(path="/tmp/mo-orb.png")
        # workspace switch to client: outbound nav disappears
        await pg.click(".ws-btn:nth-child(2)")
        await pg.wait_for_timeout(900)
        out["navClient"] = await pg.eval_on_selector_all("#nav a span", "els => els.map(e => e.textContent)")
        await pg.click(".ws-btn:nth-child(1)")
        await pg.wait_for_timeout(400)
        # outbound tuning page
        await pg.goto("${base}/#/outbound")
        await pg.wait_for_timeout(1300)
        out["outboundCards"] = await pg.locator("#main .card").count()
        out["abRows"] = await pg.locator("#main .tbl tr").count()
        await pg.screenshot(path="/tmp/mo-outbound.png")
        # account tools
        await pg.goto("${base}/#/accountTools")
        await pg.wait_for_timeout(1300)
        out["accountToolsCards"] = await pg.locator("#main .card").count()
        await pg.screenshot(path="/tmp/mo-accounts.png")
        out["jsErrors"] = errors[:6]
        await b.close()
        print("UIRESULT " + json.dumps(out, ensure_ascii=False))

asyncio.run(main())
`]);
  let buf = "";
  py.stdout.on("data", (d) => { buf += d; });
  py.stderr.on("data", (d) => { buf += d; });
  await new Promise((r) => py.on("close", r));
  console.log(buf.split("\n").filter((l) => l.startsWith("UIRESULT") || l.includes("Error") || l.includes("error")).join("\n") || buf.slice(-2000));
  await app.close();
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
