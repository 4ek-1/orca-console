# Generic-Design Pattern Library

A working checklist for spotting interface choices that were made by reflex instead of for the product. It supports the `no-ai-design-slop` and `audit-ai-design-slop` skills. The wording here is original to this repository; it is a set of heuristics, not a ban list.

Related reading and credits are listed in [REFERENCES.md](./REFERENCES.md). Short pointers worth knowing: the public catalog at <https://impeccable.style/slop> (Impeccable) and the design-system collection at <https://getdesign.md/>. This file does not reproduce their text; follow the links for their own wording.

## How to use it

1. Look only at the sections that match the artifact in front of you.
2. For each item write one of three verdicts: seen, not seen, or cannot tell from the evidence.
3. Raise a finding only when you can point at something concrete (a component, a screen, a line of copy) and the pattern actually hurts the result.
4. Group findings by root cause. Fix the cause once instead of listing every instance.

## Ground rules

### Context decides

A technique is neither good nor bad by itself. A purple gradient, a single typeface, frosted glass or an overlapping layout can each suit one product and be an empty habit in another. What matters is whether the choice has a reason in this product, whether it is applied with restraint, and whether it agrees with the choices around it.

### Gather evidence before designing

Before choosing a direction, collect what already exists:

- the live product, if any
- project design notes, tokens, components and brand assets
- screenshots or references picked for one specific quality
- real copy, real states and real media
- constraints the owner has stated

Take principles from references (pacing, contrast, density, interaction) and reshape them for this product. Do not copy another product's identity.

### One idea, applied consistently

Type, layout, colour, imagery, icons, material and motion should read as the work of a single point of view. One clear visual idea is enough to carry a screen; several unrelated ones read as noise.

### Remove before you replace

If an element has no job, delete it. Offer a replacement only when deletion would lose meaning, state, an action, hierarchy or brand character.

### Use exact words for problems

"Make it better" gives nothing to act on. Name the issue: selected state, optical alignment, letter spacing, line length, nested containers, background glow, clipped overlay, missing active state, layout shift.

## 1. Product and direction

- It is unclear what the product is, who it is for, or what the main task is.
- The first screen does not explain what the user can do.
- The style could be moved to a different product by swapping the text.
- Several unrelated visual styles are mixed with no ranking between them.
- A reference was reproduced instead of interpreted.

## 2. Layout, composition and space

- Text, controls or images collide unintentionally, especially at narrow widths.
- Deliberate overlap has no clear contrast, breathing room or anchor point.
- The current item in a menu is marked only by an uneven line or an arbitrary outline.
- Alignment shifts from section to section without a purpose.
- Padding looks uneven on the sides, top and bottom.

## 3. Containers and shape

- Every paragraph, number, feature and button sits in its own box.
- Boxes are nested inside boxes without expressing real levels of grouping.
- A tile grid is used because it is popular, not because the content differs in importance.
- Identical icon, title and sentence blocks repeat until none stands out.
- Rounded rectangles are used for everything.

## 4. Typography and hierarchy

- A small, widely spaced uppercase label sits above nearly every heading.
- Letter spacing is so wide that the label wastes room.
- A badge near the top repeats what the headline or menu already says.
- Tiny index numbers imitate an editorial look but help neither order nor navigation.
- Headline, subhead and body sizes are too close to form a hierarchy.

## 5. Colour, light and material

- The same two-colour gradient shows up on text, buttons, backgrounds and decoration alike.
- A cool neon accent on a dark background stands in for "modern" with no other reason.
- Many accent colours compete and none has a defined role.
- Soft coloured glows sit behind sections with no source or meaning.
- Neutral greys fight the temperature or hue of the main accent.

## 6. Imagery, illustration and icons

- A vague abstract picture fills the main area because no visual idea was chosen.
- Hand-drawn vector scenery or mascots look like unfinished placeholders.
- Basic shapes are stacked to imitate an illustration that has nothing to do with the product.
- Stock photos are presented as evidence about the product.
- Images are pleasant but wrong for the subject.

## 7. Components, states and interaction

- Several actions are given equal prominence as "primary".
- The main action is less visible than a decorative element.
- Navigation, tabs, filters or selections do not show which one is active.
- A status badge appears with no live data behind it.
- A pulsing dot suggests live activity on static information.

## 8. Motion and scrolling

- Every element enters with the same animation.
- Motion is added to make a static layout feel more expensive.
- Several endless animations compete with reading and controls.
- A blinking cursor trails text that cannot be edited.
- An auto-moving ticker hides content and keeps demanding attention.

## 9. Copy, proof and page structure

- Headlines make broad claims that fit any product.
- Buzzwords stand in for a concrete verb, object or result.
- Sentences follow one rhythm everywhere, such as repeated dashes or "not X, but Y" turns.
- Labels, helper text and hints say the same thing three times.
- Feature blocks hold interchangeable filler.
- Numbers, customers, quotes, awards or charts are invented and shown as proof.

## 10. Quality, accessibility and production

- The page throws errors or has controls that do nothing.
- Content stays invisible because an entrance animation never ran.
- Text, icons or controls have too little contrast.
- Heading levels skip, which weakens the page outline.
- Controls lack accessible names, roles or keyboard behaviour.
- Motion ignores the reduced-motion setting.

## Clusters worth a closer look

Single matches rarely matter. These combinations usually point to one root cause:

- **Template startup look:** spaced uppercase label, long sentence headline, two-colour gradient, background glows, glass cards, icon tiles, tile grid, vague copy.
- **Boxes everywhere:** an outer section container, inner containers, badges, extra borders, separate shadows, very large corner radii.
- **Animation as decoration:** content hidden until it animates in, identical reveals, tickers, pulsing statuses, hover growth, no reduced-motion path.
- **Borrowed sophistication:** tiny monospaced labels, decorative grids, made-up dashboards, invented figures, fake window frames, technical wording with no product behind it.
- **Pasted-in reference:** a section that arrives with a different typeface, corner style, accents, imagery, motion or density from the rest of the product.

For each cluster, find the single decision behind it and correct that decision once.
