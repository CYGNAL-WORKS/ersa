// The screenshot tests photograph every section of the gallery. This reads the sections from the gallery's own list
// rather than drawing the whole gallery, which takes longer than a test may on CI (#702).

import { expect, it } from "vitest";
import { components } from "../../e2e/components";
import { sectionNames } from "./Gallery";

it("photographs every section of the gallery, in its order", () => {
  expect(components).toEqual(sectionNames);
});
