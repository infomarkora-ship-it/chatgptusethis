/**
 * DM Setter dashboard v4: an 11-page single-file app served at GET /dashboard.
 * Pages: Home, Inbox, Pipeline, Campaigns, Comments, Analytics, AI Studio, Ask AI,
 * Settings, Safety Log, Health & help.
 *
 * Apple-style design language: SF/system typography, frosted-glass sidebar, iOS switches and
 * segmented controls, large titles, iMessage-style bubbles, mobile bottom tab bar, quick search
 * (Ctrl/Cmd+K), notification bell, inline SVG charts. No build step; every asset is inline or
 * self-hosted.
 *
 * Accessibility: semantic landmarks, skip link, labelled controls, real buttons (everything
 * reachable by Tab), focus moved into dialogs, Escape closes them, status changes announced via
 * aria-live, high-contrast light/dark themes plus a manual toggle, forced-colors and
 * reduced-motion support. All dynamic content is inserted with textContent (never innerHTML), so
 * lead messages cannot inject markup or script. The admin token lives in sessionStorage only and
 * is sent as a Bearer header to /api/*.
 *
 * NOTE: the JS below is deliberately written without backticks or template literals — this whole
 * page is one TypeScript template literal, and String.raw would pass escape characters through.
 */
export function dashboardHtml(): string {
  return PAGE;
}

const PAGE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>DM Setter</title>
<style>
  @font-face {
    font-family: 'Plus Jakarta Sans';
    font-style: normal;
    font-weight: 200 800;
    font-display: swap;
    src: url(/assets/plus-jakarta-sans-latin.woff2) format('woff2');
    unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD;
  }
  @font-face {
    font-family: 'Plus Jakarta Sans';
    font-style: normal;
    font-weight: 200 800;
    font-display: swap;
    src: url(/assets/plus-jakarta-sans-latin-ext.woff2) format('woff2');
    unicode-range: U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1DBF, U+1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF;
  }

  :root {
    color-scheme: light dark;
    --bg: #f5f5f7; --surface: rgba(255, 255, 255, 0.86); --surface-solid: #ffffff; --fg: #1d1d1f; --muted: #6e6e73;
    --line: rgba(0, 0, 0, 0.08); --line-strong: rgba(0, 0, 0, 0.16);
    --accent: #0071e3; --accent-hover: #0077ed; --accent-fg: #ffffff; --accent-soft: rgba(0, 113, 227, 0.10); --accent-line: rgba(0, 113, 227, 0.35);
    --ok: #1d8a4e; --ok-soft: rgba(52, 199, 89, 0.14); --bad: #d32f2f; --bad-soft: rgba(255, 59, 48, 0.12);
    --warn: #b25000; --warn-soft: rgba(255, 149, 0, 0.14);
    --bubble-in: #e9e9eb; --bubble-out: #0071e3;
    --shadow: 0 1px 1px rgba(0, 0, 0, 0.03), 0 4px 16px rgba(0, 0, 0, 0.05);
    --shadow-lg: 0 12px 40px rgba(0, 0, 0, 0.18);
    --glass: rgba(245, 245, 247, 0.72);
    --radius: 18px; --radius-sm: 12px; --sidebar-w: 244px;
    --nav-h: 62px;
  }
  :root[data-theme='dark'] {
    --bg: #0d0d0f; --surface: rgba(28, 28, 30, 0.82); --surface-solid: #1c1c1e; --fg: #f5f5f7; --muted: #98989d;
    --line: rgba(255, 255, 255, 0.09); --line-strong: rgba(255, 255, 255, 0.22);
    --accent: #0a84ff; --accent-hover: #3395ff; --accent-fg: #ffffff; --accent-soft: rgba(10, 132, 255, 0.16); --accent-line: rgba(10, 132, 255, 0.45);
    --ok: #30d158; --ok-soft: rgba(48, 209, 88, 0.16); --bad: #ff453a; --bad-soft: rgba(255, 69, 58, 0.16);
    --warn: #ffd60a; --warn-soft: rgba(255, 214, 10, 0.14);
    --bubble-in: #2c2c2e; --bubble-out: #0a84ff;
    --shadow: 0 1px 1px rgba(0, 0, 0, 0.3), 0 6px 20px rgba(0, 0, 0, 0.35);
    --shadow-lg: 0 16px 48px rgba(0, 0, 0, 0.6);
    --glass: rgba(18, 18, 20, 0.72);
    --warn: #ffb340;
  }

  * { box-sizing: border-box; }
  html { height: 100%; }
  body {
    margin: 0; min-height: 100%; background: var(--bg); color: var(--fg);
    font: 15.5px/1.5 -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Plus Jakarta Sans', 'Segoe UI', Roboto, sans-serif;
    -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility;
  }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
  a, button, input, select, textarea { font: inherit; color: inherit; }
  h1, h2, h3 { letter-spacing: -0.02em; }

  .skip { position: absolute; left: -9999px; top: 0; background: var(--accent); color: var(--accent-fg); padding: 10px 16px; border-radius: 0 0 10px 0; z-index: 90; font-weight: 600; }
  .skip:focus { left: 0; top: 0; }
  :focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; border-radius: 6px; }

  .shell { display: flex; min-height: 100vh; }

  /* ---------- glass sidebar ---------- */
  .sidebar {
    width: var(--sidebar-w); flex-shrink: 0; background: var(--glass);
    backdrop-filter: blur(24px) saturate(180%); -webkit-backdrop-filter: blur(24px) saturate(180%);
    border-right: 1px solid var(--line);
    display: flex; flex-direction: column; gap: 14px; padding: 22px 14px 16px; position: sticky; top: 0; height: 100vh;
  }
  .brand { font-weight: 700; font-size: 1.12rem; letter-spacing: -0.02em; padding: 0 10px; margin: 0; display: flex; align-items: center; gap: 9px; }
  .brand .logo { width: 26px; height: 26px; border-radius: 8px; background: linear-gradient(135deg, #0a84ff, #5e5ce6); display: inline-flex; align-items: center; justify-content: center; color: #fff; font-size: 0.85rem; flex-shrink: 0; }
  .brand small { display: block; font-weight: 500; color: var(--muted); font-size: 0.76rem; margin-top: 1px; letter-spacing: 0; }
  .side-nav { display: flex; flex-direction: column; gap: 1px; overflow-y: auto; flex: 1 1 auto; min-height: 0; }
  .side-nav a {
    display: flex; align-items: center; gap: 10px; padding: 7px 12px; border-radius: 10px;
    color: var(--fg); font-weight: 500; min-height: 36px; font-size: 0.9rem;
  }
  .side-nav a:hover { background: var(--accent-soft); text-decoration: none; }
  .side-nav a[aria-current='page'] { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
  .side-nav .dot { width: 20px; text-align: center; color: var(--muted); flex-shrink: 0; font-size: 1rem; }
  .side-nav a[aria-current='page'] .dot { color: var(--accent); }
  .navbadge { margin-left: auto; background: var(--bad); color: #fff; border-radius: 99px; font-size: 0.7rem; font-weight: 700; padding: 1px 7px; min-width: 20px; text-align: center; }
  .clientbox { border-top: 1px solid var(--line); padding-top: 10px; flex-shrink: 0; }
  .sidefoot { margin-top: 10px; display: flex; flex-direction: column; gap: 6px; flex-shrink: 0; }
  .sidefoot button { min-height: 38px; }
  .sidefoot .row2 { display: flex; gap: 6px; }
  .sidefoot .row2 button { flex: 1; }

  .content { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .mobilebar { display: none; }
  main { padding: 30px 36px 90px; max-width: 1180px; width: 100%; margin: 0 auto; }
  main:focus { outline: none; }

  /* ---------- primitives ---------- */
  .card { background: var(--surface); backdrop-filter: blur(20px) saturate(160%); -webkit-backdrop-filter: blur(20px) saturate(160%); border: 1px solid var(--line); border-radius: var(--radius); padding: 20px 22px; box-shadow: var(--shadow); }
  .card + .card { margin-top: 16px; }
  .card h2 { font-size: 1.14rem; font-weight: 700; margin: 0 0 2px; }
  .sub { color: var(--muted); font-size: 0.9rem; margin: 0 0 12px; }
  .hint { color: var(--muted); font-size: 0.84rem; margin: 4px 0 0; line-height: 1.45; }
  .raw-payload { margin-top: 6px; font-size: 0.8rem; }
  .raw-payload summary { color: var(--accent); cursor: pointer; user-select: none; }
  .raw-payload pre { margin: 6px 0 0; padding: 10px; background: var(--surface-solid); border: 1px solid var(--line); border-radius: 10px; white-space: pre-wrap; word-break: break-all; max-height: 220px; overflow: auto; color: var(--muted); font-size: 0.72rem; }
  .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  .spread { justify-content: space-between; }
  .stack { display: flex; flex-direction: column; gap: 14px; }
  .grow { flex: 1; min-width: 0; }

  /* big page title */
  .pagetitle { margin: 0 0 18px; }
  .pagetitle h1 { font-size: clamp(1.7rem, 4.5vw, 2.15rem); font-weight: 800; letter-spacing: -0.025em; margin: 0; line-height: 1.15; }
  .pagetitle .sub { margin: 4px 0 0; font-size: 0.95rem; }
  .titlerow { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin: 0 0 18px; }
  .titlerow h1 { font-size: clamp(1.7rem, 4.5vw, 2.15rem); font-weight: 800; letter-spacing: -0.025em; margin: 0; line-height: 1.15; }
  .titlerow .sub { margin: 4px 0 0; font-size: 0.95rem; }
  .titleactions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }

  /* metrics */
  .metrics { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(158px, 1fr)); margin: 0 0 18px; }
  .metric { background: var(--surface); backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px); border: 1px solid var(--line); border-radius: var(--radius); padding: 16px 18px; box-shadow: var(--shadow); position: relative; overflow: hidden; }
  .metric dt { color: var(--muted); font-size: 0.8rem; font-weight: 600; letter-spacing: 0.01em; }
  .metric dd { margin: 4px 0 0; font-size: 1.7rem; font-weight: 700; letter-spacing: -0.03em; font-variant-numeric: tabular-nums; }
  .metric small { color: var(--muted); font-size: 0.76rem; font-weight: 500; }
  .metric .spark { position: absolute; right: 10px; bottom: 8px; opacity: 0.85; }

  button {
    min-height: 42px; padding: 8px 16px; border-radius: 12px; border: 1px solid transparent;
    background: var(--accent); color: var(--accent-fg); font-weight: 600; cursor: pointer;
    transition: transform 0.06s ease, background 0.15s ease, box-shadow 0.15s ease;
  }
  button:hover { background: var(--accent-hover); }
  button:active { transform: scale(0.98); }
  button.secondary { background: transparent; color: var(--fg); border-color: var(--line-strong); }
  button.secondary:hover { background: var(--accent-soft); }
  button.ghost { background: var(--accent-soft); color: var(--accent); border-color: transparent; }
  button.ghost:hover { background: var(--accent-line); }
  button.danger { background: var(--bad-soft); color: var(--bad); border-color: transparent; }
  button.danger:hover { background: var(--bad); color: #fff; }
  button.stop { background: var(--bad); color: #fff; }
  button.stop:hover { background: #e0362c; }
  button.small { min-height: 34px; padding: 4px 12px; font-size: 0.86rem; border-radius: 10px; }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  button.iconbtn { min-height: 40px; width: 40px; padding: 0; border-radius: 12px; background: transparent; border-color: transparent; color: var(--fg); position: relative; font-size: 1.1rem; }
  button.iconbtn:hover { background: var(--accent-soft); }
  button.iconbtn .navbadge { position: absolute; top: 2px; right: 0; }

  label { display: block; font-weight: 600; font-size: 0.9rem; margin: 12px 0 4px; }
  input, select, textarea {
    width: 100%; padding: 9px 12px; border: 1px solid var(--line-strong); border-radius: 10px;
    background: var(--surface-solid); color: var(--fg); min-height: 42px;
    transition: border-color 0.15s ease, box-shadow 0.15s ease;
  }
  input:focus, select:focus, textarea:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); outline: none; }
  textarea { min-height: 84px; resize: vertical; }
  .field { max-width: 34rem; }
  .grid2 { display: grid; gap: 0 22px; grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr)); }
  select { appearance: none; -webkit-appearance: none; background-image: linear-gradient(45deg, transparent 50%, var(--muted) 50%), linear-gradient(135deg, var(--muted) 50%, transparent 50%); background-position: calc(100% - 18px) 55%, calc(100% - 13px) 55%; background-size: 5px 5px; background-repeat: no-repeat; padding-right: 30px; }

  /* iOS toggle switch */
  .switchrow { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 10px 0; border-bottom: 1px solid var(--line); }
  .switchrow:last-child { border-bottom: none; }
  .switchrow .stext { min-width: 0; }
  .switchrow .stext b { font-weight: 600; font-size: 0.93rem; display: block; }
  .switchrow .stext .hint { margin-top: 1px; }
  .ioswitch { position: relative; width: 50px; height: 30px; flex-shrink: 0; }
  .ioswitch input { position: absolute; opacity: 0; width: 100%; height: 100%; margin: 0; cursor: pointer; z-index: 2; }
  .ioswitch .track { position: absolute; inset: 0; border-radius: 99px; background: var(--line-strong); transition: background 0.2s ease; }
  .ioswitch .knob { position: absolute; top: 2px; left: 2px; width: 26px; height: 26px; border-radius: 50%; background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,0.3); transition: left 0.2s ease; }
  .ioswitch input:checked + .track { background: #34c759; }
  .ioswitch input:checked ~ .knob { left: 22px; }
  .ioswitch input:focus-visible + .track { outline: 3px solid var(--accent); outline-offset: 2px; }

  /* segmented control */
  .segmented { display: inline-flex; background: var(--line); border-radius: 11px; padding: 2.5px; gap: 2px; }
  .segmented button { min-height: 32px; padding: 4px 14px; border-radius: 9px; background: transparent; color: var(--fg); font-weight: 600; font-size: 0.87rem; box-shadow: none; }
  .segmented button:hover { background: transparent; color: var(--muted); }
  .segmented button[aria-pressed='true'] { background: var(--surface-solid); box-shadow: 0 1px 4px rgba(0,0,0,0.14); color: var(--fg); }

  .tag { display: inline-flex; align-items: center; gap: 4px; border: 1px solid var(--line-strong); border-radius: 99px; padding: 2px 10px; font-size: 0.76rem; font-weight: 600; color: var(--muted); white-space: nowrap; }
  .tag.accent { background: var(--accent-soft); color: var(--accent); border-color: transparent; }
  .tag.ok { background: var(--ok-soft); color: var(--ok); border-color: transparent; }
  .tag.bad { background: var(--bad-soft); color: var(--bad); border-color: transparent; }
  .tag.warn { background: var(--warn-soft); color: var(--warn); border-color: transparent; }
  .tag .x { cursor: pointer; font-weight: 700; margin-left: 2px; }

  .scroll { overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; min-width: 620px; }
  th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { font-size: 0.78rem; color: var(--muted); font-weight: 600; letter-spacing: 0.02em; }
  tbody tr:last-child th, tbody tr:last-child td { border-bottom: none; }
  tbody tr { transition: background 0.1s ease; }
  tbody tr:hover { background: var(--accent-soft); }
  caption { text-align: left; color: var(--muted); font-size: 0.86rem; padding: 0 0 8px; }

  #status { min-height: 1.4em; font-weight: 600; font-size: 0.9rem; margin: 0 0 14px; }
  #status.good { color: var(--ok); } #status.err { color: var(--bad); }

  /* banner (breaker / hold) */
  .banner { border-radius: var(--radius); padding: 14px 18px; margin: 0 0 18px; border: 1px solid transparent; display: flex; gap: 12px; align-items: flex-start; }
  .banner.bad { background: var(--bad-soft); border-color: rgba(255,59,48,0.4); }
  .banner.warnb { background: var(--warn-soft); border-color: rgba(255,149,0,0.4); }
  .banner b { display: block; font-size: 0.95rem; }
  .banner .hint { margin-top: 2px; }

  /* ---------- chat ---------- */
  .chatwrap { display: grid; grid-template-columns: 300px minmax(0, 1fr) 320px; gap: 16px; align-items: start; }
  .convlist { display: flex; flex-direction: column; gap: 6px; }
  .convrow { display: block; width: 100%; text-align: left; background: var(--surface); border: 1px solid var(--line); border-radius: 14px; padding: 12px 14px; min-height: 44px; cursor: pointer; font-weight: 400; color: var(--fg); transition: background 0.12s ease; }
  .convrow:hover { background: var(--accent-soft); text-decoration: none; }
  .convrow[aria-current='true'] { background: var(--accent-soft); border-color: var(--accent-line); }
  .convrow .who { font-weight: 600; display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  .convrow .prev { color: var(--muted); font-size: 0.84rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 2px; }
  .msgs { display: flex; flex-direction: column; gap: 4px; padding: 8px 2px; }
  .msg { max-width: 78%; padding: 9px 14px; border-radius: 18px; background: var(--bubble-in); width: fit-content; }
  .msg.out { align-self: flex-end; background: var(--bubble-out); color: #fff; border-bottom-right-radius: 6px; }
  .msg.in { align-self: flex-start; border-bottom-left-radius: 6px; }
  .msg .meta { font-size: 0.72rem; opacity: 0.72; margin-top: 3px; }
  .dl { display: grid; grid-template-columns: auto 1fr; gap: 5px 14px; font-size: 0.9rem; margin: 8px 0; }
  .dl dt { color: var(--muted); font-weight: 500; }
  .dl dd { margin: 0; }

  /* ---------- pipeline ---------- */
  .pipe { display: grid; grid-template-columns: repeat(5, minmax(186px, 1fr)); gap: 12px; overflow-x: auto; padding-bottom: 8px; }
  .pcol { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 12px; min-width: 186px; }
  .pcol h3 { margin: 2px 4px 10px; font-size: 0.86rem; display: flex; gap: 8px; align-items: center; letter-spacing: 0; }
  .pcol .count { color: var(--muted); font-weight: 600; }
  .leadcard { display: block; width: 100%; text-align: left; background: var(--surface-solid); border: 1px solid var(--line); border-radius: 14px; padding: 12px 14px; margin: 0 0 10px; cursor: pointer; font-weight: 400; min-height: 44px; box-shadow: var(--shadow); color: var(--fg); transition: transform 0.08s ease, box-shadow 0.12s ease; }
  .leadcard:hover { border-color: var(--accent-line); transform: translateY(-1px); box-shadow: var(--shadow-lg); }
  .leadcard .who { font-weight: 600; }
  .leadcard .prev { color: var(--muted); font-size: 0.84rem; margin-top: 3px; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }

  /* ---------- needs-you list ---------- */
  .needlist { list-style: none; margin: 0; padding: 0; }
  .needlist li { display: flex; gap: 12px; align-items: flex-start; padding: 12px 4px; border-bottom: 1px solid var(--line); }
  .needlist li:last-child { border-bottom: none; }
  .needlist .what { flex: 1; min-width: 0; }
  .needlist .what b { font-weight: 600; }
  .needlist .what .detail { color: var(--muted); font-size: 0.87rem; }

  /* ---------- modal / sheet ---------- */
  .overlay { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.42); display: flex; align-items: flex-start; justify-content: center; padding: 4vh 16px; z-index: 60; backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); }
  .modal { background: var(--surface-solid); border: 1px solid var(--line); border-radius: 20px; width: min(880px, 100%); max-height: 92vh; overflow-y: auto; padding: 22px 24px; box-shadow: var(--shadow-lg); animation: sheetup 0.18s ease; }
  @keyframes sheetup { from { transform: translateY(14px); opacity: 0; } to { transform: none; opacity: 1; } }

  /* ---------- ask ai ---------- */
  .aichat { display: flex; flex-direction: column; gap: 14px; max-width: 46rem; }
  .ai-msg { border-radius: 16px; padding: 12px 16px; white-space: pre-wrap; }
  .ai-msg.user { background: var(--accent-soft); align-self: flex-end; max-width: 85%; }
  .ai-msg.bot { background: var(--surface); border: 1px solid var(--line); box-shadow: var(--shadow); }
  .sourcechips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
  .propbox { border: 1px solid var(--warn); background: var(--warn-soft); border-radius: 12px; padding: 12px 14px; margin-top: 10px; }
  .chip { border: 1px solid var(--accent-line); background: var(--accent-soft); color: var(--accent); border-radius: 99px; padding: 3px 12px; font-size: 0.82rem; font-weight: 600; cursor: pointer; min-height: 32px; }

  .bar { background: var(--line); border-radius: 99px; height: 10px; overflow: hidden; max-width: 26rem; }
  .bar span { display: block; height: 100%; background: var(--accent); border-radius: 99px; transition: width 0.4s ease; }
  .bar.warnbar span { background: var(--warn); }

  .ring { position: relative; display: inline-flex; align-items: center; justify-content: center; }
  .ring b { position: absolute; font-size: 0.72rem; font-weight: 700; }

  .empty { color: var(--muted); padding: 18px 6px; }
  .mono { font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace; font-size: 0.84rem; word-break: break-all; }
  .divider { border: none; border-top: 1px solid var(--line); margin: 18px 0; }
  .right { margin-left: auto; }
  [hidden] { display: none !important; }

  /* skeleton loaders */
  .skeleton { border-radius: 10px; background: linear-gradient(90deg, var(--line) 25%, var(--line-strong) 50%, var(--line) 75%); background-size: 200% 100%; animation: shimmer 1.4s infinite linear; min-height: 14px; }
  @keyframes shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }

  /* ---------- command palette ---------- */
  .palette .modal { width: min(600px, 100%); padding: 0; overflow: hidden; }
  .palette input { border: none; border-bottom: 1px solid var(--line); border-radius: 0; min-height: 54px; font-size: 1.05rem; }
  .palette input:focus { box-shadow: none; }
  .palette .plist { max-height: 320px; overflow-y: auto; padding: 8px; }
  .palette .pitem { display: flex; gap: 10px; align-items: center; width: 100%; text-align: left; background: none; border: none; color: var(--fg); padding: 10px 12px; border-radius: 10px; font-weight: 500; cursor: pointer; min-height: 42px; }
  .palette .pitem:hover, .palette .pitem.sel { background: var(--accent-soft); }
  .palette .pitem .dot { color: var(--muted); width: 18px; text-align: center; }

  /* notification panel */
  .notifpanel { position: absolute; top: calc(100% + 8px); right: 0; width: min(380px, calc(100vw - 32px)); background: var(--surface-solid); border: 1px solid var(--line); border-radius: 16px; box-shadow: var(--shadow-lg); z-index: 70; overflow: hidden; animation: sheetup 0.15s ease; }
  .notifpanel .nhead { display: flex; justify-content: space-between; align-items: center; padding: 12px 16px; border-bottom: 1px solid var(--line); }
  .notifpanel .nlist { max-height: 340px; overflow-y: auto; }
  .notifpanel .nitem { padding: 12px 16px; border-bottom: 1px solid var(--line); }
  .notifpanel .nitem:last-child { border-bottom: none; }
  .notifpanel .nitem.unread { background: var(--accent-soft); }
  .notifpanel .nitem b { font-size: 0.9rem; font-weight: 600; display: block; }
  .notifpanel .nitem .hint { margin-top: 2px; }
  .notifwrap { position: relative; }

  /* ---------- mobile ---------- */
  .tabbar { display: none; }
  @media (max-width: 900px) {
    .sidebar { position: fixed; z-index: 50; transform: translateX(-100%); transition: transform 0.22s ease; width: 272px; }
    .sidebar.open { transform: translateX(0); }
    .mobilebar {
      display: flex; align-items: center; gap: 10px; padding: 10px 14px; background: var(--glass);
      backdrop-filter: blur(20px) saturate(180%); -webkit-backdrop-filter: blur(20px) saturate(180%);
      border-bottom: 1px solid var(--line); position: sticky; top: 0; z-index: 40;
    }
    .mobilebar .title { font-weight: 700; font-size: 1.05rem; letter-spacing: -0.02em; }
    main { padding: 20px 16px 110px; }
    .chatwrap { grid-template-columns: 1fr; }
    .pipe { grid-template-columns: repeat(5, minmax(200px, 1fr)); }
    .tabbar {
      display: flex; position: fixed; bottom: 0; left: 0; right: 0; z-index: 45;
      background: var(--glass); backdrop-filter: blur(24px) saturate(180%); -webkit-backdrop-filter: blur(24px) saturate(180%);
      border-top: 1px solid var(--line); padding: 6px 8px calc(6px + env(safe-area-inset-bottom));
    }
    .tabbar a, .tabbar button { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 1px; background: none; border: none; color: var(--muted); font-size: 0.62rem; font-weight: 600; min-height: 46px; padding: 4px 0; text-decoration: none; border-radius: 10px; }
    .tabbar .dot { font-size: 1.15rem; line-height: 1.2; }
    .tabbar [aria-current='page'] { color: var(--accent); }
  }
  @media (min-width: 901px) { .mobilebar { display: none; } .scrim { display: none !important; } .tabbar { display: none !important; } }
  .scrim { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.4); z-index: 48; }

  @media (forced-colors: active) {
    button, input, select, textarea, .card, .metric, .leadcard, .convrow { border: 1px solid CanvasText; }
    .msg { border: 1px solid CanvasText; }
  }
  @media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; scroll-behavior: auto !important; } }
