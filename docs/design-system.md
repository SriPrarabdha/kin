# Kin design system

Dealt with the taste-skill (2.5.1) for the marketing page at `apps/web/public/index.html`.
The app screens (/shop, /family, /settings/providers, /demo/scenarios, /login) should use the same
tokens so the product and the page read as one system.

## The deal

| Part | Dealt value |
| --- | --- |
| Kind | software (page type software, site-kind software) |
| Palette | `white-mint-tiles` (made for AI products): white ground, grey surface, near-black ink, mint accent |
| Type | `instrument`: Instrument Sans (display + text) with DM Mono (figures, codes) |
| Radius | `round` (consumer app): 10 / 16 / 24, buttons fully rounded |
| Buttons | `tonal`: primary filled in ink (`--p-action`), secondary a tinted fill with no outline |
| Mark | `ring` |
| Hero | `centred` (one window under a centred headline) |
| Lit ground | `sky` (`--ground-bg: #c6d3df`) |

## Palette (copy exactly)

```css
:root {
  --p-bg: #ffffff; --p-surface: #f3f3f3; --p-ink: #232323; --p-muted: #686868;
  --p-accent: #a1ffcb; --p-accent-ink: #232323; --p-action: #232323; --p-action-ink: #ffffff;
  --p-inv-bg: #232323; --p-inv-surface: #303030; --p-inv-ink: #ffffff; --p-inv-muted: #a4a4a4;
  --p-inv-accent: #a1ffcb; --p-inv-accent-ink: #232323; --p-inv-action: #a1ffcb; --p-inv-action-ink: #232323;
  --font-display: "Instrument Sans", system-ui, sans-serif;
  --font-text: "Instrument Sans", system-ui, sans-serif;
  --font-mono: "DM Mono", ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
  --display-weight: 500;
  --display-tracking: -0.028em;
  --display-tracking-xl: -0.036em;
  --display-stretch: 96%;
  --ly-scale: 1.04;
}
```

Lit ground (`html[data-ground="sky"]`), for one tinted band or the hero frame:

```css
--ground-bg: #c6d3df; --ground-surface: #d6e0e9; --ground-ink: #25303a; --ground-muted: #4d5964; --ground-accent: #3f6a92;
```

Derived values the kit uses (good defaults for the app):

- Hairline: ink at 12 to 15 % (`color-mix(in oklab, #232323 13%, #ffffff)` ≈ `#e0e0e0`).
- Secondary button fill: ink 8 % over the ground (≈ `#ececec`), hover 14 % (≈ `#dedede`).
- Focus ring: 2px solid `--p-action` (#232323), offset 2px, never animated.
- The mint accent (#a1ffcb) is a fill, never text on white (it fails contrast as text). Use it for
  the state chip of a live state (Listening), a small mark, or the inverse band's primary button.
  Text on mint is ink #232323.

## Fonts

```html
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Instrument+Sans:wdth,wght@75..100,400..700&family=DM+Mono:wght@400;500&display=swap" rel="stylesheet">
```

In Next.js: `next/font/google` with `Instrument_Sans({ subsets: ['latin'], axes: ['wdth'] })` and
`DM_Mono({ weight: ['400','500'], subsets: ['latin'] })`. Devanagari is not in Instrument Sans: add
`Noto Sans Devanagari` (400, 500) as the fallback in the same stack for Hindi text.

- Headlines 500, tracking -0.028em (hero sizes -0.036em), width 96 %.
- Text 400; buttons, labels, totals 500. Never 700/800.
- Sentence case everywhere; labels 13px+ at 500, never tracked capitals.
- Figures (prices, order numbers, times): DM Mono or `font-variant-numeric: tabular-nums`.

## Radius (round)

| Token | Value | Use |
| --- | --- | --- |
| `--r-sm` | 10px | controls, chips, inputs |
| `--r-md` | 16px | panels, basket rows group |
| `--r-lg` | 24px | cards, app frame |
| `--r-btn` | 999px | every button (pill) |

## Buttons (tonal)

- Primary: background `--p-action` #232323, label #ffffff, 500 weight, pill radius.
  Exactly one filled primary per view (on /shop: Start / Continue; at final review: Confirm order).
- Secondary: background ink 8 % (#ececec), no border, ink label; hover ink 14 %.
- Kit size is 44px; **the app uses 56px for the parent's main controls** (PRD: at least 48px each way)
  and 48px for the rest. Label 18–20px on /shop.
- Hover: steps up 1px (`translateY(-1px)`), press `scale(.98)` for 90ms. No shadows, gradients or ghosts.

## Motion tokens

```css
--m-in: 150ms; --m-out: 120ms; --m-press: 90ms; --m-panel: 200ms; --m-close: 120ms;
--m-slide: 240ms; --m-image: 600ms; --m-image-out: 400ms;
--m-ease: cubic-bezier(.2, .8, .2, 1);          /* the one UI ease-out */
--m-ease-io: cubic-bezier(.65, 0, .35, 1);
--m-ease-enter: cubic-bezier(.22, 1, .36, 1);   /* entrances */
--m-cycle: 3.2s;                                /* a card loop */
--m-lift: -2px;                                 /* a linked card lifts 2px on hover */
```

Everything rests under `prefers-reduced-motion: reduce`. No fade-in on scroll, no parallax.

## Spacing and type scale

Spacing 4, 8, 12, 16, 24, 32, 48, 64, 96, 128. Kit type at 1440/390: h1 72/38, h2 48/30,
h3 28/24, lead and card titles 20/18, body 16/26. **The app overrides body to ~20px** (PRD section 5)
with totals larger (28–36px).

## State colours in the app (derived, not dealt)

Status must never rely on colour alone: every chip carries its word ("Listening", "Needs a decision",
"Waiting for family", "Outcome not yet known"). Suggested fills: Listening = mint #a1ffcb with ink;
Needs a decision / Needs a detail = sky surface #d6e0e9 with #25303a; Waiting for family = #f3f3f3
with ink; problems (provider error, outcome unknown) = ink #232323 with white text and a warning glyph.

## As built on the landing page (apps/web/public/index.html)

- Final deal: hero `centred` with the `grain-gradient` effect in its lit frame; nav-mega; close-word with
  footer-statement (sky ground); rhythm `space`; moments `pinned-chapters` (#how) and `word-highlight` (#promise).
- Kin's own UI is drawn as live HTML with `.kin-*` classes in the page's `<style>` block; reuse them as the
  reference for the app: transcript bubbles (`.kin-say--me` ink, `.kin-say--kin` ink 7 %), basket rows
  (`.kin-line`: name 500, pack/qty line 13px muted, price in DM Mono), totals (`.kin-sum--total` 18/22px),
  state chips (`.kin-chip--live` mint, `--ask` sky surface, `--wait` grey).
- Buttons inside mocks use exactly the page's two looks (ink pill / ink-8 % pill), so the app should too.
- The mint accent is too light for text on white; where a coloured word is needed, use
  `color-mix(in oklab, #a1ffcb 38%, #232323)`.
- Body text is always the ink (#232323): the palette's muted #686868 is 5.6:1 on white, so keep it for
  labels and meta only.
