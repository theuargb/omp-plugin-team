// Row actions: one visible primary + a ⋯ menu, shown on row hover/focus.
import { MoreHorizontalIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/** Put `group/row` on the row; the actions show while it is hovered or focused (and while the menu is open). */
export function RowActions({ primary, menu, always }: { primary?: React.ReactNode; menu?: React.ReactNode; always?: boolean }) {
  return (
    <div
      className={cn(
        "flex items-center justify-end gap-1",
        !always && "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 has-[[aria-expanded=true]]:opacity-100",
      )}
      onClick={(e) => e.stopPropagation()}
    >
      {primary}
      {menu && (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="icon-xs" variant="ghost" aria-label="More actions" />}>
            <MoreHorizontalIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-40">
            {menu}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
