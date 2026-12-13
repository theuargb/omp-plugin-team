// Board client: the Cards, Board and Workflow pages. They share the card filters (URL search, remembered in
// localStorage) and the toolbar; Cards and Board open the card pane beside them. Every change goes through the
// workflow engine as `owner`.
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { setNewCardOpen } from "@/actions.ts";
import { type BoardCard, type BoardData, useBoard } from "@/api.ts";
import type { CardsSearch } from "@/search.ts";
import { EmptyState } from "@/shell/EmptyState.tsx";
import { MasterDetail } from "@/shell/MasterDetail.tsx";
import { CardBoard } from "./CardBoard.tsx";
import { CardList } from "./CardList.tsx";
import { CardPane } from "./CardPane.tsx";
import { CardsToolbar, DisplayMenu, type Property } from "./CardsToolbar.tsx";
import { FILTER_KEYS, type Filters, hasFilters, NO_FILTERS, useStored, visible } from "./helpers.ts";
import { NewCardDialog } from "./NewCardDialog.tsx";
import { WorkflowFlow } from "./WorkflowFlow.tsx";

const STORE = "omp-team.cards.search";
type Base = "/cards" | "/board" | "/workflow";

/** Filters from the URL (restored from the last visit when the URL has none) and the cards they let through. */
function useCards(base: Base) {
  const data = useBoard();
  const search = useSearch({ from: base });
  const navigate = useNavigate({ from: base });
  const { cardId } = useParams({ strict: false }) as { cardId?: string };
  const filters: Filters = { q: search.q, prefix: search.prefix, waits: search.waits, next: search.next, assignee: search.assignee, status: search.status };
  const shown = useMemo(() => visible(data.cards, filters), [data.cards, ...FILTER_KEYS.map((k) => search[k])]); // eslint-disable-line react-hooks/exhaustive-deps

  const setSearch = useCallback(
    (patch: Partial<CardsSearch>) => {
      const next = { ...search, ...patch };
      localStorage.setItem(STORE, JSON.stringify(Object.fromEntries(FILTER_KEYS.map((k) => [k, next[k]]))));
      void navigate({ to: ".", search: (s) => ({ ...s, ...patch }), replace: true });
    },
    [navigate, search],
  );

  useEffect(() => {
    if (hasFilters(filters)) return;
    try {
      const stored = { ...NO_FILTERS, ...(JSON.parse(localStorage.getItem(STORE) ?? "{}") as Partial<Filters>) };
      if (hasFilters(stored)) void navigate({ to: ".", search: (s) => ({ ...s, ...stored }), replace: true });
    } catch {
      /* unreadable: start unfiltered */
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useHotkeys("c", (e) => (e.preventDefault(), setNewCardOpen(true)));
  return { data, search, setSearch, shown, cardId };
}

function Empty({ data, shown, onClear }: { data: BoardData; shown: BoardCard[]; onClear: () => void }) {
  if (data.cards.length === 0)
    return (
      <div className="p-4">
        <EmptyState title="No cards yet — press c or New card to file one" action="New card" onAction={() => setNewCardOpen(true)} />
      </div>
    );
  if (shown.length === 0)
    return (
      <div className="p-4">
        <EmptyState title="No cards match — clear the filters" action="Clear" onAction={onClear} />
      </div>
    );
  return null;
}

/** List or board beside the card pane; `$cardId` opens it, Esc (in the list: useListNav) closes it. */
function WithPane({ base, data, cardId, children }: { base: "/cards" | "/board"; data: BoardData; cardId?: string; children: (open: (id: string) => void) => React.ReactNode }) {
  const navigate = useNavigate();
  const card = cardId ? data.cards.find((c) => c.id === cardId) : undefined;
  const open = useCallback(
    (id: string) =>
      id
        ? void navigate({ to: `${base}/$cardId`, params: { cardId: id }, search: (s) => s })
        : void navigate({ to: base, search: (s) => s }),
    [navigate, base],
  );
  // The open card is gone (deleted, or a refresh no longer has it): close the pane.
  useEffect(() => {
    if (cardId && !card) open("");
  }, [cardId, card, open]);
  useHotkeys("escape", () => open(""), { enabled: base === "/board" && !!cardId }, [open, base, cardId]);
  return (
    <MasterDetail
      id={base.slice(1)}
      list={children(open)}
      detail={card ? <CardPane key={card.id} data={data} card={card} onClose={() => open("")} /> : null}
    />
  );
}

export function CardsPage() {
  const { data, search, setSearch, shown, cardId } = useCards("/cards");
  const [hidden, setHidden] = useStored<Property[]>("omp-team.cards.hidden", ["flow", "by"]);
  const empty = <Empty data={data} shown={shown} onClear={() => setSearch({ ...NO_FILTERS })} />;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <CardsToolbar
        data={data}
        search={search}
        shown={shown}
        setSearch={setSearch}
        display={<DisplayMenu group={search.group} onGroup={(group) => setSearch({ group })} hidden={hidden} onHidden={setHidden} />}
      />
      <WithPane base="/cards" data={data} cardId={cardId}>
        {(open) => (shown.length ? <CardList data={data} cards={shown} group={search.group} hidden={hidden} selected={cardId} onOpen={open} /> : empty)}
      </WithPane>
      <NewCardDialog data={data} />
    </div>
  );
}

export function BoardPage() {
  const { data, search, setSearch, shown, cardId } = useCards("/board");
  const empty = <Empty data={data} shown={shown} onClear={() => setSearch({ ...NO_FILTERS })} />;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <CardsToolbar data={data} search={search} shown={shown} setSearch={setSearch} />
      <WithPane base="/board" data={data} cardId={cardId}>
        {(open) => (shown.length ? <CardBoard data={data} cards={shown} selected={cardId} onOpen={open} /> : empty)}
      </WithPane>
      <NewCardDialog data={data} />
    </div>
  );
}

export function WorkflowPage() {
  const { data, search, setSearch, shown } = useCards("/workflow");
  const navigate = useNavigate();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <CardsToolbar data={data} search={search} shown={shown} setSearch={setSearch} />
      <WorkflowFlow data={data} cards={shown} onPickStatus={(status) => void navigate({ to: "/cards", search: (s) => ({ ...s, status }) })} />
      <NewCardDialog data={data} />
    </div>
  );
}