</style>
</head>
<body>
<a class="skip" href="#main">Skip to main content</a>
<div class="shell">
  <aside class="sidebar" id="sidebar" aria-label="Main navigation">
    <p class="brand"><span class="logo" aria-hidden="true">DM</span><span>DM Setter<small>Your Instagram assistant</small></span></p>
    <nav class="side-nav" aria-label="Pages">
      <a href="#home" data-nav="home"><span class="dot" aria-hidden="true">⌂</span>Home</a>
      <a href="#inbox" data-nav="inbox"><span class="dot" aria-hidden="true">✉</span>Inbox</a>
      <a href="#pipeline" data-nav="pipeline"><span class="dot" aria-hidden="true">≣</span>Pipeline</a>
      <a href="#campaigns" data-nav="campaigns"><span class="dot" aria-hidden="true">◈</span>Campaigns</a>
      <a href="#comments" data-nav="comments"><span class="dot" aria-hidden="true">❑</span>Comments</a>
      <a href="#analytics" data-nav="analytics"><span class="dot" aria-hidden="true">▲</span>Analytics</a>
      <a href="#studio" data-nav="studio"><span class="dot" aria-hidden="true">✎</span>AI Studio</a>
      <a href="#ask" data-nav="ask"><span class="dot" aria-hidden="true">✦</span>Ask AI</a>
      <a href="#settings" data-nav="settings"><span class="dot" aria-hidden="true">⚙</span>Settings</a>
      <a href="#safety" data-nav="safety"><span class="dot" aria-hidden="true">⛨</span>Safety Log</a>
      <a href="#health" data-nav="health"><span class="dot" aria-hidden="true">♥</span>Health &amp; help</a>
    </nav>
    <div class="clientbox" id="clientbox" hidden>
      <label for="client-select">Campaign</label>
      <select id="client-select"></select>
      <p class="hint">Everything in the pages is about this campaign.</p>
      <button type="button" id="hold-btn" class="secondary" aria-live="polite">Pause sending</button>
      <p class="hint" id="hold-hint">Freeze every message. Reading, scoring and planning continue.</p>
    </div>
    <div class="sidefoot">
      <div class="row2">
        <button type="button" id="theme-toggle" class="secondary" aria-label="Switch between light and dark look">Light / dark</button>
        <button type="button" id="palette-btn" class="secondary" aria-label="Open quick search" title="Quick search (Ctrl+K)">⌘K</button>
      </div>
      <button type="button" id="logout" class="secondary">Log out</button>
    </div>
  </aside>
  <div class="scrim" id="scrim" hidden></div>
  <div class="content">
    <div class="mobilebar">
      <button type="button" id="menu-btn" class="secondary small" aria-expanded="false" aria-controls="sidebar">Menu</button>
      <span class="title grow" id="mob-title">DM Setter</span>
      <span id="mob-count" class="tag bad" hidden></span>
      <div class="notifwrap"><button type="button" id="mob-bell" class="iconbtn" aria-label="Notifications">🔔<span class="navbadge" id="mob-bell-badge" hidden></span></button></div>
    </div>
    <main id="main" tabindex="-1">
      <p id="status" role="status" aria-live="polite"></p>
      <div id="page"></div>
    </main>
    <nav class="tabbar" aria-label="Main pages">
      <a href="#home" data-tabnav="home"><span class="dot" aria-hidden="true">⌂</span>Home</a>
      <a href="#inbox" data-tabnav="inbox"><span class="dot" aria-hidden="true">✉</span>Inbox</a>
      <a href="#pipeline" data-tabnav="pipeline"><span class="dot" aria-hidden="true">≣</span>Pipeline</a>
      <a href="#analytics" data-tabnav="analytics"><span class="dot" aria-hidden="true">▲</span>Stats</a>
      <button type="button" id="more-btn" aria-expanded="false"><span class="dot" aria-hidden="true">⋯</span>More</button>
    </nav>
  </div>
