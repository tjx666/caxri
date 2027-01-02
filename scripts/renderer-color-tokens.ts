/**
 * The Renderer's color vocabulary, restated for tooling that cannot read CSS.
 *
 * `apps/desktop/src/renderer/src/styles/theme.css` is the source of truth; an ESLint rule runs synchronously and may
 * not read a file, so these two lists mirror it the same way `architecture-boundaries.ts` mirrors the package graph.
 * `scripts/__tests__/renderer-color-tokens.test.ts` parses the stylesheet and fails when either list drifts.
 */

/**
 * Semantic roles bridged into Tailwind by `@theme inline`. These are the only color tokens a utility may name.
 */
export const registeredColorRoles = [
    'accent',
    'accent-foreground',
    'background',
    'badge',
    'badge-foreground',
    'border',
    'chrome-seam',
    'danger',
    'danger-foreground',
    'diff-stat-added',
    'diff-stat-removed',
    'elevated',
    'error-badge',
    'error-badge-foreground',
    'foreground',
    'git-added',
    'git-conflicting',
    'git-deleted',
    'git-modified',
    'git-untracked',
    'indicator',
    'list-active-selection-background',
    'list-active-selection-foreground',
    'list-focus-background',
    'list-focus-foreground',
    'list-hover-background',
    'list-hover-foreground',
    'list-inactive-selection-background',
    'list-inactive-selection-foreground',
    'merged',
    'chart',
    'muted',
    'overlay',
    'shadow',
    'state-hover',
    'state-hover-quiet',
    'state-hover-ink',
    'state-hover-ink-quiet',
    'state-track',
    'state-selected-quiet',
    'state-marker',
    'state-drop-target',
    'state-focus-ring',
    'state-handle-hover',
    'state-handle-focus',
    'state-handle-halo',
    'success',
    'surface',
    'switch-thumb',
    'switch-thumb-off',
    'tab-active-background',
    'tab-active-foreground',
    'tab-hover-background',
    'tab-hover-foreground',
    'tab-inactive-background',
    'tab-inactive-foreground',
    'title-bar-active-background',
    'title-bar-active-foreground',
    'title-bar-inactive-background',
    'title-bar-inactive-foreground',
    'warning',
    'warning-badge',
    'warning-badge-foreground',
];

/**
 * Colors declared on `:root` but deliberately left out of the bridge, so they have no utility of their own and are
 * referenced as `bg-[var(--selection)]`. A utility that names one produces no CSS.
 */
export const rawOnlyColorNames = ['selection'];

/**
 * Tailwind's built-in palette, which `@theme { --color-*: initial }` unregisters. A closed upstream set that only
 * changes when Tailwind ships a new major; reading it back out of the installed package would make the rule depend on
 * resolution order inside `node_modules`.
 */
export const tailwindPaletteNames = [
    'amber',
    'black',
    'blue',
    'cyan',
    'emerald',
    'fuchsia',
    'gray',
    'green',
    'indigo',
    'lime',
    'neutral',
    'orange',
    'pink',
    'purple',
    'red',
    'rose',
    'sky',
    'slate',
    'stone',
    'teal',
    'violet',
    'white',
    'yellow',
    'zinc',
];
