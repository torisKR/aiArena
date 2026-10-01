# Tokenfront recovery interface

## Intent
Preserve the existing orbital tactical component system. The primary decision is
destination selection, not movement execution. The arena remains live Flame rendering.

## Colors
Use `TokenfrontColors`: deepField for arena, relayIvory for text, threadCyan for
the selected destination, volt for recovered signals, danger for failure.

## Typography
Use TokenfrontType.instrument for counters and controls, body for instructions,
display for result headings. Inherit Flutter text scaling and CJK fallback fonts.

## Spacing and geometry
Use TokenfrontSpacing xs/sm/md/lg/xl/xxl (4/8/12/16/24/32).
Controls reuse TokenfrontSizes.buttonSize and TokenfrontRadii.control.

## Primitives and states
Compose TacticalPanel and TacticalButton. Recovery has a top status rail, a
bottom row of three numbered destination buttons, and a dismissible instruction
panel. Selected destination uses cyan, recovered uses volt and is disabled.
Pause remains available and disables destination input. No joystick or dash.

## Motion
No new decorative motion. Progress reflects fixed simulation ticks. Handoffs do
not block play or slow time. Existing combat effects and reduced-motion remain.

## Responsive and accessibility
Use available constraints. Wrap header information; allocate equal flexible
destination widths. Instructions scroll at large text scale. Label destination
buttons with localized signal number and cumulative seconds, not color alone.

## Accepted debt and verification
Existing legacy screens retain their established layout. Native Flutter emulator
captures and widget tests replace browser/Lighthouse evidence for this Android
surface. No new user-study or production-ad claims.
