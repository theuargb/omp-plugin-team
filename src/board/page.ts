// The owner's board (team console): one self-contained page served by the hub on 127.0.0.1, kept live by the hub's
// change feed (SSE). Tabs: Cards (config columns; every change goes through the workflow engine as `owner`), Team
// (sessions with Start buttons, locks, message a role, inbox), Prompts, Reports, Contracts. Each tab's script lives in
// its own module and shares the helpers defined here.
import { cardsJs } from "./cards.ts";
import { promptsJs } from "./prompts.ts";
import { reportsJs } from "./reports.ts";
import { teamJs } from "./team.ts";

const coreJs = String.raw`
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const RESERVED = ["id", "status", "by", "at", "note", "comments", "actors", "next", "column", "drops", "ownerPing"];
let data = null, tab = "cards", stale = false, refreshTimer = null;

function say(text, bad) { $("msg").textContent = text; $("msg").className = bad ? "err" : "ok"; $("msg").title = text; }
async function api(method, path, body) {
  const res = await fetch("/api/" + path, { method, headers: body ? { "content-type": "application/json" } : {}, body: body === undefined ? undefined : JSON.stringify(body) });
  const out = res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text();
  if (!res.ok) throw new Error(out.error || res.statusText);
  return out;
}
async function guard(action) { try { await action(); } catch (e) { say(e.message, true); } }
const sevClass = (s) => "sev " + (/1$/.test(s || "") ? "s1" : /2$/.test(s || "") ? "s2" : "");
const when = (v) => (v ? String(v).replace("T", " ").replace(/:\d\dZ$/, "") : "");
const card = (id) => data.cards.find((c) => c.id === id);
const isField = (el) => !!el && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);

async function refresh() {
  data = await api("GET", "board");
  const names = [["cards", "Cards"], ["team", "Team"], ["prompts", "Prompts"]].concat(data.reports.length ? [["reports", "Reports"]] : [], [["contracts", "Contracts"]]);
  if (!names.some(([n]) => n === tab)) tab = "cards";
  $("tabs").innerHTML = names.map(([n, l]) => '<button class="tab' + (n === tab ? " on" : "") + '" data-tab="' + n + '">' + esc(l) + "</button>").join("");
  const problems = [data.configError && "config: " + data.configError, data.trackerError && "tracker: " + data.trackerError].filter(Boolean);
  $("banner").innerHTML = problems.map((p) => '<div class="banner">' + esc(p) + "</div>").join("");
  if (tab === "team") return drawTeam();
  if (tab === "prompts") return drawPrompts();
  if (tab === "reports") return drawReports();
  if (tab === "contracts") return drawContracts();
  drawCards();
  if (openId && $("dlg").open && $("dView").style.display !== "none") drawCardView(openId);
}
$("tabs").onclick = (ev) => { if (ev.target.dataset.tab) { tab = ev.target.dataset.tab; guard(refresh); } };

// ---- live feed: the hub sends "change" whenever something the board shows changed. A refresh waits while a dialog
// is open or a field has focus (it would wipe what is being typed); the Prompts editor is never redrawn.
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    if ($("dlg").open || (isField(document.activeElement) && tab !== "prompts")) { stale = true; return; }
    stale = false;
    guard(refresh);
  }, 250);
}
const feed = new EventSource("/api/events");
feed.addEventListener("change", scheduleRefresh);
feed.onopen = () => { $("live").className = "dot on"; $("live").title = "live"; };
feed.onerror = () => { $("live").className = "dot"; $("live").title = "reconnecting…"; };
$("dlg").addEventListener("close", () => { if (stale) scheduleRefresh(); });
document.addEventListener("focusout", () => setTimeout(() => { if (stale && !isField(document.activeElement)) scheduleRefresh(); }, 0));

// ---- contracts: what each role's session is told
let contractRole = null;
async function drawContracts() {
  $("main").className = "panel";
  contractRole = contractRole || data.roles[0]?.name;
  $("tools").innerHTML = data.roles.map((r) => '<button class="tab' + (r.name === contractRole ? " on" : "") + '" data-role="' + esc(r.name) + '">' + esc(r.emoji + " " + r.tag) + "</button>").join("");
  document.querySelectorAll("[data-role]").forEach((el) => { el.onclick = () => { contractRole = el.dataset.role; guard(drawContracts); }; });
  $("main").innerHTML = "<pre>" + esc(await api("GET", "contract/" + encodeURIComponent(contractRole))) + "</pre>";
}
`;

