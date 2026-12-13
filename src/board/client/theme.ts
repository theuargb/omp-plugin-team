// Board client: light/dark/system theme, stored in localStorage and applied as the `dark` class on <html> (index.html
// applies it before first paint).
import { useEffect, useState } from "react";

export type ThemeMode = "light" | "dark" | "system";
const KEY = "omp-team.theme";
const media = () => window.matchMedia("(prefers-color-scheme: dark)");

const stored = (): ThemeMode => {
  const v = localStorage.getItem(KEY);
  return v === "light" || v === "dark" ? v : "system";
};

const apply = (mode: ThemeMode) =>
  document.documentElement.classList.toggle("dark", mode === "dark" || (mode === "system" && media().matches));

const listeners = new Set<(m: ThemeMode) => void>();

export function setTheme(mode: ThemeMode): void {
  localStorage.setItem(KEY, mode);
  apply(mode);
  for (const l of listeners) l(mode);
}

export function useTheme(): [ThemeMode, (mode: ThemeMode) => void] {
  const [mode, setMode] = useState(stored);
  useEffect(() => {
    listeners.add(setMode);
    return () => void listeners.delete(setMode);
  }, []);
  useEffect(() => {
    if (mode !== "system") return;
    const m = media();
    const on = () => apply("system");
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [mode]);
  return [mode, setTheme];
}
