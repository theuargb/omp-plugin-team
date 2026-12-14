// The one toolbar every page has, a 44 px row under the nav (the nav already names the page): filters/search on the
// left, a muted summary and the page's actions on the right. Filter chips show the active filters; each removes its own.
import { SearchIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export function PageBar({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1.5", className)}>{children}</div>;
}

/** Muted inline facts (`12 cards · 3 wait on you`), pushed right with `ml-auto` by default. */
export function PageSummary({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("ml-auto flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums", className)}>{children}</div>;
}

export function FilterChip({ label, value, onClear }: { label: string; value: React.ReactNode; onClear: () => void }) {
  return (
    <span className="inline-flex h-7 items-center rounded-md border text-xs">
      <span className="pl-2 text-muted-foreground">{label}</span>
      <span className="px-1.5 font-medium">{value}</span>
      <button type="button" aria-label={`clear ${label}`} className="flex h-full items-center border-l px-1.5 text-muted-foreground hover:text-foreground" onClick={onClear}>
        <XIcon className="size-3" />
      </button>
    </span>
  );
}

/** Borderless search box; `/` focuses it (data-search). */
export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <label className="flex h-7 w-48 items-center gap-1.5 rounded-md px-2 text-[13px] text-muted-foreground focus-within:bg-accent/60 hover:bg-accent/60">
      <SearchIcon className="size-3.5 shrink-0" />
      <input
        data-search
        className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
      />
      {!value && <kbd className="rounded border px-1 font-mono text-[10px] leading-4">/</kbd>}
    </label>
  );
}
