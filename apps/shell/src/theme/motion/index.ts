// The motion module's script (docs/design/DESIGN.md, Motion; ADR 0049): the one predicate for reduced motion, and the
// three primitives, presence, size ease and reorder, which start every animation script starts through `play`.

export { type MotionToken, holdPartWay, milliseconds, reducedMotion } from "./play";
export { type Exit, Presence, type Side, usePresence } from "./presence";
export { type SizeChange, SizeEase } from "./sizeEase";
export { type Place, arrive, placesOf, rearrange } from "./reorder";
