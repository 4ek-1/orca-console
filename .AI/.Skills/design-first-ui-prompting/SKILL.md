---
name: design-first-ui-prompting
description: Use when you need design-first, spec-driven, skimmable prompts for UI generation. Covers prompt structure, constraints, variations, typography/spacing rules, and iteration workflow for consistent UI outputs.
---

# Design-First UI Prompting Skill

This skill is for **design-first prompting**: turn fuzzy ideas into a tight spec that produces consistent UI.

## Core principle
**Prompt like a design system, not a wish.**

## Prompt Structure (copy/paste)
Use this skeleton, then fill the blanks.

```text
GOAL
- What are we making? (e.g., landing page hero / onboarding / dashboard / carousel slide)
- Who is it for? (persona)
- What’s the success criteria? (clarity, conversion, vibe)

FORMAT
- Size/aspect: (e.g., 1080x1350)
- Safe margins: (e.g., 90px)

LAYOUT (wireframe in words)
- Grid: (e.g., Swiss 6-col)
- Placement: (e.g., type-left / image-right)
- Hierarchy: H1 → subhead → body → CTA

TYPE SYSTEM
- Font vibe: (describe the feel, e.g. neutral grotesque, humanist sans, editorial serif; then name a font that can be shipped, see "Font choice" below)
- Weights: (H1 700, body 400)
- Leading: (tight for H1, readable for body)
- Tracking: (micro labels wider)

COLOR + MATERIAL
- Background: (hex or description)
- Text: (white/ivory/charcoal)
- One accent only: (cyan/lime/purple)
- Texture: (subtle grain, no plastic HDR)

IMAGERY / UI STYLE
- UI style: (minimal / glass / editorial / playful 3D)
- If photo: lighting + crop + texture rules
- If 3D: materials + lighting + softness

COPY (render EXACTLY)
- Line 1:
- Line 2:
- ...

CONSTRAINTS (change 1–2 things only)
- FONT: ___
- STYLE: ___
- MODE: ___

NEGATIVE PROMPT
- No logos, no watermarks
- No extra text beyond provided lines
- No gibberish typography
```

## Rules that improve consistency

### 1) Lock one “system”, then iterate with variants
- First output: nail **layout + hierarchy + copy**.
- Variants: change **ONE variable** at a time:
  - angle / crop
  - accent color
  - card arrangement
  - background tone

### 2) Treat typography as fragile
If the model keeps misspelling:
- Use an optional **2-pass workflow**:
  1) Generate without text (reserve a clean text-safe area)
  2) Typeset with the available local editor

### 3) Use “constraints cards”
When you want the model to obey a style:
- Add a small “Constraints” panel with explicit values.
- It anchors the output like a mini style guide.

Example:
```text
Constraints
FONT  NOTO SANS THAI
STYLE  MINIMAL
MODE  DARK
```

### 4) Choose fonts that can be shipped
- Commercial or proprietary font names (for example Söhne, Neue Haas Grotesk, SF Pro, Canela) are style examples only. Never make one a requirement of the spec.
- Describe the typographic feel first, then name a font the project is allowed to ship.
- Prefer fonts with Thai support: Windows system fonts with Thai glyphs (for example Leelawadee UI or Tahoma) or open-license fonts (for example Noto Sans Thai, Sarabun, or Inter for Latin text under the SIL Open Font License).
- Always give a fallback stack that ends in a generic family, and do not copy font files into the repository unless their license allows redistribution.

### 5) Keep a local reference pack
Don’t ask the model to “remember” taste.
- Save references only in a folder whose ignored status you have verified with `git check-ignore -v <path>`, or in private storage outside the repository. Do not assume any folder name (such as `refs/`) is ignored.
- Point prompts to the reference style

## Fast iteration checklist (what to tweak)
- Spacing: margins, leading, baseline rhythm
- Contrast: background vs text
- Hierarchy: one hero line, one support line
- One accent only (don’t rainbow)
- Texture: add grain, remove smoothing

## Questions to ask (when user is vague)
- What’s the single message of this screen?
- What’s the hierarchy (H1 / sub / CTA)?
- Which style lane: minimal editorial vs playful 3D vs glass UI?
- Any must-keep constraints (font vibe, color, spacing, grid)?

## OABC checks

Use plain CSS custom properties for semantic color, spacing, typography and elevation; do not assume Tailwind. Inspect default, loading, empty, stale, error, permission and confirmation/rollback states where applicable. Check Thai text with Windows Thai-capable fonts, 200% zoom, contrast, keyboard focus and reduced motion; identify untested states. Use real or clearly labeled synthetic data.

## Attribution

Adapted from the MengTo/Skills repository (MIT, Copyright (c) 2026 Meng To). See [LICENSE](./LICENSE) for the license text and the adaptation notice.
