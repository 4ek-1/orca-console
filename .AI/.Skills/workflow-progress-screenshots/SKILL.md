---
name: workflow-progress-screenshots
description: Capture real screenshots of the work as it progresses, without being asked, and show them to the user through channels the owner has allowed. Capture the start, the key moment and the result of every visual change, caption them, and look at every image before sharing it. Use on any task with a visible result (UI, pages, games, 3D, charts, motion), when the user says "show me", "screenshots", "keep giving me screenshots" or "where are the screenshots?", and before any report that claims a visual change works.
---

# Workflow: progress screenshots

The user judges visual work by looking at it, and asks for screenshots in almost every thread:
- "keep giving me screenshots"
- "send screenshots every pass"
- "can you give me screenshots of those?"
- "I still don't see the screenshots. Where are they?"

Describing a change is not showing it. **A screenshot mentioned but not shown (through an allowed channel) doesn't count.** Sharing is limited to channels the owner has allowed; see rule 9.

## Rules

1. **Show, don't merely describe.** Include inspected images in a report when the owner has allowed a sharing channel for them.
2. **As you go.** Capture a picture after each meaningful pass, so the user can redirect early:
   - the first working version;
   - each big fix;
   - each round of a scoring loop.

   Don't hold them all for the final report. Don't flood them either: one small batch per pass, not every save.
3. **Start, key moment, result.** For any change with a before and after, capture all three with the same framing: the state before, the interaction (hovering, aiming, mid-animation, the panel opening), and the outcome. For fixes, show the bug, then the fix.
4. **Real renders only.** Capture the actual page, game or app, not a mockup or an idea of it. Set up the state with a review fixture, a URL flag or a debug hook, rather than describing it.
5. **Look at every image before sharing.** Things that mean recapture:
   - stray toasts or hover pins;
   - half-loaded art or missing fonts;
   - the wrong scene, or stale numbers.

   If the picture doesn't show what the caption claims, it isn't evidence.
6. **Caption what it proves.** One line per picture: what changed and what it verifies. For example, "Before: the hint reads 'out of range'. After: '90% hit · 5 damage'."
7. **Label honestly.** Say "headless browser capture" or "browser viewport". A 390×844 viewport is a phone-sized browser check, not a device test. Scripted or staged moments are named as staged.
8. **Same framing for comparisons.** Use the same viewport, camera and state for before and after. Place the two images side by side in the report, or describe the differences in words, and verify by eye that both show the same framing. No comparison script is required.
9. **Share only through allowed channels.** Screenshots may only be shared through channels the owner has allowed. If no channel is allowed, keep the images in private storage and say so in the report. Never send them anywhere else.

## Capture on Windows

1. Use the browser capture tool available in your environment on the running application. Record URL or fixture, viewport, state, browser and time. Use synthetic data and store sensitive evidence in private job storage, not a public repo.
2. Capture before, key interaction and result in matching framing. Capture each meaningful pass when useful; inspect every image for stale content, missing fonts, stray overlays and broken assets. Recapture if it does not prove its caption.
3. Cover relevant default, loading, empty, stale, error, permission and confirmation/rollback states; note inaccessible states. Check Thai text using an installed Thai-capable Windows font, 200% zoom, contrast, keyboard focus and reduced motion.
4. Compare side by side manually. Do not depend on a comparison script; if you use any tool, configure it with an installed Thai-capable font and verify glyph rendering. For motion use a frame sequence and inspect a stable reduced-motion state. Label staged fixtures and phone-sized browser viewports honestly.
5. Record errors, missing evidence and limitations. Share images only through a channel the owner has allowed and only when requested; never send them externally automatically.

## Output

List each capture and caption, viewport and state, what it proves, and any untested behavior or capture failure. Include images in the report when supported and the owner has allowed the channel. Do not claim a visual pass from source alone.

## Attribution

Adapted from the MengTo/Skills repository (MIT, Copyright (c) 2026 Meng To). See [LICENSE](./LICENSE) for the license text and the adaptation notice.
