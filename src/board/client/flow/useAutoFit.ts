// Keeps a React Flow graph fitted to its container when it resizes (panes, rail, window). Spread `props` on ReactFlow:
// the initial fit is React Flow's own (it waits for the nodes to be measured), plus one on the frame after init, for
// containers (resizable panels) that settle their size before React Flow hands out its instance.
import { useEffect, useRef } from "react";

interface Fittable {
  fitView: () => unknown;
}

export function useAutoFit<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const flow = useRef<Fittable | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // React Flow tracks its own size with a ResizeObserver; fit on the next frame, after it has stored the new size.
    let frame = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => void flow.current?.fitView());
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
    };
  }, []);
  const props = {
    fitView: true,
    onInit: (instance: Fittable) => {
      flow.current = instance;
      requestAnimationFrame(() => void instance.fitView());
    },
  };
  return { ref, props };
}
