---
id: FLOW-SIGN-IN
type: flow
title: Sign in to a backend
status: ready
references: [LAY-SHELL, PROTO-CORE-API, PROTO-AGENT-EVENTS, FLOW-NEW-SESSION]
adrs: [0004, 0040]
---

# Sign in to a backend

## Outcome

A person whose backend is installed and signed out signs in to it from inside Ersa, with no terminal, and goes on to start or continue a session. The sign-in is the backend's own, on its vendor's page in the person's browser; Ersa starts it and learns how it ended, and never sees, stores or relays what is exchanged (ADR 0040).

## Trigger

The backend says it is signed out, in one of two ways. Before a session: the host's listing reports it `signed_out` (`backend.list`, `PROTO-CORE-API`), which the new-session screen reads. In a session: a message fails as not signed in (an `error` event with `action: log_in`, `PROTO-AGENT-EVENTS`). Either shows the sign-in note above the composer, with Sign in.

## Steps

1. On the new-session screen (`LAY-SHELL`), with no backend that can run and one signed out, or once the person chooses a signed-out backend from the backend button, the sign-in note stands above the composer: it says, by the backend's label, that the backend isn't signed in, and offers Sign in. When no backend is chosen, the backend button reads as it does while no backend can run; once a signed-out backend is chosen, the backend button shows that backend's icon, and its list gives any signed-out backend the status Signed out and lets the person choose it.
2. The person chooses Sign in. Ersa asks Core to start that backend's sign-in on that host. The vendor's sign-in page opens in the person's browser. Once Core answers, Ersa reads the host's backends again, which now report the sign-in under way.
3. The note says Ersa is waiting for the person to sign in in their browser, and offers Cancel. The person signs in on the vendor's page. Nothing in Ersa asks for a password, a key or a code.
4. Core reports that the sign-in ended. Ersa reads the host's backends again; the backend can run, the note goes, the session controls fill with its models, and the composer takes the first message.

Under a session it is the same note above that session's composer: the message that failed shows in the transcript as a line saying the backend wasn't signed in, and after signing in the person sends again. The note goes once a sign-in has ended signed in and the backend no longer reports that it is signed out; when it still does, the note stays and says so.

## Variations and errors

- **The person cancels.** Cancel stops the sign-in, and the note offers Sign in again. Closing the browser's page without signing in leaves the note waiting; Cancel, or Core's time limit, ends it.
- **The sign-in can't start, fails or takes too long.** The note says which, once, then the reason Core or the backend gave when there is one, and offers Sign in again. The reason says why and leaves what happened to the note's own sentence (`PROTO-CORE-API`, Signing in); with no reason the note says that sentence alone.
- **The sign-in ends and the backend still reports that it is signed out.** The note says so and offers Sign in again, so a backend that can't take a sign-in never looks as if nothing happened.
- **The person signs in elsewhere**, in a terminal or the backend's own app. On the new-session screen the note goes when the person comes back to the window: the screen reads the backends again then (FLOW-NEW-SESSION-R50), and Core asks a signed-out backend every time. Under a session the person sends again, and the note goes with the message.
- **A backend becomes signed out while Ersa runs.** The next message to it fails as not signed in, and the note shows under that session; that is where the person signs in. The new-session screen goes on offering the backend meanwhile (`PROTO-CORE-API`, Open questions).
- **Another backend can run.** The new-session screen starts on an available backend with no note; the signed-out backend reads Signed out in the backend button's list and can be chosen there, which shows the sign-in note for it above the composer while leaving the other backends choosable so the person can switch back at any time.
- **Another window.** A sign-in is the host's, so every window shows it once it reads the host's backends, and Cancel in any of them stops it for all. A window shows one only once it is under way, which is from Core's answer (`PROTO-CORE-API`, Signing in): while it is starting, only the window that asked shows anything. A Cancel that reaches a sign-in still starting, as from a window whose listing is out of date, stops it, and the window that asked says the sign-in couldn't be started, since it was canceled (R03).
- **Leaving and coming back.** A sign-in under way is the host's, not the screen's: the note shows it again after the person opens another session and returns, after the window is closed and shown again, and after Ersa reconnects.

## States

```mermaid
stateDiagram-v2
    [*] --> SignedOut: the backend says it is signed out
    SignedOut --> Waiting: Sign in
    Waiting --> SignedOut: Cancel
    Waiting --> DidNotFinish: failed, or took too long
    Waiting --> StillSignedOut: ended, and the backend still reports signed out
    DidNotFinish --> Waiting: Sign in
    StillSignedOut --> Waiting: Sign in
    Waiting --> [*]: ended signed in
    SignedOut --> [*]: signed in elsewhere
```

