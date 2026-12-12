// Board: the Cards tab (kanban, filters, new card, card dialog with history). Plain browser JS, concatenated into
// the page by page.ts; shares its helpers ($, esc, api, guard, say, data, refresh, when, card).
export const cardsJs = String.raw`
// ---- cards
let filters = { prefix: "", q: "", waits: "", next: "", assignee: "" };
try { Object.assign(filters, JSON.parse(localStorage.getItem("omp-team.filters") || "{}")); } catch {}
const saveFilters = () => localStorage.setItem("omp-team.filters", JSON.stringify(filters));
let openId = null, rawBase = null;

function visibleCards() {
  const q = filters.q.toLowerCase();
  return data.cards.filter((c) =>
    (!filters.prefix || c.id.startsWith(filters.prefix + "-")) &&
    (!q || (c.id + " " + c.title).toLowerCase().includes(q)) &&
    (!filters.waits || c.ownerPing) &&
    (!filters.next || (filters.next === "-" ? c.next === null : c.next === filters.next)) &&
    (!filters.assignee || (filters.assignee === "-" ? !c.assignee : c.assignee === filters.assignee)));
}
function options(list, current) {
  return list.map(([value, label]) => '<option value="' + esc(value) + '"' + (value === current ? " selected" : "") + ">" + esc(label) + "</option>").join("");
}
function drawCards() {
  const shown = visibleCards();
  const roles = data.roles.map((r) => [r.name, r.name]);
  $("tools").innerHTML = '<button id="add">+ New card</button>' +
    '<select id="fPrefix">' + options([["", "all prefixes"]].concat(Object.entries(data.prefixes).map(([p, role]) => [p, p + " · " + role])), filters.prefix) + "</select>" +
    '<select id="fWaits">' + options([["", "all cards"], ["me", "waits on me"]], filters.waits) + "</select>" +
    '<select id="fNext">' + options([["", "next: anyone"]].concat(roles.map(([v, l]) => [v, "next: " + l]), [["-", "next: nobody"]]), filters.next) + "</select>" +
    '<select id="fAssignee">' + options([["", "assignee: any"], ["-", "unassigned"]].concat(roles.map(([v, l]) => [v, "@" + l])), filters.assignee) + "</select>" +
    '<input id="q" placeholder="search" value="' + esc(filters.q) + '"><span class="meta">' + esc(data.trackerDir) + " — " + shown.length + " cards · drag a card to move it</span>";
  for (const [id, key] of [["fPrefix", "prefix"], ["fWaits", "waits"], ["fNext", "next"], ["fAssignee", "assignee"]]) {
    $(id).onchange = (ev) => { filters[key] = ev.target.value; saveFilters(); drawCards(); };
  }
  $("q").oninput = (ev) => { filters.q = ev.target.value; saveFilters(); drawCards(); $("q").focus(); $("q").setSelectionRange(filters.q.length, filters.q.length); };
  $("add").onclick = newCard;
  $("main").className = "board";
  $("main").innerHTML = data.columns.map((col) => {
    const cards = shown.filter((c) => c.column === col.id)
      .sort((a, b) => Number(b.ownerPing) - Number(a.ownerPing) || String(a.severity ?? "~").localeCompare(String(b.severity ?? "~")) || String(b.at).localeCompare(String(a.at)));
    return '<div class="col" data-col="' + esc(col.id) + '"><h3>' + esc(col.label) + "<span>" + cards.length + '</span></h3><div class="cards">' + cards.map(cardHtml).join("") + "</div></div>";
  }).join("");
  document.querySelectorAll(".card").forEach((el) => {
    el.onclick = () => openCard(el.dataset.id);
    el.ondragstart = (ev) => ev.dataTransfer.setData("text/plain", el.dataset.id);
  });
  document.querySelectorAll(".col").forEach((el) => {
    el.ondragover = (ev) => { ev.preventDefault(); el.classList.add("over"); };
    el.ondragleave = () => el.classList.remove("over");
    el.ondrop = (ev) => guard(async () => {
      ev.preventDefault(); el.classList.remove("over");
      const c = card(ev.dataTransfer.getData("text/plain"));
      if (!c || c.column === el.dataset.col) return;
      const to = c.drops[el.dataset.col];
      if (!to) return say(c.id + " cannot be dropped there", true);
      await move(c, to);
    });
  });
}
function cardHtml(c) {
  const comments = Array.isArray(c.comments) ? c.comments.length : 0;
  const chips = (c.ownerPing ? '<span class="chip ping">waits on you</span>' : "") + (comments ? '<span class="chip">💬 ' + comments + "</span>" : "") +
    (c.next ? '<span class="chip next">→ ' + esc(c.next) + "</span>" : "") + (c.assignee ? '<span class="chip">@' + esc(c.assignee) + "</span>" : "") +
    (c.flow ? '<span class="chip">' + esc(c.flow) + "</span>" : "") + '<span class="chip">' + esc(c.status) + "</span>";
  return '<div class="card" draggable="true" data-id="' + esc(c.id) + '"><div class="top"><span class="' + sevClass(c.severity) + '">' + esc(c.severity || "–") + "</span><b>" + esc(c.id) + "</b></div>" +
    '<div class="title">' + esc(c.title || "(untitled)") + '</div><div class="chips">' + chips + "</div>" +
    '<div class="meta">' + [c.by && c.by + " " + when(c.at), c.note].filter(Boolean).map(esc).join(" · ") + "</div></div>";
}
async function move(c, to) {
  const note = prompt("Move " + c.id + " " + c.status + " → " + to + ". Note (why):", "owner: moved on the board");
  if (note === null) return;
  await api("POST", "cards/move", { id: c.id, to, note, expectAt: c.at });
  say(c.id + " → " + to);
  await refresh();
}
function newCard() {
  const prefixes = Object.keys(data.prefixes).map((p) => "<option>" + p + "</option>").join("");
  const statuses = data.statuses.map((s) => "<option" + (s === "open" ? " selected" : "") + ">" + s + "</option>").join("");
  const roles = '<option value="">—</option>' + data.roles.map((r) => "<option>" + esc(r.name) + "</option>").join("");
  openDialog("New card", '<form class="grid" id="nc"><label>prefix</label><select name="prefix">' + prefixes + '</select><label>title</label><input name="title" required>' +
    '<label>status</label><select name="status">' + statuses + '</select><label>severity</label><input name="severity"><label>flow</label><input name="flow" placeholder="e.g. product (empty = none)">' +
    '<label>assignee</label><select name="assignee">' + roles + '</select><label>note</label><input name="note"><label>description</label><textarea name="description" rows="6"></textarea>' +
    '<span></span><div><button type="submit">Create</button></div></form>');
  $("nc").onsubmit = (ev) => guard(async () => {
    ev.preventDefault();
    const f = Object.fromEntries(new FormData($("nc")).entries());
    const fields = f.description ? { description: f.description } : undefined;
    const out = await api("POST", "cards/create", { prefix: f.prefix, title: f.title, status: f.status, severity: f.severity, flow: f.flow, assignee: f.assignee, note: f.note, fields });
    say("created " + out.card.id); $("dlg").close(); await refresh();
  });
}

// ---- card dialog
function valueHtml(v) {
  if (v === null || v === undefined || v === "") return '<span class="meta">—</span>';
  if (typeof v === "string") return '<div class="txt">' + esc(v) + "</div>";
  if (Array.isArray(v)) {
    if (!v.length) return '<span class="meta">none</span>';
    if (v.every((x) => x === null || typeof x !== "object" && String(x).length <= 40)) return '<div class="chips">' + v.map((x) => '<span class="chip">' + esc(x) + "</span>").join("") + "</div>";
    return "<ul>" + v.map((x) => "<li>" + valueHtml(x) + "</li>").join("") + "</ul>";
  }
  if (typeof v === "object") return '<dl class="kv">' + Object.entries(v).map(([k, x]) => "<dt>" + esc(k) + "</dt><dd>" + valueHtml(x) + "</dd>").join("") + "</dl>";
  return "<span>" + esc(v) + "</span>";
}
function commentHtml(c) {
  const to = (Array.isArray(c.to) ? c.to : []).map((r) => '<span class="chip' + (r === "owner" ? " ping" : "") + '">' + esc(r) + "</span>").join("");
  return '<div class="cm' + (c.by === "owner" ? " mine" : "") + '"><div class="meta row"><b>' + esc(c.by) + (c.byInstance ? "#" + c.byInstance : "") + "</b><span>" + esc(when(c.at)) + "</span>" + (to ? "<span>→</span>" + to : "") + '</div><div class="txt">' + esc(c.text) + "</div></div>";
}
function historyLine(e) {
  const change = e.to ? " " + (e.from ? e.from + " → " : "") + e.to : "";
  const extra = (e.recipients ? " → " + e.recipients.join(", ") : "") + (e.fields && e.fields.length ? " " + e.fields.join(", ") : "");
  return '<div class="hist"><span class="meta">' + esc(when(e.at)) + "</span> <b>" + esc(e.actor) + "</b> " + esc(e.op) + esc(change + extra) + (e.note ? ' <span class="meta">— ' + esc(e.note) + "</span>" : "") + "</div>";
}
async function loadHistory(id) {
  const out = await api("GET", "cards/" + encodeURIComponent(id) + "/history");
  if (openId !== id || !$("hist")) return;
  $("hist").innerHTML = out.events.length ? out.events.map(historyLine).join("") : '<span class="meta">no recorded changes yet (history starts with this hub version)</span>';
}
function openDialog(title, html) {
  $("dTitle").textContent = title; $("dView").innerHTML = html;
  $("dView").style.display = ""; $("dText").style.display = "none"; $("dSave").style.display = "none"; $("dRaw").style.display = "none";
  $("dlg").showModal();
}
function openCard(id) {
  openId = id;
  openDialog(id, "");
  $("dRaw").style.display = ""; $("dRaw").textContent = "Edit fields";
  drawCardView(id);
}
function drawCardView(id) {
  const c = card(id);
  if (!c) return;
  $("dTitle").textContent = c.id + " · " + (c.title || "");
  const fields = Object.entries(c).filter(([k]) => !RESERVED.includes(k) && !["title", "severity", "assignee", "flow"].includes(k));
  const comments = (Array.isArray(c.comments) ? c.comments : []).filter((x) => x && typeof x === "object");
  const lastAgent = [...comments].reverse().find((x) => x.by !== "owner")?.by;
  const preset = lastAgent || c.next;
  const roleChecks = data.roles.map((r) => '<label class="chip"><input type="checkbox" value="' + esc(r.name) + '"' + (r.name === preset ? " checked" : "") + ">" + esc(r.name) + "</label>").join("");
  const statusOpts = data.statuses.map((s) => "<option" + (s === c.status ? " selected" : "") + ">" + s + "</option>").join("");
  const assigneeOpts = '<option value="">— none —</option>' + data.roles.map((r) => "<option" + (r.name === c.assignee ? " selected" : "") + ">" + esc(r.name) + "</option>").join("");
  $("dView").innerHTML =
    '<div class="chips"><span class="chip">' + esc(c.status) + "</span>" + (c.severity ? '<span class="chip">severity ' + esc(c.severity) + "</span>" : "") + (c.flow ? '<span class="chip">' + esc(c.flow) + "</span>" : "") +
    (c.next ? '<span class="chip next">→ ' + esc(c.next) + "</span>" : "") + '<span class="meta">' + esc(c.by) + " · " + esc(when(c.at)) + "</span></div>" +
    (c.note ? '<div class="txt note">' + esc(c.note) + "</div>" : "") +
    '<div class="row"><span class="meta">status</span><select id="mvTo">' + statusOpts + '</select><input id="mvNote" class="grow" placeholder="note (why) — required to move"><button id="mvGo">Move</button></div>' +
    '<div class="row"><span class="meta">assignee</span><select id="asTo">' + assigneeOpts + '</select><button id="asGo">Assign</button></div>' +
    (fields.length ? '<dl class="kv">' + fields.map(([k, v]) => "<dt>" + esc(k) + "</dt><dd>" + valueHtml(v) + "</dd>").join("") + "</dl>" : "") +
    "<h4>Comments · " + comments.length + "</h4>" + comments.map(commentHtml).join("") +
    '<textarea id="cmText" rows="3" placeholder="Comment (Ctrl+Enter sends)"></textarea><div class="chips"><span class="meta">to</span>' + roleChecks + '<span class="grow"></span><button id="cmSend">Comment</button></div>' +
    '<h4>History</h4><div id="hist"><span class="meta">loading…</span></div>';
  $("mvGo").onclick = () => guard(async () => {
    const to = $("mvTo").value, note = $("mvNote").value.trim();
    if (to === c.status) return say(c.id + " is already " + to, true);
    if (!note) return say("a status change needs a note", true);
    await api("POST", "cards/move", { id: c.id, to, note, expectAt: c.at });
    say(c.id + " → " + to); await refresh();
  });
  $("asGo").onclick = () => guard(async () => {
    const value = $("asTo").value;
    await api("POST", "cards/update", value ? { id: c.id, set: { assignee: value }, expectAt: c.at } : { id: c.id, unset: ["assignee"], expectAt: c.at });
    say(c.id + (value ? " assigned to " + value : " unassigned")); await refresh();
  });
  const send = () => guard(async () => {
    const text = $("cmText").value.trim();
    if (!text) return say("comment is empty", true);
    const to = [...$("dView").querySelectorAll(".chips input:checked")].map((el) => el.value);
    await api("POST", "cards/comment", { id: c.id, text, to });
    say("commented on " + c.id); await refresh();
    $("dView").scrollTop = $("dView").scrollHeight;
  });
  $("cmSend").onclick = send;
  $("cmText").onkeydown = (ev) => { if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) send(); };
  guard(() => loadHistory(c.id));
}
$("dRaw").onclick = () => {
  const c = card(openId);
  const editing = $("dText").style.display === "none";
  if (editing) {
    rawBase = c;
    const fields = Object.fromEntries(Object.entries(c).filter(([k]) => !RESERVED.includes(k)));
    $("dText").value = JSON.stringify(fields, null, 2);
  }
  $("dText").style.display = editing ? "" : "none"; $("dView").style.display = editing ? "none" : "";
  $("dSave").style.display = editing ? "" : "none"; $("dRaw").textContent = editing ? "Card view" : "Edit fields";
  if (!editing) drawCardView(openId);
};
$("dSave").onclick = () => guard(async () => {
  let edited;
  try { edited = JSON.parse($("dText").value); } catch { return say("not valid JSON", true); }
  if (typeof edited !== "object" || edited === null || Array.isArray(edited)) return say("fields must be a JSON object", true);
  const before = Object.fromEntries(Object.entries(rawBase).filter(([k]) => !RESERVED.includes(k)));
  const set = {}, unset = [];
  for (const [k, v] of Object.entries(edited)) if (RESERVED.includes(k)) return say(k + " is engine-owned", true); else if (JSON.stringify(v) !== JSON.stringify(before[k])) set[k] = v;
  for (const k of Object.keys(before)) if (!(k in edited)) unset.push(k);
  if (!Object.keys(set).length && !unset.length) return say("nothing changed");
  await api("POST", "cards/update", { id: rawBase.id, set, unset, expectAt: rawBase.at });
  say("saved " + rawBase.id); await refresh(); $("dRaw").onclick();
});
$("dClose").onclick = () => { openId = null; $("dlg").close(); };
$("dlg").addEventListener("close", () => { openId = null; });
`;