</div>
<div id="modal-root"></div>
<script>
// __JS_PART_1__
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };

  // Storage can throw in browsers that block site data (strict privacy settings, some webviews).
  // Never let that kill the whole app — degrade to "not logged in".
  function ssGet(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
  function ssSet(k, v) { try { sessionStorage.setItem(k, v); } catch (e) { /* token just won't persist */ } }
  function ssDel(k) { try { sessionStorage.removeItem(k); } catch (e) { /* already gone */ } }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* preference just won't persist */ } }

  var state = {
    token: ssGet('dms_token') || '',
    clients: [],
    clientId: lsGet('dms_client') || '',
    modes: [],
    askHistory: [],
    lastNeedCount: null,
    notifUnread: 0,
    leadIndex: [],          // cached lead list for the quick-search palette
    leadIndexAt: 0,
  };

  var CALLS = ['no_booking_link_sent', 'booking_link_sent', 'call_booked', 'call_rescheduled', 'call_canceled', 'call_completed', 'call_no_show'];
  var CALL_LABELS = {
    no_booking_link_sent: 'No booking link sent yet', booking_link_sent: 'Booking link sent',
    call_booked: 'Call booked', call_rescheduled: 'Call rescheduled', call_canceled: 'Call cancelled',
    call_completed: 'Call completed', call_no_show: 'Missed the call (no-show)',
  };
  var GOAL_LABELS = {
    qualify_fit: 'find out whether they fit', clarify_objection: 'clear up their hesitation',
    confirm_preferred_slot: 'agree on a day and time', get_booking_completed: 'get the booking finished',
    recover_no_show: 'rebook after a missed call', rebook_canceled: 'rebook after a cancellation',
  };
  var STATE_LABELS = {
    new: 'New', qualifying: 'Talking', qualified: 'Qualified', objection: 'Talking (has doubts)', scheduling: 'Talking (picking a time)',
    booked: 'Booked', lost: 'Lost', disqualified: 'Not a fit', needs_human: 'Needs you', do_not_contact: 'Do not contact',
  };
  var MODE_FALLBACK_LABELS = {
    qualify_and_book: 'Qualify and book', soft_nurture: 'Soft nurture', direct_closer: 'Direct closer',
    noshow_recovery: 'No-show recovery', paused_human: 'Paused (human handling)',
  };

  // ---------- tiny DOM helper (textContent only: lead messages can never inject markup) ----------
  function appendKids(el, kids) {
    for (var j = 0; j < kids.length; j++) {
      var c = kids[j];
      if (c === null || c === undefined || c === false) continue;
      if (Array.isArray(c)) { appendKids(el, c); continue; }
      el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
    }
  }
  function h(tag, attrs) {
    var el = document.createElement(tag);
    var kids = [];
    for (var i = 2; i < arguments.length; i++) kids.push(arguments[i]);
    for (var k in (attrs || {})) {
      if (k === 'text') el.textContent = attrs[k];
      else if (k === 'class') el.className = attrs[k];
      else if (k === 'onclick') el.addEventListener('click', attrs[k]);
      else if (k === 'onkeydown') el.addEventListener('keydown', attrs[k]);
      else if (attrs[k] !== null && attrs[k] !== undefined) el.setAttribute(k, attrs[k]);
    }
    appendKids(el, kids);
    return el;
  }
  function clear(el) { while (el && el.firstChild) el.removeChild(el.firstChild); }
  function say(msg, bad) { var s = $('status'); s.textContent = msg; s.className = bad ? 'err' : 'good'; }
  function when(iso) { return iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'not yet'; }
  function day(iso) { return iso ? new Date(iso).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) : ''; }
  function pretty(s) { return s ? String(s).replace(/_/g, ' ') : ''; }
  function money(cents) { return '$' + ((Number(cents) || 0) / 100).toFixed(2); }
  function lines(textarea) { return textarea.value.split('\n').map(function (x) { return x.trim(); }).filter(Boolean); }
  function listText(arr) { return (arr || []).join('\n'); }
  var reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /** Count-up animation for metric numbers (skipped when the OS asks for reduced motion). */
  function countUp(el, target, fmt) {
    var t = Number(target) || 0;
    if (reducedMotion || Math.abs(t) < 12) { el.textContent = fmt ? fmt(t) : String(t); return; }
    var start = null, dur = 550;
    function step(ts) {
      if (start === null) start = ts;
      var p = Math.min(1, (ts - start) / dur);
      var eased = 1 - Math.pow(1 - p, 3);
      el.textContent = fmt ? fmt(Math.round(t * eased)) : String(Math.round(t * eased));
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  // ---------- SVG helpers (charts; built via createElementNS, never markup strings) ----------
  var SVG_NS = 'http://www.w3.org/2000/svg';
  function svgEl(tag, attrs) {
    var el = document.createElementNS(SVG_NS, tag);
    for (var k in (attrs || {})) el.setAttribute(k, String(attrs[k]));
    return el;
  }
  /** Smooth-ish polyline sparkline with a soft area fill. values: number[], w/h px, strokeColor. */
  function sparkline(values, w, hgt, color, fill) {
    var svg = svgEl('svg', { width: w, height: hgt, viewBox: '0 0 ' + w + ' ' + hgt, 'aria-hidden': 'true', class: 'spark' });
    var vs = values || [];
    var max = Math.max.apply(null, vs.concat([1]));
    var step = vs.length > 1 ? w / (vs.length - 1) : w;
    var pts = vs.map(function (v, i) { return [i * step, hgt - 2 - (v / max) * (hgt - 6)]; });
    if (!pts.length) pts = [[0, hgt - 2], [w, hgt - 2]];
    var d = pts.map(function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join(' ');
    if (fill !== false) {
      var area = svgEl('polygon', { points: '0,' + hgt + ' ' + d + ' ' + w + ',' + hgt, fill: color, opacity: '0.13', stroke: 'none' });
      svg.appendChild(area);
    }
    svg.appendChild(svgEl('polyline', { points: d, fill: 'none', stroke: color, 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    return svg;
  }
  /** Grouped bar chart for the Analytics page. series: [{label, color, values}], labels: day names. */
  function barChart(labels, series, w, hgt) {
    var svg = svgEl('svg', { width: '100%', height: hgt, viewBox: '0 0 ' + w + ' ' + hgt, role: 'img', 'aria-label': 'Daily chart', preserveAspectRatio: 'none', style: 'display:block;width:100%;' });
    var max = 1;
    series.forEach(function (s) { (s.values || []).forEach(function (v) { if (v > max) max = v; }); });
    var groupW = w / Math.max(1, labels.length);
    var barW = Math.max(3, Math.min(14, (groupW - 6) / series.length));
    labels.forEach(function (lab, i) {
      series.forEach(function (s, si) {
        var v = (s.values || [])[i] || 0;
        var bh = Math.round((v / max) * (hgt - 30));
        var r = svgEl('rect', {
          x: (i * groupW + 4 + si * barW).toFixed(1), y: (hgt - 18 - bh).toFixed(1),
          width: (barW - 1.5).toFixed(1), height: Math.max(1.5, bh).toFixed(1),
          rx: '3', fill: s.color, opacity: v ? '0.9' : '0.25',
        });
        var t = svgEl('title', {}); t.textContent = lab + ': ' + s.label + ' ' + v;
        r.appendChild(t);
        svg.appendChild(r);
      });
    });
    var axis = svgEl('line', { x1: 0, y1: hgt - 17, x2: w, y2: hgt - 17, stroke: 'currentColor', opacity: '0.18', 'stroke-width': '1' });
    svg.appendChild(axis);
    // day labels: first, middle, last only (tiny)
    var idxs = [0, Math.floor(labels.length / 2), labels.length - 1];
    idxs.forEach(function (i) {
      var t = svgEl('text', { x: (i * groupW + 4).toFixed(1), y: hgt - 4, 'font-size': '9.5', fill: 'currentColor', opacity: '0.55' });
      t.textContent = labels[i];
      svg.appendChild(t);
    });
    return svg;
  }

  // ---------- API ----------
  function api(method, path, body) {
    return fetch(path, {
      method: method,
      headers: { 'Authorization': 'Bearer ' + state.token, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then(function (r) {
      if (r.status === 401) { logout(); throw new Error('Wrong password. Please log in again.'); }
      return r.json().then(function (j) {
        if (!r.ok) {
          var msg = (j && (j.message || j.error)) || 'Request failed (' + r.status + ')';
          if (j && j.issues && j.issues.length) msg = 'Some fields are missing or out of range: ' + j.issues.map(function (x) { return x.path.join('.'); }).join(', ');
          throw new Error(msg);
        }
        return j;
      });
    });
  }
  function fail(e) { say(e.message || 'Something went wrong', true); }

  // ---------- theme ----------
  function applyTheme() {
    var saved = lsGet('dms_theme');
    var sysDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var dark = saved ? saved === 'dark' : sysDark;
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  }
  applyTheme();
  $('theme-toggle').addEventListener('click', function () {
    var cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    lsSet('dms_theme', cur);
    applyTheme();
    say('Switched to the ' + cur + ' look.');
  });

  // ---------- login / logout ----------
  function logout() {
    state.token = ''; ssDel('dms_token');
    state.clients = []; state.clientId = '';
    $('clientbox').hidden = true;
    location.hash = '#login';
    render();
  }
  $('logout').addEventListener('click', logout);

  function renderLogin() {
    document.title = 'Log in — DM Setter';
    var form = h('form', { class: 'card', style: 'max-width:26rem;margin:11vh auto 0;' },
      h('h1', { text: 'Welcome back', style: 'font-size:1.9rem;font-weight:800;letter-spacing:-0.03em;margin:0 0 4px;' }),
      h('p', { class: 'sub', text: 'One shared password for you and your team. It is the ADMIN_TOKEN you set when you deployed.' }),
      h('label', { for: 'token' }, 'Admin password'),
      h('input', { id: 'token', type: 'password', autocomplete: 'current-password', 'aria-describedby': 'token-hint', required: true }),
      h('p', { id: 'token-hint', class: 'hint', text: 'Kept only in this browser tab. Nothing is stored on the server side of this page.' }),
      h('p', {}, h('button', { type: 'submit', text: 'Log in' })));
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      state.token = form.querySelector('#token').value.trim();
      api('GET', '/api/clients').then(function (list) {
        ssSet('dms_token', state.token);
        state.clients = list;
        location.hash = '#home';
        render();
        say('Logged in.');
      }).catch(function (err) { state.token = ''; fail(err); });
    });
    var page = $('page'); clear(page); page.appendChild(form);
  }

  // ---------- clients (campaigns) ----------
  function ensureClientId() {
    if (!state.clients.length) return null;
    var ids = state.clients.map(function (c) { return c.id; });
    if (!state.clientId || ids.indexOf(state.clientId) === -1) state.clientId = ids[0];
    lsSet('dms_client', state.clientId);
    return state.clientId;
  }
  function currentClient() {
    for (var i = 0; i < state.clients.length; i++) if (state.clients[i].id === state.clientId) return state.clients[i];
    return state.clients[0] || null;
  }
  function fillClientSelect() {
    var box = $('clientbox');
    if (!state.clients.length) { box.hidden = true; return; }
    box.hidden = false;
    var sel = $('client-select'); clear(sel);
    state.clients.forEach(function (c) {
      var o = h('option', { value: c.id, text: c.name });
      if (c.id === state.clientId) o.selected = true;
      sel.appendChild(o);
    });
    sel.onchange = function () {
      state.clientId = this.value;
      lsSet('dms_client', this.value);
      state.askHistory = [];
      state.leadIndex = [];
      render();
    };
    updateHoldBtn();
  }
  // ---------- pause button (send hold) ----------
  function updateHoldBtn() {
    var btn = $('hold-btn'); if (!btn) return;
    var c = currentClient();
    var on = !!(c && c.sendHold);
    btn.textContent = on ? 'Resume sending' : 'Pause sending';
    btn.className = on ? '' : 'secondary';
    var hint = $('hold-hint');
    if (hint) hint.textContent = on
      ? 'PAUSED. The AI still reads, scores and plans, but nothing goes out until you resume.'
      : 'Freeze every message. Reading, scoring and planning continue.';
  }
  $('hold-btn').addEventListener('click', function () {
    var c = currentClient(); if (!c) return;
    var btn = $('hold-btn'); btn.disabled = true;
    var to = !c.sendHold;
    api('POST', '/api/clients/' + c.id + '/send-hold', { on: to }).then(function () {
      c.sendHold = to; btn.disabled = false; updateHoldBtn();
      say(to
        ? 'Sending paused. The AI keeps analyzing every message, but nothing goes out.'
        : 'Sending resumed. Stale queued replies were thrown out; fresh ones flow again.');
    }).catch(function (e) { btn.disabled = false; fail(e); });
  });
  function requireClient(page) {
    if (!state.clients.length) { renderNoClients(page); return false; }
    ensureClientId();
    fillClientSelect();
    return true;
  }
  function renderNoClients(page) {
    var div = h('div', { class: 'card' },
      h('h1', { text: 'Add your first campaign' }),
      h('p', { class: 'sub', text: 'The AI works per campaign: its offer, its tone, its rules. Add one and every other page fills up.' }),
      h('p', {}, h('button', { type: 'button', text: 'Add a campaign', onclick: function () { location.hash = '#campaigns'; } })));
    clear($('page')); $('page').appendChild(div);
  }

  // ---------- router ----------
  var TITLES = {
    home: 'Home', inbox: 'Inbox', pipeline: 'Pipeline', campaigns: 'Campaigns', comments: 'Comments',
    analytics: 'Analytics', studio: 'AI Studio', ask: 'Ask AI', settings: 'Settings', safety: 'Safety Log',
    health: 'Health & help', login: 'Log in',
  };
  var RENDERERS = {};
  // renderLogin is a function declaration (hoisted), so it can be registered here.
  // A missing registration meant every first visit (no stored token → login route)
  // crashed the router and left the main area blank. Never let that happen again.
  RENDERERS.login = renderLogin;
  function render() {
    var route = (location.hash || '#home').replace('#', '') || 'home';
    if (route === 'test') route = 'studio';
    if (route === 'conversations') route = 'inbox';   // old bookmarks keep working
    if (route === 'clients') route = 'campaigns';     // old bookmarks keep working
    if (!RENDERERS[route]) route = 'home';
    if (!state.token) route = 'login';
    if (!RENDERERS[route]) { renderLogin(); return; }       // belt and braces: never crash the router
    closeSidebar();
    clear($('page'));
    $('status').textContent = '';
    $('mob-title').textContent = TITLES[route] || 'DM Setter';
    document.title = (TITLES[route] || 'DM Setter') + ' — DM Setter';
    var navs = document.querySelectorAll('.side-nav a, .tabbar a');
    for (var i = 0; i < navs.length; i++) {
      var navKey = navs[i].getAttribute('data-nav') || navs[i].getAttribute('data-tabnav');
      if (navKey === route) navs[i].setAttribute('aria-current', 'page');
      else navs[i].removeAttribute('aria-current');
    }
    try {
      RENDERERS[route]();
    } catch (err) {
      // A page that throws must still paint something (never a blank main area).
      var page = $('page'); clear(page);
      page.appendChild(h('div', { class: 'card' },
        h('h1', { text: 'This page hit a snag' }),
        h('p', { class: 'sub', text: String((err && err.message) || err) + ' — refresh the page; your data is unaffected.' })));
    }
    $('main').focus({ preventScroll: false });
  }
  window.addEventListener('hashchange', render);

  // ---------- page header helper ----------
  function pageHeader(title, sub, actions) {
    var wrap = h('div', { class: 'titlerow' },
      h('div', { class: 'grow' }, h('h1', { text: title }), sub ? h('p', { class: 'sub', text: sub }) : null),
      h('div', { class: 'titleactions' }, actions || []));
    return wrap;
  }

  // ---------- notifications (bell) ----------
  var bellBtn = null;
  var notifOpen = false;
  function refreshNotifBadge() {
    var badges = document.querySelectorAll('.navbadge[data-notifbadge]');
    for (var i = 0; i < badges.length; i++) {
      clear(badges[i]);
      if (state.notifUnread > 0) { badges[i].hidden = false; badges[i].appendChild(document.createTextNode(state.notifUnread > 9 ? '9+' : String(state.notifUnread))); }
      else badges[i].hidden = true;
    }
  }
  function pollNotifications() {
    if (!state.token) return;
    api('GET', '/api/notifications' + (state.clientId ? '?clientId=' + encodeURIComponent(state.clientId) : '')).then(function (r) {
      state.notifUnread = r.unread || 0;
      refreshNotifBadge();
    }).catch(function () { /* the bell never breaks a page */ });
  }
  function buildNotifPanel(anchorBtn) {
    var wrap = anchorBtn.parentElement;
    var existing = wrap.querySelector('.notifpanel');
    if (existing) { existing.remove(); notifOpen = false; return; }
    notifOpen = true;
    var panel = h('div', { class: 'notifpanel', role: 'dialog', 'aria-label': 'Notifications' },
      h('div', { class: 'nhead' },
        h('b', { text: 'Notifications' }),
        h('button', { type: 'button', class: 'linkbtn small secondary', text: 'Mark all read', onclick: function () {
          api('POST', '/api/notifications/read-all' + (state.clientId ? '?clientId=' + encodeURIComponent(state.clientId) : '')).then(function () {
            panel.remove(); notifOpen = false; state.notifUnread = 0; refreshNotifBadge(); say('All notifications marked read.');
          }).catch(fail);
        } })),
      h('div', { class: 'nlist' }, h('p', { class: 'hint', style: 'padding:14px 16px;', text: 'Loading…' })));
    wrap.appendChild(panel);
    var list = panel.querySelector('.nlist');
    api('GET', '/api/notifications' + (state.clientId ? '?clientId=' + encodeURIComponent(state.clientId) : '')).then(function (r) {
      state.notifUnread = r.unread || 0; refreshNotifBadge();
      clear(list);
      if (!(r.rows || []).length) { list.appendChild(h('p', { class: 'empty', style: 'padding:16px;', text: 'Nothing yet. Handoffs, held comments, bookings and Safe Lock events show up here.' })); return; }
      r.rows.forEach(function (n) {
        var item = h('div', { class: 'nitem' + (n.read ? '' : ' unread') },
          h('b', { text: n.title }),
          h('p', { class: 'hint', text: n.body || '' }),
          h('p', { class: 'hint', text: when(n.createdAt) }));
        if (!n.read) {
          item.addEventListener('click', function () {
            api('POST', '/api/notifications/' + n.id + '/read').then(function () { item.classList.remove('unread'); state.notifUnread = Math.max(0, state.notifUnread - 1); refreshNotifBadge(); }).catch(function () { });
          });
        }
        list.appendChild(item);
      });
    }).catch(function (e) { clear(list); list.appendChild(h('p', { class: 'empty', style: 'padding:16px;', text: e.message })); });
    setTimeout(function () {
      var closer = function (ev) {
        if (notifOpen && panel.parentElement && !panel.contains(ev.target) && ev.target !== anchorBtn && !anchorBtn.contains(ev.target)) { panel.remove(); notifOpen = false; document.removeEventListener('click', closer); }
      };
      document.addEventListener('click', closer);
    }, 10);
  }
  function ensureBell() {
    // Desktop: the bell lives at the top of the sidebar footer. Mobile: it is already in the bar.
    if (bellBtn) return;
    var foot = document.querySelector('.sidefoot');
    if (!foot) return;
    var wrap = h('div', { class: 'notifwrap' });
    bellBtn = h('button', { type: 'button', class: 'secondary', text: '🔔 Notifications', 'aria-label': 'Notifications' },
      h('span', { class: 'navbadge', 'data-notifbadge': '1', hidden: true }));
    bellBtn.addEventListener('click', function () { buildNotifPanel(bellBtn); });
    wrap.appendChild(bellBtn);
    foot.insertBefore(wrap, foot.firstChild);
  }

  // ---------- quick search (command palette) ----------
  var paletteSel = 0;
  function closePalette() {
    var p = document.querySelector('.palette');
    if (p) p.remove();
  }
  function paletteOpen() { return !!document.querySelector('.palette'); }
  function paletteItems(query) {
    var items = [];
    var q = (query || '').toLowerCase();
    var navs = [['home', '⌂', 'Go to Home'], ['inbox', '✉', 'Go to Inbox'], ['pipeline', '≣', 'Go to Pipeline'],
      ['campaigns', '◈', 'Go to Campaigns'], ['comments', '❑', 'Go to Comments'], ['analytics', '▲', 'Go to Analytics'],
      ['studio', '✎', 'Go to AI Studio'], ['ask', '✦', 'Go to Ask AI'], ['settings', '⚙', 'Go to Settings'],
      ['safety', '⛨', 'Go to Safety Log'], ['health', '♥', 'Go to Health & help']];
    navs.forEach(function (n) {
      if (!q || n[2].toLowerCase().indexOf(q) !== -1) items.push({ kind: 'nav', route: n[0], icon: n[1], label: n[2] });
    });
    if (state.token && state.clients.length) {
      state.leadIndex.forEach(function (lead) {
        var who = '@' + (lead.username || lead.platformUserId);
        if (!q || who.toLowerCase().indexOf(q.replace('@', '')) !== -1) items.push({ kind: 'lead', id: lead.id, icon: '👤', label: who + ' — ' + (STATE_LABELS[lead.state] || pretty(lead.state)) });
      });
    }
    if (!q || 'toggle theme'.indexOf(q) !== -1) items.push({ kind: 'action', act: 'theme', icon: '◐', label: 'Toggle light / dark' });
    if (!q || 'pause sending'.indexOf(q) !== -1) items.push({ kind: 'action', act: 'hold', icon: '⏸', label: currentClient() && currentClient().sendHold ? 'Resume sending (this campaign)' : 'Pause sending (this campaign)' });
    if (!q || 'stop everything'.indexOf(q) !== -1) items.push({ kind: 'action', act: 'stopall', icon: '⛔', label: 'STOP EVERYTHING (all campaigns)' });
    return items.slice(0, 12);
  }
  function renderPaletteList(box, query) {
    clear(box);
    var items = paletteItems(query);
    if (!items.length) { box.appendChild(h('p', { class: 'empty', style: 'padding:10px 14px;', text: 'Nothing matches that.' })); return; }
    if (paletteSel >= items.length) paletteSel = items.length - 1;
    items.forEach(function (it, i) {
      var btn = h('button', { type: 'button', class: 'pitem' + (i === paletteSel ? ' sel' : '') },
        h('span', { class: 'dot', text: it.icon, 'aria-hidden': 'true' }), it.label);
      btn.addEventListener('click', function () { palettePick(it); });
      box.appendChild(btn);
    });
  }
  function palettePick(it) {
    closePalette();
    if (it.kind === 'nav') { location.hash = '#' + it.route; return; }
    if (it.kind === 'lead') { openConvModal(it.id, null); return; }
    if (it.act === 'theme') { $('theme-toggle').click(); return; }
    if (it.act === 'hold') { $('hold-btn').click(); return; }
    if (it.act === 'stopall') { stopEverythingFlow(); return; }
  }
  function openPalette() {
    if (!state.token || paletteOpen()) return;
    paletteSel = 0;
    var input = h('input', { type: 'search', placeholder: 'Search leads, pages, actions…', 'aria-label': 'Quick search' });
    var list = h('div', { class: 'plist' });
    var dlg = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Quick search' }, input, list);
    var overlay = h('div', { class: 'overlay palette' }, dlg);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) closePalette(); });
    $('modal-root').appendChild(overlay);
    input.focus();
    input.addEventListener('input', function () { paletteSel = 0; renderPaletteList(list, input.value); });
    input.addEventListener('keydown', function (e) {
      var items = paletteItems(input.value);
      if (e.key === 'ArrowDown') { e.preventDefault(); paletteSel = Math.min(items.length - 1, paletteSel + 1); renderPaletteList(list, input.value); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); paletteSel = Math.max(0, paletteSel - 1); renderPaletteList(list, input.value); }
      else if (e.key === 'Enter' && items[paletteSel]) { e.preventDefault(); palettePick(items[paletteSel]); }
      else if (e.key === 'Escape') { closePalette(); }
    });
    renderPaletteList(list, '');
  }
  document.addEventListener('keydown', function (e) {
    if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); openPalette(); return; }
    if (e.key === 'Escape') { closeSidebar(); closeConvModal(); }
  });
  function loadLeadIndex() {
    // Fresh cache every 30s at most; the palette and inbox search share it.
    if (state.leadIndex.length && Date.now() - state.leadIndexAt < 30_000) return Promise.resolve();
    return api('GET', '/api/clients/' + state.clientId + '/pipeline').then(function (rows) {
      state.leadIndex = (rows || []).slice(0, 60);
      state.leadIndexAt = Date.now();
    }).catch(function () { });
  }

  // ---------- STOP EVERYTHING ----------
  function stopEverythingFlow() {
    var anyOn = state.clients.some(function (c) { return c.sendHold; });
    var to = !anyOn;
    confirmDialog(
      to ? 'Stop everything?' : 'Resume everything?',
      to ? 'Every campaign stops sending immediately. The AI keeps reading and planning. You can resume per campaign or all at once.'
         : 'Sending resumes for every campaign that was stopped. Stale queued replies are thrown out first.',
      to ? 'Yes, stop everything' : 'Yes, resume', to,
      function () {
        api('POST', '/api/safelock/stop-all', { on: to }).then(function (r) {
          api('GET', '/api/clients').then(function (list) { state.clients = list; ensureClientId(); fillClientSelect(); updateHoldBtn(); render(); }).catch(function () { render(); });
          say(to ? 'Everything stopped. Nothing will go out until you resume.' : 'Resumed for ' + (r.changed || 0) + ' campaign(s).');
        }).catch(fail);
      });
  }
  function confirmDialog(title, body, yesLabel, danger, onYes) {
    var dlg = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, style: 'width:min(430px,100%);' },
      h('h2', { text: title, style: 'margin:0 0 6px;font-size:1.2rem;' }),
      h('p', { class: 'sub', text: body }),
      h('div', { class: 'row', style: 'justify-content:flex-end;' },
        h('button', { type: 'button', class: 'secondary', text: 'Cancel', onclick: function () { root.remove(); } }),
        h('button', { type: 'button', class: danger ? 'stop' : '', text: yesLabel, onclick: function () { root.remove(); onYes(); } })));
    var root = h('div', { class: 'overlay' }, dlg);
    root.addEventListener('click', function (e) { if (e.target === root) root.remove(); });
    $('modal-root').appendChild(root);
    dlg.querySelector('button').focus();
  }

  // ---------- mobile sidebar ----------
  function closeSidebar() {
    $('sidebar').classList.remove('open');
    $('scrim').hidden = true;
    $('menu-btn').setAttribute('aria-expanded', 'false');
  }
  $('menu-btn').addEventListener('click', function () {
    var open = !$('sidebar').classList.contains('open');
    $('sidebar').classList.toggle('open', open);
    $('scrim').hidden = !open;
    this.setAttribute('aria-expanded', String(open));
  });
  $('scrim').addEventListener('click', closeSidebar);
  $('more-btn').addEventListener('click', function () {
    // Mobile "More": the sidebar holds the full tab list.
    var open = !$('sidebar').classList.contains('open');
    $('sidebar').classList.toggle('open', open);
    $('scrim').hidden = !open;
    this.setAttribute('aria-expanded', String(open));
  });
  $('palette-btn').addEventListener('click', openPalette);
  $('mob-bell').addEventListener('click', function () { buildNotifPanel($('mob-bell')); });

  // ---------- modal (conversation detail) ----------
  var modalReturnFocus = null;
  function closeConvModal() {
    var root = $('modal-root');
    var convModal = root.querySelector('.overlay:not(.palette)');
    if (convModal) convModal.remove();
    if (modalReturnFocus && document.body.contains(modalReturnFocus)) { modalReturnFocus.focus(); modalReturnFocus = null; }
  }
  function openConvModal(convId, opener) {
    modalReturnFocus = opener || null;
    say('Loading conversation…');
    loadLeadIndex();
    var body = h('div', { class: 'stack' });
    var refresh = function () {
      api('GET', '/api/conversations/' + convId).then(function (fresh) {
        clear(body);
        fillConversationBody(body, fresh, refresh);
      }).catch(fail);
    };
    api('GET', '/api/conversations/' + convId).then(function (d) {
      var root = $('modal-root'); 
      var old = root.querySelector('.overlay:not(.palette)');
      if (old) old.remove();
      var dlg = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Conversation with @' + (d.conversation.username || 'unknown') },
        h('div', { class: 'row spread' },
          h('h2', { text: '@' + (d.conversation.username || 'unknown'), style: 'margin:0;' }),
          h('button', { type: 'button', class: 'secondary small', text: 'Close', onclick: closeConvModal })),
        body);
      var overlay = h('div', { class: 'overlay' }, dlg);
      overlay.addEventListener('click', function (e) { if (e.target === overlay) closeConvModal(); });
      root.appendChild(overlay);
      fillConversationBody(body, d, refresh);
      dlg.querySelector('button').focus();
      say('Conversation opened.');
    }).catch(fail);
  }