## Requirements

- ~~**FLOW-SIGN-IN-R01**~~: retired 2026-12-28, see FLOW-SIGN-IN-R21.
- ~~**FLOW-SIGN-IN-R02**~~: retired 2026-12-28, see FLOW-SIGN-IN-R22.
- **FLOW-SIGN-IN-R03**: When the person chooses Sign in, Ersa shall ask Core to start that backend's sign-in on that host (`backend.sign_in`), with Sign in unavailable until Core refuses or the reading R09 makes on Core's answer has ended; when Core refuses, the note shall say that the sign-in couldn't be started, then Core's reason when it gives one, and offer Sign in.
- **FLOW-SIGN-IN-R04**: When `backend.sign_in` answers with a web address whose scheme is `https`, Ersa shall open it in the system's default browser.
- **FLOW-SIGN-IN-R05**: When `backend.sign_in` answers with a web address of any other scheme, Ersa shall open nothing, ask Core to stop the sign-in (`backend.cancel_sign_in`), and say in the note that it couldn't open the sign-in page, offering Sign in.
- **FLOW-SIGN-IN-R06**: While the host's listing reports a sign-in under way for the note's backend (`signing_in`), the sign-in note shall say that Ersa is waiting for the person to sign in in their browser, by the backend's label, and offer Cancel in place of Sign in.
- **FLOW-SIGN-IN-R07**: When the person chooses Cancel, Ersa shall ask Core to stop the sign-in (`backend.cancel_sign_in`), and the note shall again say that the backend isn't signed in and offer Sign in.
- **FLOW-SIGN-IN-R08**: Ersa shall offer no field that takes a password, a key, a token or a code for a backend's sign-in.
- **FLOW-SIGN-IN-R09**: When `backend.sign_in` answers that a sign-in has started, and when Core reports that a sign-in ended (`backend.sign_in_ended`), Ersa shall read that host's backends again.
- **FLOW-SIGN-IN-R10**: When the host's listing reports that the backend the new-session screen's note shows for can run, the note shall go, and Ersa shall ask Core to stop a sign-in the listing still reports under way for that backend.
- ~~**FLOW-SIGN-IN-R11**~~: retired 2026-12-28, see FLOW-SIGN-IN-R23.
- **FLOW-SIGN-IN-R12**: When a sign-in ends `signed_in` and the listing read after it reports the backend `signed_out`, the note shall say that the sign-in finished and that the backend still reports that it isn't signed in, and offer Sign in.
- **FLOW-SIGN-IN-R13**: When a sign-in ends `failed`, the note shall say that the sign-in didn't finish, then the backend's own reason when Core gives one, and offer Sign in.
- **FLOW-SIGN-IN-R14**: When a sign-in ends `timed_out`, the note shall say that the sign-in took too long and was stopped, and offer Sign in; one that ends `canceled` shall add no words to the note.
- **FLOW-SIGN-IN-R15**: The words R03, R05, R12, R13 and R14 add to the note shall stay until the person chooses Sign in or the note goes.
- **FLOW-SIGN-IN-R16**: An `error` event with `action: log_in` shall show in the transcript as one line that says, by the label of the session's backend, that the backend wasn't signed in, in place of the backend's own message.
- **FLOW-SIGN-IN-R17**: While a session is live and its latest `error` event with `action: log_in` has neither a message of the person's after it nor, since it arrived, a sign-in for that backend on that host that ended `signed_in` and whose reading of the host's backends (R09) did not report the backend `signed_out`, a reading that fails counting as not reporting it, that session's composer shall show the sign-in note above its status line, for the session's backend on the session's host, behaving as R03 to R09 and R12 to R15 say.
- **FLOW-SIGN-IN-R18**: Under a session the sign-in note shall leave the composer's box, send and status line as they are without it, and Ersa shall hold back no message because a backend is signed out.
- ~~**FLOW-SIGN-IN-R19**~~: retired 2026-11-28, see FLOW-SIGN-IN-R20.
- **FLOW-SIGN-IN-R20**: When the person sends a message in a live session after the note there has gone because a sign-in ended `signed_in` (R17), Ersa shall send it to the backend that session was already running, without stopping or starting that backend first.
- **FLOW-SIGN-IN-R21**: When the chosen backend on the new-session screen is `signed_out`, or while no backend on the chosen host can run and the host's listing reports one `signed_out`, the new-session screen shall show the sign-in note above the composer for that backend (the chosen one, else the first `signed_out` backend in the listing), saying by the backend's label that the backend isn't signed in and offering Sign in, and the composer shall be unavailable as it is while no backend can run.
- **FLOW-SIGN-IN-R22**: The backend button's list shall give a `signed_out` backend the status Signed out, shown and choosable; choosing it on the new-session screen shall select that backend, showing its icon in the backend button and the sign-in note above the composer (with no model, effort or permission mode chips until it can run) while leaving any other backend choosable.
- **FLOW-SIGN-IN-R23**: When the new-session screen's note goes because its backend can run, the session controls shall have that backend chosen (filling its model, effort and permission mode as FLOW-NEW-SESSION-R02 and R51 say, whether it was already chosen while `signed_out` or no backend was chosen), the composer shall be available with keyboard focus in its words, and Ersa shall send nothing by itself.

