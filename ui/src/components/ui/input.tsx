import * as React from "react";
import { cn } from "@/lib/utils";

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => (
    <input
      ref={ref}
      className={cn(
        "flex h-9 w-full rounded-xl border border-[#222B4A] bg-[#0B0F1F] px-3 py-1.5 text-xs text-[#F3F5FC] transition-colors placeholder:text-[#5F6987] focus-visible:border-[#4169FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4169FF]/25 disabled:cursor-not-allowed disabled:bg-[#0D1120] disabled:opacity-60",
        className
      )}
      {...props}
    />
  )
);
Input.displayName = "Input";

export const Select = React.forwardRef<
  HTMLSelectElement,
  React.SelectHTMLAttributes<HTMLSelectElement>
>(({ className, children, ...props }, ref) => (
  <select
    ref={ref}
    className={cn(
      "flex h-9 w-full rounded-xl border border-[#222B4A] bg-[#0B0F1F] px-3 py-1.5 text-xs text-[#F3F5FC] transition-colors focus-visible:border-[#4169FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4169FF]/25 disabled:cursor-not-allowed disabled:bg-[#0D1120]",
      className
    )}
    {...props}
  >
    {children}
  </select>
));
Select.displayName = "Select";