// __JS_PART_2__

  // ---------- shared conversation pieces ----------
  function modeOptions() {
    var out = [{ value: '', label: 'Campaign default' }];
    state.modes.forEach(function (m) { if (m.id !== 'paused_human') out.push({ value: m.id, label: m.label }); });
    out.push({ value: 'paused_human', label: 'Paused (human handling)' });
    return out;
  }
  function modeLabel(id) {
    for (var i = 0; i < state.modes.length; i++) if (state.modes[i].id === id) return state.modes[i].label;
    return MODE_FALLBACK_LABELS[id] || pretty(id) || 'Campaign default';
  }
  function tagEditorEl(convId, tags, refresh) {
    var wrap = h('div', { class: 'row', style: 'gap:6px;' });
    (tags || []).forEach(function (t) {
      wrap.appendChild(h('span', { class: 'tag accent' }, t,
        h('span', { class: 'x', role: 'button', tabindex: '0', 'aria-label': 'Remove tag ' + t, text: '×', onclick: function () {
          var next = tags.filter(function (x) { return x !== t; });
          api('POST', '/api/conversations/' + convId + '/tags', { tags: next }).then(function () { say('Tag removed.'); refresh(); }).catch(fail);
        } })));
    });
    var input = h('input', { type: 'text', placeholder: 'add tag…', 'aria-label': 'Add a tag', style: 'max-width:9rem;min-height:34px;padding:4px 10px;font-size:0.84rem;' });
    input.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      var v = input.value.trim().toLowerCase();
      if (!v) return;
      var next = (tags || []).concat([v]).slice(0, 12);
      api('POST', '/api/conversations/' + convId + '/tags', { tags: next }).then(function () { say('Tag added.'); refresh(); }).catch(fail);
    });
    wrap.appendChild(input);
    return wrap;
  }
  function scoreSignalsEl(signals, score) {
    if (!signals || !signals.length) return null;
    var card = h('div', { class: 'card', style: 'margin-top:10px;padding:14px 16px;' },
      h('h3', { text: 'Why this score', style: 'margin:0 0 4px;font-size:0.95rem;' }),
      h('p', { class: 'hint', text: 'Signals the AI picked up from what they actually said' + (score != null ? ' (score ' + score + '/100)' : '') + ':' }));
    var ul = h('ul', { class: 'needlist' });
    signals.forEach(function (s) { ul.appendChild(h('li', {}, h('span', { class: 'tag warn', text: s }))); });
    card.appendChild(ul);
    return card;
  }
  function handoffDraftEl(draft) {
    if (!draft) return null;
    return h('div', { class: 'propbox', style: 'margin-top:10px;' },
      h('b', { text: 'Suggested reply (from the AI)' }),
      h('p', { style: 'white-space:pre-wrap;margin:6px 0;', text: draft }),
      h('button', { type: 'button', class: 'secondary small', text: 'Copy', onclick: function () {
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(draft).then(function () { say('Draft copied. Paste it into Instagram.'); }, function () { say('Draft shown above.'); });
        else say('Draft shown above.');
      } }));
  }
  function messagesEl(messages) {
    var box = h('div', { class: 'msgs', 'aria-label': 'Chat messages' });
    var lastDay = '';
    (messages || []).forEach(function (m) {
      var lead = m.direction === 'in';
      var d = m.at ? new Date(m.at).toDateString() : '';
      if (d && d !== lastDay) {
        lastDay = d;
        box.appendChild(h('div', { class: 'hint', style: 'text-align:center;font-size:0.74rem;margin:6px 0 2px;', text: day(m.at) }));
      }
      var bubble = h('div', { class: 'msg ' + (lead ? 'in' : 'out') },
        h('div', { text: m.body }),
        h('div', { class: 'meta', text: (lead ? 'Lead · ' : 'Assistant · ') + when(m.at) }));
      box.appendChild(bubble);
    });
    if (!messages || !messages.length) box.appendChild(h('p', { class: 'empty', text: 'No messages yet.' }));
    return box;
  }
  function milestonesEl(milestones) {
    var ol = h('ol', { class: 'needlist', 'aria-label': 'What has happened so far' });
    var icons = { booking_link_sent: '➜', comment_dm_sent: '❑', human_takeover: '✋', ai_resumed: '▶', opt_out: '⛔', window_blocked: '⏰', next_followup: '⏱', returning_lead: '↩', away_ack_sent: '🌙', handoff_draft: '💡', safelock_blocked: '⛨', duplicate_suppressed: '⧗', quiet_hours_deferred: '🌙' };
    (milestones || []).forEach(function (m) {
      ol.appendChild(h('li', {},
        h('span', { class: 'dot', text: icons[m.kind] || '·', 'aria-hidden': 'true' }),
        h('div', { class: 'what' },
          h('b', { text: m.label }),
          h('div', { class: 'detail', text: (m.atLocal || 'unknown time') + (m.detail ? ' — ' + m.detail : '') }))));
    });
    if (!milestones || !milestones.length) ol.appendChild(h('p', { class: 'empty', text: 'Nothing notable yet.' }));
    return ol;
  }
  function askAboutLead(convId, container) {
    var ta = h('textarea', { id: 'bot-q', 'aria-label': 'Ask about this lead', placeholder: 'e.g. How does this person talk? What objections came up? When did we send the booking link?' });
    var out = h('div', {});
    var btn = h('button', { type: 'submit', class: 'small', text: 'Ask about this lead' });
    var form = h('form', {},
      h('label', { for: 'bot-q' }, 'Ask about this lead'),
      ta,
      h('p', { class: 'hint', text: 'The answer uses only this conversation, and quotes the person word for word with times.' }),
      h('p', {}, btn), out);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var q = ta.value.trim();
      if (!q) { say('Type a question about the lead first.', true); return; }
      btn.disabled = true; say('Thinking…'); clear(out);
      api('POST', '/api/conversations/' + convId + '/ask', { question: q }).then(function (r) {
        clear(out);
        out.appendChild(h('div', { class: 'ai-msg bot', text: r.answer }));
        if (r.unverifiedQuotes && r.unverifiedQuotes.length) {
          out.appendChild(h('p', { class: 'hint', text: 'Heads up: the model invented a quote, so this answer was rebuilt from the raw thread data instead.' }));
        }
        (r.references || []).forEach(function (x) {
          out.appendChild(h('blockquote', { style: 'border-left:3px solid var(--line-strong);margin:8px 0;padding:4px 10px;color:var(--muted);font-size:0.88rem;' },
            x.atLocal + ' · ' + (x.who === 'lead' ? 'Lead' : 'Us') + ': “' + x.quote + '”'));
        });
        say('Answer ready.');
      }).catch(fail).finally(function () { btn.disabled = false; });
    });
    container.appendChild(form);
  }
  function fillConversationBody(container, d, refresh) {
    var c = d.conversation;
    var paused = c.humanTakeover || c.mode === 'paused_human';

    var modeSel = h('select', { id: 'd-mode', 'aria-label': 'How the AI handles this thread' });
    modeOptions().forEach(function (o) {
      var op = h('option', { value: o.value, text: o.label });
      if ((c.mode || '') === o.value) op.selected = true;
      modeSel.appendChild(op);
    });
    var callSel = h('select', { id: 'd-call', 'aria-label': 'Call status' });
    CALLS.forEach(function (v) {
      var op = h('option', { value: v, text: CALL_LABELS[v] });
      if (c.callStatus === v) op.selected = true;
      callSel.appendChild(op);
    });

    var details = h('div', {},
      h('dl', { class: 'dl' },
        h('dt', { text: 'Where they stand' }), h('dd', {}, h('span', { class: 'tag ' + (c.state === 'needs_human' ? 'bad' : 'accent'), text: STATE_LABELS[c.state] || pretty(c.state) })),
        h('dt', { text: 'How interested they seem' }), h('dd', { text: c.leadScore == null ? 'Not scored yet' : c.leadScore + ' out of 100' }),
        h('dt', { text: 'How they found us' }), h('dd', { text: c.source === 'comment_opener' ? 'We DM’d them after they commented' : c.source === 'story_reply' ? 'They replied to a story' : c.source === 'ad_comment' ? 'They commented on an ad' : 'They messaged first' }),
        h('dt', { text: 'Call status' }), h('dd', { text: CALL_LABELS[c.callStatus] || pretty(c.callStatus) }),
        h('dt', { text: 'Next follow-up' }),
        h('dd', { text: c.nextFollowUpAt ? when(c.nextFollowUpAt) + (c.goal ? ' — ' + (GOAL_LABELS[c.goal] || pretty(c.goal)) : '') : 'None planned' }),
        h('dt', { text: 'Booking link sent' }), h('dd', { text: c.bookingLinkSentAt ? when(c.bookingLinkSentAt) : 'Not yet' }),
        h('dt', { text: 'DM’d from comment' }), h('dd', { text: c.commentDmSentAt ? when(c.commentDmSentAt) : 'No' }),
        h('dt', { text: 'AI state' }), h('dd', {}, paused ? h('span', { class: 'tag bad', text: 'Paused — a human is handling this' }) : h('span', { class: 'tag ok', text: 'AI is answering' }))),
      h('h3', { text: 'Tags', style: 'margin:12px 0 2px;font-size:0.95rem;' }),
      tagEditorEl(c.id, c.tags, refresh),
      scoreSignalsEl(c.scoreSignals, c.leadScore),
      handoffDraftEl(d.handoffDraft));

    var actions = h('div', { class: 'row', style: 'margin-top:10px;' },
      h('button', { type: 'button', class: paused ? 'secondary' : 'danger', text: paused ? 'Hand back to the AI' : 'Pause the AI — take over myself',
        onclick: function () {
          var path = paused ? '/handback' : '/takeover';
          api('POST', '/api/conversations/' + c.id + path).then(function () {
            say(paused ? 'Handed back. The AI picks this thread up again.' : 'You have it. The AI will not send anything here.');
            refresh();
          }).catch(fail);
        } }));

    var left = h('div', {},
      h('h3', { text: 'The chat' }), messagesEl(d.messages),
      h('h3', { text: 'What has happened so far' }), milestonesEl(d.milestones));
    var right = h('div', {},
      h('h3', { text: 'Lead details' }), details,
      h('h3', { text: 'Switches for this thread' }),
      h('label', { for: 'd-mode' }, 'How the AI handles this thread'),
      modeSel,
      h('p', { class: 'hint', text: 'Thread setting wins over the campaign default. Paused means the AI sends nothing here.' }),
      h('p', {}, h('button', { type: 'button', class: 'secondary small', text: 'Apply mode', onclick: function () {
        api('POST', '/api/conversations/' + c.id + '/mode', { mode: modeSel.value || null }).then(function () { say('Mode updated.'); refresh(); }).catch(fail);
      } })),
      h('label', { for: 'd-call' }, 'Call status'),
      callSel,
      h('p', { class: 'hint', text: 'Keeps the nudges honest: confirming a call cancels “please book” messages; a no-show starts gentle rebooking.' }),
      h('p', {}, h('button', { type: 'button', class: 'secondary small', text: 'Apply call status', onclick: function () {
        api('POST', '/api/conversations/' + c.id + '/call-status', { status: callSel.value }).then(function () { say('Call status updated.'); refresh(); }).catch(fail);
      } })),
      actions,
      h('h3', { text: 'Ask about this lead' }),
      (function () { var box = h('div', {}); askAboutLead(c.id, box); return box; })());

    container.appendChild(details);
    container.appendChild(h('hr', { class: 'divider' }));
    container.appendChild(left);
    container.appendChild(h('div', {}, right));
  }

  // ---------- HOME ----------
  var NEED_TAGS = {
    needs_human: ['Handoff to you', 'bad'], flagged_comment: ['Flagged comment', 'bad'],
    held_comment: ['Held for review', 'warn'], no_show: ['Missed their call', 'warn'], cancelled_call: ['Call cancelled', 'warn'],
  };
  function safeBanner(o, client) {
    if (!o || !client) return null;
    if (client.sendHold) {
      var tripped = o.brakeReason && String(o.brakeReason).indexOf('safelock_breaker') === 0;
      return h('div', { class: 'banner bad' },
        h('div', { class: 'grow' },
          h('b', { text: tripped ? 'The Safe Lock stopped this campaign automatically' : 'Sending is paused for this campaign' }),
          h('p', { class: 'hint', text: tripped ? 'Something looked wrong (an error storm, a send spike or the same text repeating), so everything froze until you checked it. Resume when you are happy, or open the Safety Log to see what was blocked.' : 'Nothing goes out until you press Resume. The AI keeps reading, scoring and planning.' })),
        h('button', { type: 'button', class: 'small', text: 'Resume sending', onclick: function () { $('hold-btn').click(); } }));
    }
    if (o.workerAlive === false) {
      return h('div', { class: 'banner warnb' },
        h('div', { class: 'grow' },
          h('b', { text: 'The worker is not responding' }),
          h('p', { class: 'hint', text: 'Messages are being read but not sent or answered. Check the Health page — on Railway, look at the service logs.' })));
    }
    return null;
  }
  RENDERERS.home = function () {
    if (!requireClient()) return;
    var page = $('page');
    var client = currentClient();
    var multi = state.clients.length > 1;

    var scope = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Home scope' },
      h('button', { type: 'button', 'aria-pressed': 'true', text: 'This campaign' }),
      multi ? h('button', { type: 'button', 'aria-pressed': 'false', text: 'All campaigns' }) : null);
    var metrics = h('div', { class: 'metrics', 'aria-label': 'Last 24 hours' });
    var needsList = h('ul', { class: 'needlist' });
    var needsCard = h('div', { class: 'card' },
      h('div', { class: 'row spread' },
        h('div', {}, h('h2', { text: 'Needs you' }), h('p', { class: 'sub', text: 'Handoffs, held comments, no-shows — the things the AI steps back from. Each handoff carries the AI’s suggested reply.' })),
        h('span', { id: 'worker-chip' })),
      needsList);

    var stopBtn = h('button', { type: 'button', class: state.clients.some(function (c) { return c.sendHold; }) ? 'ghost' : 'danger', text: state.clients.some(function (c) { return c.sendHold; }) ? 'Resume everything' : 'Stop everything', onclick: stopEverythingFlow });
    page.appendChild(pageHeader('Home', 'Live for ' + client.name + ' — the rolling last 24 hours.', [scope, stopBtn]));
    page.appendChild(metrics);
    page.appendChild(needsCard);
    page.appendChild(buildAskBox(true));

    scope.querySelectorAll('button').forEach(function (b) {
      b.addEventListener('click', function () {
        scope.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-pressed', 'false'); });
        b.setAttribute('aria-pressed', 'true');
        if (b.textContent === 'All campaigns') renderAllHome(); else { render(); }
      });
    });

    Promise.all([
      api('GET', '/api/clients/' + state.clientId + '/overview'),
      api('GET', '/api/clients/' + state.clientId + '/analytics?days=14').catch(function () { return null; }),
    ]).then(function (res) {
      var o = res[0];
      var an = res[1];
      clear(metrics);
      metrics.appendChild(metricEl('Messages sent', String(o.today.dmsSent), an ? sparkline(an.series.map(function (d) { return d.sent; }), 64, 26, 'var(--accent)') : null, '24h'));
      metrics.appendChild(metricEl('Replies from leads', String(o.today.repliesIn), an ? sparkline(an.series.map(function (d) { return d.received; }), 64, 26, '#34c759') : null, '24h'));
      metrics.appendChild(metricEl('New leads', String(o.today.newLeads), an ? sparkline(an.series.map(function (d) { return d.newLeads; }), 64, 26, '#5e5ce6') : null, '24h'));
      metrics.appendChild(metricEl('Calls booked', String(o.today.callsBooked), null, '24h'));
      metrics.appendChild(metricEl('Sales', money(o.today.revenueCents), null, o.today.sales + (o.today.sales === 1 ? ' sale' : ' sales')));
      metrics.appendChild(metricEl('Comment DMs', String(o.today.commentDmsSent), null, o.today.openersPending + ' waiting in queue'));

      var chip = $('worker-chip'); clear(chip);
      if (o.workerAlive === true) chip.appendChild(h('span', { class: 'tag ok', text: 'Worker running' }));
      else if (o.workerAlive === false) chip.appendChild(h('span', { class: 'tag bad', text: 'Worker not responding' }));
      else chip.appendChild(h('span', { class: 'tag', text: 'Worker not checked in yet' }));

      var banner = safeBanner(o, client);
      if (banner) page.insertBefore(banner, metrics);

      clear(needsList);
      if (!o.needsYou.length) {
        needsList.appendChild(h('li', {}, h('div', { class: 'what' }, h('b', { text: 'Nothing needs you right now.' }),
          h('div', { class: 'detail', text: 'The AI has everything covered. New handoffs and held comments will show up here.' }))));
      }
      o.needsYou.forEach(function (item) {
        var t = NEED_TAGS[item.kind] || [pretty(item.kind), ''];
        var li = h('li', {},
          h('span', { class: 'tag ' + t[1], text: t[0] }),
          h('div', { class: 'what' },
            h('b', { text: item.title }),
            h('div', { class: 'detail', text: item.detail + (item.at ? ' · ' + when(item.at) : '') })),
          item.conversationId ? h('button', { type: 'button', class: 'secondary small', text: 'Open chat', onclick: function (e) { openConvModal(item.conversationId, e.target); } }) : null,
          item.commentId ? h('button', { type: 'button', class: 'secondary small', text: 'Review comment', onclick: function () { location.hash = '#comments'; } }) : null);
        needsList.appendChild(li);
      });
      updateNeedBadge(o.counts.heldComments + o.counts.flaggedComments);
      pollNotifications();
    }).catch(fail);
  };

  /** All-campaigns view: one row per business with the rolling 24h numbers. */
  function renderAllHome() {
    var page = $('page');
    clear(page);
    page.appendChild(pageHeader('All campaigns', 'Every business at a glance, rolling last 24 hours.'));
    var grid = h('div', { class: 'card' }, h('p', { class: 'hint', text: 'Loading…' }));
    page.appendChild(grid);
    api('GET', '/api/overview/all').then(function (rows) {
      clear(grid);
      if (!rows.length) { grid.appendChild(h('p', { class: 'empty', text: 'No campaigns yet.' })); return; }
      var tb = h('tbody', {});
      rows.forEach(function (r) {
        var status = h('span', { class: 'tag ' + (r.sendHold ? 'bad' : r.braked ? 'warn' : 'ok'), text: r.sendHold ? 'Stopped' : r.braked ? 'Brake on' : 'Running' });
        tb.appendChild(h('tr', {},
          h('th', { scope: 'row', text: r.name }),
          h('td', {}, status),
          h('td', { text: String(r.sent) }),
          h('td', { text: String(r.replies) }),
          h('td', { text: String(r.booked) }),
          h('td', { text: money(r.revenueCents) }),
          h('td', {}, r.needsYou > 0 ? h('span', { class: 'tag bad', text: r.needsYou + ' need you' }) : h('span', { class: 'tag ok', text: 'clear' })),
          h('td', {}, h('button', { type: 'button', class: 'secondary small', text: 'Open', onclick: function () {
            state.clientId = r.id; lsSet('dms_client', r.id); state.askHistory = []; state.leadIndex = [];
            ensureClientId(); fillClientSelect(); location.hash = '#home'; render();
          } }))));
      });
      grid.appendChild(h('div', { class: 'scroll' }, h('table', {},
        h('caption', { text: 'Rolling last 24 hours per campaign' }),
        h('thead', {}, h('tr', {},
          h('th', { scope: 'col', text: 'Campaign' }), h('th', { scope: 'col', text: 'Status' }), h('th', { scope: 'col', text: 'Sent' }),
          h('th', { scope: 'col', text: 'Replies' }), h('th', { scope: 'col', text: 'Booked' }), h('th', { scope: 'col', text: 'Sales' }),
          h('th', { scope: 'col', text: 'Needs you' }), h('th', { scope: 'col', text: '' }))), tb)));
    }).catch(fail);
  }

  function metricEl(label, value, spark, small) {
    return h('div', { class: 'metric' }, h('dt', { text: label }), h('dd', { text: value }), small ? h('small', { text: small }) : null, spark || null);
  }
  function updateNeedBadge(n) {
    state.lastNeedCount = n;
    var navs = document.querySelectorAll('.side-nav a[data-nav="comments"] .navbadge, #mob-count');
    for (var i = 0; i < navs.length; i++) {
      clear(navs[i]);
      if (n > 0) { navs[i].hidden = false; navs[i].appendChild(document.createTextNode(String(n))); }
      else navs[i].hidden = true;
    }
  }
  function buildAskBox(small) {
    var ta = h('textarea', { id: 'home-ask', 'aria-label': 'Ask your AI', placeholder: 'e.g. Who is hottest right now? Why did comments drop this week?' });
    var out = h('div', { class: 'aichat' });
    var btn = h('button', { type: 'submit', class: small ? 'small' : '', text: 'Ask your AI' });
    var form = h('form', { class: 'card' },
      h('h2', { text: 'Ask your AI' }),
      h('p', { class: 'sub', text: 'Answers come from your real data only. It never changes anything on its own — it proposes, you confirm.' }),
      ta, h('p', {}, btn), out);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var q = ta.value.trim();
      if (!q) { say('Type a question first.', true); return; }
      btn.disabled = true; say('Thinking…'); clear(out);
      runAsk(q, out, []).then(function () { ta.value = ''; })
        .catch(fail).finally(function () { btn.disabled = false; });
    });
    return form;
  }

  // ---------- ANALYTICS ----------
  RENDERERS.analytics = function () {
    if (!requireClient()) return;
    var page = $('page');
    var range = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Date range' },
      h('button', { type: 'button', 'data-days': '7', 'aria-pressed': 'false', text: '7 days' }),
      h('button', { type: 'button', 'data-days': '14', 'aria-pressed': 'true', text: '14 days' }),
      h('button', { type: 'button', 'data-days': '30', 'aria-pressed': 'false', text: '30 days' }));
    page.appendChild(pageHeader('Analytics', 'What actually happened: sends, replies, bookings and money.', [range,
      h('a', { class: 'chip', href: '/api/clients/' + state.clientId + '/export/analytics', text: 'Export CSV' })]));

    var metrics = h('div', { class: 'metrics' });
    var chartCard = h('div', { class: 'card' }, h('h2', { text: 'DMs sent vs replies' }), h('p', { class: 'sub', text: 'Each day: how many messages went out and how many replies came in. Spikes without replies are worth a look.' }), h('div', { id: 'an-chart' }, h('div', { class: 'skeleton', style: 'height:180px;' })));
    var funnelCard = h('div', { class: 'card' }, h('h2', { text: 'The funnel' }), h('p', { class: 'sub', text: 'Where leads come from and how far they get, in the range above.' }), h('div', { id: 'an-funnel' }, h('p', { class: 'hint', text: 'Loading…' })));
    var calCard = h('div', { class: 'card' }, h('h2', { text: 'Sending calendar' }), h('p', { class: 'sub', text: 'What went out each day, and what is queued. Quiet hours and caps are enforced before any of this sends.' }), h('div', { id: 'an-cal' }, h('p', { class: 'hint', text: 'Loading…' })));
    page.appendChild(metrics); page.appendChild(chartCard); page.appendChild(funnelCard); page.appendChild(calCard);

    var legend = h('p', { class: 'hint' });

    function load(days) {
      api('GET', '/api/clients/' + state.clientId + '/analytics?days=' + days).then(function (a) {
        clear(metrics);
        metrics.appendChild(metricEl('Messages sent', String(a.totals.sent), null, 'in ' + a.days + ' days'));
        metrics.appendChild(metricEl('Replies in', String(a.totals.received), null, a.replyRate != null ? Math.round(a.replyRate * 100) + '% reply rate' : ''));
        metrics.appendChild(metricEl('New leads', String(a.totals.newLeads)));
        metrics.appendChild(metricEl('Calls booked', String(a.totals.booked)));
        metrics.appendChild(metricEl('Sales', money(a.totals.revenueCents), null, a.totals.sales + (a.totals.sales === 1 ? ' sale' : ' sales')));

        var chart = $('an-chart'); clear(chart);
        chart.appendChild(barChart(a.series.map(function (d) { return d.day.slice(5); }), [
          { label: 'sent', color: '#0a84ff', values: a.series.map(function (d) { return d.sent; }) },
          { label: 'replies', color: '#34c759', values: a.series.map(function (d) { return d.received; }) },
          { label: 'booked', color: '#ff9f0a', values: a.series.map(function (d) { return d.booked; }) },
        ], 640, 190));
        clear(legend);
        [['#0a84ff', 'sent'], ['#34c759', 'replies'], ['#ff9f0a', 'booked']].forEach(function (p) {
          legend.appendChild(h('span', { class: 'tag', style: 'margin-right:6px;' }, h('span', { style: 'display:inline-block;width:9px;height:9px;border-radius:3px;background:' + p[0] + ';margin-right:5px;' }), p[1]));
        });
        chart.appendChild(legend);

        var fun = $('an-funnel'); clear(fun);
        if (!a.funnel.length) { fun.appendChild(h('p', { class: 'empty', text: 'No conversations in this range yet.' })); }
        else {
          var tb = h('tbody', {});
          a.funnel.forEach(function (f) {
            tb.appendChild(h('tr', {},
              h('th', { scope: 'row', text: pretty(f.source) }),
              h('td', { text: String(f.conversations) }),
              h('td', { text: String(f.replied) }),
              h('td', { text: String(f.qualified) }),
              h('td', { text: String(f.booked) }),
              h('td', { text: String(f.closed) }),
              h('td', { text: money(f.revenueCents) })));
          });
          fun.appendChild(h('div', { class: 'scroll' }, h('table', {},
            h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: 'How they found us' }), h('th', { scope: 'col', text: 'Leads' }), h('th', { scope: 'col', text: 'Replied' }),
              h('th', { scope: 'col', text: 'Qualified' }), h('th', { scope: 'col', text: 'Booked' }), h('th', { scope: 'col', text: 'Closed' }), h('th', { scope: 'col', text: 'Revenue' }))), tb)));
        }

        var cal = $('an-cal'); clear(cal);
        if (!a.calendar.length) { cal.appendChild(h('p', { class: 'empty', text: 'Nothing sent or queued yet.' })); }
        else {
          var tb2 = h('tbody', {});
          a.calendar.forEach(function (d) {
            var sentTxt = Object.keys(d.sent).map(function (k) { return pretty(k) + ' ' + d.sent[k]; }).join(', ') || '—';
            var pendTxt = Object.keys(d.pending).map(function (k) { return pretty(k) + ' ' + d.pending[k]; }).join(', ') || '—';
            tb2.appendChild(h('tr', {}, h('th', { scope: 'row', text: d.day }), h('td', { text: sentTxt }), h('td', { text: pendTxt })));
          });
          cal.appendChild(h('div', { class: 'scroll' }, h('table', {},
            h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: 'Day' }), h('th', { scope: 'col', text: 'Sent' }), h('th', { scope: 'col', text: 'Queued' }))), tb2)));
        }
      }).catch(fail);
    }
    range.querySelectorAll('button').forEach(function (b) {
      b.addEventListener('click', function () {
        range.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-pressed', 'false'); });
        b.setAttribute('aria-pressed', 'true');
        load(Number(b.getAttribute('data-days')));
      });
    });
    load(14);
  };

