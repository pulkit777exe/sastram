import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils/cn';

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-control text-sm font-medium transition-all disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive active:translate-y-px",
  {
    variants: {
      variant: {
        default:
          'bg-primary text-primary-foreground border border-primary/20 shadow-[0_1px_2px_rgba(0,0,0,0.05),inset_0_1px_0_rgba(255,255,255,0.12)] hover:bg-primary/90 hover:shadow-[0_4px_12px_rgba(0,0,0,0.08),inset_0_1px_0_rgba(255,255,255,0.12)] active:shadow-inner active:translate-y-px dark:shadow-black/20 [&_svg]:drop-shadow-sm',
        destructive:
          'bg-destructive text-white border border-destructive/20 shadow-[0_1px_2px_rgba(0,0,0,0.05),inset_0_1px_0_rgba(255,255,255,0.12)] hover:bg-destructive/90 hover:shadow-md active:shadow-inner focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40 dark:bg-destructive/60',
        outline:
          'border border-line bg-surface shadow-[0_1px_2px_rgba(0,0,0,0.04),inset_0_1px_0_rgba(255,255,255,0.8)] hover:bg-hover hover:text-foreground hover:shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.8)] hover:border-line-strong active:shadow-inner active:bg-muted dark:bg-input/30 dark:border-input dark:hover:bg-input/50 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]',
        secondary:
          'bg-secondary text-secondary-foreground border border-secondary/20 shadow-[0_1px_2px_rgba(0,0,0,0.04),inset_0_1px_0_rgba(255,255,255,0.5)] hover:bg-secondary/80 hover:shadow-md active:shadow-inner',
        ghost: 'hover:bg-muted hover:text-foreground hover:shadow-sm active:shadow-inner active:bg-muted/80',
        link: 'text-primary underline-offset-4 hover:underline shadow-none',
      },
      size: {
        default: 'h-9 px-4 py-2 has-[>svg]:px-3',
        sm: 'h-8 rounded-control gap-1.5 px-3 has-[>svg]:px-2.5',
        lg: 'h-10 rounded-control px-6 has-[>svg]:px-4',
        icon: 'size-9',
        'icon-sm': 'size-8',
        'icon-lg': 'size-10',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  }
);

function Button({
  className,
  variant,
  size,
  asChild = false,
  type,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot : 'button';
  // Default to type="button" so a plain <Button> inside a <form> can't
  // accidentally submit. Explicit type (e.g. "submit") always wins; with
  // asChild the child (usually a link) receives no synthetic type.
  const resolvedType = asChild ? type : (type ?? 'button');

  return (
    <Comp
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...(resolvedType !== undefined ? { type: resolvedType } : {})}
      {...props}
    />
  );
}

export { Button, buttonVariants };
