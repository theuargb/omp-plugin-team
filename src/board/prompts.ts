// Board: the Prompts tab (role prompt files: list with the roles using each, editor with stale-write protection).
// Feed refreshes only redraw the file list, never the editor.
export const promptsJs = String.raw`
// ---- prompts
let promptList = [], promptOpen = null, promptDirty = false;
async function drawPrompts() {
  $("tools").innerHTML = '<span class="meta">role prompts: each bound session gets its prompt in the system prompt on every turn, so a save applies on the next turn</span>';
  if (!$("pList")) {
    promptOpen = null; promptDirty = false;
    $("main").className = "split";
    $("main").innerHTML = '<div id="pList" class="plist"></div><div class="pedit"><div class="row"><b id="pPath" class="grow">pick a file</b><button id="pNew">New prompt</button><button id="pSave" disabled>Save</button></div>' +
      '<textarea id="pText" spellcheck="false" disabled></textarea></div>';
    $("pNew").onclick = () => guard(newPrompt);
    $("pSave").onclick = () => guard(savePromptNow);
    $("pText").oninput = () => { promptDirty = true; };
    $("pText").onkeydown = (ev) => { if (ev.key === "s" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); guard(savePromptNow); } };
  }
  promptList = (await api("GET", "prompts")).prompts;
  $("pList").innerHTML = promptList.map((p) => '<div class="pitem' + (promptOpen && p.path === promptOpen.path ? " on" : "") + '" data-path="' + esc(p.path) + '"><div>' + esc(p.path) + "</div>" +
    '<div class="chips">' + p.roles.map((r) => '<span class="chip">' + esc(r) + "</span>").join("") + (p.missing ? '<span class="chip ping">missing</span>' : "") + "</div></div>").join("");
  document.querySelectorAll("[data-path]").forEach((el) => { el.onclick = () => openPrompt(el.dataset.path); });
}
function openPrompt(path) {
  const p = promptList.find((x) => x.path === path);
  if (!p) return;
  if (promptOpen && promptDirty && !confirm("Discard unsaved changes to " + promptOpen.path + "?")) return;
  promptOpen = { path: p.path, mtime: p.missing ? null : p.mtime };
  promptDirty = false;
  $("pPath").textContent = p.path + (p.roles.length ? " · " + p.roles.join(", ") : "") + (p.missing ? " (missing: Save creates it)" : "");
  $("pText").value = p.text; $("pText").disabled = false; $("pSave").disabled = false;
  document.querySelectorAll("[data-path]").forEach((el) => el.classList.toggle("on", el.dataset.path === path));
}
async function savePromptNow() {
  if (!promptOpen) return;
  const out = await api("POST", "prompts/save", { path: promptOpen.path, text: $("pText").value, expectMtime: promptOpen.mtime });
  promptOpen.mtime = out.prompt.mtime; promptDirty = false;
  say("saved " + promptOpen.path + "; roles get it on their next turn");
}
async function newPrompt() {
  const name = prompt("New prompt file in .agents/prompts/ (name.md):", "agent-new.md");
  if (!name) return;
  const path = ".agents/prompts/" + (name.endsWith(".md") ? name : name + ".md");
  await api("POST", "prompts/save", { path, text: "# " + name.replace(/\.md$/, "") + "\n", expectMtime: null });
  promptDirty = false;
  await drawPrompts();
  openPrompt(path);
}
`;
