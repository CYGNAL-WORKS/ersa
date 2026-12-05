import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "./harness";
import { OWNER_WORD, encodeCwd, refusal } from "./real-claude";

// How the harness treats a check that asks for the real Claude Code (#836), with the stand-in in its place
// (`standInAsReal`), so nothing real runs whichever way the harness goes.

/** A scratch folder standing for the person's Claude folder, outside the test's own. */
const scratchConfig = () => path.join(tmpdir(), `ersa-live-claude-${process.pid}-${randomBytes(4).toString("hex")}`);

test.describe("without the owner's word", () => {
  // The word read from this run's environment, as for the real CLI; in a run the owner allowed there is no refusal.
  test.skip(refusal(process.env) === undefined, `${OWNER_WORD} is set for this run, so there is no refusal to show`);
  test.use({ backend: "claude", standInAsReal: { configDir: scratchConfig() } });

  // Reported as skipped when the refusal holds; the body runs only if the harness started the check.
  test("a check that asks for the real Claude Code is skipped before anything starts", async ({ ersa }) => {
    expect(ersa.label, `the harness started Core for the real backend without ${OWNER_WORD}=1`).toBeUndefined();
  });
});

test.describe("with the owner's word", () => {
  const configDir = scratchConfig();
  test.use({ backend: "claude", standInAsReal: { configDir, ownerWord: true } });
  // A record folder of the check's own, and one of another folder's, as the CLI files them.
  const records: { ours?: string; other?: string } = {};

  test.afterAll(() => {
    try {
      // Once the test has ended: its own records are gone, and nothing else is.
      expect(records.ours && existsSync(records.ours), "the check's record folder was left").toBe(false);
      expect(records.other && existsSync(records.other), "another folder's records were removed").toBe(true);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("Core starts the CLI on haiku, and the records of the check's own folders go when it ends", async ({ ersa }) => {
    // The stand-in resolves its default model to the one ANTHROPIC_MODEL names, which Core's model listing reports.
    const resolvedDefault = () =>
      ersa.page.evaluate(async () => {
        const hosts = (await (window as any).__TAURI_INTERNALS__.invoke("core_request", { method: "backend.list", params: { host_id: "local" } })) as {
          name: string;
          models: { default: boolean; resolved?: string }[];
        }[];
        return hosts.find((b) => b.name === "claude-code")?.models.find((m) => m.default)?.resolved ?? null;
      });
    await expect.poll(resolvedDefault, { timeout: 60_000 }).toBe("haiku");

    const folder = path.join(ersa.dir, "records-check");
    mkdirSync(folder);
    records.ours = path.join(configDir, "projects", encodeCwd(folder));
    records.other = path.join(configDir, "projects", encodeCwd(path.join(tmpdir(), "not-the-check")));
    for (const dir of [records.ours, records.other]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "record.jsonl"), "{}\n");
    }
  });
});