## Waiting on a recording

How a backend's sign-in is started and how it reports its end is its adapter's to say, from a recording of the real thing (`docs/agents/briefs.md`, Evidence). For Claude Code, `PROTO-CLAUDE-CODE-STREAM` (Signing in) says it, from the recordings of 2026-11-26 to 2026-11-28. Until that adapter's part is built, the requirements above and `PROTO-CORE-API`'s run against a stand-in for the backend, and no real backend can be signed in to through Ersa.

One case a person meets waited on a recording and no longer does: sending again, after signing in, in a session whose message had failed as not signed in. For Claude Code the recording of exactly that case shows the message answered, on the process that was running all along, so Ersa leaves that session's backend running (R20; `PROTO-CLAUDE-CODE-STREAM`, Signing in, Sessions already running). In that recording, of Claude Code 2.1.330, the running session's tools and commands after the sign-in were not those the same session had once it was stopped and resumed, so a session left running is not shown to be what one started after the sign-in is. Whether Ersa should start such a session's backend again is an open question for the owner. Should a message fail again all the same, the note shows again, and archiving the session and resuming it starts its backend anew.

## Verification

Core's part runs against an adapter of the test's own that can start a sign-in, end it each way and report that it is signed out. The Interface's runs against a fake client and a stand-in for opening a web address. Neither needs a real sign-in. The live check that a person signs in to Claude Code through the daily build is the owner's, once the adapter's part is built. R20's test is #686: it replays the recording of a session whose message had failed and was sent again after the sign-in, through Core with the real adapter and a stand-in for the CLI. It waits on the adapter's sign-in (#669).

## Out of scope

- Installing a backend, and choosing among several installations (#580).
- Signing out, switching accounts, and choosing which of a vendor's ways to sign in is used: Ersa starts the backend's sign-in as the backend offers it by default, and the rest stay in the backend's own tools.
- Showing who is signed in. A backend's account is the backend's, and Ersa shows only whether a session can run.

## Open questions

- What the note offers when a start can't be made however often the person tries: a backend Ersa has no sign-in for, a CLI that refuses the request, a command that can't be run. Today it offers Sign in again, as after every failure. Saying more needs words the string catalog can choose by what went wrong, which is #692.
- Whether the note should offer to open the sign-in page again while Ersa waits. Today a person who closed the page cancels and signs in again.
- Whether the rail should mark a session whose backend is signed out, so it is seen without opening the session.
- A sign-in for a backend on a remote host (M4): the page must open in the person's browser while the backend runs elsewhere (`FLOW-REMOTE-SESSION`). Claude Code's page returns to a callback on the backend's own machine (`PROTO-CLAUDE-CODE-STREAM`, Signing in), which a browser on another machine can't reach.
- What the note says when the vendor's page is open and the person's account can't use the backend (no plan, an organization's policy). Today that is the backend's own reason, shown as given.
- Whether Ersa should start a session's backend again after a sign-in, for a session that was already running when the person signed in. Left running, as it is today, it answers; in the one recording, of Claude Code 2.1.330, its tools and commands differed from the same session's once resumed (`PROTO-CLAUDE-CODE-STREAM`, Signing in, Sessions already running; Open questions). Starting it again has Ersa stop a session by itself, which it never does today. The owner's to decide.
- Whether Ersa should stop the sessions already running after a sign-in when the backend asks for new processes, as an organization's sign-in to Claude Code may (`PROTO-CLAUDE-CODE-STREAM`, Open questions). Today it stops none, and such a session's next message may fail again. The owner's to decide.
- A window that reconnects after a sign-in ended, before the person has sent again, shows the session's note once more, since the window holds that a sign-in ended (R17) and Core does not; sending clears it, and so does a sign-in after which the backend no longer reports that it is signed out.
