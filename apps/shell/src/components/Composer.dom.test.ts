// @vitest-environment jsdom
// The composer in a DOM (docs/design/COMPOSER.md; FLOW-SEND-MESSAGE, FLOW-NEW-SESSION-R23): sending, what stays in it,
// and the status line above its box.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModeWaits } from "../session/controls";
import type { Sending, Waiting } from "../session/follow";
import { type FakeRun, dropAnimations, ended, fakeAnimations, motionSetting } from "../theme/motion/testing";
import { Composer, type Unavailable } from "./Composer";

afterEach(cleanup);

type Props = {
  unavailable?: Unavailable;
  sending?: Sending;
  refusedChange?: string;
  quietFocus?: boolean;
  working?: boolean;
  onStop?: () => void;
  stopping?: boolean;
  waiting?: Waiting;
  modeWaits?: ModeWaits;
  onSend?: (text: string) => Promise<boolean>;
};
const draw = (props: Props = {}) => createElement(Composer, { autoFocus: false, onSend: async () => true, ...props });
const words = () => screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
const statusLine = () => document.querySelector(".composer-status-line");
const write = (text: string) => fireEvent.change(words(), { target: { value: text } });

describe("sending from the composer", () => {
  // verifies: FLOW-SEND-MESSAGE-R01
  it("sends the words with Enter and clears them once accepted; Shift+Enter does not send", async () => {
    const sent: string[] = [];
    render(draw({ onSend: async (text) => (sent.push(text), true) }));
    write("Fix the build");
    fireEvent.keyDown(words(), { key: "Enter", shiftKey: true });
    expect(sent).toEqual([]);
    await act(async () => {
      fireEvent.keyDown(words(), { key: "Enter" });
    });
    expect(sent).toEqual(["Fix the build"]);
    expect(words().value).toBe("");
  });

  // verifies: FLOW-SEND-MESSAGE-R01
  it("sends with the send button, which offers nothing while there is nothing to send", async () => {
    const sent: string[] = [];
    render(draw({ onSend: async (text) => (sent.push(text), true) }));
    const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    // Still focusable with nothing to send, so focus on stop survives the turn ending.
    expect(send.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(send);
    expect(sent).toEqual([]);
    write("Run the tests");
    expect(send.getAttribute("aria-disabled")).toBeNull();
    await act(async () => {
      fireEvent.click(send);
    });
    expect(sent).toEqual(["Run the tests"]);
  });

  // verifies: FLOW-SEND-MESSAGE-R02
  it("keeps what is written while a message is on its way after that message is accepted", async () => {
    let accept: (ok: boolean) => void = () => {};
    render(draw({ onSend: () => new Promise((r) => (accept = r)) }));
    write("First");
    fireEvent.keyDown(words(), { key: "Enter" });
    write("Second");
    await act(async () => accept(true));
    expect(words().value).toBe("Second");
  });
});

describe("the status line above the box", () => {
  // verifies: FLOW-SEND-MESSAGE-R05
  it("shows a refused message's reason as an alert, led by the danger glyph, and keeps the message", () => {
    const { rerender } = render(draw());
    write("Fix the build");
    rerender(draw({ sending: { state: "failed", message: "The session has ended." } }));
    const line = screen.getByRole("alert");
    expect(line.textContent).toBe("The session has ended.");
    expect(line.querySelector('.glyph[data-tone="danger"]')).not.toBeNull();
    expect(line.closest(".composer-room")?.nextElementSibling?.classList.contains("composer-box")).toBe(true);
    expect(words().value).toBe("Fix the build");
    expect(words().disabled).toBe(false);
  });

  // verifies: FLOW-SEND-MESSAGE-R06
  it.each([
    ["reconnecting", "Ersa can't reach your sessions. It's trying again."],
    ["unreachable", "Ersa can't reach your sessions."],
  ] as const)("says Ersa can't reach the sessions (%s), with the box unavailable and the words kept", (state, says) => {
    const { rerender } = render(draw());
    write("Fix the build");
    rerender(draw({ unavailable: state }));
    expect(statusLine()?.textContent).toBe(says);
    expect(words().disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector(".composer-box")?.hasAttribute("data-unavailable")).toBe(true);
    expect(words().value).toBe("Fix the build");
  });

  // verifies: FLOW-SEND-MESSAGE-R06
  it("says Ersa can't reach the sessions before a refused message, and the refusal after it reaches them", () => {
    const refused: Sending = { state: "failed", message: "The session has ended." };
    const { rerender } = render(draw({ unavailable: "reconnecting", sending: refused }));
    expect(statusLine()?.textContent).toBe("Ersa can't reach your sessions. It's trying again.");
    rerender(draw({ sending: refused }));
    expect(statusLine()?.textContent).toBe("The session has ended.");
  });

  it("returns focus to the words when the box is available again, if they had it and focus went nowhere since", () => {
    const { rerender } = render(draw());
    words().focus();
    rerender(draw({ unavailable: "reconnecting" }));
    // A browser drops focus from the disabled words to the page; jsdom keeps it there, so the test does it.
    const passing = document.body.appendChild(document.createElement("button"));
    passing.focus();
    passing.remove();
    expect(document.activeElement).toBe(document.body);
    rerender(draw());
    expect(document.activeElement).toBe(words());
  });

  it("returns focus to stop when the box is available again, if stop had it", () => {
    const { rerender } = render(draw({ working: true, onStop: () => {} }));
    const button = document.querySelector(".composer-send") as HTMLButtonElement;
    button.focus();
    rerender(draw({ working: true, onStop: () => {}, unavailable: "reconnecting" }));
    const passing = document.body.appendChild(document.createElement("button"));
    passing.focus();
    passing.remove();
    rerender(draw({ working: true, onStop: () => {} }));
    expect(document.activeElement).toBe(button);
  });

  it("leaves focus where the user moved it while the box was unavailable", () => {
    const elsewhere = document.body.appendChild(document.createElement("button"));
    const { rerender } = render(draw());
    words().focus();
    rerender(draw({ unavailable: "reconnecting" }));
    elsewhere.focus();
    rerender(draw());
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  // verifies: FLOW-NEW-SESSION-R23
  it("says the backends are being detected, with the box unavailable", () => {
    render(draw({ unavailable: "detecting" }));
    expect(statusLine()?.textContent).toBe("Detecting the backends on this host…");
    expect(words().disabled).toBe(true);
  });

  // verifies: FLOW-NEW-SESSION-R11
  it("says that detecting the backends failed, with the reason, rather than that none is available", () => {
    render(draw({ unavailable: { detectionFailed: "The host didn't answer." } }));
    expect(statusLine()?.textContent).toBe("Ersa couldn't detect the backends on this host. The host didn't answer.");
    expect(statusLine()?.textContent).not.toContain("No backend is available");
    expect(words().disabled).toBe(true);
  });

  // verifies: FLOW-NEW-SESSION-R62
  it("says why a change to the session was refused, as an alert led by the danger glyph, with the box as at rest", () => {
    render(draw({ refusedChange: "Ersa can't change the model. The session has ended." }));
    const line = screen.getByRole("alert");
    expect(line.textContent).toBe("Ersa can't change the model. The session has ended.");
    expect(line.querySelector('.glyph[data-tone="danger"]')).not.toBeNull();
    expect(words().disabled).toBe(false);
  });

  // verifies: FLOW-NEW-SESSION-R62
  it("puts a refused change after a refused message and before detecting the backends (docs/design/COMPOSER.md)", () => {
    const change = "Ersa can't change the effort. The session has ended.";
    const { rerender } = render(draw({ refusedChange: change, sending: { state: "failed", message: "The session has ended." } }));
    expect(statusLine()?.textContent).toBe("The session has ended.");
    rerender(draw({ refusedChange: change, unavailable: "detecting" }));
    expect(statusLine()?.textContent).toBe(change);
  });

  it("says nothing, and takes no room, while there is nothing to say", () => {
    render(draw({ sending: { state: "sending" } }));
    expect(statusLine()).toBeNull();
  });

  it("shows focus by the box's edge alone while a permission request is open", () => {
    const { rerender } = render(draw());
    expect(document.querySelector(".composer-box")?.hasAttribute("data-quiet-focus")).toBe(false);
    rerender(draw({ quietFocus: true }));
    expect(document.querySelector(".composer-box")?.hasAttribute("data-quiet-focus")).toBe(true);
  });
});

describe("stop, while a message is on its way or the agent works", () => {
  const button = () => document.querySelector(".composer-send") as HTMLButtonElement;

  // verifies: FLOW-SEND-MESSAGE-R03
  it("offers stop from the moment of sending, and stop keeps the message", async () => {
    let stops = 0;
    const { rerender } = render(draw({ onStop: () => stops++ }));
    write("Fix the build");
    rerender(draw({ onStop: () => stops++, sending: { state: "sending" } }));
    expect(button().getAttribute("aria-label")).toBe("Stop");
    fireEvent.click(button());
    expect(stops).toBe(1);
    // The send is canceled and answers false, so the words stay.
    rerender(draw({ onStop: () => stops++ }));
    expect(words().value).toBe("Fix the build");
    expect(button().getAttribute("aria-label")).toBe("Send");
  });

  // verifies: FLOW-SEND-MESSAGE-R03
  it("offers stop while the agent works, until the turn ends, keeping keyboard focus on the button", () => {
    let stops = 0;
    const { rerender } = render(draw({ onStop: () => stops++, working: true }));
    expect(button().getAttribute("aria-label")).toBe("Stop");
    button().focus();
    fireEvent.click(button());
    expect(stops).toBe(1);
    rerender(draw({ onStop: () => stops++, working: false }));
    expect(button().getAttribute("aria-label")).toBe("Send");
    expect(document.activeElement).toBe(button());
    // Not disabled, which in a browser would drop the focus: only marked as having nothing to send.
    expect(button().disabled).toBe(false);
    expect(button().getAttribute("aria-disabled")).toBe("true");
  });

  // verifies: FLOW-SEND-MESSAGE-R18
  it("sends with Enter while the agent works, keeps stop offered, and clears once the session accepts", async () => {
    const sent: string[] = [];
    let accept!: (ok: boolean) => void;
    render(draw({ working: true, onStop: () => {}, onSend: (text) => (sent.push(text), new Promise<boolean>((done) => (accept = done))) }));
    write("Next, run the tests");
    await act(async () => {
      fireEvent.keyDown(words(), { key: "Enter" });
    });
    expect(sent).toEqual(["Next, run the tests"]);
    // Not cleared until the session has accepted it.
    expect(words().value).toBe("Next, run the tests");
    expect(button().getAttribute("aria-label")).toBe("Stop");
    await act(async () => accept(true));
    expect(words().value).toBe("");
    expect(button().getAttribute("aria-label")).toBe("Stop");
  });

  // verifies: FLOW-SEND-MESSAGE-R18
  it("sends an attachment alone with Enter while the agent works", async () => {
    const sent: number[] = [];
    render(
      createElement(Composer, {
        autoFocus: false,
        working: true,
        onStop: () => {},
        initialAttachments: [{ path: "D:/code/notes.md", name: "notes.md", kind: "file", detail: "12 lines" }],
        onSend: async (_text, attachments) => (sent.push(attachments.length), true),
      }),
    );
    await act(async () => {
      fireEvent.keyDown(words(), { key: "Enter" });
    });
    expect(sent).toEqual([1]);
    expect(document.querySelectorAll(".composer-attachment")).toHaveLength(0);
  });
});

describe("a permission mode that waits for the turn's end", () => {
  const modeWaits = { mode: "Default", turnMode: "Auto" };

  // verifies: FLOW-NEW-SESSION-R63
  it("says which mode starts then and which applies until then, heard as a status, ahead of a waiting message", () => {
    const { rerender } = render(draw({ working: true, onStop: () => {}, modeWaits, waiting: { count: 1 } }));
    expect(screen.getByRole("status").textContent).toBe("Default starts when this turn ends. Until then, Auto applies.");
    expect(statusLine()?.textContent).toBe("Default starts when this turn ends. Until then, Auto applies.");
    rerender(draw({ working: true, onStop: () => {}, waiting: { count: 1 } }));
    expect(statusLine()?.textContent).toBe("1 message waiting");
  });

  it("gives way to a send on its way and to a refused change", () => {
    const { rerender } = render(draw({ onStop: () => {}, modeWaits, sending: { state: "sending", progress: { phase: "starting" } } }));
    expect(statusLine()?.textContent).toBe("Starting the backend…");
    rerender(draw({ onStop: () => {}, modeWaits, refusedChange: "Ersa can't change the effort." }));
    expect(statusLine()?.textContent).toBe("Ersa can't change the effort.");
  });
});

describe("messages waiting in the backend", () => {
  // verifies: FLOW-SEND-MESSAGE-R19
  it("names the one this window sent, else says how many wait, with no mark and the box as at rest", () => {
    const { rerender } = render(draw({ working: true, onStop: () => {}, waiting: { count: 1, name: "Then update the changelog" } }));
    expect(statusLine()?.textContent).toBe("Waiting: Then update the changelog");
    expect(statusLine()?.querySelector(".glyph")).toBeNull();
    expect(words().disabled).toBe(false);
    rerender(draw({ working: true, onStop: () => {}, waiting: { count: 1 } }));
    expect(statusLine()?.textContent).toBe("1 message waiting");
    rerender(draw({ working: true, onStop: () => {}, waiting: { count: 3, name: "ignored when several wait" } }));
    expect(statusLine()?.textContent).toBe("3 messages waiting");
    rerender(draw({ working: true, onStop: () => {}, waiting: { count: 0 } }));
    expect(statusLine()).toBeNull();
  });

  // verifies: FLOW-SEND-MESSAGE-R19
  it("comes after a send on its way in the status line's order", () => {
    render(draw({ onStop: () => {}, sending: { state: "sending", progress: { phase: "starting" } }, waiting: { count: 2 } }));
    expect(statusLine()?.textContent).toBe("Starting the backend…");
  });
});

describe("stop once chosen", () => {
  const button = () => document.querySelector(".composer-send") as HTMLButtonElement;

  // verifies: FLOW-SEND-MESSAGE-R21
  it("says it is stopping, keeps focus, and takes no second choice until the turn ends", () => {
    let stops = 0;
    const { rerender } = render(draw({ working: true, onStop: () => stops++ }));
    button().focus();
    rerender(draw({ working: true, stopping: true, onStop: () => stops++ }));
    expect(button().getAttribute("aria-label")).toBe("Stopping…");
    expect(button().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button());
    expect(stops).toBe(0);
    expect(document.activeElement).toBe(button());
    rerender(draw({ working: true, onStop: () => stops++ }));
    fireEvent.click(button());
    expect(stops).toBe(1);
  });
});

// The sign-in note under a session (docs/design/COMPOSER.md, The sign-in note): at the top of the column, above the
// status line, which goes on saying what it says beneath it; when the note goes with keyboard focus in it, focus goes
// to the words.
describe("the sign-in note in the composer's column", () => {
  const note = createElement("button", { type: "button", className: "fake-note" }, "Sign in");
  const drawNoted = (shown: boolean, props: Props = {}) => createElement(Composer, { autoFocus: false, onSend: async () => true, note: shown ? note : undefined, ...props });

  it("stands above the status line and the box, and the status line still says what it says", () => {
    render(drawNoted(true, { refusedChange: "Ersa can't change the effort." }));
    const column = document.querySelector(".composer")!;
    expect(column.hasAttribute("data-noted")).toBe(true);
    const order = [...column.querySelectorAll(".fake-note, .composer-status-line, .composer-box")].map((el) => el.className.split(" ")[0]);
    expect(order).toEqual(["fake-note", "composer-status-line", "composer-box"]);
    expect(statusLine()?.textContent).toContain("Ersa can't change the effort.");
  });

  it("gives keyboard focus to the words when it goes with focus in it, and leaves focus alone otherwise", () => {
    const { rerender } = render(drawNoted(true));
    (document.querySelector(".fake-note") as HTMLButtonElement).focus();
    rerender(drawNoted(false));
    expect(document.querySelector(".fake-note")).toBeNull();
    expect(document.activeElement).toBe(words());
    // Focus elsewhere stays where it is.
    rerender(drawNoted(true));
    const outside = document.body.appendChild(document.createElement("button"));
    outside.focus();
    rerender(drawNoted(false));
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });
});

// The status line closes the way it opens, and a new message replaces the old by a crossfade (#480;
// docs/design/COMPOSER.md, The status line; DESIGN.md, Motion: Exit and Crossfade).
describe("the status line as it leaves and changes", () => {
  let runs: FakeRun[] = [];
  let setting: ReturnType<typeof motionSetting>;
  beforeEach(() => {
    document.documentElement.style.setProperty("--motion-settle", "260ms");
    document.documentElement.style.setProperty("--motion-quick", "140ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
    document.documentElement.style.setProperty("--space-xs", "4px");
    setting = motionSetting(false);
    runs = fakeAnimations();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    dropAnimations();
    document.documentElement.removeAttribute("style");
  });

  const lines = () => [...document.querySelectorAll<HTMLElement>(".composer-status-line")];
  const frame = () => document.querySelector<HTMLElement>(".composer-status-frame");
  const on = (el: Element | null | undefined) => runs.filter((r) => r.el === el).map((r) => [r.keyframes, r.options]);
  const refused = (message: string): Sending => ({ state: "failed", message });

  it("plays its arrive back as it leaves, out of reach and unheard, then goes", async () => {
    const { rerender } = render(draw({ sending: refused("The backend said no.") }));
    const leaving = frame();
    rerender(draw({}));
    expect(lines().map((l) => l.textContent)).toEqual(["The backend said no."]);
    expect([leaving?.hasAttribute("inert"), leaving?.getAttribute("aria-hidden")]).toEqual([true, "true"]);
    expect(on(leaving)).toEqual([
      [
        [
          { opacity: 0, translate: "0 4px" },
          { opacity: 1, translate: "0 0" },
        ],
        { duration: 260, easing: "ease-out", direction: "reverse", fill: "forwards" },
      ],
    ]);
    for (const r of runs) r.animation.finish();
    await act(ended);
    expect(lines()).toEqual([]);
    expect(frame()).toBeNull();
  });

  it("crossfades a new message over the old in its place", () => {
    const { rerender } = render(draw({ sending: refused("The backend said no.") }));
    const [old] = lines();
    expect(old?.hasAttribute("data-arriving")).toBe(false);
    rerender(draw({ refusedChange: "The model could not be changed." }));
    const [going, coming] = lines();
    expect(going).toBe(old);
    expect([going?.hasAttribute("inert"), coming?.textContent, coming?.hasAttribute("data-arriving")]).toEqual([true, "The model could not be changed.", true]);
    expect(on(going)).toEqual([[[{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: "ease-out", direction: "reverse", fill: "forwards" }]]);
    // The line itself stays: only its message changed.
    expect(on(frame())).toEqual([]);
  });

  it("changes a progress in place, without a crossfade", () => {
    const copying = (share: number): Sending => ({ state: "sending", progress: { phase: "copying", share } });
    const { rerender } = render(draw({ sending: copying(0.2) }));
    const [line] = lines();
    rerender(draw({ sending: copying(0.6) }));
    expect(lines()).toEqual([line]);
    expect(runs).toEqual([]);
  });

  it("goes and changes at once with reduced motion on", () => {
    setting.turn(true);
    const { rerender } = render(draw({ sending: refused("The backend said no.") }));
    rerender(draw({ refusedChange: "The model could not be changed." }));
    expect(lines().map((l) => l.textContent)).toEqual(["The model could not be changed."]);
    rerender(draw({}));
    expect(lines()).toEqual([]);
    expect(runs).toEqual([]);
  });
});

describe("a composer drawn with words already in its box", () => {
  it("puts the caret after them as it takes focus, so typing goes on where it left off", () => {
    render(createElement(Composer, { autoFocus: true, onSend: async () => true, initialText: "play live, and the tests" }));
    expect(document.activeElement).toBe(words());
    expect([words().selectionStart, words().selectionEnd]).toEqual([24, 24]);
  });
});

describe("a composer taking the place of a focused one", () => {
  it("holds its edge and glow still as it is first drawn, then lets them change as any box does", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    expect(renderToStaticMarkup(createElement(Composer, { onSend: async () => true, takesOver: true }))).toContain("data-taking-over");
    expect(renderToStaticMarkup(createElement(Composer, { onSend: async () => true }))).not.toContain("data-taking-over");
    render(createElement(Composer, { autoFocus: true, onSend: async () => true, takesOver: true }));
    expect(document.querySelector(".composer-box")?.hasAttribute("data-taking-over")).toBe(false);
  });
});