// __JS_PART_3__

  // ---------- INBOX ----------
  var inboxState = { rows: [], openId: null, filter: '', hits: null };
  RENDERERS.inbox = function () {
    if (!requireClient()) return;
    var page = $('page');
    var searchBtn = h('button', { type: 'button', class: 'secondary', text: 'Search all messages', onclick: function () { openSearchDialog(); } });
    page.appendChild(pageHeader('Inbox', 'Read every chat, pause the AI on a thread or take over yourself. If you reply from Instagram, the AI stays quiet automatically.', [searchBtn]));
    var wrap = h('div', { class: 'chatwrap' });
    var listCol = h('div', {}, h('label', { for: 'conv-filter', class: 'hint', style: 'font-weight:600;color:var(--fg);' }, 'Find a lead'),
      h('input', { id: 'conv-filter', type: 'search', placeholder: 'Search by name…', 'aria-label': 'Search conversations by name' }),
      h('p', { class: 'hint', text: 'Filters the list as you type. Use “Search all messages” for anything older.' }),
      h('div', { class: 'convlist', id: 'convlist' }));
    var chatCol = h('div', { id: 'inbox-chat' }, h('div', { class: 'skeleton', style: 'height:120px;margin-top:10px;' }));
    var detailCol = h('div', { id: 'inbox-detail' });
    wrap.appendChild(listCol); wrap.appendChild(chatCol); wrap.appendChild(detailCol);
    page.appendChild(wrap);

    $('conv-filter').addEventListener('input', function () { inboxState.filter = this.value.toLowerCase(); renderConvList(); });

    api('GET', '/api/clients/' + state.clientId + '/conversations').then(function (rows) {
      inboxState.rows = rows || [];
      state.leadIndex = (rows || []).slice(0, 60);
      state.leadIndexAt = Date.now();
      if (!rows.length) {
        clear(chatCol);
        chatCol.appendChild(h('p', { class: 'empty', text: 'No conversations yet. They appear here the moment someone comments or messages you.' }));
        return;
      }
      if (!inboxState.openId || !rows.some(function (r) { return r.id === inboxState.openId; })) inboxState.openId = rows[0].id;
      renderConvList();
      openInboxConv(inboxState.openId);
      pollNotifications();
    }).catch(fail);
  };
  function renderConvList() {
    var list = $('convlist'); if (!list) return;
    clear(list);
    var rows = inboxState.rows.filter(function (r) {
      var who = '@' + (r.username || r.platformUserId);
      return !inboxState.filter || who.toLowerCase().indexOf(inboxState.filter) !== -1;
    });
    if (!rows.length) { list.appendChild(h('p', { class: 'empty', text: 'No lead matches that search.' })); return; }
    rows.forEach(function (r) {
      var paused = r.humanTakeover || r.mode === 'paused_human';
      var btn = h('button', { type: 'button', class: 'convrow', 'aria-current': String(r.id === inboxState.openId), onclick: function () {
        inboxState.openId = r.id;
        renderConvList();
        openInboxConv(r.id);
      } },
        h('div', { class: 'who' }, h('span', { text: '@' + (r.username || r.platformUserId) }),
          r.returningLead ? h('span', { class: 'tag warn', text: '↩ returned' }) : null,
          r.state === 'needs_human' ? h('span', { class: 'tag bad', text: 'Needs you' }) : null,
          paused ? h('span', { class: 'tag warn', text: 'AI paused' }) : null),
        (r.tags && r.tags.length) ? h('div', { class: 'row', style: 'gap:4px;margin-top:3px;' }, r.tags.slice(0, 3).map(function (t) { return h('span', { class: 'tag accent', text: t }); })) : null,
        h('div', { class: 'prev', text: STATE_LABELS[r.state] || pretty(r.state) }));
      list.appendChild(btn);
    });
  }
  function openInboxConv(id) {
    var chat = $('inbox-chat'); var detail = $('inbox-detail');
    if (!chat || !detail) return;
    say('Loading conversation…');
    api('GET', '/api/conversations/' + id).then(function (d) {
      clear(chat); clear(detail);
      chat.appendChild(h('h2', { text: '@' + (d.conversation.username || 'unknown'), style: 'font-size:1.15rem;' }));
      chat.appendChild(messagesEl(d.messages));
      fillConversationSide(detail, d, function () { openInboxConv(id); });
      say('Conversation opened.');
    }).catch(fail);
  }
  /** Sidebar (right column) version of the details, without duplicating the chat. */
  function fillConversationSide(container, d, refresh) {
    var c = d.conversation;
    var paused = c.humanTakeover || c.mode === 'paused_human';
    var modeSel = h('select', { id: 'side-mode', 'aria-label': 'How the AI handles this thread' });
    modeOptions().forEach(function (o) {
      var op = h('option', { value: o.value, text: o.label });
      if ((c.mode || '') === o.value) op.selected = true;
      modeSel.appendChild(op);
    });
    var callSel = h('select', { id: 'side-call', 'aria-label': 'Call status' });
    CALLS.forEach(function (v) {
      var op = h('option', { value: v, text: CALL_LABELS[v] });
      if (c.callStatus === v) op.selected = true;
      callSel.appendChild(op);
    });
    container.appendChild(h('div', { class: 'card' },
      h('h2', { text: 'Lead details' }),
      h('dl', { class: 'dl' },
        h('dt', { text: 'Where they stand' }), h('dd', {}, h('span', { class: 'tag ' + (c.state === 'needs_human' ? 'bad' : 'accent'), text: STATE_LABELS[c.state] || pretty(c.state) })),
        h('dt', { text: 'How interested they seem' }), h('dd', { text: c.leadScore == null ? 'Not scored yet' : c.leadScore + ' out of 100' }),
        h('dt', { text: 'How they found us' }), h('dd', { text: c.source === 'comment_opener' ? 'DM’d after their comment' : c.source === 'story_reply' ? 'Replied to a story' : c.source === 'ad_comment' ? 'Commented on an ad' : 'Messaged first' }),
        h('dt', { text: 'Call status' }), h('dd', { text: CALL_LABELS[c.callStatus] || pretty(c.callStatus) }),
        h('dt', { text: 'Next follow-up' }), h('dd', { text: c.nextFollowUpAt ? when(c.nextFollowUpAt) + (c.goal ? ' — ' + (GOAL_LABELS[c.goal] || pretty(c.goal)) : '') : 'None planned' }),
        h('dt', { text: 'Booking link sent' }), h('dd', { text: c.bookingLinkSentAt ? when(c.bookingLinkSentAt) : 'Not yet' }),
        h('dt', { text: 'DM’d from comment' }), h('dd', { text: c.commentDmSentAt ? when(c.commentDmSentAt) : 'No' })),
      h('h3', { text: 'Tags', style: 'margin:12px 0 2px;font-size:0.95rem;' }),
      tagEditorEl(c.id, c.tags, refresh),
      scoreSignalsEl(c.scoreSignals, c.leadScore),
      handoffDraftEl(d.handoffDraft),
      h('label', { for: 'side-mode' }, 'How the AI handles this thread'),
      modeSel,
      h('p', { class: 'hint', text: 'Thread setting wins over the campaign default.' }),
      h('p', {}, h('button', { type: 'button', class: 'secondary small', text: 'Apply mode', onclick: function () {
        api('POST', '/api/conversations/' + c.id + '/mode', { mode: modeSel.value || null }).then(function () { say('Mode updated.'); refresh(); }).catch(fail);
      } })),
      h('label', { for: 'side-call' }, 'Call status'),
      callSel,
      h('p', {}, h('button', { type: 'button', class: 'secondary small', text: 'Apply call status', onclick: function () {
        api('POST', '/api/conversations/' + c.id + '/call-status', { status: callSel.value }).then(function () { say('Call status updated.'); refresh(); }).catch(fail);
      } })),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: paused ? 'secondary' : 'danger', text: paused ? 'Hand back to the AI' : 'Pause the AI — take over myself',
          onclick: function () {
            var path = paused ? '/handback' : '/takeover';
            api('POST', '/api/conversations/' + c.id + path).then(function () {
              say(paused ? 'Handed back to the AI.' : 'You have it. The AI will not send anything here.');
              refresh();
            }).catch(fail);
          } })),
      h('hr', { class: 'divider' }),
      h('h3', { text: 'What has happened so far' }),
      milestonesEl(d.milestones),
      (function () { var box = h('div', {}); askAboutLead(c.id, box); return box; })()));
  }
  function openSearchDialog() {
    var dlg = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Search all messages', style: 'width:min(640px,100%);' },
      h('div', { class: 'row spread' }, h('h2', { text: 'Search every message', style: 'margin:0;font-size:1.15rem;' }),
        h('button', { type: 'button', class: 'secondary small', text: 'Close', onclick: function () { root.remove(); } })),
      h('label', { for: 'glob-q', style: 'margin-top:10px;' }, 'What are you looking for?'),
      h('input', { id: 'glob-q', type: 'search', placeholder: 'e.g. price, tuesday, refund…', 'aria-label': 'Search phrase' }),
      h('div', { id: 'glob-results', style: 'margin-top:12px;' }));
    var root = h('div', { class: 'overlay' }, dlg);
    root.addEventListener('click', function (e) { if (e.target === root) root.remove(); });
    $('modal-root').appendChild(root);
    var input = dlg.querySelector('#glob-q');
    var results = dlg.querySelector('#glob-results');
    input.focus();
    input.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      var q = input.value.trim();
      if (q.length < 2) { say('Type at least two characters.', true); return; }
      clear(results); results.appendChild(h('p', { class: 'hint', text: 'Searching…' }));
      api('GET', '/api/clients/' + state.clientId + '/search?q=' + encodeURIComponent(q)).then(function (r) {
        clear(results);
        if (!(r.hits || []).length) { results.appendChild(h('p', { class: 'empty', text: 'Nothing found for that.' })); return; }
        r.hits.forEach(function (hit) {
          results.appendChild(h('div', { class: 'row', style: 'padding:8px 0;border-bottom:1px solid var(--line);' },
            h('div', { class: 'grow' },
              h('b', { text: '@' + (hit.username || hit.platformUserId) }),
              h('p', { class: 'hint', text: (hit.direction === 'in' ? 'Lead: ' : 'You: ') + hit.body.slice(0, 140) }),
              h('p', { class: 'hint', text: when(hit.createdAt) })),
            h('button', { type: 'button', class: 'secondary small', text: 'Open', onclick: function () { root.remove(); openConvModal(hit.conversationId, null); } })));
        });
      }).catch(function (e) { clear(results); results.appendChild(h('p', { class: 'empty', text: e.message })); });
    });
  }

  // ---------- PIPELINE ----------
  var PIPE_COLS = [
    { key: 'new', title: 'New', states: ['new'] },
    { key: 'talking', title: 'Talking', states: ['qualifying', 'objection', 'scheduling', 'needs_human'] },
    { key: 'qualified', title: 'Qualified', states: ['qualified'] },
    { key: 'booked', title: 'Booked', states: ['booked'] },
    { key: 'lost', title: 'Lost', states: ['lost', 'disqualified', 'do_not_contact'] },
  ];
  RENDERERS.pipeline = function () {
    if (!requireClient()) return;
    var page = $('page');
    page.appendChild(pageHeader('Pipeline', 'Every lead as a card, newest activity first. Click a card to read the whole chat.'));
    var wrap = h('div', { class: 'pipe' });
    page.appendChild(wrap);

    api('GET', '/api/clients/' + state.clientId + '/pipeline').then(function (rows) {
      state.leadIndex = (rows || []).slice(0, 60);
      state.leadIndexAt = Date.now();
      clear(wrap);
      PIPE_COLS.forEach(function (col) {
        var items = rows.filter(function (r) { return col.states.indexOf(r.state) !== -1; });
        var colEl = h('div', { class: 'pcol' }, h('h3', {}, col.title + ' ', h('span', { class: 'count', text: '(' + items.length + ')' })));
        if (!items.length) colEl.appendChild(h('p', { class: 'empty', text: 'Nobody here yet.' }));
        items.forEach(function (r) {
          var paused = r.humanTakeover || r.mode === 'paused_human';
          var card = h('button', { type: 'button', class: 'leadcard', onclick: function (e) { openConvModal(r.id, e.target); } },
            h('div', { class: 'who' }, h('span', { text: '@' + (r.username || r.platformUserId) }),
              r.returningLead ? h('span', { class: 'tag warn', text: '↩ back' }) : null,
              r.state === 'needs_human' ? h('span', { class: 'tag bad', text: 'Needs you' }) : null,
              paused ? h('span', { class: 'tag warn', text: 'AI paused' }) : null,
              r.doNotContact ? h('span', { class: 'tag', text: 'Do not contact' }) : null),
            h('div', { class: 'prev', text: r.lastMessage ? (r.lastDirection === 'in' ? '' : 'You: ') + r.lastMessage : 'No messages yet' }),
            h('div', { class: 'row', style: 'margin-top:6px;gap:4px;' },
              h('span', { class: 'tag accent', text: r.leadScore == null ? 'Interest: not scored' : 'Interest: ' + r.leadScore + '/100' }),
              h('span', { class: 'tag', text: day(r.lastInboundAt || r.lastOutboundAt) || 'new' }),
              (r.tags || []).slice(0, 2).map(function (t) { return h('span', { class: 'tag', text: t }); })));
          colEl.appendChild(card);
        });
        wrap.appendChild(colEl);
      });
    }).catch(fail);
  };

// __JS_PART_4__

  // ---------- COMMENTS ----------
  RENDERERS.comments = function () {
    if (!requireClient()) return;
    var page = $('page');
    page.appendChild(pageHeader('Comments', 'Every comment ranked by how likely it is to book, and every opportunity created so far.'));

    var results = h('div', { class: 'metrics', 'aria-label': 'Comment results, last 7 days' });
    var oppCard = h('div', { class: 'card' }, h('h2', { text: 'Opportunities created' }),
      h('p', { class: 'sub', text: 'Every conversation a comment has turned into, with its live stage, call status and last activity. Open one to read the full chat.' }),
      h('div', { id: 'opps-list' }, h('p', { class: 'hint', text: 'Loading opportunities…' })));
    var queue = h('div', { class: 'card' }, h('h2', { text: 'Held for review' }), h('p', { class: 'sub', text: 'These commenters scored below your bar, so the AI waited for you. Approving sends them a normal first DM within your daily limits.' }), h('div', { id: 'review-queue' }));
    var allCard = h('div', { class: 'card' }, h('h2', { text: 'All comments, ranked' }),
      h('p', { class: 'sub', text: 'Every comment with its book-likelihood rank and where the conversation went. Sort by rank or time, filter by status.' }));
    var rules = h('div', { class: 'card', id: 'rules-card' });
    page.appendChild(results); page.appendChild(oppCard); page.appendChild(queue); page.appendChild(allCard); page.appendChild(rules);

    function rankChip(score) {
      if (score == null) return h('span', { class: 'tag', text: 'not scored' });
      var s = Number(score);
      var tier = s >= 80 ? ['Hot', ' ok'] : s >= 60 ? ['Warm', ' warn'] : s >= 40 ? ['Cool', ''] : ['Low', ''];
      return h('span', { class: 'tag' + tier[1], text: tier[0] + ' ' + s + '/100' });
    }
    function stageTag(s) {
      var cls = '';
      if (s === 'booked' || s === 'qualified' || s === 'scheduling') cls = ' ok';
      else if (s === 'lost' || s === 'needs_human' || s === 'do_not_contact') cls = ' bad';
      else if (s === 'objection') cls = ' warn';
      return h('span', { class: 'tag' + cls, text: STATE_LABELS[s] || pretty(s) });
    }
    function goingText(r) {
      if (r.saleCents && Number(r.saleCents) > 0) return 'Closed: ' + money(r.saleCents);
      if (r.appointmentStatus === 'no_show') return 'Missed their call, AI rebooking';
      if (r.appointmentStatus === 'cancelled') return 'Call cancelled, AI rebooking';
      if (r.appointmentStatus === 'showed' || r.appointmentStatus === 'confirmed' || r.appointmentStatus === 'booked') return 'Call on the calendar';
      if (r.state === 'booked') return 'Call on the calendar';
      if (r.state === 'needs_human') return 'Needs you';
      if (r.state === 'lost' || r.state === 'disqualified' || r.state === 'do_not_contact') return 'Ended';
      if (r.lastDirection === 'in') return 'They replied, AI is on it';
      if (r.lastMessage) return 'Waiting on their reply';
      return 'DM sent, no reply yet';
    }
    function wentCell(cRow) {
      if (cRow.oppId) return stageTag(cRow.oppState);
      if (cRow.status === 'queued') return h('span', { class: 'hint', text: 'DM on its way' });
      if (cRow.status === 'sent' || cRow.status === 'public_replied') return h('span', { class: 'hint', text: 'no conversation opened yet' });
      return h('span', { class: 'hint', text: 'no DM' });
    }

    var COMMENT_STATUS_LABELS = {
      pending: 'Just arrived', queued: 'DM queued', sent: 'DM sent', skipped: 'Skipped',
      expired: 'Expired (reply window closed)', flagged: 'Flagged for a human', review: 'Waiting for review', public_replied: 'Public reply sent',
    };
    var filter = h('select', { id: 'comment-filter', 'aria-label': 'Filter comments by status', style: 'max-width:16rem;' }, h('option', { value: 'all', text: 'All statuses' }));
    var sortSel = h('select', { id: 'comment-sort', 'aria-label': 'Sort comments', style: 'max-width:16rem;' },
      h('option', { value: 'new', text: 'Sort: newest first' }),
      h('option', { value: 'best', text: 'Sort: best ranked first' }));
    allCard.appendChild(h('div', { class: 'row' }, filter, sortSel));
    var allBox = h('div', { id: 'all-comments' }, h('p', { class: 'hint', text: 'Loading comments…' }));
    allCard.appendChild(allBox);
    var lastSort = 'new';
    filter.onchange = function () { loadAllComments(this.value, lastSort); };
    sortSel.onchange = function () { lastSort = this.value; loadAllComments(filter.value, lastSort); };

    function loadAllComments(status, sortVal) {
      api('GET', '/api/clients/' + state.clientId + '/comments' + (status && status !== 'all' ? '?status=' + encodeURIComponent(status) : '')).then(function (r) {
        if (filter.options.length <= 1) {
          (r.counts || []).forEach(function (cRow) {
            filter.appendChild(h('option', { value: cRow.status, text: (COMMENT_STATUS_LABELS[cRow.status] || pretty(cRow.status)) + ' (' + cRow.n + ')' }));
          });
        }
        clear(allBox);
        var rows = (r.rows || []).slice();
        if (sortVal === 'best') rows.sort(function (a, b) { var av = a.leadScore == null ? -1 : Number(a.leadScore), bv = b.leadScore == null ? -1 : Number(b.leadScore); return bv - av; });
        if (!rows.length) { allBox.appendChild(h('p', { class: 'empty', text: status && status !== 'all' ? 'No comments with that status yet.' : 'No comments have come in yet. They appear here the moment someone comments on a post.' })); return; }
        var tb = h('tbody', {});
        rows.forEach(function (cRow) {
          var who = '@' + (cRow.authorUsername || cRow.authorId);
          var st = h('span', { class: 'tag' + (cRow.status === 'flagged' ? ' bad' : cRow.status === 'sent' || cRow.status === 'public_replied' ? ' ok' : ''), text: COMMENT_STATUS_LABELS[cRow.status] || pretty(cRow.status) });
          var why = cRow.reason || '';
          if (cRow.intentScore != null && cRow.fitScore != null) why = why + (why ? ' · ' : '') + 'intent ' + cRow.intentScore + ' / fit ' + cRow.fitScore;
          tb.appendChild(h('tr', {},
            h('td', { text: when(cRow.commentedAt) }),
            h('th', { scope: 'row', text: who }),
            h('td', { text: cRow.text }),
            h('td', {}, st),
            h('td', {}, rankChip(cRow.leadScore)),
            h('td', {}, wentCell(cRow)),
            h('td', { class: 'hint', text: why })));
        });
        allBox.appendChild(h('div', { class: 'scroll' }, h('table', {},
          h('caption', { text: rows.length + ' comment' + (rows.length === 1 ? '' : 's') + (status && status !== 'all' ? ' with this status' : lastSort === 'best' ? ' (best ranked first)' : ' (newest first)') }),
          h('thead', {}, h('tr', {},
            h('th', { scope: 'col', text: 'When' }), h('th', { scope: 'col', text: 'Commenter' }), h('th', { scope: 'col', text: 'What they wrote' }),
            h('th', { scope: 'col', text: 'Status' }), h('th', { scope: 'col', text: 'Rank' }), h('th', { scope: 'col', text: 'Where it went' }), h('th', { scope: 'col', text: 'Why' }))), tb)));
      }).catch(fail);
    }
    loadAllComments('all', 'new');

    api('GET', '/api/clients/' + state.clientId + '/opportunities').then(function (rows) {
      var box = $('opps-list'); clear(box);
      if (!rows.length) { box.appendChild(h('p', { class: 'empty', text: 'No opportunities yet. The moment a comment turns into a DM conversation, it appears here with its live status.' })); return; }
      var tb = h('tbody', {});
      rows.forEach(function (r) {
        var who = '@' + (r.username || 'unknown');
        tb.appendChild(h('tr', {},
          h('th', { scope: 'row', text: who }),
          h('td', { text: (r.commentText || '').slice(0, 90) }),
          h('td', {}, rankChip(r.leadScore)),
          h('td', {}, stageTag(r.state)),
          h('td', { text: CALL_LABELS[r.callStatus] || pretty(r.callStatus) }),
          h('td', { text: goingText(r) }),
          h('td', { class: 'hint', text: when(r.lastInboundAt || r.lastOutboundAt || r.commentDmSentAt) }),
          h('td', {}, h('button', { type: 'button', class: 'secondary small', text: 'Open chat', 'aria-label': 'Open the conversation with ' + who, onclick: function (e) { openConvModal(r.id, e.target); } }))));
      });
      box.appendChild(h('div', { class: 'scroll' }, h('table', {},
        h('caption', { text: rows.length + (rows.length === 1 ? ' opportunity' : ' opportunities') + ' created from comments, newest activity first' }),
        h('thead', {}, h('tr', {},
          h('th', { scope: 'col', text: 'Lead' }), h('th', { scope: 'col', text: 'Their comment' }), h('th', { scope: 'col', text: 'Rank' }),
          h('th', { scope: 'col', text: 'Stage' }), h('th', { scope: 'col', text: 'Call' }), h('th', { scope: 'col', text: 'How it is going' }),
          h('th', { scope: 'col', text: 'Last activity' }), h('th', { scope: 'col', text: 'Chat' }))), tb)));
    }).catch(fail);

    api('GET', '/api/clients/' + state.clientId + '/overview').then(function (o) {
      clear(results);
      results.appendChild(metricEl('Comments checked', String(o.comments7d.classified), null, '7 days'));
      results.appendChild(metricEl('Became DM chats', String(o.comments7d.becameDms), null, '7 days'));
      results.appendChild(metricEl('Became bookings', String(o.comments7d.becameBookings), null, '7 days'));
      results.appendChild(metricEl('Sales from those chats', money(o.comments7d.revenueCents), null, '7 days'));
      results.appendChild(metricEl('Waiting for review', String(o.counts.heldComments)));
      results.appendChild(metricEl('Flagged for a human', String(o.counts.flaggedComments), null, '7 days'));
    }).catch(fail);

    api('GET', '/api/clients/' + state.clientId + '/review-comments').then(function (rows) {
      var box = $('review-queue'); clear(box);
      if (!rows.length) { box.appendChild(h('p', { class: 'empty', text: 'Nothing is waiting for review — the queue is clear.' })); return; }
      var tb = h('tbody', {});
      var table = h('table', {},
        h('caption', { text: 'Commenters waiting for your decision' }),
        h('thead', {}, h('tr', {},
          h('th', { scope: 'col', text: 'Commenter' }), h('th', { scope: 'col', text: 'What they wrote' }),
          h('th', { scope: 'col', text: 'How interested they seem' }), h('th', { scope: 'col', text: 'Why it was held' }), h('th', { scope: 'col', text: 'Your call' }))), tb);
      var wrapEl = h('div', { class: 'scroll' }, table);
      box.appendChild(wrapEl);
      rows.forEach(function (cRow) {
        var who = '@' + (cRow.authorUsername || cRow.authorId);
        var approve = h('button', { type: 'button', class: 'small', text: 'Send them a DM', 'aria-label': 'Approve and send a first DM to ' + who,
          onclick: function () {
            approve.disabled = true;
            api('POST', '/api/comments/' + cRow.id + '/approve').then(function () { render(); say('Approved. The DM goes out within your daily limits.'); }).catch(function (e) { approve.disabled = false; fail(e); });
          } });
        var skip = h('button', { type: 'button', class: 'secondary small', text: 'Skip', 'aria-label': 'Skip ' + who,
          onclick: function () {
            skip.disabled = true;
            api('POST', '/api/comments/' + cRow.id + '/dismiss').then(function () { render(); say('Skipped. They will not get a DM.'); }).catch(function (e) { skip.disabled = false; fail(e); });
          } });
        tb.appendChild(h('tr', {},
          h('th', { scope: 'row', text: who }),
          h('td', { text: cRow.text }),
          h('td', { text: cRow.leadScore == null ? 'not scored' : cRow.leadScore + ' out of 100' }),
          h('td', { text: cRow.reason || '' }),
          h('td', {}, approve, skip)));
      });
    }).catch(fail);

    api('GET', '/api/clients/' + state.clientId).then(function (c) {
      renderRulesForm(rules, c);
    }).catch(fail);
  };
  function renderRulesForm(card, c) {
    clear(card);
    card.appendChild(h('h2', { text: 'Comment-to-DM rules, in plain words' }));
    card.appendChild(h('p', { class: 'sub', text: 'How the AI decides which commenters get a first DM, and how fast.' }));

    var modeSel = h('select', { id: 'c-mode' });
    state.modes.forEach(function (m) {
      var op = h('option', { value: m.id, text: m.label });
      if (c.defaultMode === m.id) op.selected = true;
      modeSel.appendChild(op);
    });
    var desc = h('p', { class: 'hint', id: 'c-mode-desc' });
    var updateDesc = function () {
      for (var i = 0; i < state.modes.length; i++) if (state.modes[i].id === modeSel.value) { desc.textContent = state.modes[i].description; return; }
      desc.textContent = '';
    };
    modeSel.addEventListener('change', updateDesc); updateDesc();

    var minIn = h('input', { id: 'c-min', type: 'number', min: '0', max: '100', value: String(c.minCommentDmScore) });
    var lowSel = h('select', { id: 'c-low' },
      h('option', { value: 'review', text: 'Hold them for my review' }),
      h('option', { value: 'public_reply_only', text: 'Reply publicly only, no DM' }),
      h('option', { value: 'skip', text: 'Skip them completely' }));
    lowSel.value = c.lowScoreAction;
    var maxIn = h('input', { id: 'c-max', type: 'number', min: '0', max: '1000', value: c.maxCommentDmsPerDay == null ? '' : String(c.maxCommentDmsPerDay) });
    var gapIn = h('input', { id: 'c-gap', type: 'number', min: '2', max: '240', value: String(c.commentDmMinGapMinutes) });
    var pauseIn = h('input', { id: 'c-pause', type: 'number', min: '1', max: '168', value: String(c.humanPauseHours) });

    var form = h('form', {},
      h('div', { class: 'grid2' },
        h('div', { class: 'field' },
          h('label', { for: 'c-mode' }, 'Default way the AI handles new chats'),
          modeSel, desc),
        h('div', { class: 'field' },
          h('label', { for: 'c-min' }, 'Lowest score to DM automatically (0–100)'),
          minIn,
          h('p', { class: 'hint', text: '0 turns the bar off: every interested commenter gets a DM. A commenter’s score mixes how interested they seem (60%) and how well they fit your ideal customer (40%).' })),
        h('div', { class: 'field' },
          h('label', { for: 'c-low' }, 'What to do with commenters below that score'),
          lowSel,
          h('p', { class: 'hint', text: '“Hold for my review” is the safe choice — they land in the queue above.' })),
        h('div', { class: 'field' },
          h('label', { for: 'c-max' }, 'Most comment DMs per day'),
          maxIn,
          h('p', { class: 'hint', text: 'Leave empty to use the account’s normal daily limit. Today: ' + c.commentDmsToday + ' of ' + c.commentDmCapToday + ' used.' })),
        h('div', { class: 'field' },
          h('label', { for: 'c-gap' }, 'Minimum minutes between comment DMs'),
          gapIn,
          h('p', { class: 'hint', text: 'Keeps the DMs spread out so Instagram never sees a burst. A few random extra minutes are added on top.' })),
        h('div', { class: 'field' },
          h('label', { for: 'c-pause' }, 'Hours the AI stays quiet after you reply yourself'),
          pauseIn,
          h('p', { class: 'hint', text: 'When a human types in a thread, the AI steps back. The Smart Cooldown can shorten this automatically to match how fast the lead talks (Settings → Safe Lock).' }))),
      h('p', { style: 'margin-top:16px;' }, h('button', { type: 'submit', text: 'Save rules' })));
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var max = maxIn.value.trim();
      api('PATCH', '/api/clients/' + state.clientId + '/controls', {
        defaultMode: modeSel.value,
        minCommentDmScore: Number(minIn.value || 0),
        lowScoreAction: lowSel.value,
        maxCommentDmsPerDay: max === '' ? null : Number(max),
        commentDmMinGapMinutes: Number(gapIn.value || 2),
        humanPauseHours: Number(pauseIn.value || 24),
      }).then(function () { say('Rules saved.'); renderRulesForm(card, c); }).catch(fail);
    });
    card.appendChild(form);
  }

