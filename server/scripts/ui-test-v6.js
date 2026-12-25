/* v6 UI render check (playwright, Python side). Boots the server on SQLite, then:
     - logs in, reads the nav (must contain the InstantDM section, all old entries intact)
     - opens the InstantDM page, waits for the embedded dashboard iframe
     - screenshots Home and InstantDM for a visual diff
     - collects any JS console errors
   Run: env -u DATABASE_URL node scripts/ui-test-v6.js   */
const { spawn } = require("node:child_process");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");

const serverRoot = path.join(__dirname, "..");
process.env.ADMIN_PASSWORD = "uitest";
process.env.DB_PATH = path.join(os.tmpdir(), "maison-one-ui6-" + Date.now() + ".db");
const SHOTS = process.env.UI_SHOTS || "/tmp/render";

async function main() {
  const { createApp } = require(path.join(serverRoot, "src", "server"));
  const app = createApp();
  const port = await app.listen(0);
  const base = `http://127.0.0.1:${port}`;
  console.log("server on", base);
  fs.mkdirSync(SHOTS, { recursive: true });
  await app.ctx.instantdm.start();          // the entrypoint starts the inbound host; a harness starts it explicitly

  const py = spawn("python3", ["-c", `
import asyncio, json
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        pg = await b.new_page(viewport={"width": 1440, "height": 900})
        errors = []
        pg.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
        pg.on("console", lambda m: errors.append("console.error: " + m.text) if m.type == "error" and "Failed to load resource" not in m.text else None)
        pg.on("response", lambda r: errors.append("http " + str(r.status) + " " + r.url) if r.status >= 400 and "/api/replies" not in r.url and "/api/inbound/engine" not in r.url else None)
        await pg.goto("${base}")
        await pg.fill("#pw", "uitest")
        await pg.click("#loginForm button[type=submit]")
        await pg.wait_for_selector("#app:not([hidden])", timeout=8000)
        await pg.wait_for_timeout(1200)
        out = {}
        out["title"] = await pg.title()
        out["brand"] = await pg.text_content(".brand-sub")
        out["navItems"] = await pg.eval_on_selector_all("#nav a span, #nav li.sep", "els => els.map(e => e.textContent)")
        await pg.screenshot(path="${SHOTS}/home.png")
        # the new InstantDM page
        await pg.goto("${base}/#/instantdm")
        await pg.wait_for_timeout(2500)
        out["embedPagePresent"] = await pg.locator(".embed-page").count()
        try:
            out["statusJson"] = await pg.evaluate("fetch('/api/inbound/status').then(r => r.json())")
        except Exception as e:
            out["statusJson"] = "ERR " + str(e)[:150]
        print("STATUSJSON " + json.dumps(out["statusJson"], ensure_ascii=False)[:500], flush=True)
        out["mainHtml"] = (await pg.locator("#main").inner_html())[:600]
        print("MAINDUMP " + out["mainHtml"].replace(chr(10), " ")[:800], flush=True)
        out["embedBanner"] = (await pg.locator(".embed-page .msg").text_content() or "").strip()
        out["iframeCount"] = await pg.locator(".embed-frame").count()
        try: out["iframeSrc"] = await pg.locator(".embed-frame").get_attribute("src", timeout=5000)
        except Exception as e: out["iframeSrc"] = "ERR " + str(e)[:120]
        await pg.wait_for_timeout(1500)
        # the embedded dm-setter dashboard inside the frame
        fr = pg.frame_locator(".embed-frame")
        out["frameHasApp"] = await fr.locator("#app, form.card, body").count()
        out["frameLoginOrApp"] = await fr.locator("h1").first.text_content() if await fr.locator("h1").count() else ""
        await pg.screenshot(path="${SHOTS}/instantdm.png")
        # the old inbox page must still render (degraded, no drafts) without errors
        await pg.goto("${base}/#/inbox")
        await pg.wait_for_timeout(1500)
        out["inboxCards"] = await pg.locator("#main .card, #main .hub, #main form").count()
        await pg.screenshot(path="${SHOTS}/inbox.png")
        out["jsErrors"] = errors[:10]
        await b.close()
        print("UIRESULT " + json.dumps(out, ensure_ascii=False))

asyncio.run(main())
`]);
  let buf = "";
  py.stdout.on("data", (d) => { buf += String(d); });
  py.stderr.on("data", (d) => { buf += String(d); });
  await new Promise((r) => py.on("close", r));
  const line = buf.split("\n").find((l) => l.startsWith("UIRESULT"));
  if (line) {
    const out = JSON.parse(line.slice(9));
    console.log("OUT-DUMP " + JSON.stringify(out).slice(0, 1100));
    let ok = true;
    const need = (name, cond, extra) => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : " -> " + extra}`); if (!cond) ok = false; };
    need("nav has InstantDM section", (out.navItems || []).includes("InstantDM (inbound)") && (out.navItems || []).includes("InstantDM"), JSON.stringify(out.navItems));
    need("all 8 consolidated pages still in nav", ["Home", "Inbox", "Campaigns", "Leads", "Analytics", "Senders", "Workspace", "Settings"].every((x) => (out.navItems || []).includes(x)), JSON.stringify(out.navItems));
    need("no JS console errors", (out.jsErrors || []).length === 0, JSON.stringify(out.jsErrors));
    need("InstantDM iframe mounted", out.iframeCount === 1 && String(out.iframeSrc || "").startsWith("/inbound/dashboard"), JSON.stringify({ c: out.iframeCount, s: out.iframeSrc }));
    need("embedded dashboard renders content", (out.frameHasApp || 0) >= 1, JSON.stringify(out.frameHasApp));
    console.log("brand:", out.brand, "| embedBanner:", out.embedBanner, "| frame h1:", out.frameLoginOrApp);
    console.log(ok ? "\nUI OK" : "\nUI PROBLEMS");
  } else {
    console.log("playwright output:\n", buf.slice(-3000));
    process.exit(1);
  }
  await app.close();
  process.exit(0);
}
main().catch((e) => { console.error("ui-test-v6 crashed:", e); process.exit(1); });
