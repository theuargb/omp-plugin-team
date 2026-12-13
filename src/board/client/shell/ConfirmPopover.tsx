// Inline confirmation for destructive actions only (Stop, Delete run, Discard changes): one line, a destructive button
// and Cancel; Enter confirms.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export function ConfirmPopover({
  title,
  action,
  onConfirm,
  children,
  open: openProp,
  onOpenChange,
}: {
  title: string;
  action: string;
  onConfirm: () => void;
  /** The trigger element (rendered as the popover trigger). Omit with a controlled `open` to anchor elsewhere. */
  children: React.ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [own, setOwn] = useState(false);
  const open = openProp ?? own;
  const setOpen = (v: boolean) => (onOpenChange ? onOpenChange(v) : setOwn(v));
  const confirm = () => {
    setOpen(false);
    onConfirm();
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={children} />
      <PopoverContent className="w-72 gap-2 p-3" onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), confirm())}>
        <p className="text-sm">{title}</p>
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button size="sm" variant="destructive" autoFocus onClick={confirm}>
            {action}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
