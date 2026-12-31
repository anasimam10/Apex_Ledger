import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl text-xs font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4169FF]/50 disabled:pointer-events-none disabled:opacity-50 cursor-pointer",
  {
    variants: {
      variant: {
        primary: "bg-[#4169FF] text-white shadow-[0_4px_14px_rgba(65,105,255,0.3)] hover:bg-[#355CEB] active:bg-[#2C4FD4]",
        navy: "border border-[#263156] bg-[#151B32] text-[#F3F5FC] hover:bg-[#1C2442]",
        secondary: "border border-[#232D4E] bg-[#151B32] text-[#F3F5FC] hover:border-[#32406E] hover:bg-[#1A213D]",
        ghost: "text-[#929BB5] hover:bg-[#151B32] hover:text-[#F3F5FC]",
        danger: "border border-[#E45B68]/35 bg-[#E45B68]/15 text-[#F48791] hover:bg-[#E45B68]/25",
        success: "border border-[#16C784]/35 bg-[#16C784]/15 text-[#3CE09F] hover:bg-[#16C784]/25",
      },
      size: {
        sm: "h-8 px-3 text-xs",
        md: "h-9 px-3.5 text-xs",
        lg: "h-10 px-4 text-sm",
        icon: "h-8 w-8",
      },
    },
    defaultVariants: {
      variant: "primary",
      size: "md",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, ...props }, ref) => (
    <button ref={ref} className={cn(buttonVariants({ variant, size }), className)} {...props} />
  )
);
Button.displayName = "Button";
