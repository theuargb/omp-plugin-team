// Board: the Reports tab (run logs from team.jsonc `reports`: counts per status, failing tests, delete a run).
export const reportsJs = String.raw`
// ---- reports
let reportId = null;
function runHtml(r) {
  const counts = Object.entries(r.counts).sort(([a], [b]) => a.localeCompare(b))
    .map(([s, n]) => '<span class="chip' + (s === "passed" ? " live" : s === "failed" || s === "broken" ? " fail" : "") + '">' + esc(s) + " " + n + "</span>").join("");
  return '<div class="run"><div class="row"><b>' + esc(r.name) + '</b><span class="meta">' + esc(r.timestamp ? new Date(r.timestamp).toLocaleString() : "") + "</span>" + counts +
    '<span class="grow"></span><button data-del="' + esc(r.uuid) + '">Delete</button></div>' +
    (r.failing.length ? "<details><summary>" + r.failing.length + " failing</summary><ul>" + r.failing.map((f) => "<li>" + esc(f) + "</li>").join("") + "</ul></details>" : "") + "</div>";
}
async function drawReports() {
  if (!data.reports.some((r) => r.id === reportId)) reportId = data.reports[0]?.id ?? null;
  if (!reportId) return;
  const title = data.reports.find((r) => r.id === reportId).title;
  $("tools").innerHTML = data.reports.length > 1
    ? '<select id="rSel">' + data.reports.map((r) => '<option value="' + esc(r.id) + '"' + (r.id === reportId ? " selected" : "") + ">" + esc(r.title) + "</option>").join("") + "</select>"
    : "<b>" + esc(title) + "</b>";
  if ($("rSel")) $("rSel").onchange = (ev) => { reportId = ev.target.value; guard(drawReports); };
  const runs = (await api("GET", "reports/" + encodeURIComponent(reportId))).runs;
  $("main").className = "panel";
  $("main").innerHTML = runs.length ? runs.map(runHtml).join("") : '<span class="meta">no runs yet</span>';
  document.querySelectorAll("[data-del]").forEach((el) => {
    el.onclick = () => guard(async () => {
      if (!confirm("Delete this run from the report?")) return;
      await api("POST", "reports/" + encodeURIComponent(reportId) + "/delete", { uuid: el.dataset.del });
      say("run deleted");
    });
  });
}
`;
