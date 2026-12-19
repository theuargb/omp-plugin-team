// Detail pane for one crew slot: session, inbox, message, contract.
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import { useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { projectApi, type BoardData, type CrewSlot, EFFORTS, type ModelRoleOption, queryClient, type SendResponse } from "@/api.ts";
import { useProject } from "@/project.ts";
import { PromptInput } from "@/components/ai/chat.tsx";
import { Queue } from "@/components/ai/queue.tsx";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { act } from "@/notify.ts";
import type { TeamSearch } from "@/search.ts";
import { StatusDot } from "@/shell/StatusDot.tsx";
import { Time } from "@/shell/Time.tsx";
import { AskForm } from "./AskForm.tsx";
import { type Base, NewSessionButton, SessionControls, SlotStatus, StartButton, closeSlot, openSlot, slotInfo, slotStatus } from "./RoleTile.tsx";

type Tab = TeamSearch["tab"];

export function RolePane({ data, slot, tab, base }: { data: BoardData; slot: CrewSlot; tab: Tab; base: Base }) {
  const navigate = useNavigate();
  const info = slotInfo(data, slot);
  const setTab = (t: Tab) => openSlot(navigate, base, slot.role, slot.instance, t);
  const close = () => closeSlot(navigate, base);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-start gap-3 border-b px-4 py-3">
        <span className="text-2xl leading-none">{info.role?.emoji}</span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold">
            <span className="font-mono">{slot.label}</span>
            {info.role?.tag && <span className="ml-2 text-xs font-normal text-muted-foreground">{info.role.tag}</span>}
          </h2>
          <div className="mt-0.5 text-xs">
            <SlotStatus info={info} />
          </div>
        </div>
        <Button size="icon-xs" variant="ghost" aria-label="Close" onClick={close}>
          <XIcon />
        </Button>
      </div>
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="min-h-0 flex-1 gap-0">
        <TabsList className="m-2 self-start">
          <TabsTrigger value="session">Session</TabsTrigger>
          <TabsTrigger value="inbox">Inbox</TabsTrigger>
          <TabsTrigger value="message">Message</TabsTrigger>
          <TabsTrigger value="contract">Contract</TabsTrigger>
        </TabsList>
        <div className="min-h-0 flex-1 overflow-auto px-3 pb-3">
          <TabsContent value="session">
            <Session data={data} slot={slot} />
          </TabsContent>
          <TabsContent value="inbox">
            <Inbox data={data} slot={slot} />
          </TabsContent>
          <TabsContent value="message">
            <SendForm data={data} slot={slot} />
          </TabsContent>
          <TabsContent value="contract">
            <Contract slot={slot} />
          </TabsContent>
        </div>
      </Tabs>
    </div>
  );
}

function KV({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <dt className="text-muted-foreground">{k}</dt>
      <dd className="min-w-0 break-words text-right">{children}</dd>
    </div>
  );
}

function Session({ data, slot }: { data: BoardData; slot: CrewSlot }) {
  const info = slotInfo(data, slot);
  const { live, kept, ask } = info;
  return (
    <div className="flex flex-col gap-3 text-[13px]">
      {ask && <AskForm key={ask.id} ask={ask} />}
      <dl className="divide-y">
        <KV k="State"><StatusDot state={slotStatus(info)} /></KV>
        {live && <KV k="PID"><span className="font-mono">{live.pid}</span></KV>}
        {live?.busySince && <KV k="Busy since"><Time at={live.busySince} /></KV>}
        {kept && (
          <KV k="Roster session">
            <span className="font-mono">{kept.sessionId.slice(0, 8)}</span> · <Time at={kept.at} />
          </KV>
        )}
        {slot.branch && <KV k="Branch"><span className="font-mono">{slot.branch}</span></KV>}
      </dl>
      <div className="flex gap-2">
        {live ? <SessionControls data={data} slot={slot} live={live} /> : <StartButton data={data} slot={slot} size="sm" />}
        {!live && <NewSessionButton data={data} slot={slot} size="sm" />}
      </div>
      <p className="text-xs text-muted-foreground">Start opens a session in tmux session “{data.tmuxSession}”.</p>
      <ModelSetting data={data} slot={slot} />
    </div>
  );
}

type ModelRoleList = { roles: ModelRoleOption[] };

function ModelSetting({ data, slot }: { data: BoardData; slot: CrewSlot }) {
  const role = data.roles.find((r) => r.name === slot.role);
  if (!role) return null;
  return <ModelForm key={`${role.name}|${role.model}|${role.effort}`} data={data} slot={slot} saved={{ model: role.model ?? "", effort: role.effort ?? "" }} />;
}

