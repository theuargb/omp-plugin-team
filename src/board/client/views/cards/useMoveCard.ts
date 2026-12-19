// Board client: optimistic card move (board drop and the pane's Move). The tile/row moves at once; a failure restores it.
import { useMutation } from "@tanstack/react-query";
import { projectApi, boardQuery, type BoardData, queryClient } from "@/api.ts";
import { useProject } from "@/project.ts";
import { fail, ok } from "@/notify.ts";

export interface MoveVars {
  id: string;
  to: string;
  note: string;
  expectAt: string;
  /** The column a board drop targeted; pane moves leave `column` to the refetch. */
  column?: string;
}

export function useMoveCard() {
  const project = useProject();
  const key = boardQuery(project).queryKey;
  return useMutation({
    mutationFn: (v: MoveVars) => projectApi(project, "POST", "cards/move", { id: v.id, to: v.to, note: v.note, expectAt: v.expectAt }),
    onMutate: async (v) => {
      await queryClient.cancelQueries({ queryKey: key });
      const prev = queryClient.getQueryData<BoardData>(key);
      if (prev) {
        queryClient.setQueryData<BoardData>(key, {
          ...prev,
          cards: prev.cards.map((c) => (c.id === v.id ? { ...c, status: v.to, column: v.column ?? c.column } : c)),
        });
      }
      return { prev };
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(key, ctx.prev);
      fail(e.message);
    },
    onSuccess: (_o, v) => ok(`${v.id} → ${v.to}`),
    onSettled: () => void queryClient.invalidateQueries(),
  });
}
