import { type Ersa, expect, type Placement, type Rect, type ShownWindow, test } from "./harness";

// A live check's window is kept out of the owner's sight for its whole life (#779): live checks run on the owner's own
// machine while they work or play a fullscreen game. Read from Windows itself: the window is cloaked, no shown window
// of the Shell's process tree (the window's WebView2 processes included) overlaps any monitor, and none of them holds
// the foreground. Meanwhile the page is real: it renders, at its real size, and the test drives it.

function overlaps(a: Rect, b: Rect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

// WS_EX_LAYERED and WS_EX_TRANSPARENT.
const LAYERED = 0x80000;
const TRANSPARENT = 0x20;

// Tao's thread event target, which every Tauri app has: shown, so it receives WM_PAINT, but layered with nothing ever
// given it to draw, so Windows draws nothing of it, and click-through (tao's platform_impl/windows/event_loop.rs).
function neverDrawn(w: ShownWindow): boolean {
  return w.className === "Tao Thread Event Target" && (w.exStyle & LAYERED) !== 0 && (w.exStyle & TRANSPARENT) !== 0;
}

function overlapsAMonitor(placement: Placement, w: Rect | undefined): boolean {
  return w === undefined || placement.monitors.some((m) => overlaps(w, m));
}

// The shown windows a person could see: drawn, uncloaked, with an area, on a monitor.
function seen(placement: Placement & { tree: number[] }) {
  return placement.windows.filter(
    (w) => !neverDrawn(w) && !w.cloaked && w.right > w.left && w.bottom > w.top && placement.monitors.some((m) => overlaps(w, m)),
  );
}

async function expectOutOfSight(ersa: Ersa, when: string) {
  const placement = await ersa.placement();
  expect(placement.monitors.length, `${when}: Windows lists the monitors`).toBeGreaterThan(0);
  const window = placement.windows.filter((w) => w.pid === placement.shell && w.title === "Ersa");
  expect(window, `${when}: one shown Ersa window, in ${JSON.stringify(placement)}`).toHaveLength(1);
  expect(window[0]?.cloaked, `${when}: the window is cloaked`).toBe(true);
  // Off every monitor as well as cloaked, so Windows moving it onto one still shows nothing.
  expect(overlapsAMonitor(placement, window[0]), `${when}: the window is beside every monitor`).toBe(false);
  expect(seen(placement), `${when}: windows on a monitor, in ${JSON.stringify(placement)}`).toEqual([]);
  expect(placement.tree, `${when}: the foreground is not Ersa's`).not.toContain(placement.foreground);
  // The page renders as a shown page does, at the window's real size (1200 x 800).
  const page = await ersa.page.evaluate(() => ({ state: document.visibilityState, width: innerWidth, height: innerHeight }));
  expect(page, when).toEqual({ state: "visible", width: 1200, height: 800 });
}

test("the window stays out of sight when it opens, shows again and opens after a restart", async ({ ersa }) => {
  const rail = () => ersa.page.getByRole("navigation", { name: "Rail" });
  await expect(rail().getByText(`Attached to ${ersa.label}`)).toBeVisible();
  await expectOutOfSight(ersa, "at its start");
  await ersa.shot("at-its-start");

  // A native tooltip is a window of its own, which Chromium places on the nearest monitor: hovering an element with
  // one must show none. Read throughout the tooltip's delay and past it.
  await ersa.page.locator("[title]").first().hover();
  for (let i = 0; i < 4; i += 1) expect(seen(await ersa.placement()), `while hovering (${i})`).toEqual([]);

  // Shown again while it is shown, then after it was closed, as a second launch of Ersa shows it.
  await ersa.openWindow();
  await expectOutOfSight(ersa, "shown again");
  await ersa.closeWindow();
  await expect.poll(() => ersa.windowShown(), { timeout: 10_000 }).toBe(false);
  await ersa.openWindow();
  await expect.poll(() => ersa.windowShown(), { timeout: 10_000 }).toBe(true);
  await expectOutOfSight(ersa, "shown after it was closed");

  await ersa.restart();
  await expect(rail().getByText(`Attached to ${ersa.label}`)).toBeVisible();
  await expectOutOfSight(ersa, "after a restart");
  await ersa.shot("after-a-restart");
});
