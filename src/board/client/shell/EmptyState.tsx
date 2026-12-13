// Empty views say what to do next.
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";

export function EmptyState({
  title,
  description,
  action,
  onAction,
}: {
  title: string;
  description?: React.ReactNode;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <Empty className="border border-dashed py-8">
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {action && onAction && (
        <EmptyContent>
          <Button size="sm" variant="outline" onClick={onAction}>
            {action}
          </Button>
        </EmptyContent>
      )}
    </Empty>
  );
}
