/* Maison One v6: the InstantDM inbound section. One page that embeds the vendored dm-setter v3.3
   dashboard (Home, Inbox, Pipeline, Campaigns, Comments, Analytics, AI Studio, Ask AI, Settings,
   Safety Log, Health) under the same sign-in. Pure addition: no existing page, route or view was
   touched. Same rules as the rest of the UI: no framework, no innerHTML, untrusted text goes
   through textContent only. */
(() => {
"use strict";
const { h, api, empty, ico, toast, S } = window.MS;
const MS = window.MS;

async function viewInstantdm(rootEl) {
  const box = h("div", { class: "embed-page" });
  rootEl.append(box);
  let st = null;
  try { st = await api("GET", "/api/inbound/status"); } catch { st = null; }

  const frameWrap = h("div", { class: "embed-frame-wrap", hidden: true });
  const banner = h("div", { class: "msg small", role: "status" });

  function say(text, good) { banner.className = good ? "msg small good" : "msg small err"; banner.textContent = text; }

  /* Setup / status card (shown until the host is running) */
  const stateText = {
    off: "The InstantDM inbound engine is switched off (INBOUND_ENABLED=0).",
    starting: "The InstantDM inbound engine is starting…",
    error: "The InstantDM inbound engine could not start.",
  };
  const noDb = !st || !st.enabled || st.state === "error";
  if (noDb) {
    const card = h("div", { class: "card" },
      h("h2", { text: "InstantDM inbound" }),
      h("p", { class: "sub", text: stateText[st && st.state] || "The InstantDM inbound engine is not running yet." }),
      st && st.reason ? h("p", { class: "small", text: `Reason: ${st.reason}` }) : null,
      st && st.lastError ? h("p", { class: "small", text: `Last error: ${st.lastError}` }) : null,
      h("h3", { text: "What this needs" }),
      h("ul", { class: "small" },
        h("li", { text: "A PostgreSQL DATABASE_URL on the server (InstantDM runs on Postgres; its data lives in the `inbound` schema of the same database)." }),
        h("li", { text: "An AI key: ANTHROPIC_API_KEY or GEMINI_API_KEY (the InstantDM side uses it for replies, comments and booking)." }),
        h("li", { text: "One business created on the InstantDM dashboard below (Campaigns page inside the embed), then its webhook link pasted into InstantDM." })),
      banner);
    box.append(card);
    return { unmount() {} };
  }

  /* Seed the embedded dashboard's token (same tab = same sessionStorage), then load it */
  let seeded = false;
  try {
    const sess = await api("GET", "/api/inbound/session");
    if (sess && sess.token) { try { sessionStorage.setItem("dms_token", sess.token); seeded = true; } catch { /* the frame still works: the proxy injects the header */ } }
  } catch { /* the proxy injects the Authorization header for every /inbound/api call */ }

  const frame = h("iframe", {
    class: "embed-frame",
    src: "/inbound/dashboard#home",
    title: "InstantDM inbound dashboard",
    loading: "eager",
  });
  frame.addEventListener("load", () => { frameWrap.hidden = false; say("InstantDM inbound is live on this dashboard. Replies, follow-ups, comments, booking and knowledge all run there.", true); });
  frameWrap.append(frame);

  const webhook = st.webhookUrl ? h("div", { class: "card" },
    h("h2", { text: "Point InstantDM at this server" }),
    h("p", { class: "sub", text: `Business: ${st.clientName || "the InstantDM business"}. Paste this webhook link into InstantDM (the field InstantDM calls a webhook/callback URL) so every DM, story reply and comment lands here. The link carries its own secret; copy it whole.` }),
    h("p", { class: "mono", text: st.webhookUrl }),
    (() => { const b = h("button", { class: "btn sm ghost", type: "button", text: "Copy webhook link" }); b.addEventListener("click", async () => { try { await navigator.clipboard.writeText(st.webhookUrl); toast("Webhook link copied", "good"); } catch { toast("Select the link and copy it by hand.", "err"); } }); return b; })(),
    st.calendarWebhookUrl ? h("p", { class: "small", style: "margin-top:.5rem", text: "Calendar/CRM webhook (optional): " + st.calendarWebhookUrl }) : null)
    : h("div", { class: "card" },
      h("h2", { text: "Point InstantDM at this server" }),
      h("p", { class: "sub", text: st.reason === "no business yet: create one on the InstantDM dashboard (Campaigns)"
        ? "Create your business on the InstantDM dashboard below (Campaigns page, Add a business). When it exists, its webhook link appears here to paste into InstantDM."
        : st.reason || "The webhook link appears once the InstantDM business exists." }));

  box.append(banner, frameWrap, webhook);
  return {
    unmount() { /* leaving the page removes the frame; sessionStorage keeps the seeded token for next time */ },
  };
}

function reg() {
  const M = window.MS;
  if (!M || !M.VIEWS) return setTimeout(reg, 300);
  M.VIEWS.instantdm = viewInstantdm;
}
reg();
})();
