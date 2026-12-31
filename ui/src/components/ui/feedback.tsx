import { cn } from "@/lib/utils";

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse rounded-xl bg-[#19203B]", className)} />;
}

export function ErrorState({
  title = "Unable to load data",
  message,
  onRetry,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="rounded-2xl border border-[#E45B68]/35 bg-[#E45B68]/10 p-5 text-xs text-[#F3F5FC]">
      <div className="font-semibold text-[#F48791]">{title}</div>
      <p className="mt-1 text-[#CBD3EC]">{message}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-3 rounded-xl border border-[#E45B68]/40 bg-[#151B32] px-3 py-1.5 text-xs font-medium text-[#F3F5FC] hover:bg-[#1D2542] cursor-pointer"
        >
          Retry
        </button>
      )}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#242E4F] bg-[#0D1121]/70 px-6 py-10 text-center">
      <p className="text-sm font-medium text-[#F3F5FC]">{title}</p>
      <p className="mt-1 max-w-md text-xs text-[#929BB5]">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function AccessDeniedCard({
  requiredRoles,
}: {
  requiredRoles: string;
}) {
  return (
    <div className="rounded-2xl border border-[#E45B68]/30 bg-[#101426] p-8 text-center">
      <div className="mx-auto max-w-md space-y-2">
        <div className="inline-flex rounded-full border border-[#E45B68]/35 bg-[#E45B68]/15 px-3 py-1 text-[11px] font-medium text-[#F48791]">
          Access Restricted · HTTP 403 Policy
        </div>
        <h2 className="text-base font-semibold text-[#F3F5FC]">Role Authorization Required</h2>
        <p className="text-xs text-[#929BB5]">
          This workspace requires one of the following PostgreSQL-backed roles:{" "}
          <span className="font-mono text-[#F3F5FC]">{requiredRoles}</span>. Sign out and authenticate with an authorized identity to access this resource.
        </p>
      </div>
    </div>
  );
}
