// Board client: optimistic card move (board drop and the pane's Move). The tile/row moves at once; a failure restores it.
import { useMutation } from "@tanstack/react-query";
import { api, type BoardData, queryClient } from "@/api.ts";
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
  return useMutation({
    mutationFn: (v: MoveVars) => api("POST", "cards/move", { id: v.id, to: v.to, note: v.note, expectAt: v.expectAt }),
    onMutate: async (v) => {
      await queryClient.cancelQueries({ queryKey: ["board"] });
      const prev = queryClient.getQueryData<BoardData>(["board"]);
      if (prev) {
        queryClient.setQueryData<BoardData>(["board"], {
          ...prev,
          cards: prev.cards.map((c) => (c.id === v.id ? { ...c, status: v.to, column: v.column ?? c.column } : c)),
        });
      }
      return { prev };
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(["board"], ctx.prev);
      fail(e.message);
    },
    onSuccess: (_o, v) => ok(`${v.id} → ${v.to}`),
    onSettled: () => void queryClient.invalidateQueries(),
  });
}