// __JS_PART_5__

  // ---------- CAMPAIGNS (businesses) ----------
  function copyButton(text, label) {
    return h('button', { type: 'button', class: 'secondary small', text: 'Copy', 'aria-label': 'Copy ' + label, onclick: function () {
      var done = function () { say('Copied. Paste it into InstantDM.'); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { done(); });
      else done();
    } });
  }
  RENDERERS.campaigns = function () {
    var page = $('page');
    page.appendChild(pageHeader('Campaigns', 'Each business is separate: its own offer, tone, facts and rules. The AI never mixes them up.'));
    var listCard = h('div', { class: 'card' },
      h('h2', { text: 'Your businesses' }),
      h('p', { class: 'sub', text: 'Pick one to edit, or add a new one.' }),
      h('div', { id: 'clients-list', class: 'row' }),
      h('p', {}, h('button', { type: 'button', class: 'secondary', text: '+ Add a business', onclick: function () { renderClientForm(null); } })));
    page.appendChild(listCard);
    page.appendChild(h('div', { id: 'client-form-slot' }));

    var listBox = listCard.querySelector('#clients-list');
    if (!state.clients.length) {
      clear(listBox);
      listBox.appendChild(h('p', { class: 'empty', text: 'No businesses yet. Add your first one — it takes about two minutes.' }));
      renderClientForm(null);
      return;
    }
    ensureClientId();
    state.clients.forEach(function (cRow) {
      listBox.appendChild(h('button', { type: 'button', class: 'chip', text: cRow.name, onclick: function () {
        state.clientId = cRow.id; lsSet('dms_client', cRow.id); state.leadIndex = []; fillClientSelect(); renderClientForm(cRow.id);
      } }));
    });
    renderClientForm(state.clientId);
  };
  function renderClientForm(clientId) {
    var slot = $('client-form-slot'); clear(slot);
    var isNew = !clientId;
    slot.appendChild(h('h2', { text: isNew ? 'Add a business' : 'Edit business', style: 'margin-top:26px;font-size:1.3rem;font-weight:700;letter-spacing:-0.02em;' }));

    var box = h('div', { class: 'card' });
    slot.appendChild(box);
    var webhookBox = h('div', { hidden: true });

    function f(id, labelText, hintText, attrs, tag) {
      var el = h(tag || 'input', Object.assign({ id: id }, attrs || {}));
      return h('div', { class: 'field' },
        h('label', { for: id }, labelText), el,
        hintText ? h('p', { class: 'hint', text: hintText }) : null);
    }
    var fTone = f('f-tone', 'How should it talk? (tone)', 'e.g. “Friendly, casual, a bit of humour. Short sentences.” The AI reads this on every message.', { type: 'text' });
    var fOffer = f('f-offer', 'What do you book people in for?', 'The actual thing the call is about. e.g. “A free 20-minute strategy call.”', { type: 'text' });
    var fIdeal = f('f-ideal', 'Who is a great fit?', 'Describe your ideal customer in a sentence or two — this drives who gets a DM and who does not.', { type: 'text' });
    var fSum = f('f-sum', 'What does the business do?', 'Two or three sentences. The AI uses this to answer “what is this about?”.', { type: 'text' });
    var fLink = f('f-link', 'Booking link', 'The only link the AI may ever send. Leave empty if you book by calendar instead.', { type: 'url', placeholder: 'https://cal.com/you/call' });
    var fKey = f('f-key', 'InstantDM API key', 'From your InstantDM dashboard. Used to send the DMs for this business.', { type: 'password', autocomplete: 'off' });
    var fIg = f('f-ig', 'Instagram account ID', 'The Instagram business account id InstantDM gave you for this account.', { type: 'text' });
    var fTz = f('f-tz', 'Timezone', 'Keeps “today” and quiet hours correct. e.g. America/Toronto or Europe/London.', { type: 'text', placeholder: 'America/Toronto' });
    function ta(id, labelText, hintText, rows) {
      return h('div', { class: 'field' },
        h('label', { for: id }, labelText),
        h('textarea', { id: id, rows: rows || 3 }),
        hintText ? h('p', { class: 'hint', text: hintText }) : null);
    }

    var form = h('form', {},
      h('div', { class: 'grid2' },
        f('f-name', 'Business name', 'Shown only inside this dashboard.', { type: 'text', required: true }),
        fTz, fTone, fOffer, fIdeal, fSum, fLink, fKey, fIg),
      ta('f-facts', 'Facts the AI should know', 'Prices, process, FAQ answers — anything it may tell people. It may not invent facts, so put them here. One topic per paragraph.', 8),
      ta('f-dq2', 'Not a fit — who should get a polite no?', 'One per line. e.g. “People outside North America”.', 3),
      ta('f-qq', 'What to find out before booking', 'One per line. The AI asks these naturally, one at a time.', 3),
      ta('f-fc', 'Things it must never say', 'One per line. e.g. “guaranteed results”.', 3),
      h('p', {}, h('button', { type: 'submit', text: isNew ? 'Create business' : 'Save changes' })));
    box.appendChild(form);

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var val = function (id) { var el = form.querySelector('#' + id); return el ? el.value.trim() : ''; };
      var payload = {
        name: val('f-name'),
        timezone: val('f-tz') || 'America/Toronto',
        platformApiKey: val('f-key'),
        instagramAccountId: val('f-ig'),
        settings: {
          tone: val('f-tone'), offer: val('f-offer'), idealCustomer: val('f-ideal'),
          businessSummary: val('f-sum'),
          bookingLink: val('f-link') || null,
        },
        knowledge: form.querySelector('#f-facts') ? form.querySelector('#f-facts').value : '',
      };
      payload.settings.disqualifiers = lines(form.querySelector('#f-dq2'));
      payload.settings.qualificationQuestions = lines(form.querySelector('#f-qq'));
      payload.settings.forbiddenClaims = lines(form.querySelector('#f-fc'));
      if (!isNew) {
        if (!payload.platformApiKey) delete payload.platformApiKey;   // empty box = keep the stored key
        api('PATCH', '/api/clients/' + clientId + '/settings', payload).then(function () {
          say('Saved. The AI reads the new settings from the very next message.');
          refreshClientsThen(function () { renderClientForm(clientId); });
        }).catch(fail);
        return;
      }
      api('POST', '/api/clients', payload).then(function (r) {
        say('Business created.');
        clear(webhookBox); webhookBox.hidden = false;
        webhookBox.appendChild(h('div', { class: 'card', style: 'margin-top:16px;' },
          h('h2', { text: 'Almost done: connect InstantDM' }),
          h('p', { class: 'sub', text: 'Paste this webhook link into InstantDM for this Instagram account. Every comment and DM then flows into this dashboard.' }),
          h('p', { class: 'mono', text: r.webhookUrl }),
          h('p', {}, copyButton(r.webhookUrl, 'the InstantDM webhook link')),
          h('p', { class: 'sub', style: 'margin-top:10px;' }, 'Optional: if you use Cal.com or a CRM, this second link tells the AI about booked, cancelled and missed calls.'),
          h('p', { class: 'mono', text: r.calendarWebhookUrl }),
          h('p', {}, copyButton(r.calendarWebhookUrl, 'the calendar webhook link'))));
        refreshClientsThen(function () { location.hash = '#campaigns'; });
      }).catch(fail);
    });

    if (!isNew) {
      api('GET', '/api/clients/' + clientId + '/settings').then(function (full) {
        var set = function (id, v) { var el = form.querySelector('#' + id); if (el) el.value = v == null ? '' : String(v); };
        set('f-name', full.name); set('f-tz', full.timezone); set('f-tone', full.settings.tone);
        set('f-offer', full.settings.offer); set('f-ideal', full.settings.idealCustomer); set('f-sum', full.settings.businessSummary);
        set('f-link', full.settings.bookingLink); set('f-key', full.platformApiKey); set('f-ig', full.instagramAccountId);
        set('f-facts', full.knowledge); set('f-dq2', listText(full.settings.disqualifiers));
        set('f-qq', listText(full.settings.qualificationQuestions)); set('f-fc', listText(full.settings.forbiddenClaims));
        var wc = h('div', {},
          h('h3', { text: 'Webhook links for this business' }),
          h('p', { class: 'hint', text: 'These connect the Instagram account to this dashboard. Copy them into InstantDM (and your calendar) if you have not already.' }),
          h('p', { class: 'mono', text: full.webhookUrl }),
          h('p', {}, copyButton(full.webhookUrl, 'the InstantDM webhook link')),
          h('p', { class: 'mono', text: full.calendarWebhookUrl }),
          h('p', {}, copyButton(full.calendarWebhookUrl, 'the calendar webhook link')));
        box.appendChild(h('hr', { class: 'divider' })); box.appendChild(wc);
      }).catch(fail);
    }
  }
  function refreshClientsThen(fn) {
    api('GET', '/api/clients').then(function (list) {
      state.clients = list;
      ensureClientId();
      fillClientSelect();
      fn();
    }).catch(fail);
  }

  // ---------- SETTINGS ----------
  RENDERERS.settings = function () {
    if (!requireClient()) return;
    var page = $('page');
    page.appendChild(pageHeader('Settings', 'Everything you can control: rules, hours, the Safe Lock and the objection playbook.', []));

    var hoursCard = h('div', { class: 'card', id: 'hours-card' }, h('h2', { text: 'Quiet hours & away hours' }), h('p', { class: 'sub', text: 'Loading…' }));
    var lockCard = h('div', { class: 'card', id: 'lock-card' }, h('h2', { text: 'Safe Lock' }), h('p', { class: 'sub', text: 'Loading…' }));
    var objCard = h('div', { class: 'card', id: 'obj-card' }, h('h2', { text: 'Objection playbook' }), h('p', { class: 'sub', text: 'Loading…' }));
    var faqCard = h('div', { class: 'card', id: 'faq-card' }, h('h2', { text: 'FAQ trainer' }), h('p', { class: 'sub', text: 'Loading…' }));
    var expCard = h('div', { class: 'card' }, h('h2', { text: 'Export your data' }),
      h('p', { class: 'sub', text: 'One click, a real CSV file: leads, full conversations, comments, or the daily analytics numbers.' }),
      h('div', { class: 'row' },
        h('a', { class: 'chip', href: '/api/clients/' + state.clientId + '/export/leads', text: 'Leads CSV' }),
        h('a', { class: 'chip', href: '/api/clients/' + state.clientId + '/export/conversations', text: 'Conversations CSV' }),
        h('a', { class: 'chip', href: '/api/clients/' + state.clientId + '/export/comments', text: 'Comments CSV' }),
        h('a', { class: 'chip', href: '/api/clients/' + state.clientId + '/export/analytics', text: 'Analytics CSV' })));
    page.appendChild(hoursCard); page.appendChild(lockCard); page.appendChild(objCard); page.appendChild(faqCard); page.appendChild(expCard);

    api('GET', '/api/clients/' + state.clientId + '/settings').then(function (full) {
      renderHoursCard(hoursCard, full);
      renderLockCard(lockCard, full);
      renderObjectionsCard(objCard, full);
    }).catch(function (e) { failCard(hoursCard, e); failCard(lockCard, e); failCard(objCard, e); });
    renderFaqCard(faqCard);
  };
  function failCard(card, e) {
    clear(card);
    card.appendChild(h('h2', { text: 'Could not load' }));
    card.appendChild(h('p', { class: 'empty', text: (e && e.message) || 'Something went wrong.' }));
  }
  var HOURS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22', '23'];
  function hourSel(id, value) {
    var sel = h('select', { id: id, style: 'max-width:10rem;' }, HOURS.map(function (hr) { return h('option', { value: hr, text: hr + ':00' }); }));
    sel.value = value == null ? '0' : String(value);
    return sel;
  }
  function renderHoursCard(card, full) {
    clear(card);
    card.appendChild(h('h2', { text: 'Quiet hours & away hours' }));
    card.appendChild(h('p', { class: 'sub', text: 'Quiet hours freeze automated sends at night (reminders for booked calls still go out). Away hours send a short “got it” to leads who write at night, and the real reply lands when you are back on.' }));

    var qOn = full.quietHoursStart != null && full.quietHoursEnd != null && full.quietHoursStart !== full.quietHoursEnd;
    var aOn = full.awayHoursStart != null && full.awayHoursEnd != null && full.awayHoursStart !== full.awayHoursEnd;
    var qStart = hourSel('q-start', full.quietHoursStart != null ? full.quietHoursStart : 22);
    var qEnd = hourSel('q-end', full.quietHoursEnd != null ? full.quietHoursEnd : 8);
    var aStart = hourSel('a-start', full.awayHoursStart != null ? full.awayHoursStart : 22);
    var aEnd = hourSel('a-end', full.awayHoursEnd != null ? full.awayHoursEnd : 9);
    var awayMsg = h('textarea', { id: 'a-msg', rows: 2, 'aria-label': 'Away message' });
    awayMsg.value = full.awayMessage || '';

    card.appendChild(h('div', { class: 'switchrow' },
      h('div', { class: 'stext' }, h('b', { text: 'Quiet hours' }), h('p', { class: 'hint', text: 'Nothing automated goes out in this window. Replies and follow-ups wait until it ends.' })),
      h('label', { class: 'ioswitch' }, h('input', { type: 'checkbox', id: 'q-switch', checked: qOn ? '' : null }), h('span', { class: 'track' }), h('span', { class: 'knob' }))));
    card.appendChild(h('div', { class: 'row', style: 'padding:10px 0;' }, h('span', { class: 'hint', text: 'From' }), qStart, h('span', { class: 'hint', text: 'to' }), qEnd, h('span', { class: 'hint', text: 'local hours' })));
    card.appendChild(h('div', { class: 'switchrow' },
      h('div', { class: 'stext' }, h('b', { text: 'Away hours' }), h('p', { class: 'hint', text: 'Leads get a natural ack straight away, then the AI replies properly the moment the hours end. Once per burst.' })),
      h('label', { class: 'ioswitch' }, h('input', { type: 'checkbox', id: 'a-switch', checked: aOn ? '' : null }), h('span', { class: 'track' }), h('span', { class: 'knob' }))));
    card.appendChild(h('div', { class: 'row', style: 'padding:10px 0;' }, h('span', { class: 'hint', text: 'From' }), aStart, h('span', { class: 'hint', text: 'to' }), aEnd, h('span', { class: 'hint', text: 'local hours' })));
    card.appendChild(h('div', { class: 'field' },
      h('label', { for: 'a-msg' }, 'Away message (optional)'),
      awayMsg,
      h('p', { class: 'hint', text: 'Leave empty to use the natural default: “Got your message! We are offline right now, back to you first thing when we are on.”' })));
    card.appendChild(h('p', { style: 'margin-top:12px;' }, h('button', { type: 'submit', text: 'Save hours' })));
    var qsw = card.querySelector('#q-switch'); qsw.checked = qOn;
    var asw = card.querySelector('#a-switch'); asw.checked = aOn;
    card.querySelector('button[type="submit"]').addEventListener('click', function (e) {
      e.preventDefault();
      var q = qsw.checked ? [Number(qStart.value), Number(qEnd.value)] : [null, null];
      var a = asw.checked ? [Number(aStart.value), Number(aEnd.value)] : [null, null];
      if (qsw.checked && q[0] === q[1]) { say('Quiet hours start and end cannot be the same hour.', true); return; }
      if (asw.checked && a[0] === a[1]) { say('Away hours start and end cannot be the same hour.', true); return; }
      api('PATCH', '/api/clients/' + state.clientId + '/controls', {
        quietHoursStart: q[0], quietHoursEnd: q[1],
        awayHoursStart: a[0], awayHoursEnd: a[1],
        awayMessage: awayMsg.value.trim() || null,
      }).then(function () { say('Hours saved. The next send respects them.'); }).catch(fail);
    });
  }
  function renderLockCard(card, full) {
    clear(card);
    var sl = full.safelock || {};
    card.appendChild(h('h2', { text: 'Safe Lock' }));
    card.appendChild(h('p', { class: 'sub', text: 'Hard limits the AI cannot talk its way past, enforced the moment before each send. Plus a circuit breaker that freezes everything automatically when something looks wrong. The Safe Log page shows every send it blocked and why.' }));

    var hourlyIn = h('input', { id: 'sl-hour', type: 'number', min: '1', max: '10000', value: String(sl.maxPerHour != null ? sl.maxPerHour : 40), style: 'max-width:9rem;' });
    var dailyIn = h('input', { id: 'sl-day', type: 'number', min: '1', max: '50000', value: String(sl.maxPerDay != null ? sl.maxPerDay : 300), style: 'max-width:9rem;' });
    var leadIn = h('input', { id: 'sl-lead', type: 'number', min: '1', max: '200', value: String(sl.maxPerLeadPerDay != null ? sl.maxPerLeadPerDay : 12), style: 'max-width:9rem;' });
    var dupIn = h('input', { id: 'sl-dup', type: 'number', min: '1', max: '168', value: String(sl.duplicateWindowHours != null ? sl.duplicateWindowHours : 24), style: 'max-width:9rem;' });
    var brk = h('input', { type: 'checkbox', id: 'sl-brk' });
    brk.checked = sl.breaker !== false;

    card.appendChild(h('div', { class: 'switchrow' },
      h('div', { class: 'stext' }, h('b', { text: 'Circuit breaker' }), h('p', { class: 'hint', text: 'Freezes the whole campaign automatically on an error storm, a send spike or the same text repeating. Resuming is always a human decision.' })),
      h('label', { class: 'ioswitch' }, brk, h('span', { class: 'track' }), h('span', { class: 'knob' }))));
    card.appendChild(h('div', { class: 'grid2', style: 'margin-top:8px;' },
      h('div', { class: 'field' }, h('label', { for: 'sl-hour' }, 'Max sends per hour'), hourlyIn, h('p', { class: 'hint', text: 'All threads combined. Extra sends wait an hour.' })),
      h('div', { class: 'field' }, h('label', { for: 'sl-day' }, 'Max sends per day'), dailyIn, h('p', { class: 'hint', text: 'Local-day ceiling for everything automated.' })),
      h('div', { class: 'field' }, h('label', { for: 'sl-lead' }, 'Max messages to ONE lead per day'), leadIn, h('p', { class: 'hint', text: 'The anti-spam ceiling per person. Reaching it cancels the send, it never queues.' })),
      h('div', { class: 'field' }, h('label', { for: 'sl-dup' }, 'Duplicate window (hours)'), dupIn, h('p', { class: 'hint', text: 'The exact same text (even retyped) is never re-sent to a lead inside this window. Reminders are exempt.' }))));
    card.appendChild(h('div', { class: 'row', style: 'margin-top:14px;' },
      h('button', { type: 'button', id: 'sl-save', text: 'Save Safe Lock' }),
      h('button', { type: 'button', class: 'secondary', text: 'Clear a tripped breaker', onclick: function () {
        api('POST', '/api/clients/' + state.clientId + '/safelock/clear').then(function () {
          say('Breaker cleared. Sending resumes for this campaign.');
          refreshClientsThen(function () { });
        }).catch(fail);
      } })));
    card.querySelector('#sl-save').addEventListener('click', function () {
      api('PATCH', '/api/clients/' + state.clientId + '/controls', {
        safelock: {
          maxPerHour: Number(hourlyIn.value || 40), maxPerDay: Number(dailyIn.value || 300),
          maxPerLeadPerDay: Number(leadIn.value || 12), duplicateWindowHours: Number(dupIn.value || 24),
          breaker: brk.checked,
        },
      }).then(function () { say('Safe Lock saved. Limits apply from the very next send.'); }).catch(fail);
    });
  }
  function renderObjectionsCard(card, full) {
    clear(card);
    var list = (full.objections || []).slice();
    card.appendChild(h('h2', { text: 'Objection playbook' }));
    card.appendChild(h('p', { class: 'sub', text: 'When a lead raises one of these, the AI answers with your angle (in its own words, always honest). This is how your best closer’s answers get used on every chat.' }));
    var rowsBox = h('div', {});
    function drawRows() {
      clear(rowsBox);
      if (!list.length) rowsBox.appendChild(h('p', { class: 'hint', text: 'No objections yet. Add the ones you hear most: “too expensive”, “need to think”, “who is this?”.' }));
      list.forEach(function (o, i) {
        var ob = h('input', { type: 'text', value: o.objection, 'aria-label': 'Objection ' + (i + 1), style: 'min-height:38px;' });
        var re = h('textarea', { rows: 2, 'aria-label': 'Answer for objection ' + (i + 1) });
        re.value = o.response;
        ob.addEventListener('input', function () { o.objection = ob.value; });
        re.addEventListener('input', function () { o.response = re.value; });
        rowsBox.appendChild(h('div', { class: 'card', style: 'padding:12px 14px;margin-top:8px;box-shadow:none;' },
          h('div', { class: 'row spread' }, h('b', { text: 'Objection ' + (i + 1) }),
            h('button', { type: 'button', class: 'secondary small', text: 'Remove', onclick: function () { list.splice(i, 1); drawRows(); } })),
          h('div', { class: 'field' }, h('label', { text: '' }, 'What they say'), ob),
          h('div', { class: 'field' }, h('label', {}, 'Your angle'), re)));
      });
    }
    drawRows();
    card.appendChild(rowsBox);
    card.appendChild(h('div', { class: 'row', style: 'margin-top:12px;' },
      h('button', { type: 'button', class: 'secondary', text: '+ Add objection', onclick: function () { list.push({ objection: '', response: '' }); drawRows(); } }),
      h('button', { type: 'button', id: 'obj-save', text: 'Save playbook' })));
    card.querySelector('#obj-save').addEventListener('click', function () {
      var clean = list.filter(function (o) { return o.objection.trim() && o.response.trim(); })
        .map(function (o) { return { objection: o.objection.trim(), response: o.response.trim() }; });
      api('PATCH', '/api/clients/' + state.clientId + '/controls', { objections: clean }).then(function () {
        say('Playbook saved. The AI reads it on the very next message.');
      }).catch(fail);
    });
  }
  function renderFaqCard(card) {
    clear(card);
    card.appendChild(h('h2', { text: 'FAQ trainer' }));
    card.appendChild(h('p', { class: 'sub', text: 'The questions your leads actually ask, straight from your inbox. Pin a perfect answer once and it becomes part of the AI’s knowledge base.' }));
    var box = h('div', { id: 'faq-list' }, h('p', { class: 'hint', text: 'Looking for patterns…' }));
    card.appendChild(box);
    api('GET', '/api/clients/' + state.clientId + '/faq').then(function (r) {
      clear(box);
      if (!(r.rows || []).length) { box.appendChild(h('p', { class: 'empty', text: 'No repeated questions yet — this fills up as real conversations come in.' })); return; }
      r.rows.forEach(function (q) {
        var item = h('div', { class: 'row spread', style: 'padding:10px 0;border-bottom:1px solid var(--line);' },
          h('div', { class: 'grow' },
            h('b', { style: 'font-weight:600;font-size:0.92rem;', text: '“' + q.q + '”' }),
            h('p', { class: 'hint', text: q.n + ' times · last ' + when(q.lastAt) })),
          h('button', { type: 'button', class: 'secondary small', text: 'Pin answer', onclick: function () { openPinDialog(q.q); } }));
        box.appendChild(item);
      });
    }).catch(function (e) { clear(box); box.appendChild(h('p', { class: 'empty', text: e.message })); });
  }
  function openPinDialog(question) {
    var dlg = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Pin an answer', style: 'width:min(520px,100%);' },
      h('div', { class: 'row spread' }, h('h2', { text: 'Pin the perfect answer', style: 'margin:0;font-size:1.15rem;' }),
        h('button', { type: 'button', class: 'secondary small', text: 'Close', onclick: function () { root.remove(); } })),
      h('p', { class: 'sub', style: 'margin-top:8px;', text: 'Question: “' + question + '”' }),
      h('label', { for: 'pin-a' }, 'Your answer (this goes into the knowledge base)'),
      h('textarea', { id: 'pin-a', rows: 4 }),
      h('div', { class: 'row', style: 'margin-top:12px;justify-content:flex-end;' },
        h('button', { type: 'button', class: 'secondary', text: 'Cancel', onclick: function () { root.remove(); } }),
        h('button', { type: 'button', id: 'pin-save', text: 'Pin it' })));
    var root = h('div', { class: 'overlay' }, dlg);
    root.addEventListener('click', function (e) { if (e.target === root) root.remove(); });
    $('modal-root').appendChild(root);
    dlg.querySelector('#pin-save').addEventListener('click', function () {
      var answer = dlg.querySelector('#pin-a').value.trim();
      if (answer.length < 2) { say('Write the answer first.', true); return; }
      api('POST', '/api/clients/' + state.clientId + '/faq/pin', { question: question, answer: answer }).then(function () {
        root.remove(); say('Pinned. The AI can now use that answer.');
      }).catch(fail);
    });
  }

