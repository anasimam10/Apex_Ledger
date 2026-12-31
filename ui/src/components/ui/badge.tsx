import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium tracking-tight transition-colors",
  {
    variants: {
      variant: {
        default: "border-[#283254] bg-[#151B32] text-[#929BB5]",
        blue: "border-[#4169FF]/35 bg-[#4169FF]/15 text-[#7DA0FF]",
        violet: "border-[#876BFF]/35 bg-[#876BFF]/15 text-[#B5A4FF]",
        cyan: "border-[#45D4D9]/35 bg-[#45D4D9]/15 text-[#6EE7EB]",
        green: "border-[#16C784]/35 bg-[#16C784]/15 text-[#3CE09F]",
        amber: "border-[#F5A623]/35 bg-[#F5A623]/15 text-[#F9C25B]",
        red: "border-[#E45B68]/35 bg-[#E45B68]/15 text-[#F48791]",
        navy: "border-[#2D3A64] bg-[#151B32] text-[#F3F5FC]",
        outline: "border-[#253052] bg-transparent text-[#929BB5]",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export function StatusBadge({ status }: { status: string }) {
  const s = status?.toUpperCase();
  if (s === "POSTED" || s === "ACTIVE" || s === "VERIFIED" || s === "HEALTHY" || s === "CONFIRMED") {
    return <Badge variant="green">{s}</Badge>;
  }
  if (s === "FROZEN" || s === "PENDING" || s === "OPEN" || s === "MEDIUM") {
    return <Badge variant="amber">{s}</Badge>;
  }
  if (s === "REVERSED" || s === "DISMISSED" || s === "CLOSED" || s === "REVERSAL") {
    return <Badge variant="default">{s}</Badge>;
  }
  if (s === "HIGH" || s === "REJECTED" || s === "BROKEN") {
    return <Badge variant="red">{s}</Badge>;
  }
  if (s === "LOW" || s === "TRANSFER") {
    return <Badge variant="blue">{s}</Badge>;
  }
  if (s === "DEPOSIT") {
    return <Badge variant="cyan">{s}</Badge>;
  }
  return <Badge variant="outline">{s}</Badge>;
}
