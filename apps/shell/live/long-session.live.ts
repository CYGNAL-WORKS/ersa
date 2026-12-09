import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { CDPSession, Page } from "@playwright/test";
import { type Ersa, expect, test } from "./harness";

// A long session in the real window (#747): how long it takes to open, to switch to and back, and how smooth the
// window is while it streams, alone and with ten sessions in the rail. It measures and prints; it asserts nothing
// about speed yet, since budgets are a planning pass's once these numbers exist.
//
// The session is recorded turns of the real Claude Code, played by the stand-in backend through Core's own pipeline
// (`play` in examples/stand_in_backend.rs): by turns a tool turn and a streamed essay of about 400 words. Core's
// replay server serves one session and refuses new ones, so it can show neither a switch nor ten sessions.
//
// Each number comes with what the window spent it on, for the pull request to name its cause: the browser's own
// counters (script, style, layout), a CPU profile summed by where the time went (React rendering, markdown parsing,
// React's commit, everything else), and React's commits with the components each rendered, read through the hook
// React calls for its developer tools.

/** Turns in the long session: "several hundred". */
const TURNS = 300;
/** The shorter length measured too, to see how opening grows with length. */
const FIRST_LENGTH = 100;
/** Sessions in the rail for the second set of numbers. */
const MANY = 10;
/** Switches each way, for a median and a worst. */
const SWITCHES = 5;
/** A frame longer than this missed at least one refresh of a 60 Hz display. */
const DROPPED_MS = 25;
/** Frames drawn idle, to read the display's refresh. */
const IDLE_FRAMES = 200;
/** The longest a measured step may take before it is reported as not finished. */
const STEP_LIMIT_MS = 180_000;

const rail = (page: Page) => page.getByRole("navigation", { name: "Rail" });

/**
 * Installed in the page before the Interface loads (React reads its developer tools hook once, at start): counts
 * React's commits and, while `walk` is on, which components rendered in each and where their output sits; records
 * long tasks, and every frame while `recording` is on.
 */
