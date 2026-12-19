// Board client: Prompts (role prompt files with the roles using each; editor with stale-write protection).
// The editor holds its own copy of the file, so list refreshes never touch what is being typed.
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { FileTextIcon } from "lucide-react";
import { projectApi, useBoard, type PromptFile } from "@/api";
import { useProject } from "@/project";
import { act } from "@/notify";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmPopover } from "@/shell/ConfirmPopover";
import { MasterDetail } from "@/shell/MasterDetail";
import { PageBar, PageSummary } from "@/shell/PageBar";
import { cn } from "@/lib/utils";

interface Editing {
  path: string;
  /** mtime the file had when opened or last saved; null = it does not exist yet. */
  mtime: number | null;
  text: string;
  dirty: boolean;
}

export function PromptsView() {
  const project = useProject();
  const list = useQuery({ queryKey: ["prompts", project], queryFn: async () => (await projectApi<{ prompts: PromptFile[] }>(project, "GET", "prompts")).prompts });
  const data = useBoard();
  const emoji = (role: string) => data.roles.find((r) => r.name === role)?.emoji;
  const { path } = useSearch({ from: "/prompts" });
  const navigate = useNavigate();
  const [open, setOpen] = useState<Editing | null>(null);
  /** Row whose discard confirmation is showing. */
  const [asking, setAsking] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [newName, setNewName] = useState("agent-new.md");
  const info = list.data?.find((p) => p.path === open?.path);

  /** The path we just navigated to; until the URL shows it, the URL still names the previous file. */
  const target = useRef<string | null>(null);
  if (target.current === path) target.current = null;
  const setPath = (p: string) => {
    target.current = p;
    void navigate({ to: "/prompts", search: { path: p } });
  };
  const load = (p: PromptFile) => setOpen({ path: p.path, mtime: p.missing ? null : p.mtime, text: p.text, dirty: false });
  const openFile = (p: PromptFile) => {
    load(p);
    setPath(p.path);
  };

  // The URL names the file: load it when it changes from outside (reload, shared link, back/forward). Not while our
  // own navigation is still on its way, or the old URL would reopen the previous file.
  const fromUrl = path ? list.data?.find((p) => p.path === path) : undefined;
  if (target.current === null && fromUrl && open?.path !== path && !open?.dirty) load(fromUrl);

  const save = () => {
    if (!open) return;
    const saving = open;
    void act(async () => {
      const out = await projectApi<{ prompt: PromptFile }>(project, "POST", "prompts/save", { path: saving.path, text: saving.text, expectMtime: saving.mtime });
      setOpen((cur) => (cur?.path === saving.path ? { ...cur, mtime: out.prompt.mtime, dirty: cur.text !== saving.text } : cur));
      return `saved ${saving.path}; roles get it on their next turn`;
    });
  };

  const create = (name: string) => {
    if (!name) return;
    const filePath = `.agents/prompts/${name.endsWith(".md") ? name : `${name}.md`}`;
    const text = `# ${name.replace(/\.md$/, "")}\n`;
    void act(async () => {
      const out = await projectApi<{ prompt: PromptFile }>(project, "POST", "prompts/save", { path: filePath, text, expectMtime: null });
      setOpen({ path: out.prompt.path, mtime: out.prompt.mtime, text, dirty: false });
      setPath(out.prompt.path);
      return `created ${out.prompt.path}`;
    });
  };
  const startCreate = () => {
    if (open?.dirty) {
      setAsking("new");
      return;
    }
    setNewOpen(false);
    create(newName.trim());
  };

  const chip = "inline-flex shrink-0 items-center gap-1 rounded bg-muted px-1.5 text-[11px] leading-5 text-muted-foreground";
  const roleChips = (p: PromptFile) =>
    p.roles.map((r) => (
      <span key={r} className={chip}>
        {emoji(r)} {r}
      </span>
    ));
  const split = (path: string) => {
    const i = path.lastIndexOf("/");
    return { dir: i < 0 ? "" : path.slice(0, i + 1), name: path.slice(i + 1) };
  };

  const listPane = (
    <div className="flex flex-col divide-y">
      {list.error && <p className="p-3 text-sm text-fail">{list.error.message}</p>}
      {list.data?.map((p) => {
        const { dir, name } = split(p.path);
        const row = (
          <button
            type="button"
            data-nav-key={p.path}
            title={p.path}
            className={cn(
              "flex h-9 w-full shrink-0 items-center gap-3 px-3 text-left text-[13px] hover:bg-muted/50",
              p.path === open?.path && "bg-accent",
            )}
            onClick={() => {
              if (p.path === open?.path) return;
              if (open?.dirty) setAsking(p.path);
              else openFile(p);
            }}
          >
            <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate font-mono text-xs">
              {dir !== ".agents/prompts/" && <span className="text-muted-foreground">{dir}</span>}
              {name}
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {roleChips(p)}
              {p.missing && <span className="inline-flex rounded bg-warn/15 px-1.5 text-[11px] leading-5 text-warn">missing</span>}
            </span>
          </button>
        );
        return (
          <ConfirmPopover
            key={p.path}
            title={`Discard unsaved changes to ${open?.path}?`}
            action="Discard"
            open={asking === p.path}
            onOpenChange={(o) => !o && setAsking(null)}
            onConfirm={() => openFile(p)}
          >
            {row}
          </ConfirmPopover>
        );
      })}
    </div>
  );

  const openName = open ? split(open.path).name : "";
  const editor = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-11 shrink-0 items-center gap-2 border-b px-3">
        {open ? (
          <>
            <h2 className="min-w-0 truncate text-base font-semibold" title={open.path}>
              {openName}
              {open.dirty && <span className="ml-1 text-warn" title="unsaved changes">•</span>}
            </h2>
            {info && <span className="flex items-center gap-1">{roleChips(info)}</span>}
            {info?.missing && <span className="text-xs text-warn">missing: Save creates it</span>}
          </>
        ) : (
          <span className="text-sm text-muted-foreground">Pick a file to edit</span>
        )}
        <Button size="sm" className="ml-auto" disabled={!open} onClick={save}>
          Save
        </Button>
      </div>
      <Textarea
        disabled={!open}
        spellCheck={false}
        value={open?.text ?? ""}
        className="min-h-0 flex-1 resize-none rounded-none border-0 p-3 font-mono text-xs md:text-xs focus-visible:ring-0"
        onChange={(e) => {
          const text = e.currentTarget.value;
          setOpen((cur) => cur && { ...cur, text, dirty: true });
        }}
        onKeyDown={(e) => {
          if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            save();
          }
        }}
      />
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar>
        <span className="text-xs text-muted-foreground">Each role's session gets its prompt on every turn, so a save applies on the next turn.</span>
        <PageSummary>
          {list.data && <span>{list.data.length} files</span>}
          <span className="relative inline-flex">
            <Popover open={newOpen} onOpenChange={setNewOpen}>
              <PopoverTrigger render={<Button size="sm" variant="outline" />}>New prompt</PopoverTrigger>
              <PopoverContent align="end" className="w-72 gap-2 p-3">
                <p className="text-xs text-muted-foreground">New prompt file in .agents/prompts/ (name.md):</p>
                <Input
                  autoFocus
                  value={newName}
                  className="font-mono"
                  onChange={(e) => setNewName(e.currentTarget.value)}
                  onKeyDown={(e) => e.key === "Enter" && startCreate()}
                />
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setNewOpen(false)}>
                    Cancel
                  </Button>
                  <Button size="sm" onClick={startCreate}>
                    Create
                  </Button>
                </div>
              </PopoverContent>
            </Popover>
            {/* Anchor for the discard confirmation that guards creating a prompt while the open file is dirty. */}
            <ConfirmPopover
              title={`Discard unsaved changes to ${open?.path}?`}
              action="Discard"
              open={asking === "new"}
              onOpenChange={(o) => !o && setAsking(null)}
              onConfirm={() => {
                setNewOpen(false);
                create(newName.trim());
              }}
            >
              <button type="button" tabIndex={-1} aria-hidden className="pointer-events-none absolute inset-0" />
            </ConfirmPopover>
          </span>
        </PageSummary>
      </PageBar>
      <MasterDetail id="prompts" list={listPane} detail={editor} />
    </div>
  );
}
