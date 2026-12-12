// Board: the Team tab (live sessions with Start buttons, resource locks, message a role, undelivered inbox).
export const teamJs = String.raw`
// ---- team
function startButtons(r, live) {
  const off = data.tmux ? "" : ' disabled title="needs tmux on the hub\'s PATH"';
  let n = 1;
  while (live.some((s) => s.instance === n)) n++;
  const kept = data.roster.find((e) => e.role === r.name && e.instance === n);
  if (!kept) return '<button data-start="' + esc(r.name) + '"' + off + ">Start</button>";
  const title = off || ' title="resume session ' + esc(kept.sessionId.slice(0, 8)) + " from " + esc(when(kept.at)) + '"';
  return '<button data-start="' + esc(r.name) + '"' + title + ">Resume</button> " +
    '<button data-start="' + esc(r.name) + '" data-fresh="1"' + (off || ' title="start a new session for ' + esc(kept.label) + '"') + ">New</button>";
}
function sessionRows() {
  const rows = [];
  for (const r of data.roles) {
    const live = data.who.sessions.filter((s) => s.role === r.name);
    for (const s of live) rows.push("<tr><td><b>" + esc(s.label) + '</b></td><td><span class="chip' + (s.busy ? "" : " live") + '">' + (s.busy ? "working" : "idle") + "</span></td><td>" + s.pid + "</td><td>" + s.pending + "</td><td></td></tr>");
    if (live.length >= r.maxInstances) continue;
    const pending = data.who.idleRoles.find((i) => i.role === r.name)?.pending ?? "";
    rows.push(live.length
      ? '<tr><td class="meta">' + esc(r.name) + " + instance</td><td></td><td></td><td></td><td>" + startButtons(r, live) + "</td></tr>"
      : "<tr><td>" + esc(r.name) + '</td><td><span class="chip">not running</span></td><td></td><td>' + pending + "</td><td>" + startButtons(r, live) + "</td></tr>");
  }
  return rows.join("");
}
function holderLine(h, prefix) {
  return '<div class="meta">' + prefix + " <b>" + esc(h.label) + "</b> · pid " + h.pid + " · since " + esc(when(h.since)) + " · <code>" + esc(h.command) + "</code></div>";
}
function locksHtml() {
  if (!data.locks.length) return '<span class="meta">no resources configured (team.jsonc: resources)</span>';
  return "<table><tr><th>resource</th><th>scope</th><th>held</th><th>holders · waiting</th></tr>" + data.locks.map((l) =>
    "<tr><td><b>" + esc(l.resource) + "</b>" + (l.description ? '<div class="meta">' + esc(l.description) + "</div>" : "") + "</td><td>" + esc(l.scope) + "</td><td>" +
    l.holders.length + "/" + l.capacity + "</td><td>" +
    (l.holders.map((h) => holderLine(h, "slot " + h.slot + ":")).join("") + l.waiting.map((w) => holderLine(w, "waiting:")).join("") || '<span class="meta">free</span>') +
    "</td></tr>").join("") + "</table>";
}
// Cron fires in the hub's local time, so schedule times show local.
const localWhen = (v) => new Date(v).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
function schedulesHtml() {
  return "<table><tr><th>schedule</th><th>role</th><th>cron</th><th>next</th><th>last</th><th></th></tr>" + data.schedules.map((s) => {
    const last = s.running
      ? '<span class="chip live">running</span> pid ' + s.running.pid + " since " + esc(localWhen(s.running.since))
      : s.last ? '<span class="chip' + (s.last.outcome === "failed" || s.last.outcome === "skipped" ? " fail" : "") + '">' + esc(s.last.outcome) + "</span> " + esc(localWhen(s.last.at)) + '<div class="meta">' + esc(s.last.detail) + "</div>"
      : '<span class="meta">never ran</span>';
    const log = s.running || (s.last && s.last.log) ? ' <button data-log="' + esc(s.id) + '">Log</button>' : "";
    return "<tr><td><b>" + esc(s.id) + '</b><div class="meta">' + esc(s.prompt) + "</div></td><td>" + esc(s.role) + "</td><td><code>" + esc(s.cron) + "</code></td><td>" +
      (s.next ? esc(localWhen(s.next)) : '<span class="meta">off</span>') + "</td><td>" + last + '</td><td><button data-run="' + esc(s.id) + '">Run now</button>' + log + "</td></tr>";
  }).join("") + "</table>";
}
function noticesHtml() {
  if (!data.notices.length) return '<span class="meta">none</span>';
  return "<table><tr><th>at</th><th>kind</th><th>title</th><th>text</th></tr>" + data.notices.map((n) =>
    "<tr><td>" + esc(when(n.at)) + "</td><td>" + esc(n.kind) + "</td><td>" + esc(n.title) + "</td><td>" + esc(n.text) + "</td></tr>").join("") + "</table>";
}
function drawTeam() {
  $("tools").innerHTML = '<span class="meta">sessions bind with: omp-team start &lt;role&gt;, omp --team-role &lt;role&gt; or /team role &lt;role&gt;; Start opens one in tmux session “' + esc(data.tmuxSession) + "”</span>";
  $("main").className = "panel";
  const targets = data.roles.flatMap((r) => [r.name].concat(r.maxInstances > 1 ? Array.from({ length: r.maxInstances }, (_, i) => r.name + "#" + (i + 1)) : [])).map((t) => "<option>" + esc(t) + "</option>").join("");
  const verbs = '<option value="">(no verb)</option>' + data.verbs.map((v) => "<option>" + esc(v) + "</option>").join("");
  $("main").innerHTML = "<div><h3>Sessions</h3><table><tr><th>role</th><th>state</th><th>pid</th><th>pending</th><th></th></tr>" + sessionRows() + "</table></div>" +
    "<div><h3>Locks</h3>" + locksHtml() + "</div>" +
    (data.schedules.length ? "<div><h3>Schedules</h3>" + schedulesHtml() + "</div>" : "") +
    '<div><h3>Message a role</h3><div class="row"><select id="sTo">' + targets + '</select><select id="sVerb">' + verbs + '</select><input id="sCard" placeholder="card id (optional)"></div>' +
    '<div class="row" style="margin-top:6px"><textarea id="sText" class="grow" rows="3" placeholder="Message (it starts a turn when the role is running, else it waits in its inbox)"></textarea><button id="sGo">Send</button></div></div>' +
    "<div><h3>Inbox (undelivered) · " + data.inbox.length + "</h3>" + (data.inbox.length ? "<table><tr><th>to</th><th>kind</th><th>at</th><th>content</th></tr>" +
      data.inbox.map((i) => "<tr><td>" + esc(i.to) + "</td><td>" + esc(i.kind) + "</td><td>" + esc(when(i.at)) + "</td><td><pre>" + esc(i.content) + "</pre></td></tr>").join("") + "</table>" : '<span class="meta">empty</span>') + "</div>" +
    "<div><h3>Notifications · " + data.notices.length + "</h3>" + noticesHtml() + "</div>";
  document.querySelectorAll("[data-run]").forEach((el) => {
    el.onclick = () => guard(async () => {
      const out = await api("POST", "schedules/" + encodeURIComponent(el.dataset.run) + "/run", {});
      say(out.run.outcome + ": " + out.run.detail);
    });
  });
  document.querySelectorAll("[data-log]").forEach((el) => {
    el.onclick = () => guard(async () => {
      const out = await api("GET", "schedules/" + encodeURIComponent(el.dataset.log) + "/log");
      $("lTitle").textContent = el.dataset.log + " · " + out.file;
      $("lText").textContent = out.text || "(empty)";
      $("logDlg").showModal();
    });
  });
  $("lClose").onclick = () => $("logDlg").close();
  document.querySelectorAll("[data-start]").forEach((el) => {
    el.onclick = () => guard(async () => {
      el.disabled = true;
      const out = await api("POST", "sessions/start", { role: el.dataset.start, fresh: el.dataset.fresh === "1" });
      say(out.detail);
    });
  });
  $("sGo").onclick = () => guard(async () => {
    const out = await api("POST", "send", { to: $("sTo").value, verb: $("sVerb").value, text: $("sText").value, card: $("sCard").value });
    say(out.status + ": " + out.detail); $("sText").value = ""; await refresh();
  });
}
`;