function instrument() {
  type Fiber = {
    tag: number;
    flags: number;
    type: unknown;
    child: Fiber | null;
    sibling: Fiber | null;
    alternate: Fiber | null;
    stateNode: unknown;
  };
  const perf = {
    commits: 0,
    walk: false,
    rendered: {} as Record<string, number>,
    regions: { rail: 0, transcript: 0, other: 0 } as Record<string, number>,
    longTasks: [] as number[],
    frames: [] as number[],
    recording: false,
  };
  (window as unknown as { __ersaPerf: typeof perf }).__ersaPerf = perf;
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) perf.longTasks.push(entry.duration);
    }).observe({ type: "longtask" });
  } catch {
    // No long tasks where the engine does not report them; the frames still tell.
  }
  // Function, class, forwardRef, memo and simple memo components (React's work tags).
  const COMPONENT = new Set([0, 1, 11, 14, 15]);
  const PERFORMED_WORK = 1;
  const nameOf = (type: unknown): string => {
    const t = type as { displayName?: string; name?: string; render?: { name?: string }; type?: { name?: string } } | null;
    return t?.displayName || t?.name || t?.render?.name || t?.type?.name || "anonymous";
  };
  // Where a component's output sits: the first element below it, in the rail, the transcript, or elsewhere.
  const regionOf = (fiber: Fiber): string => {
    let at: Fiber | null = fiber;
    while (at && at.tag !== 5 && at.tag !== 6) at = at.child;
    const node = at?.stateNode as Node | undefined;
    const element = node instanceof Element ? node : node?.parentElement;
    if (element?.closest('[aria-label="Rail"]')) return "rail";
    if (element?.closest('[aria-label="Transcript"]')) return "transcript";
    return "other";
  };
  // Visits the fibers React worked on in this commit, as its developer tools do: a subtree React skipped keeps the
  // child of its previous render.
  const walk = (root: Fiber) => {
    const stack: Fiber[] = [root];
    while (stack.length > 0) {
      const fiber = stack.pop() as Fiber;
      if (COMPONENT.has(fiber.tag) && (fiber.flags & PERFORMED_WORK) !== 0) {
        const name = nameOf(fiber.type);
        perf.rendered[name] = (perf.rendered[name] ?? 0) + 1;
        const region = regionOf(fiber);
        perf.regions[region] = (perf.regions[region] ?? 0) + 1;
      }
      if (fiber.alternate && fiber.child === fiber.alternate.child) continue;
      for (let child = fiber.child; child; child = child.sibling) stack.push(child);
    }
  };
  const renderers = new Map<number, unknown>();
  (window as unknown as Record<string, unknown>).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    isDisabled: false,
    renderers,
    inject(renderer: unknown) {
      const id = renderers.size + 1;
      renderers.set(id, renderer);
      return id;
    },
    checkDCE() {},
    onScheduleFiberRoot() {},
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id: number, root: { current: Fiber }) {
      perf.commits += 1;
      if (perf.walk) walk(root.current);
    },
  };
  const frame = (now: number) => {
    if (perf.recording) perf.frames.push(now);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/** What the window spent a step on. */
interface Spent {
  /** The browser's own counters over the step, in ms (Performance.getMetrics). */
  script: number;
  style: number;
  layout: number;
  task: number;
  layouts: number;
  /** CPU profile samples summed by where the time went, in ms. */
  profile: Record<string, number>;
  /** React commits in the step, and the components rendered in them. */
  commits: number;
  rendered: Record<string, number>;
  regions: Record<string, number>;
  longTasks: number[];
}

/** Sorts each CPU profile sample by the frames on its stack: the first rule that matches names it. */
const CAUSES: [string, RegExp][] = [
  ["markdown parse and render", /^(Markdown|MarkdownHooks|createProcessor|createFile|post|toJsxRuntime)(\$\d+)?$/],
  ["React commit", /^(commitRoot|commitRootImpl|commitMutationEffects|commitLayoutEffects|flushPassiveEffects|flushLayoutEffects|flushMutationEffects)(\$\d+)?$/],
  ["React render", /^(performWorkOnRoot|renderRootSync|renderRootConcurrent|workLoopSync|workLoopConcurrent|beginWork|completeWork)(\$\d+)?$/],
];

type ProfileNode = { id: number; parent?: number; children?: number[]; callFrame: { functionName: string } };

function sortProfile(profile: { nodes: ProfileNode[]; samples: number[]; timeDeltas: number[] }): Record<string, number> {
  const byId = new Map<number, ProfileNode>();
  for (const node of profile.nodes) byId.set(node.id, node);
  for (const node of profile.nodes) for (const child of node.children ?? []) (byId.get(child) as ProfileNode).parent = node.id;
  const cause = new Map<number, string>();
  const causeOf = (id: number): string => {
    const known = cause.get(id);
    if (known) return known;
    const node = byId.get(id) as ProfileNode;
    const name = node.callFrame.functionName;
    let found: string | undefined;
    if (name === "(idle)" || name === "(program)" || name === "(garbage collector)") found = name;
    // The innermost matching frame decides, so markdown parsed inside React's render counts as markdown.
    for (let at: ProfileNode | undefined = node; !found && at; at = at.parent === undefined ? undefined : byId.get(at.parent)) {
      for (const [label, pattern] of CAUSES) if (pattern.test(at.callFrame.functionName)) found = label;
    }
    const result = found ?? "other script (events in, the app's own code)";
    cause.set(id, result);
    return result;
  };
  const sums: Record<string, number> = {};
  profile.samples.forEach((id, i) => {
    const label = causeOf(id);
    sums[label] = (sums[label] ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000;
  });
  delete sums["(idle)"];
  // Time the engine spent outside any script: the browser's own work, and waiting for work.
  if (sums["(program)"] !== undefined) {
    sums["outside script (program)"] = sums["(program)"];
    delete sums["(program)"];
  }
  return sums;
}

async function metrics(cdp: CDPSession): Promise<Record<string, number>> {
  const { metrics } = (await cdp.send("Performance.getMetrics")) as { metrics: { name: string; value: number }[] };
  return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
}

/** Runs `step` once with every attribution on, and says what the window spent on it. */
async function attribute(page: Page, cdp: CDPSession, step: () => Promise<unknown>): Promise<Spent> {
  await page.evaluate(() => {
    const perf = (window as unknown as { __ersaPerf: { commits: number; walk: boolean; rendered: object; regions: object; longTasks: number[] } }).__ersaPerf;
    Object.assign(perf, { commits: 0, walk: true, rendered: {}, regions: { rail: 0, transcript: 0, other: 0 }, longTasks: [] });
  });
  const before = await metrics(cdp);
  await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
  await cdp.send("Profiler.start");
  await step();
  const { profile } = (await cdp.send("Profiler.stop")) as { profile: Parameters<typeof sortProfile>[0] };
  const after = await metrics(cdp);
  const react = await page.evaluate(() => {
    const perf = (window as unknown as { __ersaPerf: { commits: number; walk: boolean; rendered: Record<string, number>; regions: Record<string, number>; longTasks: number[] } }).__ersaPerf;
    perf.walk = false;
    return { commits: perf.commits, rendered: perf.rendered, regions: perf.regions, longTasks: perf.longTasks };
  });
  const delta = (name: string) => (after[name] ?? 0) - (before[name] ?? 0);
  const ms = (name: string) => delta(name) * 1000;
  return {
    script: ms("ScriptDuration"),
    style: ms("RecalcStyleDuration"),
    layout: ms("LayoutDuration"),
    task: ms("TaskDuration"),
    layouts: delta("LayoutCount"),
    profile: sortProfile(profile),
    ...react,
  };
}

/** How long, from a click on a session's tile, until the transcript shows something and until it shows all of it. */
interface Opened {
  firstContent: number;
  settled: number;
  finished: boolean;
}

/**
 * Clicks session `id`'s tile in the page and times, by the frames the window draws, the first frame whose transcript
 * shows its first message, `first`, and the first whose transcript holds its last message, `last`, as its `count`th.
 */
async function open(page: Page, id: string, first: string, last: string, count: number): Promise<Opened> {
  return page.evaluate(
    ({ id, first, last, count, limit }) =>
      new Promise<Opened>((resolve) => {
        const you = () => document.querySelectorAll('[aria-label="Transcript"] [role="group"][aria-label="You"]');
        const tile = document.querySelector<HTMLElement>(`[data-session-id="${id}"] .session`);
        if (!tile) throw new Error(`no tile for session ${id}`);
        const start = performance.now();
        let firstContent: number | undefined;
        tile.click();
        // The time each frame's work runs, not the frame's own stamp: a frame begun while the click's render still ran
        // is stamped before that render ended, which would count a switch rendered at once as taking no time.
        const tick = () => {
          const now = performance.now();
          const groups = you();
          // Its own first message, not the one shown before it.
          if (firstContent === undefined && groups[0]?.textContent?.includes(first)) firstContent = now - start;
          const end = groups[groups.length - 1];
          if (groups.length === count && end?.textContent?.includes(last)) {
            resolve({ firstContent: firstContent ?? now - start, settled: now - start, finished: true });
          } else if (now - start > limit) {
            resolve({ firstContent: firstContent ?? now - start, settled: now - start, finished: false });
          } else {
            requestAnimationFrame(tick);
          }
        };
        requestAnimationFrame(tick);
      }),
    { id, first, last, count, limit: STEP_LIMIT_MS },
  );
}

/** Frame intervals over a stretch, as the window drew them. */
interface Frames {
  count: number;
  p50: number;
  p95: number;
  max: number;
  dropped: number;
  /** Frames longer than twice the window's idle frame: each missed at least one refresh of its display. */
  overIdle: number;
  longTasks: number;
  longestTask: number;
}

async function recordFrames(page: Page, during: () => Promise<void>): Promise<Frames> {
  await page.evaluate(() => {
    const perf = (window as unknown as { __ersaPerf: { frames: number[]; recording: boolean; longTasks: number[] } }).__ersaPerf;
    perf.frames = [];
    perf.longTasks = [];
    perf.recording = true;
  });
  await during();
  const { frames, longTasks } = await page.evaluate(() => {
    const perf = (window as unknown as { __ersaPerf: { frames: number[]; recording: boolean; longTasks: number[] } }).__ersaPerf;
    perf.recording = false;
    return { frames: perf.frames, longTasks: perf.longTasks };
  });
  const gaps = frames.slice(1).map((t, i) => t - (frames[i] ?? t)).sort((a, b) => a - b);
  const at = (q: number) => gaps[Math.min(gaps.length - 1, Math.floor(q * gaps.length))] ?? 0;
  return {
    count: gaps.length,
    p50: at(0.5),
    p95: at(0.95),
    max: gaps[gaps.length - 1] ?? 0,
    dropped: gaps.filter((g) => g > DROPPED_MS).length,
    overIdle: gaps.filter((g) => g > 2 * idleFrame).length,
    longTasks: longTasks.length,
    longestTask: Math.max(0, ...longTasks),
  };
}

/** The window's frame when idle, measured at the start: its display's refresh. */
let idleFrame = 1000 / 60;

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** Starts a session in the project with `message` as its first, and waits for its first turn to end; its id. */
async function newSession(page: Page, message: string, sessions: number): Promise<string> {
  await rail(page).getByRole("button", { name: /^New session in / }).click();
  // Its own composer, not the one of the session shown before it, which has the same name.
  const words = page.getByRole("region", { name: "New session" }).getByRole("textbox", { name: "Message" });
  await expect(words).toBeVisible();
  await words.fill(message);
  await words.press("Enter");
  const tiles = rail(page).locator("[data-session-id]");
  await expect(tiles).toHaveCount(sessions, { timeout: 60_000 });
  await idle(page);
  const id = await page.locator("[data-session-id]:has(.session[aria-current='true'])").getAttribute("data-session-id");
  if (!id) throw new Error("the new session is not the current one");
  return id;
}

/** Waits until the current session's turn has ended: its composer offers Send again, not Stop. */
async function idle(page: Page) {
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0, { timeout: STEP_LIMIT_MS });
}

/** Sends `play <from>` to `play <to>` in the current session, one turn at a time. */
async function play(page: Page, from: number, to: number) {
  const words = page.getByRole("textbox", { name: "Message" });
  const you = page.getByRole("region", { name: "Transcript" }).getByRole("group", { name: "You" });
  for (let n = from; n <= to; n += 1) {
    await words.fill(`play ${n}`);
    await words.press("Enter");
    await expect(you.last()).toHaveText(`play ${n}`, { timeout: STEP_LIMIT_MS });
    await idle(page);
  }
}

/** Loads the window's Interface afresh against the same Core, as opening the window again would: nothing kept. */
async function reloadWindow(ersa: Ersa, sessions: boolean) {
  await ersa.page.reload();
  const shown = sessions ? rail(ersa.page).locator("[data-session-id]").first() : rail(ersa.page);
  await expect(shown).toBeVisible({ timeout: 60_000 });
}

const fmt = (ms: number) => `${Math.round(ms)} ms`;
const causes = (spent: Spent) =>
  Object.entries(spent.profile)
    .sort((a, b) => b[1] - a[1])
    .map(([label, ms]) => `${label} ${fmt(ms)}`)
    .join("; ");
const topRendered = (spent: Spent) =>
  Object.entries(spent.rendered)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([name, n]) => `${name} ×${n}`)
    .join(", ");