export const boardHtml = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>omp-team board</title>
<style>
  :root { color-scheme: light dark; font: 13px system-ui, sans-serif; --bg: #8881; --line: #8884; --accent: #3b82f6; }
  body { margin: 0; display: flex; flex-direction: column; height: 100vh; }
  header { display: flex; gap: 6px; align-items: center; padding: 8px 12px; border-bottom: 1px solid var(--line); }
  header b { margin-right: 8px; }
  .tab { padding: 4px 12px; border: 1px solid var(--line); border-radius: 6px; cursor: pointer; background: none; color: inherit; }
  .tab.on { background: var(--accent); color: #fff; border-color: var(--accent); }
  #msg { margin-left: auto; max-width: 60vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .err { color: #dc2626; } .ok { color: #16a34a; }
  .banner { margin: 8px 12px 0; padding: 6px 10px; border-radius: 6px; background: #dc262622; border: 1px solid #dc2626; }
  .tools { padding: 8px 12px; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .board { flex: 1; display: flex; gap: 10px; padding: 0 12px 12px; overflow: auto; min-height: 0; }
  .col { flex: 1 0 230px; max-width: 420px; background: var(--bg); border-radius: 8px; display: flex; flex-direction: column; min-height: 0; }
  .col.over { outline: 2px dashed var(--accent); }
  .col h3 { margin: 0; padding: 8px 10px; font-size: 13px; display: flex; justify-content: space-between; }
  .cards { overflow: auto; padding: 0 8px 8px; display: flex; flex-direction: column; gap: 8px; }
  .card { background: Canvas; border: 1px solid var(--line); border-radius: 6px; padding: 8px; cursor: pointer; display: flex; flex-direction: column; gap: 6px; }
  .card:hover { border-color: var(--accent); }
  .card .top { display: flex; gap: 6px; align-items: center; font-size: 11px; opacity: .85; }
  .card .title { font-weight: 600; line-height: 1.3; }
  .chips { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
  .chip { font-size: 11px; padding: 1px 6px; border-radius: 10px; background: var(--bg); border: 1px solid var(--line); }
  .chip.next { background: var(--accent); color: #fff; border-color: var(--accent); }
  .chip.ping { background: #d97706; color: #fff; border-color: #d97706; }
  .chip.live { background: #16a34a; color: #fff; border-color: #16a34a; }
  .sev { padding: 1px 6px; border-radius: 4px; color: #fff; font-weight: 700; background: #6b7280; }
  .sev.s1 { background: #dc2626; } .sev.s2 { background: #d97706; }
  .meta { font-size: 11px; opacity: .65; }
  table { border-collapse: collapse; } td, th { border-bottom: 1px solid var(--line); padding: 4px 10px; text-align: left; vertical-align: top; }
  .panel { flex: 1; overflow: auto; padding: 0 12px 12px; display: flex; flex-direction: column; gap: 16px; }
  .panel h3 { margin: 4px 0; }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; font: 12px ui-monospace, monospace; }
  dialog { width: min(900px, 92vw); height: min(84vh, 820px); border: 1px solid var(--line); border-radius: 8px; padding: 12px; }
  dialog[open] { display: flex; flex-direction: column; gap: 8px; }
  dialog .bar { display: flex; gap: 8px; align-items: center; } dialog .bar .grow { flex: 1; font-weight: 600; }
  #dView { flex: 1; overflow: auto; display: flex; flex-direction: column; gap: 12px; padding-right: 4px; }
  #dText { flex: 1; font: 12px ui-monospace, monospace; resize: none; }
  .txt { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.45; }
  .note { padding: 6px 8px; border-left: 3px solid var(--accent); background: var(--bg); border-radius: 4px; }
  .kv { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 6px 14px; margin: 0; }
  .kv dt { opacity: .65; font-size: 12px; } .kv dd { margin: 0; min-width: 0; }
  .kv .kv { padding-left: 8px; border-left: 2px solid var(--line); }
  .cm { border: 1px solid var(--line); border-radius: 6px; padding: 6px 8px; display: flex; flex-direction: column; gap: 4px; }
  .cm.mine { background: var(--bg); }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  textarea { font: inherit; } .grow { flex: 1; }
  form.grid { display: grid; grid-template-columns: max-content 1fr; gap: 8px 12px; align-items: center; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: #9ca3af; margin-left: 8px; } .dot.on { background: #16a34a; }
  .chip.fail { background: #dc2626; color: #fff; border-color: #dc2626; }
  .hist { font-size: 12px; line-height: 1.5; }
  code { font: 11px ui-monospace, monospace; }
  .split { flex: 1; display: flex; gap: 12px; padding: 0 12px 12px; min-height: 0; }
  .plist { width: 320px; overflow: auto; display: flex; flex-direction: column; gap: 6px; }
  .pitem { border: 1px solid var(--line); border-radius: 6px; padding: 6px 8px; cursor: pointer; display: flex; flex-direction: column; gap: 4px; overflow-wrap: anywhere; }
  .pitem.on, .pitem:hover { border-color: var(--accent); }
  .pedit { flex: 1; display: flex; flex-direction: column; gap: 8px; min-width: 0; }
  #pText { flex: 1; font: 12px ui-monospace, monospace; resize: none; }
  .run { border: 1px solid var(--line); border-radius: 6px; padding: 6px 8px; display: flex; flex-direction: column; gap: 4px; }
</style></head><body>
<header><b>omp-team</b><span id="tabs"></span><span id="live" class="dot" title="connecting…"></span><span id="msg"></span></header>
<div id="banner"></div>
<div class="tools" id="tools"></div>
<div class="board" id="main"></div>
<dialog id="dlg"><div class="bar"><span class="grow" id="dTitle"></span><button id="dRaw">Edit fields</button><button id="dSave">Save fields</button><button id="dClose">Close</button></div><div id="dView"></div><textarea id="dText" spellcheck="false"></textarea></dialog>
<dialog id="logDlg"><div class="bar"><span class="grow" id="lTitle"></span><button id="lClose">Close</button></div><pre id="lText" style="flex:1;overflow:auto;margin:0"></pre></dialog>
<script>${coreJs}${cardsJs}${teamJs}${promptsJs}${reportsJs}
guard(refresh);
</script></body></html>`;
