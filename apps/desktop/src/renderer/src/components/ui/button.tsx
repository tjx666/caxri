import type { ButtonHTMLAttributes } from 'react';

import type { VariantProps } from 'class-variance-authority';
import { cva } from 'class-variance-authority';

import { cn } from '@/lib/utilities';

/**
 * The one keyboard-focus treatment for a shared control (DESIGN.md "Spacing and radius"): an `--accent` border plus a
 * 3px glow, drawn only for `:focus-visible` so a pointer click leaves nothing behind. `Button`, and any feature-local
 * raw `<button>` that cannot be the shared `Button` (absolute overlays, flex-fill rows), compose this constant so the
 * treatment has a single source of truth. `outline-none` is part of it: the glow replaces Chromium's default outline.
 */
export const FOCUS_RING_CLASS_NAME =
    'outline-none focus-visible:border-accent focus-visible:shadow-[0_0_0_3px_var(--state-focus-ring)]';

/**
 * The Primary Sidebar's documented exception: a neutral `--foreground` ring instead of the accent glow, so a focused
 * sidebar row does not compete with the accent-colored selection (DESIGN.md "Primary Sidebar").
 */
export const NEUTRAL_FOCUS_RING_CLASS_NAME =
    'outline-none focus-visible:ring-1 focus-visible:ring-foreground';

/**
 * Radius 8 for controls, as the Codex app rounds its buttons, transitions only the background and the focus ring
 * (DESIGN.md "Spacing and radius"). Variants map 1:1 to the pre-Tailwind `.button-*` classes so behavior is unchanged.
 *
 * Keyboard focus draws the same accent border and 3px accent glow as `Input` and `Select`, so tabbing through a form
 * reads as one focus language; pointer clicks do not match `:focus-visible` and stay unmarked.
 *
 * Every hover response is gated on `enabled:`: a disabled button still matches `:hover` in CSS even though Chromium
 * dispatches no pointer events to it, so an ungated hover fill advertises an action the control cannot perform.
 *
 * `aria-disabled` is treated as the same state. A busy control that must keep keyboard focus cannot set the native
 * `disabled` attribute, because Chromium evicts focus from an element the moment it becomes disabled; those call sites
 * set `aria-disabled` and refuse the click in their handler instead. The native `:disabled`/`:enabled` pseudo-classes
 * never match such a button, so the dimming and the hover gate are mirrored onto the attribute.
 */
const buttonVariants = cva(
    `inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-transparent transition-[background,border-color,box-shadow] ${FOCUS_RING_CLASS_NAME} disabled:cursor-not-allowed disabled:opacity-45 aria-disabled:cursor-not-allowed aria-disabled:opacity-45`,
    {
        variants: {
            variant: {
                default:
                    'border-accent bg-accent text-accent-foreground enabled:not-aria-disabled:hover:brightness-110',
                secondary:
                    'border-border bg-elevated enabled:not-aria-disabled:hover:bg-[var(--selection)]',
                ghost: 'bg-transparent enabled:not-aria-disabled:hover:bg-[var(--selection)]',
                danger: 'border-danger bg-danger text-danger-foreground',
                /**
                 * Link-style text button: borderless, transparent, left-aligned, underlined on hover. Color comes from
                 * the call site. Pair with `size="inline"`. It keeps the base focus-visible glow (the border is 0, so
                 * only the 3px ring draws), which is why feature code must not hand-roll `border-0 bg-transparent
                 * p-0`.
                 */
                link: 'justify-start rounded-sm border-0 bg-transparent text-left enabled:not-aria-disabled:hover:underline',
            },
            size: {
                default: 'min-h-9 px-3',
                sm: 'min-h-7 px-2 text-[11px]',
                icon: 'size-7 p-0',
                /**
                 * Text-flow size for `variant="link"`: no min-height or padding, inherits the surrounding font size.
                 */
                inline: 'min-h-0 p-0',
            },
        },
        defaultVariants: { variant: 'default', size: 'default' },
    },
);

export interface ButtonProperties
    extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {}

export function Button({
    className,
    variant,
    size,
    type = 'button',
    ...properties
}: ButtonProperties) {
    return (
        <button
            type={type}
            className={cn(buttonVariants({ variant, size }), className)}
            {...properties}
        />
    );
}
