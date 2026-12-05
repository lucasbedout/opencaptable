# Design system

The dashboard uses the **Allo app design system**
([`themobilefirstco/allo-design-system`](https://github.com/themobilefirstco/allo-design-system),
Storybook at design.withallo.com).

## Where things live

| What | Where |
|---|---|
| Allo primitives (colors, radius, shadows, motion), light | `styles/allo/tokens.css` (vendored, `@theme`) |
| Allo dark theme | `styles/allo/tokens-dark.css` (vendored, `[data-theme="dark"]`) |
| Allo role aliases + shadcn mapping + gradient utilities | `app/globals.css` |
| Fonts | `app/layout.tsx`: Inter variable (OFL), self-hosted in `app/fonts/` via `next/font/local`. No `next/font/google`: it made local builds fail intermittently. |
| Chart colors (Recharts needs literal values) | `lib/chart-config.ts` |
| Primitives | `components/ui/*`: same props and variant names as before, Allo styling |

Vendored from commit `f9875e3` (2026-12-02).

## Rules

- Use tokens, never palette classes (`violet-500`, `blue-600`...) or hex in components.
- The shadcn names (`bg-primary`, `bg-secondary`, `text-muted-foreground`, `border-border`) keep
  working and map to Allo roles. `secondary` means a neutral fill here, not Allo's
  `--color-secondary` text color.
- Solid buttons use `bg-action` (#006647). Text links and accents use `text-primary-text`.
- Brand gradients: `bg-allo-brand-dark`, `bg-allo-primary`, `bg-allo-secondary`,
  `bg-allo-tertiary`, plus `bg-allo-voip|teal|orange|pink|gold` for the scenario ladder and categories.
- `font-display` is only for page titles and big numbers. Everything else is Inter.
- Allo's font-size scale is **not** imported. It redefines `text-xs`, `text-xl`, `text-2xl` and
  `text-3xl` and would change the layout. Use Tailwind sizes.
- Dark mode: next-themes writes `class="dark"` and `data-theme="dark"` on `<html>`. The `dark:`
  variant is class-based (`@custom-variant` in `globals.css`).

## Re-sync the tokens

```bash
gh api -H "Accept: application/vnd.github.raw" \
  repos/themobilefirstco/allo-design-system/contents/src/tokens.css > /tmp/ds-tokens.css
gh api -H "Accept: application/vnd.github.raw" \
  repos/themobilefirstco/allo-design-system/contents/src/tokens-dark.css > /tmp/ds-tokens-dark.css
```

Copy only the primitive scales (`--color-neutral-*`, `primary-*`, `secondary-*`, `tertiary-*`,
`status-*`, `extra-*`, `chart-*`, `gradient-*`, `--radius-*`, `--shadow-*`, motion) into
`styles/allo/tokens.css`, and the `[data-theme="dark"]` block into `tokens-dark.css`, minus
`--color-secondary` and `--color-danger`. Then mirror any chart color change in
`lib/chart-config.ts`.
