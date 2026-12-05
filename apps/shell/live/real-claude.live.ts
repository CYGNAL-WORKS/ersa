import { expect, test } from "./harness";
import { binaries } from "./paths";
import { OWNER_WORD, refusal } from "./real-claude";

// A check that asks for the real Claude Code, in a run the owner did not allow, is skipped before Core or the window
// starts (#836). The "real" Claude Code here is the stand-in, so a refusal that broke starts nothing real; and the body
// below runs only if the harness started this check, so it fails then. Reported as skipped when the refusal holds.
test.use({ backend: "claude", realClaude: binaries().standIn });
// In a run the owner allowed there is no refusal to show.
test.skip(refusal(process.env) === undefined, `${OWNER_WORD} is set for this run, so there is no refusal to show`);

test("a check that asks for the real Claude Code without the owner's word is skipped before anything starts", async ({ ersa }) => {
  expect(ersa.label, `the harness started Core for the real backend without ${OWNER_WORD}=1`).toBeUndefined();
});
