import { type Ersa, expect, type Placement, type Rect, test } from "./harness";

// Ersa's title bar in place of Windows' own (CMP-TITLE-BAR-R01 to R03), read from Windows itself: the window has no
// system title bar but keeps Windows' frame, so every edge still resizes it and snapping still has its styles; the
// bar's buttons and a double-click on its empty part maximize, restore and minimize the real window; Close hides it
// to the tray with the Shell and Core still running (FLOW-CLOSE-AND-QUIT-R01).
//
// The window stays out of the owner's sight throughout: cloaked, never in the foreground. Maximizing puts it on a
// monitor, still cloaked; restoring puts it back beside them. Nothing here presses on the bar alone, which would start
// a native drag that follows the owner's own mouse: dragging, snapping by drag, and resizing with a real pointer are
// checked by hand.

// Window styles (GWL_STYLE): the sizing frame, and the minimize and maximize boxes, which Windows' snap and
// Win+arrow keys rest on.
const THICKFRAME = 0x40000;
const MINIMIZEBOX = 0x20000;
const MAXIMIZEBOX = 0x10000;
// What Windows' hit test answers at each edge: HTTOP, HTLEFT, HTRIGHT, HTBOTTOM.
const EDGES = [12, 10, 11, 15];

function overlaps(a: Rect, b: Rect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

async function ersaWindow(ersa: Ersa, when: string) {
  const placement: Placement & { tree: number[] } = await ersa.placement();
  const window = placement.windows.find((w) => w.pid === placement.shell && w.title === "Ersa");
  expect(window, `${when}: Ersa's window, in ${JSON.stringify(placement)}`).toBeDefined();
  // Out of sight whatever the window's state.
  expect(window?.cloaked, `${when}: the window is cloaked`).toBe(true);
  expect(placement.tree, `${when}: the foreground is not Ersa's`).not.toContain(placement.foreground);
  return { window: window!, besideEveryMonitor: !placement.monitors.some((m) => overlaps(window!, m)) };
}

test("the title bar stands in for Windows' own, and the window still resizes from every edge", async ({ ersa }) => {
  const { page } = ersa;
  await page.emulateMedia({ reducedMotion: "reduce" });
  const rail = page.getByRole("navigation", { name: "Rail" });
  await expect(rail.getByText(`Attached to ${ersa.label}`)).toBeVisible();
  const bar = page.locator(".title-bar");

  // No system title bar: the page starts at the window's top, but for the hairline Windows 11 keeps above an
  // undecorated window. Windows' frame stays, so every edge resizes the window.
  const { window: at, besideEveryMonitor } = await ersaWindow(ersa, "at its start");
  expect(besideEveryMonitor, "at its start: beside every monitor").toBe(true);
  expect(at.clientTop - at.top, "the page starts at the window's top").toBeLessThanOrEqual(1);
  expect(at.style & THICKFRAME, "the sizing frame").toBe(THICKFRAME);
  expect(at.style & (MINIMIZEBOX | MAXIMIZEBOX), "the minimize and maximize boxes").toBe(MINIMIZEBOX | MAXIMIZEBOX);
  expect(await ersa.edgeHits(), "top, left, right and bottom each resize the window").toEqual(EDGES);

  // The bar across the top, the Menu button at its leading edge and the window buttons at its trailing edge, in both
  // themes.
  expect(await bar.getByRole("button").evaluateAll((buttons) => buttons.map((b) => b.getAttribute("aria-label")))).toEqual([
    "Menu",
    "Minimize",
    "Maximize",
    "Close",
  ]);
  const box = await bar.boundingBox();
  expect(box).toMatchObject({ x: 0, y: 0, width: 1200, height: 44 });
  await page.emulateMedia({ colorScheme: "light" });
  await ersa.shot("light");
  await page.emulateMedia({ colorScheme: "dark" });
  await ersa.shot("dark");
  await page.emulateMedia({ colorScheme: "light" });

  // Maximize maximizes the window and reads Restore, which restores it.
  await bar.getByRole("button", { name: "Maximize" }).click();
  await expect.poll(async () => (await ersaWindow(ersa, "maximized")).window.zoomed, { timeout: 10_000 }).toBe(true);
  await expect(bar.getByRole("button", { name: "Restore" })).toBeVisible();
  await bar.getByRole("button", { name: "Restore" }).click();
  await expect.poll(async () => (await ersaWindow(ersa, "restored")).window.zoomed, { timeout: 10_000 }).toBe(false);
  await expect(bar.getByRole("button", { name: "Maximize" })).toBeVisible();
  expect((await ersaWindow(ersa, "restored")).besideEveryMonitor, "restored beside every monitor").toBe(true);
  expect(await ersa.edgeHits(), "restored, every edge resizes the window again").toEqual(EDGES);

  // A double-click on the bar's empty part maximizes, and another restores. Only its second press is sent: the first
  // would start a native drag (see above).
  const empty = await page.locator(".title-bar-space").boundingBox();
  const doubleClick = async () => {
    await page.mouse.move(empty!.x + empty!.width / 2, empty!.y + empty!.height / 2);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
  };
  await doubleClick();
  await expect.poll(async () => (await ersaWindow(ersa, "double-clicked")).window.zoomed, { timeout: 10_000 }).toBe(true);
  await doubleClick();
  await expect.poll(async () => (await ersaWindow(ersa, "double-clicked again")).window.zoomed, { timeout: 10_000 }).toBe(false);

  // Minimize minimizes; the tray icon's way of showing the window brings it back.
  await bar.getByRole("button", { name: "Minimize" }).click();
  await expect.poll(async () => (await ersaWindow(ersa, "minimized")).window.iconic, { timeout: 10_000 }).toBe(true);
  await ersa.openWindow();
  await expect.poll(async () => (await ersaWindow(ersa, "shown again")).window.iconic, { timeout: 10_000 }).toBe(false);

  // Close hides the window to the tray, as closing it does: the Shell and Core keep running, still attached.
  await bar.getByRole("button", { name: "Close" }).click();
  await expect.poll(() => ersa.windowShown(), { timeout: 10_000 }).toBe(false);
  expect(ersa.running()).toBe(true);
  await expect(rail.getByText(`Attached to ${ersa.label}`)).toBeAttached();
  await expect(rail.getByRole("alert")).toHaveCount(0);
});
