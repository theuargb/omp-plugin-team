// The agent pane's Prompt tab: edits the role's prompt file, with the team's other prompt files (the handbook
// included) in a picker. Unsaved text is kept per file while the board is open; a save over a newer file is refused.
import { useQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { useReducer, useState } from "react";
import { projectApi, type PromptFile, queryClient } from "@/api.ts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { act } from "@/notify.ts";
import { useProject } from "@/project.ts";

interface Draft {
  text: string;
  /** mtime of the file the edit started from; null = it does not exist yet. */
  mtime: number | null;
}

/** `<project>/<path>` → unsaved text; outlives the tab and the pane. */
const drafts = new Map<string, Draft>();

const mtimeOf = (p: PromptFile) => (p.missing ? null : p.mtime);
const nameOf = (path: string) => (path.startsWith(".agents/prompts/") ? path.slice(".agents/prompts/".length) : path);

export function PromptEditor({ role }: { role: string }) {
  const project = useProject();
  const queryKey = ["prompts", project];
  const list = useQuery({ queryKey, queryFn: async () => (await projectApi<{ prompts: PromptFile[] }>(project, "GET", "prompts")).prompts });
  const [picked, setPicked] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [newName, setNewName] = useState("agent-new.md");
  const [, redraw] = useReducer((n: number) => n + 1, 0);

  if (list.error) return <p className="px-3 text-sm text-fail">{list.error.message}</p>;
  if (!list.data) return null;
  const mine = list.data.filter((p) => p.roles.includes(role));
  const own = mine.find((p) => !p.handbook) ?? mine[0];
  const file = list.data.find((p) => p.path === picked) ?? own ?? list.data[0];

  const key = (path: string) => `${project}/${path}`;
  const draft = file && drafts.get(key(file.path));
  const text = draft?.text ?? file?.text ?? "";
  const stale = !!file && !!draft && draft.mtime !== mtimeOf(file);

  const edit = (value: string) => {
    if (!file) return;
    if (value === file.text && !stale) drafts.delete(key(file.path));
    else drafts.set(key(file.path), { text: value, mtime: draft ? draft.mtime : mtimeOf(file) });
    redraw();
  };
  const store = async (path: string, body: string, expectMtime: number | null) => {
    const { prompt } = await projectApi<{ prompt: PromptFile }>(project, "POST", "prompts/save", { path, text: body, expectMtime });
    const saved = { ...prompt, text: body };
    queryClient.setQueryData<PromptFile[]>(queryKey, (l = []) => (l.some((p) => p.path === path) ? l.map((p) => (p.path === path ? saved : p)) : [...l, saved]));
    return prompt;
  };
  const save = async () => {
    if (!file || !draft || saving) return;
    setSaving(true);
    await act(async () => {
      const prompt = await store(file.path, draft.text, draft.mtime);
      const now = drafts.get(key(file.path));
      // What was typed while the save ran stays, on top of the saved file.
      if (now && now.text !== draft.text) drafts.set(key(file.path), { text: now.text, mtime: prompt.mtime });
      else drafts.delete(key(file.path));
      return `saved ${file.path}; roles get it on their next turn`;
    });
    setSaving(false);
  };
  const create = () => {
    const name = newName.trim();
    if (!name) return;
    const path = `.agents/prompts/${name.endsWith(".md") ? name : `${name}.md`}`;
    void act(async () => {
      await store(path, `# ${name.replace(/\.md$/, "")}\n`, null);
      setPicked(path);
      setNewOpen(false);
      return `created ${path}`;
    });
  };

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 pb-2">
        <NativeSelect size="sm" aria-label="Prompt file" value={file?.path ?? ""} onChange={(e) => setPicked(e.currentTarget.value)}>
          {list.data.map((p) => (
            <NativeSelectOption key={p.path} value={p.path}>
              {nameOf(p.path)}
              {p === own ? " · this role" : p.handbook ? " · handbook, every role" : p.roles.length ? ` · ${p.roles.join(", ")}` : ""}
              {drafts.has(key(p.path)) ? " · unsaved" : ""}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <Popover open={newOpen} onOpenChange={setNewOpen}>
          <PopoverTrigger render={<Button size="sm" variant="ghost" />}>
            <PlusIcon /> New file
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72 gap-2 p-3">
            <p className="text-xs text-muted-foreground">New prompt file in .agents/prompts/ (name.md):</p>
            <Input autoFocus value={newName} className="font-mono" onChange={(e) => setNewName(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && create()} />
            <Button size="sm" className="self-end" onClick={create}>
              Create
            </Button>
          </PopoverContent>
        </Popover>
        <div className="ml-auto flex items-center gap-2">
          {draft && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                drafts.delete(key(file.path));
                redraw();
              }}
            >
              Discard changes
            </Button>
          )}
          <Button size="sm" disabled={!draft || saving} onClick={() => void save()}>
            Save
          </Button>
        </div>
      </div>
      <p className="shrink-0 px-3 pb-2 text-xs text-muted-foreground">
        {stale ? (
          <span className="text-warn">The file changed on disk since you started editing. Copy your text, discard, then edit the new version.</span>
        ) : file?.missing ? (
          <span className="text-warn">{file.path} is missing; saving creates it.</span>
        ) : (
          "Sessions read their prompt on every turn, so a save applies on the next one."
        )}
      </p>
      <Textarea
        disabled={!file}
        spellCheck={false}
        aria-label={file ? `Text of ${file.path}` : "No prompt files"}
        value={text}
        className="min-h-0 flex-1 resize-none rounded-none border-0 border-t p-3 font-mono text-xs md:text-xs focus-visible:ring-0"
        onChange={(e) => edit(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void save();
          }
        }}
      />
    </>
  );
}
