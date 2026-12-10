// The motion module's script (docs/design/DESIGN.md, Motion; ADR 0049): the one predicate for reduced motion, and the
// three primitives, presence, size ease and reorder (with its carry), which start every animation script starts through `play`.

export { breatheOnce } from "./cue";
export { holdPartWay, milliseconds, reducedMotion } from "./play";
export { type Exit, Presence, usePresence } from "./presence";
export { type SizeChange, SizeEase, useSizeEase } from "./sizeEase";
export { type Place, arrive, carry, makeRoomAcross, placesOf, rearrange, shownTop } from "./reorder";
export { BeforeCommit } from "./beforeCommit";