function ModelForm({ data, slot, saved }: { data: BoardData; slot: CrewSlot; saved: { model: string; effort: string } }) {
  const project = useProject();
  const { live } = slotInfo(data, slot);
  const q = useQuery({ queryKey: ["model-roles", project], queryFn: () => projectApi<ModelRoleList>(project, "GET", "model-roles"), staleTime: Infinity });
  const [model, setModel] = useState(saved.model);
  const [effort, setEffort] = useState(saved.effort);
  const [saving, setSaving] = useState(false);
  const roles = q.data?.roles ?? [];
  const listed = !model || roles.some((r) => `@${r.role}` === model);
  const refresh = () => act(async () => void queryClient.setQueryData(["model-roles", project], await projectApi<ModelRoleList>(project, "GET", "model-roles?refresh=1")));
  const save = async () => {
    setSaving(true);
    await act(async () => {
      await projectApi(project, "POST", `roles/${encodeURIComponent(slot.role)}/model`, { model: model || null, effort: effort || null });
      return `${slot.role}: ${model || "session's own model"}, effort ${effort || (model.startsWith("@") ? "the omp role's" : "default")}`;
    });
    setSaving(false);
  };
  return (
    <div className="flex flex-col gap-2 border-t pt-3">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-medium text-muted-foreground">omp model role & effort</h3>
        <Button size="xs" variant="ghost" onClick={() => void refresh()}>
          Refresh roles
        </Button>
      </div>
      {q.error && <p className="text-xs text-fail">{q.error.message}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect size="sm" aria-label="omp model role" value={model} onChange={(e) => setModel(e.currentTarget.value)} disabled={q.isLoading}>
          <NativeSelectOption value="">none (session keeps its own)</NativeSelectOption>
          {!listed && !q.isLoading && (
            <NativeSelectOption value={model}>{model.startsWith("@") ? `${model} (not an omp role)` : `${model} (fixed model, no role fallbacks)`}</NativeSelectOption>
          )}
          {roles.map((r) => (
            <NativeSelectOption key={r.role} value={`@${r.role}`}>
              @{r.role} → {r.assigned ?? "auto"}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <NativeSelect size="sm" aria-label="Effort" value={effort} onChange={(e) => setEffort(e.currentTarget.value)}>
          <NativeSelectOption value="">{model.startsWith("@") ? "role's own" : "default"}</NativeSelectOption>
          {EFFORTS.map((e) => (
            <NativeSelectOption key={e} value={e}>
              {e}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <Button size="sm" disabled={saving || (model === saved.model && effort === saved.effort)} onClick={() => void save()}>
          Save
        </Button>
      </div>
      {live && (
        <p className="text-xs">
          Running: <span className="font-mono">{live.model ?? "?"}</span> · <span className="font-mono">{live.effort ?? "?"}</span>
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Applies to every {slot.role} instance: running sessions switch now, launches start on it. omp resolves the role’s model, effort and
        retry fallbacks (omp’s /model roles).
      </p>
    </div>
  );
}

function Inbox({ data, slot }: { data: BoardData; slot: CrewSlot }) {
  const items = data.inbox.filter((i) => i.to === slot.label || i.to === slot.role);
  return (
    <Queue
      empty="Inbox empty"
      sections={[
        {
          title: `Inbox (undelivered) · ${items.length}`,
          defaultOpen: true,
          items: items.map((i) => ({
            id: i.id,
            title: i.kind,
            state: "pending" as const,
            meta: <Time at={i.at} />,
            detail: <pre className="whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-2 font-mono text-xs">{i.content}</pre>,
          })),
        },
      ]}
    />
  );
}

function SendForm({ data, slot }: { data: BoardData; slot: CrewSlot }) {
  const project = useProject();
  const targets = data.roles.flatMap((r) => [r.name, ...(r.maxInstances > 1 ? Array.from({ length: r.maxInstances }, (_, i) => `${r.name}#${i + 1}`) : [])]);
  const [picked, setTo] = useState<string | null>(null);
  const preset = targets.includes(slot.label) ? slot.label : slot.role;
  const to = picked && targets.includes(picked) ? picked : (targets.includes(preset) ? preset : (targets[0] ?? ""));
  const [verb, setVerb] = useState("");
  const [card, setCard] = useState("");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const send = async () => {
    setSending(true);
    await act(async () => {
      const out = await projectApi<SendResponse>(project, "POST", "send", { to, verb, text, card });
      setText("");
      return `${out.status}: ${out.detail}`;
    });
    setSending(false);
  };
  return (
    <PromptInput
      value={text}
      onChange={setText}
      onSubmit={() => void send()}
      sending={sending}
      placeholder="Message (it starts a turn when the role is running, else it waits in its inbox)"
      footer={
        <>
          <NativeSelect size="sm" value={to} onChange={(e) => setTo(e.currentTarget.value)}>
            {targets.map((t) => (
              <NativeSelectOption key={t} value={t}>
                {t}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <NativeSelect size="sm" value={verb} onChange={(e) => setVerb(e.currentTarget.value)}>
            <NativeSelectOption value="">(no verb)</NativeSelectOption>
            {data.verbs.map((v) => (
              <NativeSelectOption key={v} value={v}>
                {v}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Input className="h-7 w-40" placeholder="card id (optional)" value={card} onChange={(e) => setCard(e.currentTarget.value)} />
        </>
      }
    />
  );
}

function Contract({ slot }: { slot: CrewSlot }) {
  const project = useProject();
  const q = useQuery({
    queryKey: ["contract", project, slot.role, slot.instance],
    queryFn: () => projectApi<string>(project, "GET", `contract/${encodeURIComponent(slot.role)}?instance=${slot.instance}`),
  });
  if (q.error) return <p className="text-sm text-fail">{q.error.message}</p>;
  return (
    <div className="markdown">
      <Markdown remarkPlugins={[remarkGfm]}>{q.data ?? ""}</Markdown>
    </div>
  );
}