// __JS_PART_6__

  // ---------- AI STUDIO ----------
  RENDERERS.studio = function () {
    if (!requireClient()) return;
    var page = $('page');
    page.appendChild(pageHeader('AI Studio', 'Tune how the AI sounds and what it knows, try it as a pretend lead — then push it live. None of this changes the AI’s core rules: it still never invents facts, still hands off to you, still respects every guard rail.'));

    var settingsCard = h('div', { class: 'card', id: 'studio-settings' });
    var savedCard = h('div', { class: 'card', id: 'saved-card' });
    var describeCard = h('div', { class: 'card' });
    var testCard = h('div', { class: 'card' });
    page.appendChild(settingsCard); page.appendChild(savedCard); page.appendChild(describeCard); page.appendChild(testCard);

    api('GET', '/api/clients/' + state.clientId + '/settings').then(function (full) {
      renderStudioSettings(settingsCard, full);
      renderDescribeBox(describeCard, full);
    }).catch(function (e) { failCard(settingsCard, e); failCard(describeCard, e); });
    renderSavedReplies(savedCard);
    renderTestChat(testCard);
  };

  function renderStudioSettings(card, full) {
    clear(card);
    card.appendChild(h('h2', { text: 'What the AI reads on every message' }));
    card.appendChild(h('p', { class: 'sub', text: 'Edit directly, or use the describe-it box below and let the AI draft the change first.' }));

    function ta(id, labelText, hintText, value, rows) {
      var el = h('textarea', { id: id, rows: rows || 3 });
      el.value = value == null ? '' : String(value);
      return h('div', { class: 'field', style: 'max-width:46rem;' },
        h('label', { for: id }, labelText), el, h('p', { class: 'hint', text: hintText }));
    }
    function inp(id, labelText, hintText, value) {
      var el = h('input', { id: id, type: 'text' });
      el.value = value == null ? '' : String(value);
      return h('div', { class: 'field' }, h('label', { for: id }, labelText), el, h('p', { class: 'hint', text: hintText }));
    }
    var form = h('form', {},
      inp('s-tone', 'Tone', 'How it should sound. e.g. “Friendly and casual. Never mention price before they ask.”', full.settings.tone),
      inp('s-offer', 'What we book people in for', 'The offer the call is about.', full.settings.offer),
      inp('s-ideal', 'Ideal customer', 'Who this is perfect for.', full.settings.idealCustomer),
      inp('s-sum', 'What the business does', 'Two or three sentences about the business.', full.settings.businessSummary),
      ta('s-dq', 'Not a fit (politely disqualify)', 'One per line.', listText(full.settings.disqualifiers)),
      ta('s-qq', 'Things to find out before booking', 'One per line. Asked naturally, never as a questionnaire.', listText(full.settings.qualificationQuestions)),
      ta('s-fc', 'Never say these', 'Exact phrases or claims that are off-limits. One per line.', listText(full.settings.forbiddenClaims)),
      ta('s-kb', 'Facts file (knowledge base)', 'Everything it may tell people: prices, process, FAQs. It may not invent facts — anything missing here, it will not say.', full.knowledge, 10),
      inp('s-link', 'Booking link', 'The only link it may ever send.', full.settings.bookingLink),
      h('p', { style: 'margin-top:14px;' }, h('button', { type: 'submit', text: 'Save settings' })));
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      api('PATCH', '/api/clients/' + state.clientId + '/settings', {
        settings: {
          tone: form.querySelector('#s-tone').value.trim(),
          offer: form.querySelector('#s-offer').value.trim(),
          idealCustomer: form.querySelector('#s-ideal').value.trim(),
          businessSummary: form.querySelector('#s-sum').value.trim(),
          disqualifiers: lines(form.querySelector('#s-dq')),
          qualificationQuestions: lines(form.querySelector('#s-qq')),
          forbiddenClaims: lines(form.querySelector('#s-fc')),
          bookingLink: form.querySelector('#s-link').value.trim() || null,
        },
        knowledge: form.querySelector('#s-kb').value,
      }).then(function () { say('Saved. The AI reads the new settings from the very next message.'); }).catch(fail);
    });
    card.appendChild(form);
  }

  function renderSavedReplies(card) {
    clear(card);
    card.appendChild(h('h2', { text: 'Saved replies' }));
    card.appendChild(h('p', { class: 'sub', text: 'Your team’s go-to answers. The AI reads them as phrasing examples on every conversation, and you can copy one to paste into Instagram yourself.' }));
    var listBox = h('div', { id: 'sr-list' }, h('p', { class: 'hint', text: 'Loading…' }));
    card.appendChild(listBox);
    function drawList() {
      api('GET', '/api/clients/' + state.clientId + '/saved-replies').then(function (rows) {
        clear(listBox);
        if (!(rows || []).length) { listBox.appendChild(h('p', { class: 'empty', text: 'None saved yet. Add the answers you type most: pricing summary, process, “who is this” intro.' })); }
        rows.forEach(function (r) {
          listBox.appendChild(h('div', { class: 'card', style: 'padding:12px 14px;margin-top:8px;box-shadow:none;' },
            h('div', { class: 'row spread' }, h('b', { text: r.title }),
              h('div', { class: 'row', style: 'gap:6px;' },
                h('button', { type: 'button', class: 'secondary small', text: 'Copy', onclick: function () {
                  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(r.body).then(function () { say('Copied.'); }, function () { say('Shown below.'); });
                  else say('Shown below.');
                } }),
                h('button', { type: 'button', class: 'secondary small', text: 'Delete', onclick: function () {
                  api('DELETE', '/api/saved-replies/' + r.id).then(function () { say('Deleted.'); drawList(); }).catch(fail);
                } }))),
            h('p', { style: 'white-space:pre-wrap;font-size:0.9rem;margin:6px 0 0;', text: r.body })));
        });
      }).catch(function (e) { clear(listBox); listBox.appendChild(h('p', { class: 'empty', text: e.message })); });
    }
    drawList();
    var titleIn = h('input', { id: 'sr-title', type: 'text', placeholder: 'Short name, e.g. “Pricing summary”', 'aria-label': 'Saved reply name' });
    var bodyTa = h('textarea', { id: 'sr-body', rows: 3, placeholder: 'The exact wording you like.', 'aria-label': 'Saved reply text' });
    card.appendChild(h('div', { class: 'field', style: 'margin-top:12px;' }, h('label', { for: 'sr-title' }, 'Add a saved reply'), titleIn, bodyTa,
      h('p', {}, h('button', { type: 'button', class: 'small', text: 'Save reply', onclick: function () {
        var t = titleIn.value.trim(), b = bodyTa.value.trim();
        if (!t || !b) { say('Give it a name and the text.', true); return; }
        api('POST', '/api/clients/' + state.clientId + '/saved-replies', { title: t, body: b }).then(function () {
          say('Saved. The AI reads it from the next message on.');
          titleIn.value = ''; bodyTa.value = ''; drawList();
        }).catch(fail);
      } }))));
  }

  function renderDescribeBox(card, full) {
    clear(card);
    card.appendChild(h('h2', { text: 'Describe-it box' }));
    card.appendChild(h('p', { class: 'sub', text: 'Type what you want in your own words. You will see the exact changes before anything is applied — and you press Apply. It can only change what the AI reads (tone, offer, rules, facts), never how it works inside.' }));
    var req = h('textarea', { id: 'describe-req', 'aria-label': 'Describe the change you want', placeholder: 'e.g. Make it more casual, and never mention price first. Also add “we ship from Canada” to the facts.' });
    var out = h('div', {});
    var showBtn = h('button', { type: 'button', text: 'Show me the changes' });
    showBtn.addEventListener('click', function () {
      var request = req.value.trim();
      if (request.length < 3) { say('Describe the change first.', true); return; }
      showBtn.disabled = true; say('Drafting the change…'); clear(out);
      api('POST', '/api/clients/' + state.clientId + '/describe', { request: request }).then(function (r) {
        clear(out);
        out.appendChild(h('h3', { text: 'Proposed change' }));
        out.appendChild(h('p', { text: r.summary || '' }));
        if (!r.changes.length) { out.appendChild(h('p', { class: 'empty', text: 'No changes needed — the settings already match what you described.' })); return; }
        var tb = h('tbody', {});
        r.changes.forEach(function (ch) {
          tb.appendChild(h('tr', {},
            h('th', { scope: 'row', text: ch.label }),
            h('td', { text: ch.before === '' ? '(empty)' : ch.before }),
            h('td', { text: ch.after === '' ? '(empty)' : ch.after }),
            h('td', { text: ch.explanation || '' })));
        });
        out.appendChild(h('div', { class: 'scroll' }, h('table', {},
          h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: 'Setting' }), h('th', { scope: 'col', text: 'Before' }), h('th', { scope: 'col', text: 'After' }), h('th', { scope: 'col', text: 'Why' }))), tb)));
        var applyBtn = h('button', { type: 'button', text: 'Apply these changes' });
        var cancelBtn = h('button', { type: 'button', class: 'secondary', text: 'Discard', onclick: function () { clear(out); say('Discarded — nothing was changed.'); } });
        applyBtn.addEventListener('click', function () {
          applyBtn.disabled = true;
          api('POST', '/api/clients/' + state.clientId + '/describe/apply', { changes: r.changes.map(function (ch) { return { field: ch.field, value: ch.afterRaw }; }) }).then(function () {
            var FIELD_IDS = { tone: 's-tone', offer: 's-offer', idealCustomer: 's-ideal', businessSummary: 's-sum',
              disqualifiers: 's-dq', qualificationQuestions: 's-qq', forbiddenClaims: 's-fc', knowledge: 's-kb', bookingLink: 's-link' };
            r.changes.forEach(function (ch) {
              var el = document.getElementById(FIELD_IDS[ch.field]);
              if (el) el.value = Array.isArray(ch.afterRaw) ? listText(ch.afterRaw) : (ch.afterRaw == null ? '' : String(ch.afterRaw));
            });
            say('Applied. The AI reads the new settings from the very next message.');
          }).catch(function (e) { applyBtn.disabled = false; fail(e); });
        });
        out.appendChild(h('p', { style: 'margin-top:12px;' }, applyBtn, cancelBtn));
        say('Change drafted. Review it, then press Apply.');
      }).catch(fail).finally(function () { showBtn.disabled = false; });
    });
    card.appendChild(h('div', { class: 'field', style: 'max-width:46rem;' },
      h('label', { for: 'describe-req' }, 'What do you want changed?'), req,
      h('p', { class: 'hint', text: 'Nothing changes until you press Apply.' })));
    card.appendChild(h('p', {}, showBtn));
    card.appendChild(out);
  }

  function renderTestChat(card) {
    clear(card);
    card.appendChild(h('h2', { text: 'Test chat — be a pretend lead' }));
    card.appendChild(h('p', { class: 'sub', text: 'Talk to your AI exactly like a stranger would. Same brain, same rules as production — but nothing is sent, saved or booked while you are here.' }));
    var msgs = h('div', { class: 'msgs', 'aria-label': 'Test chat messages', style: 'min-height:120px;' });
    var ta = h('input', { id: 'test-msg', type: 'text', placeholder: 'Type what a lead would say…', 'aria-label': 'Message as the pretend lead' });
    var send = h('button', { type: 'button', class: 'small', text: 'Send as lead' });
    var history = [];
    var toolsOut = h('p', { class: 'hint' });
    msgs.appendChild(h('p', { class: 'empty', text: 'The conversation starts here. Try: “hey how much is it?” or “not sure this is for me”.' }));
    send.addEventListener('click', function () {
      var message = ta.value.trim();
      if (!message) { say('Type a message first.', true); return; }
      send.disabled = true; ta.disabled = true;
      history.push({ direction: 'in', body: message });
      msgs.appendChild(h('div', { class: 'msg in' }, h('div', { text: message }), h('div', { class: 'meta', text: 'Pretend lead · just now' })));
      api('POST', '/api/clients/' + state.clientId + '/test-chat', { message: message, history: history.slice(0, -1) }).then(function (r) {
        if (r.error) {
          msgs.appendChild(h('div', { class: 'msg out' }, h('div', { text: r.error })));
          say('The AI could not reply just now.', true);
        } else {
          history.push({ direction: 'out', body: r.reply || '' });
          msgs.appendChild(h('div', { class: 'msg out' }, h('div', { text: r.reply || '(no reply — the AI handed off)' }),
            h('div', { class: 'meta', text: 'Assistant · just now' })));
          var notes = [];
          if (r.handedOff) notes.push('would hand off to a human');
          (r.sandboxEvents || []).forEach(function (ev) { notes.push(pretty(ev.tool) + ': ' + ev.detail); });
          clear(toolsOut);
          toolsOut.textContent = notes.length ? 'Sandbox notes (nothing really happened): ' + notes.join(' · ') : 'Sandbox notes: none — a plain reply, nothing else.';
        }
        ta.disabled = false; send.disabled = false; ta.focus();
        say('Replied in the sandbox.');
      }).catch(function (e) { ta.disabled = false; send.disabled = false; fail(e); });
    });
    ta.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); send.click(); } });
    card.appendChild(msgs); card.appendChild(toolsOut);
    card.appendChild(h('div', { class: 'row', style: 'margin-top:10px;' }, ta, send,
      h('button', { type: 'button', class: 'secondary small', text: 'Clear chat', onclick: function () { history = []; clear(msgs); clear(toolsOut); msgs.appendChild(h('p', { class: 'empty', text: 'Fresh start.' })); } })));
  }

  // ---------- ASK AI ----------
  RENDERERS.ask = function () {
    if (!requireClient()) return;
    var page = $('page');
    page.appendChild(pageHeader('Ask AI', 'An analyst with perfect memory of your numbers — and no hands. It answers only from your real data, shows which chats it used, and if it thinks something should change it proposes it for you to confirm.'));
    var chat = h('div', { class: 'aichat', id: 'ask-thread' });
    var ta = h('textarea', { id: 'ask-input', 'aria-label': 'Ask a question', placeholder: 'e.g. Who’s hottest right now? Why did comments drop? Who should I call back today?' });
    var send = h('button', { type: 'submit', text: 'Ask' });
    var suggestions = h('div', { class: 'sourcechips', role: 'list', 'aria-label': 'Suggested questions' });
    ['Who’s hottest right now?', 'Who needs me today?', 'Why did comments drop?', 'How did last week go?'].forEach(function (s) {
      suggestions.appendChild(h('button', { type: 'button', class: 'chip', role: 'listitem', text: s, onclick: function () { ta.value = s; ta.focus(); } }));
    });
    var form = h('form', { class: 'card' }, h('div', { class: 'field', style: 'max-width:46rem;' },
      h('label', { for: 'ask-input' }, 'Ask a question'), ta,
      h('p', { class: 'hint', text: 'Asking costs one AI request. On the free tier, go easy — and if it says “slow down”, wait a few seconds.' })),
      h('div', { class: 'row' }, send, suggestions));
    page.appendChild(chat); page.appendChild(form);

    if (!state.askHistory.length) {
      chat.appendChild(h('p', { class: 'empty', text: 'Ask anything about this business’s DMs, comments, bookings and health.' }));
    } else {
      state.askHistory.forEach(function (m) {
        chat.appendChild(h('div', { class: 'ai-msg ' + (m.role === 'user' ? 'user' : 'bot'), text: m.content }));
      });
    }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var q = ta.value.trim();
      if (!q) { say('Type a question first.', true); return; }
      send.disabled = true;
      state.askHistory.push({ role: 'user', content: q });
      chat.appendChild(h('div', { class: 'ai-msg user', text: q }));
      ta.value = '';
      var thinking = h('div', { class: 'ai-msg bot', text: 'Thinking…' });
      chat.appendChild(thinking);
      chat.scrollTop = chat.scrollHeight;
      runAsk(q, thinking, state.askHistory.filter(function (m) { return m.role === 'user'; }).slice(-6).map(function (m) { return { role: 'user', content: m.content }; }))
        .catch(fail).finally(function () { send.disabled = false; });
    });
  };

  /** Shared runner for the Home box and the full Ask AI page: renders answer, sources, proposal. */
  function runAsk(question, outEl, history) {
    return api('POST', '/api/clients/' + state.clientId + '/ask', { question: question, history: history || [] }).then(function (r) {
      clear(outEl);
      outEl.appendChild(h('div', { class: 'ai-msg bot', text: r.answer }));
      if (r.sources && r.sources.length) {
        var chips = h('div', { class: 'sourcechips' }, h('span', { class: 'hint', text: 'Used:' }));
        r.sources.slice(0, 8).forEach(function (s) {
          chips.appendChild(h('button', { type: 'button', class: 'chip', text: '@' + s.username,
            'aria-label': 'Open the conversation with ' + s.username,
            onclick: function (e) { openConvModal(s.conversationId, e.target); } }));
        });
        outEl.appendChild(chips);
      }
      if (r.proposal) {
        var p = r.proposal;
        var what = '';
        if (p.action === 'set_thread_mode') what = 'Switch a thread to “' + modeLabel(p.mode) + '”.';
        else if (p.action === 'take_over_thread') what = 'Pause the AI and take over a thread.';
        else if (p.action === 'hand_back_thread') what = 'Hand a thread back to the AI.';
        else if (p.action === 'update_comment_rules') what = 'Change the comment-to-DM rules.';
        var box = h('div', { class: 'propbox' },
          h('b', { text: 'The AI proposes: ' + what }),
          h('p', { class: 'hint', text: p.reason }),
          h('p', { class: 'hint', text: 'Nothing changes until you confirm.' }));
        var confirmBtn = h('button', { type: 'button', class: 'small', text: 'Confirm' });
        var dismissBtn = h('button', { type: 'button', class: 'secondary small', text: 'Dismiss', onclick: function () { box.remove(); say('Proposal dismissed — nothing was changed.'); } });
        confirmBtn.addEventListener('click', function () {
          confirmBtn.disabled = true;
          api('POST', '/api/ask-ai/confirm', { clientId: state.clientId, proposal: p }).then(function (res) {
            say(res.message || 'Done.');
            box.remove();
          }).catch(function (e) { confirmBtn.disabled = false; fail(e); });
        });
        box.appendChild(h('p', {}, confirmBtn, dismissBtn));
        outEl.appendChild(box);
      }
      if (r.usedModel === false) {
        outEl.appendChild(h('p', { class: 'hint', text: 'No AI model is configured, so this is the raw data.' }));
      }
      state.askHistory.push({ role: 'assistant', content: r.answer });
      return r;
    });
  }

  // ---------- SAFETY LOG ----------
  var SAFETY_LABELS = {
    safelock_blocked: 'Safe Lock blocked a send', duplicate_suppressed: 'Duplicate text suppressed',
    send_blocked_window: 'Blocked: outside the 24h window', partial_send: 'Partial send (stopped mid-message)',
    quiet_hours_deferred: 'Deferred to after quiet hours', send_hold_skipped: 'Held while sending was paused',
    converse_skipped: 'Reply skipped (last message was ours)', followup_not_planned: 'Follow-up not planned',
    followup_cancelled: 'Follow-up cancelled', away_ack_sent: 'Away hours: ack sent', opt_out: 'Lead opted out',
    human_takeover: 'Human took over',
  };
  RENDERERS.safety = function () {
    if (!requireClient()) return;
    var page = $('page');
    page.appendChild(pageHeader('Safety Log', 'Every message the lock deliberately blocked, held or postponed — and exactly why. Nothing here is an error; this is the lock doing its job.'));
    var brakesCard = h('div', { class: 'card' }, h('h2', { text: 'Brakes & breaker' }), h('p', { class: 'sub', text: 'Brakes slow openers automatically when replies drop or errors spike. A tripped Safe Lock freezes everything instead.' }), h('div', { id: 'safety-brakes' }, h('p', { class: 'hint', text: 'Loading…' })));
    var logCard = h('div', { class: 'card' }, h('h2', { text: 'Blocked & held sends' }), h('p', { class: 'sub', text: 'Newest first, across this campaign.' }), h('div', { id: 'safety-log' }, h('p', { class: 'hint', text: 'Loading…' })));
    page.appendChild(brakesCard); page.appendChild(logCard);
    api('GET', '/api/clients/' + state.clientId + '/safety-log').then(function (r) {
      var b = $('safety-brakes'); clear(b);
      if (!(r.brakes || []).length) b.appendChild(h('p', { class: 'empty', text: 'No brakes are on, and the breaker has not tripped recently. ' }));
      else r.brakes.forEach(function (br) {
        b.appendChild(h('p', {}, h('span', { class: 'tag warn', text: 'Brake' }), ' ' + br.reason + ' — until ' + when(br.until)));
      });
      var log = $('safety-log'); clear(log);
      if (!(r.events || []).length) { log.appendChild(h('p', { class: 'empty', text: 'Nothing blocked yet. When the lock stops a send, the reason lands here.' })); return; }
      var tb = h('tbody', {});
      r.events.forEach(function (e) {
        var detail = '';
        if (e.data && typeof e.data === 'object') {
          var bits = [];
          if (e.data.reason) bits.push(String(e.data.reason));
          if (e.data.kind) bits.push('kind: ' + pretty(e.data.kind));
          if (e.data.preview) bits.push('“' + String(e.data.preview).slice(0, 80) + '”');
          if (e.data.until) bits.push('until ' + when(e.data.until));
          if (e.data.daysAway) bits.push('away ' + e.data.daysAway + ' days');
          detail = bits.join(' · ');
        }
        tb.appendChild(h('tr', {},
          h('td', { text: when(e.at) }),
          h('th', { scope: 'row', text: '@' + (e.username || 'unknown') }),
          h('td', {}, h('span', { class: 'tag ' + (e.kind === 'safelock_blocked' || e.kind === 'opt_out' || e.kind === 'send_blocked_window' ? 'bad' : e.kind === 'away_ack_sent' ? 'accent' : 'warn'), text: SAFETY_LABELS[e.kind] || pretty(e.kind) })),
          h('td', { class: 'hint', text: detail })));
      });
      log.appendChild(h('div', { class: 'scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: 'When' }), h('th', { scope: 'col', text: 'Lead' }), h('th', { scope: 'col', text: 'What the lock did' }), h('th', { scope: 'col', text: 'Why' }))), tb)));
    }).catch(function (e) { failCard(logCard, e); failCard(brakesCard, e); });
  };

  // ---------- HEALTH & HELP ----------
  RENDERERS.health = function () {
    var page = $('page');
    page.appendChild(pageHeader('Health & help', 'Is everything running, what broke recently, and what every setting actually does.'));
    var cards = h('div', { class: 'stack' });
    page.appendChild(cards);

    var schemaCard = h('div', { class: 'card' }, h('h2', { text: 'Database' }), h('p', { class: 'hint', text: 'Checking…' }));
    var workerCard = h('div', { class: 'card' }, h('h2', { text: 'Is the worker running?' }), h('p', { class: 'hint', text: 'Checking…' }));
    var limitCard = h('div', { class: 'card' }, h('h2', { text: 'AI usage today' }), h('p', { class: 'hint', text: 'Checking…' }));
    var queueCard = h('div', { class: 'card' }, h('h2', { text: 'Queues' }), h('p', { class: 'hint', text: 'Checking…' }));
    var brakeCard = h('div', { class: 'card' }, h('h2', { text: 'Safety brakes' }), h('p', { class: 'hint', text: 'Checking…' }));
    var errCard = h('div', { class: 'card' }, h('h2', { text: 'Recent errors (last 24 hours)' }), h('p', { class: 'hint', text: 'Checking…' }));
    cards.appendChild(schemaCard); cards.appendChild(workerCard); cards.appendChild(limitCard); cards.appendChild(queueCard); cards.appendChild(brakeCard); cards.appendChild(errCard);

    api('GET', '/api/health' + (state.clientId ? '?clientId=' + encodeURIComponent(state.clientId) : '')).then(function (r) {
      clear(schemaCard);
      if (!r.schema.ok) {
        schemaCard.appendChild(h('p', {}, h('span', { class: 'tag bad', text: 'Database incomplete' })));
        schemaCard.appendChild(h('p', { text: r.schema.note }));
      } else {
        schemaCard.appendChild(h('p', {}, h('span', { class: 'tag ok', text: 'Database OK' }), ' ' + r.schema.note));
      }

      clear(workerCard);
      var tagEl = r.worker.alive === true ? h('span', { class: 'tag ok', text: 'Running' })
        : r.worker.alive === false ? h('span', { class: 'tag bad', text: 'Not responding' })
        : h('span', { class: 'tag', text: 'No heartbeat yet' });
      workerCard.appendChild(h('p', {}, tagEl));
      workerCard.appendChild(h('p', { text: r.worker.note }));
      workerCard.appendChild(h('p', { class: 'hint', text: r.worker.lastHeartbeatAt ? 'Last check-in: ' + when(r.worker.lastHeartbeatAt) : 'The worker writes a heartbeat every 30 seconds once it runs.' }));

      clear(limitCard);
      var pct = r.usage.limit > 0 ? Math.min(100, Math.round((r.usage.today / r.usage.limit) * 100)) : 0;
      var warn = pct >= 80;
      limitCard.appendChild(h('p', {}, h('b', { text: r.usage.today + ' of about ' + r.usage.limit + ' AI requests used today' + (warn ? ' — close to the free limit' : '') })));
      var bar = h('div', { class: 'bar' + (warn ? ' warnbar' : ''), role: 'img', 'aria-label': pct + ' percent of the estimated daily AI limit used' }, h('span', { style: 'width:' + pct + '%' }));
      limitCard.appendChild(bar);
      var kinds = r.usage.byKind.map(function (k) { return pretty(k.kind) + ': ' + k.calls; }).join(' · ');
      limitCard.appendChild(h('p', { class: 'hint', text: (kinds || 'No requests yet today.') + ' ' + r.usage.note }));
      if (warn) limitCard.appendChild(h('p', { class: 'hint', style: 'color:var(--warn);font-weight:600;', text: 'When the free tier runs out, replies pause until tomorrow or until you upgrade. Leads are never messaged with an error.' }));

      clear(queueCard);
      queueCard.appendChild(h('dl', { class: 'dl' },
        h('dt', { text: 'Jobs waiting' }), h('dd', { text: String(r.queues.jobsPending) }),
        h('dt', { text: 'Jobs running now' }), h('dd', { text: String(r.queues.jobsRunning) }),
        h('dt', { text: 'Messages waiting to send' }), h('dd', { text: String(r.queues.sendsPending) }),
        h('dt', { text: 'Failed jobs (24h)' }), h('dd', { text: String(r.queues.deadJobs24h) })));
      queueCard.appendChild(h('p', { class: 'hint', text: '“Jobs” are the small tasks the worker chews through: read a message, think, send, schedule. A few waiting is normal; hundreds mean the worker is behind or down.' }));

      clear(brakeCard);
      if (!r.brakes.length) brakeCard.appendChild(h('p', { text: 'No brakes are on. ' }));
      else r.brakes.forEach(function (b) {
        brakeCard.appendChild(h('p', {}, h('span', { class: 'tag warn', text: 'Brake on' }), ' ' + b.reason + ' — until ' + when(b.until)));
      });
      brakeCard.appendChild(h('p', { class: 'hint', text: 'Brakes slow sending automatically when replies drop or errors spike — Instagram protection, not a punishment. The Safe Lock (Settings) is the harder stop.' }));

      clear(errCard);
      if (!r.errors.length) errCard.appendChild(h('p', { text: 'No errors in the last 24 hours. Nice.' }));
      else {
        var tb = h('tbody', {});
        r.errors.forEach(function (eItem) {
          var msgTd = h('td', {});
          msgTd.appendChild(h('span', { text: eItem.message }));
          if (eItem.payload) {
            var det = document.createElement('details');
            det.className = 'raw-payload';
            var sum = document.createElement('summary');
            sum.textContent = 'Show raw payload (copy this when asking for help)';
            var pre = document.createElement('pre');
            pre.textContent = eItem.payload;
            det.appendChild(sum); det.appendChild(pre);
            msgTd.appendChild(det);
          }
          tb.appendChild(h('tr', {}, h('th', { scope: 'row', text: eItem.where }), h('td', { text: when(eItem.at) }), msgTd));
        });
        errCard.appendChild(h('div', { class: 'scroll' }, h('table', {},
          h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: 'Where' }), h('th', { scope: 'col', text: 'When' }), h('th', { scope: 'col', text: 'What went wrong' }))), tb)));
      }
    }).catch(function (e) {
      var msg = (e && e.message) || 'The health data could not be loaded.';
      [[schemaCard, 'Database'], [workerCard, 'Is the worker running?'], [limitCard, 'AI usage today'], [queueCard, 'Queues'], [brakeCard, 'Safety brakes'], [errCard, 'Recent errors (last 24 hours)']]
        .forEach(function (pair) {
          clear(pair[0]);
          pair[0].appendChild(h('h2', { text: pair[1] }));
          pair[0].appendChild(h('p', { class: 'err', text: msg }));
        });
      fail(e);
    });

    cards.appendChild(helpCard());
  };
  function helpCard() {
    var items = [
      ['Default way the AI handles new chats (mode)', 'The AI’s playbook: “Qualify and book” balances chat and booking; “Soft nurture” is low pressure; “Direct closer” pushes to the point for hot leads; “No-show recovery” gently rebooks missed calls.'],
      ['Lowest score to DM automatically', 'A commenter’s score mixes how interested they seem (60%) and how well they match your ideal customer (40%). Below the bar, they follow the “what to do with them” rule instead of getting a DM.'],
      ['Most comment DMs per day', 'A hard ceiling so Instagram never sees a flood. Empty = the account’s normal daily limit, which also ramps up slowly on a fresh account.'],
      ['Minimum minutes between comment DMs', 'Spacing between first DMs. A random extra few minutes are added so the pace feels human.'],
      ['Hours the AI stays quiet after you reply yourself', 'When a human sends a message in a thread, the AI steps back. Smart Cooldown can shorten this automatically to match how fast the lead normally talks.'],
      ['Quiet hours', 'Automated sends wait until quiet hours end. Booked-call reminders still go out, because the lead picked that time.'],
      ['Away hours', 'Leads who write at night get a short “got it” straight away, and the real reply lands the moment the hours end.'],
      ['Safe Lock', 'Hard caps on sends per hour, per day, and per lead, plus a duplicate-text window and a circuit breaker that freezes everything when numbers look wrong. Every blocked send is on the Safety Log.'],
      ['Pause the AI — take over myself', 'Instantly stops all sends and follow-ups on that thread until you press “Hand back”. Replying from Instagram does the same thing automatically.'],
      ['Call status', 'Tracks the actual call: booked, rescheduled, cancelled, completed, no-show. It drives the nudges — a confirmed call cancels “please book” messages; a no-show starts gentle rebooking.'],
      ['Next follow-up', 'After every message the AI plans whether to follow up, when, and why. Hard limits still apply: opt-outs, quiet hours, caps and Instagram’s 24-hour window always win.'],
      ['Held for review (comments)', 'Commenters below your score bar wait here. Approve to send them a first DM, skip to leave them alone.'],
      ['Flagged comments', 'Hostile or sensitive comments the AI will not touch. A human should read them.'],
      ['Tags', 'Little labels you put on leads (vip, follow-up-friday). The AI sees them for context, and you can filter and search by them.'],
      ['Objection playbook', 'Your best answers to “too expensive”, “need to think” and friends. The AI uses them as its angle, in its own words.'],
      ['Saved replies', 'Phrasing the team likes. The AI mirrors their spirit, and you can copy one to paste yourself.'],
      ['FAQ trainer', 'Finds the questions leads ask over and over. Pin an answer once and it joins the knowledge base.'],
      ['Facts file (knowledge base)', 'The only source the AI may quote for prices, process and FAQs. If a fact is not there, it will not invent one — it hands off instead.'],
      ['Booking link', 'The only link the AI may ever send. Nothing else gets through, even if a lead asks.'],
      ['Describe-it box', 'Type what you want changed; the AI drafts exact before/after edits to the settings it reads. Nothing is applied until you press Apply. It can never change the AI’s core logic.'],
      ['Ask AI', 'Answers questions from your live data only, and shows which conversations it used. It never changes anything by itself — proposals need your confirm.'],
      ['Free-limit warnings', 'Counts today’s AI requests against an estimate of the free tier (set AI_FREE_DAILY_REQUEST_LIMIT to match your plan). Near the limit, the Health page warns you before replies start pausing.'],
    ];
    var dl = h('dl', { class: 'dl' });
    items.forEach(function (it) { dl.appendChild(h('dt', { text: it[0] })); dl.appendChild(h('dd', { text: it[1] })); });
    return h('div', { class: 'card' }, h('h2', { text: 'What every setting means' }), h('p', { class: 'sub', text: 'Plain words, no jargon.' }), dl);
  }

  // ---------- boot ----------
  function boot() {
    ensureBell();
    if (!state.token) { render(); return; }
    api('GET', '/api/clients').then(function (list) {
      state.clients = list;
      ensureClientId();
      fillClientSelect();
      pollNotifications();
      api('GET', '/api/modes').then(function (modes) { state.modes = modes; render(); }).catch(function () { render(); });
      setInterval(pollNotifications, 60_000);
    }).catch(function () { render(); });
  }
  boot();
})();

</script>
</body>
</html>
`;
