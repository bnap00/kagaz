# Design

Kagaz uses a **familiar, clean app language**: the bar is the craft of Apple Files and Google Drive, with nothing themed or decorative. Mode: an app people operate. Scanability and speed to the printer beat expression.

## Tokens (`web/src/styles.css`)

- **Color:** cool neutral greys plus **one accent, cobalt** (`--accent`). Status colors (`--danger`, `--warn`, `--ok`) only for real states such as expiry. Light and dark themes follow the system setting.
- **Type:** Geist Variable (self-hosted via `@fontsource-variable/geist`). Body 15px. Headings 26 / 18 / 15 px, weights 600 to 650. Tabular numbers for dates, counts and copies.
- **Radius:** controls 10px, tiles and panels 14px, sheets 20px, chips and status pills are full pills.
- **Elevation:** borders first. `--shadow-sm` on buttons and search, `--shadow-md` on hover and floating bars, `--shadow-lg` on sheets only.
- **Icons:** Phosphor (`@phosphor-icons/react`) through `<Icon name>`, regular weight. Fill only for the active tab.

## Layout

- Desktop: top bar with four destinations (Documents, 2FA codes, Print, Settings), content max 1120px (forms 720px).
- Phone (≤720px): bottom tab bar with the print-tray count badge, 16px gutters. On narrow phones (≤560px) sheets slide up from the bottom.
- Library: search first, person chips, "Needs attention" for expiry, then documents grouped by person as thumbnail tiles with a one-tap print-tray toggle.

## Motion

Only where it carries meaning: buttons press to `scale(0.97)` in 140ms; sheets and toasts enter with `@starting-style` (ease-out, 300ms or less); nothing animates on keyboard actions. `prefers-reduced-motion` keeps colour and opacity changes only.

## Copy

Plain sentences in everyday terms ("Add to tray", "Unlock to print", "Valid until"). Errors say what happened and what to do. No em dashes in UI copy.