test("a long session: time to open, time to switch, and frame time while it streams", async ({ ersa }, testInfo) => {
  test.setTimeout(45 * 60_000);
  const report: string[] = [];
  const say = (line: string) => {
    report.push(line);
    console.log(line);
  };
  const spentLine = (what: string, spent: Spent) =>
    say(
      `- ${what}: script ${fmt(spent.script)}, style ${fmt(spent.style)}, layout ${fmt(spent.layout)} (${spent.layouts} layouts), ` +
        `${spent.commits} React commits; profile: ${causes(spent)}; components rendered by where they draw: rail ${spent.regions.rail}, ` +
        `transcript ${spent.regions.transcript}, other ${spent.regions.other}; most rendered: ${topRendered(spent)}; ` +
        `long tasks ${spent.longTasks.length} (longest ${fmt(Math.max(0, ...spent.longTasks))})`,
    );

  // The hook and the counters go in before the Interface loads, so they see React start.
  await ersa.page.addInitScript(instrument);
  await reloadWindow(ersa, false);
  const page = ersa.page;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  await cdp.send("Profiler.enable");

  // How often the out-of-sight window draws at all, idle: a window the system throttled would show it here.
  const idleFrames = await recordFrames(page, async () => {
    await page.evaluate(
      (count) =>
        new Promise<void>((drawn) => {
          let left = count;
          const frame = () => (--left <= 0 ? drawn() : requestAnimationFrame(frame));
          requestAnimationFrame(frame);
        }),
      IDLE_FRAMES,
    );
  });
  idleFrame = idleFrames.p50;
  say(`Idle window: median frame ${idleFrames.p50.toFixed(1)} ms over ${idleFrames.count} frames.`);

  const folder = path.join(ersa.dir, "long-session");
  mkdirSync(folder);
  await page.getByRole("button", { name: "Project: Choose a folder" }).click();
  const answered = ersa.answerDialog(folder);
  await page.getByRole("option", { name: /Add project…/ }).click();
  await answered;
  await page.getByRole("button", { name: "Trust", exact: true }).click();
  await expect(rail(page).getByRole("button", { name: /^New session in / })).toBeVisible();

  // The long session, and how many "You" messages it holds and its last.
  const built = Date.now();
  const long = { id: await newSession(page, "play 1", 1), count: 1, last: "play 1" };
  const send = async (from: number, to: number) => {
    await play(page, from, to);
    long.count = to;
    long.last = `play ${to}`;
  };
  await send(2, FIRST_LENGTH);
  say(`Built ${FIRST_LENGTH} turns in ${Math.round((Date.now() - built) / 1000)} s.`);
  const short = { id: await newSession(page, "play short", 2), count: 1, last: "play short" };
  const openLong = () => open(page, long.id, "play 1", long.last, long.count);
  const openShort = () => open(page, short.id, "play short", short.last, short.count);
  const openedLine = (what: string, o: Opened) =>
    say(`- ${what}: first content ${fmt(o.firstContent)}, all of it ${fmt(o.settled)}${o.finished ? "" : " (not finished in the limit)"}`);

  // Time to open: the Interface loaded afresh against the same Core, the short session chosen, then the long one.
  const openFresh = async () => {
    await reloadWindow(ersa, true);
    expect((await openShort()).finished).toBe(true);
    // How long the page was busy over the open, so the rest is time it sat idle while Core's events came (#928).
    const before = await metrics(cdp);
    const opened = await openLong();
    const after = await metrics(cdp);
    const busy = ((after.TaskDuration ?? 0) - (before.TaskDuration ?? 0)) * 1000;
    return { opened, busy };
  };
  // Timed, then its cause from one more fresh open with every attribution on.
  const openFreshWithCause = async () => {
    const { opened, busy } = await openFresh();
    openedLine("Open after the window loads", opened);
    say(`  - of which the page was busy ${fmt(busy)} and idle ${fmt(Math.max(0, opened.settled - busy))} while the events came`);
    await reloadWindow(ersa, true);
    expect((await openShort()).finished).toBe(true);
    spentLine("Cause of the open after the window loads", await attribute(page, cdp, openLong));
  };
  say(`\n### ${FIRST_LENGTH} turns, 2 sessions`);
  await openFreshWithCause();

  await send(FIRST_LENGTH + 1, TURNS);
  say(`Built ${TURNS} turns in all after ${Math.round((Date.now() - built) / 1000)} s.`);

  const words = page.getByRole("textbox", { name: "Message" });
  // One `play live` turn in the long session, with `chosen` the session shown while it streams. `measured` wraps the
  // stretch measured: from the send to the turn's end, or, with another session chosen, from the switch away.
  const streamOnce = async <T,>(chosen: "long" | "short", measured: (during: () => Promise<void>) => Promise<T>): Promise<T> => {
    const shown = await openLong();
    if (!shown.finished) throw new Error("the long session did not open within the limit");
    const working = rail(page).locator(`[data-session-id="${long.id}"] .session [role="img"][aria-label="Working"]`);
    const you = page.getByRole("region", { name: "Transcript" }).getByRole("group", { name: "You" });
    // The turn has started once its message shows as sent; the stand-in plays it as it takes it.
    const send = async () => {
      await expect(working).toHaveCount(0, { timeout: STEP_LIMIT_MS });
      await words.fill("play live");
      await words.press("Enter");
      long.count += 1;
      long.last = "play live";
      try {
        await expect(you).toHaveCount(long.count, { timeout: STEP_LIMIT_MS });
      } catch (e) {
        await ersa.shot("stream-not-started");
        throw e;
      }
    };
    // The turn has ended once its tile no longer says it works.
    const end = () => expect(working).toHaveCount(0, { timeout: STEP_LIMIT_MS });
    if (chosen === "long") {
      return measured(async () => {
        await send();
        await end();
      });
    }
    await send();
    await openShort();
    return measured(end);
  };
  const streaming = async (chosen: "long" | "short") => {
    const label = chosen === "long" ? "the long session chosen" : "another session chosen";
    const frames = await streamOnce(chosen, (during) => recordFrames(page, during));
    say(
      `- Frame time while it streams (${label}): ${frames.count} frames, median ${frames.p50.toFixed(1)} ms, 95th ${frames.p95.toFixed(1)} ms, ` +
        `worst ${frames.max.toFixed(0)} ms, ${frames.dropped} over ${DROPPED_MS} ms, ${frames.overIdle} over twice the idle frame; ` +
        `long tasks ${frames.longTasks} (longest ${fmt(frames.longestTask)})`,
    );
    spentLine(`Cause while it streams (${label})`, await streamOnce(chosen, (during) => attribute(page, cdp, during)));
  };
  const measure = async (heading: string) => {
    say(`\n### ${heading}`);
    await openFreshWithCause();
    const toShort: number[] = [];
    const toLong: Opened[] = [];
    for (let i = 0; i < SWITCHES; i += 1) {
      toShort.push((await openShort()).settled);
      toLong.push(await openLong());
    }
    say(`- Switch long → short: median ${fmt(median(toShort))}, worst ${fmt(Math.max(...toShort))}`);
    say(
      `- Switch short → long: first content median ${fmt(median(toLong.map((o) => o.firstContent)))}; ` +
        `all of it median ${fmt(median(toLong.map((o) => o.settled)))}, worst ${fmt(Math.max(...toLong.map((o) => o.settled)))}` +
        `${toLong.every((o) => o.finished) ? "" : " (some not finished in the limit)"}`,
    );
    // The causes, each from one more run with every attribution on.
    await openShort();
    spentLine("Cause of the switch to the long session", await attribute(page, cdp, openLong));
    spentLine("Cause of the switch to the short session", await attribute(page, cdp, openShort));
    await streaming("long");
  };

  await measure(`${TURNS} turns, 2 sessions`);
  for (let n = 3; n <= MANY; n += 1) await newSession(page, `play s${n}`, n);
  await measure(`${TURNS} turns, ${MANY} sessions`);
  await streaming("short");

  // What the window holds once it has shown every session (#927): its script heap after a full collection, so what it
  // keeps of the sessions it has shown is read apart from garbage not yet collected.
  await cdp.send("HeapProfiler.enable");
  await cdp.send("HeapProfiler.collectGarbage");
  const heap = await metrics(cdp);
  const mib = (bytes: number | undefined) => `${((bytes ?? 0) / 1024 / 1024).toFixed(1)} MiB`;
  say(`\nWindow's memory after showing all ${MANY} sessions: script heap ${mib(heap.JSHeapUsedSize)} used of ${mib(heap.JSHeapTotalSize)}; ${heap.Nodes ?? 0} DOM nodes`);

  await openLong();
  await ersa.shot("long-session");
  const file = testInfo.outputPath("numbers.md");
  writeFileSync(file, `${report.join("\n")}\n`);
  await testInfo.attach("numbers", { path: file, contentType: "text/markdown" });
});
