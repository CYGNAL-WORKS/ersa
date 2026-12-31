// The development-only gallery (ADR 0008): every component in every state,
// light and dark side by side. The screenshot tests in e2e/ photograph each
// component section in each theme, so a visual change shows up in review.
// A component built for the window gets an entry here in the same change.

import { ChevronDown, ChevronRight, Plus, ShieldAlert, X } from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { t } from "../catalog";
import { Button } from "../components/Button";
import { Chip } from "../components/Chip";
import { ContextRing } from "../components/ContextRing";
import { ArchivedNote } from "../components/ArchivedNote";
import { Workbench } from "../components/Workbench";
import { TitleBar } from "../components/TitleBar";
import { TitleMenu } from "../components/TitleMenu";
import { AgentLink, AgentText, CodeBlock } from "../components/AgentText";
import { AttachmentChip } from "../components/AttachmentChip";
import { Composer } from "../components/Composer";
import { DeleteQuestion } from "../components/DeleteQuestion";
import { DeveloperPane } from "../components/DeveloperPane";
import type { Attached } from "../session/attachments";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { Icon, IconButton } from "../components/Icon";
import { NewSessionScreen } from "../components/NewSessionScreen";
import { SignInNote } from "../components/SignInNote";
import { type NoteState, type SignInLocal, type SignIns, signInKey } from "../session/signIn";
import { QuitQuestion } from "../components/QuitQuestion";
import { RailFoot } from "../components/RailFoot";
import { Menu, type MenuEntry } from "../components/Menu";
import { RailTop } from "../components/RailTop";
import { SessionsPage } from "../components/SessionsPage";
import { ResumeList } from "../components/ResumeList";
import { rowKey } from "../session/resumeList";
import { SettingsPage } from "../components/SettingsPage";
import { CleanUp } from "../components/CleanUp";
import { CleanUpQuestion } from "../components/CleanUpQuestion";
import { type ItemView, tickedByDefault } from "../session/cleanup";
import type { CleanUpActions, CleanUpView } from "../session/cleanupList";
import { PINNED_KEY, RailTree } from "../components/RailTree";
import { BackendButton, SessionControls } from "../components/SessionControls";
import { Shelf } from "../components/Shelf";
import { SessionTitle } from "../components/SessionTitle";
import { QuestionForm } from "../components/QuestionForm";
import { ThinkingRow, ToolCard, type ToolContext } from "../components/ToolCard";
import { ToolRun } from "../components/ToolGroup";
import { Transcript } from "../components/Transcript";
import type { CoreView, SessionsView } from "../core/connection";
import type { Envelope, Event, QuestionAsked } from "../protocol/agent-events.gen";
import type { BackendInfo, Choice, CleanupInspectResult, CleanupItem, CoreHelloResult, OutsideSession, Project, RawLogEntry, Session, Workspace, WorkspaceChanges } from "../protocol/core-api.gen";
import type { RawLogView } from "../session/rawLog";
import type { Answer } from "../session/answers";
import { type DeletePhase, whatGoes } from "../session/deletion";
import type { SessionView } from "../session/follow";
import type { Draft } from "../session/questionForm";
import { type ShelfShows, shownRequest, useShelfShown } from "../session/shelf";
import { tileOf } from "../session/tile";
import { rowsOf } from "../session/toolGroup";
import { EVENT_VERSION, apply, emptyTranscript } from "../session/transcript";
import { localDraft } from "../session/draft";
import type { StartRow } from "../session/start";
import { holdPartWay } from "../theme/motion";
import "./Gallery.css";
import { motionPrimitives } from "./MotionPrimitives";
// The stand-in backend's picture, the one a live check sees a tool return.
import picture from "../../src-tauri/examples/stand_in_picture.b64?raw";

const hello: CoreHelloResult = {
  core_version: "0.1.0",
  api_version: 1,
  event_projection_version: 1,
  host: { id: "local", name: "WORKSTATION", platform: "windows" },
  capabilities: [],
};

const projects: Project[] = [
  { id: "p1", host_id: "local", path: "C:\\Users\\me\\ersa", name: "ersa", vcs: "git", trusted: true },
  { id: "p2", host_id: "local", path: "D:\\Projects\\game\\engine\\source\\runtime", name: "engine", vcs: "perforce", trusted: false },
  { id: "p3", host_id: "local", path: "C:\\Users\\me\\notes", name: "notes with a rather long project name", vcs: "none", trusted: false },
  { id: "p4", host_id: "local", path: "D:\\Clones\\stranger", name: "stranger", vcs: "git", trusted: false },
];

const connected: CoreView = {
  phase: "connected",
  link: 1,
  how: "launched",
  hello,
  status: { sessions_running: 3, sessions_waiting: 1, uptime_s: 42, db_path: "" },
  projects: { state: "loading" },
  sessions: { state: "loading" },
};

/** A failed launch's own output, ten lines of it, as the foot's reason. */
const tenLineReason: CoreView = { phase: "failed", message: Array.from({ length: 10 }, (_, i) => `ersa-core: line ${i + 1} of the failed launch's own output, long enough to wrap`).join("\n") };

const coreViews: [string, CoreView][] = [
  // The first two draw nothing: the foot is silent while all is well.
  ["Connecting", { phase: "connecting" }],
  ["Connected", connected],
  [
    "Attached to a label",
    {
      phase: "connected",
      link: 1,
      how: "attached",
      label: "replay",
      hello,
      projects: { state: "loading" },
      sessions: { state: "loading" },
    },
  ],
  ["Reconnecting", { phase: "lost", reason: "The connection closed.", hello }],
  ["Reconnecting, no reason", { phase: "lost", reason: "", hello }],
  [
    "Unreachable",
    {
      phase: "failed",
      message:
        "Ersa's background process stopped before it was ready. It ended (exit code: 1).\nersa-core: cannot open the database at C:\\Users\\me\\AppData\\Local\\Ersa\\ersa.db",
    },
  ],
  // A failed launch's log, up to ten lines (issue 482): it scrolls within its cap, and Retry stays in view.
  ["Unreachable, a ten-line reason", tenLineReason],
];

/**
 * The foot as Retry drives it, for the browser tests: Ersa connects for a moment, then the first Retry fails again
 * and the next one reaches the sessions. As in the window, Retry only counts an attempt, and connecting starts in an
 * effect after the foot has drawn once more with Retry still there.
 */
function RetryingFoot({ view }: { view: CoreView }) {
  const [shown, setShown] = useState(view);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (tries === 0) return;
    setShown({ phase: "connecting" });
    const timer = setTimeout(() => setShown(tries === 1 ? view : connected), 500);
    return () => clearTimeout(timer);
  }, [tries, view]);
  return <RailFoot view={shown} retried={tries > 0} onRetry={() => setTries((n) => n + 1)} />;
}

const session = (id: string, title: string, created_at: string, tile: Session["tile"]): Session => ({
  id,
  workspace_id: "w1",
  host_id: "local",
  backend: "claude-code",
  model: "opus",
  effort: "medium",
  permission_mode: "default",
  title,
  state: tile.state,
  created_at,
  archived: false,
  pinned: false,
  unseen: false,
  tile,
});

const sessions: Session[] = [
  session("s1", "Fix the flaky reconnect test", "2026-11-01T09:00:00Z", {
    state: "waiting_user",
    pending: [{ kind: "permission", request_id: "r1" }],
    cost_usd_total: 0.82,
  }),
  session("s2", "Tidy the gallery", "2026-11-01T08:00:00Z", { state: "running", pending: [], cost_usd_total: 0.19 }),
  session("s3", "Explain the raw log", "2026-11-01T07:00:00Z", { state: "idle", pending: [], cost_usd_total: 12.4 }),
  session("s4", "Start-up", "2026-11-01T10:00:00Z", { state: "starting", pending: [] }),
  session("s5", "A session whose backend exited with an error", "2026-11-01T06:00:00Z", { state: "error", pending: [] }),
];

/** A tile in every state and want RAIL.md gives, newest first in this order. */
const ring = { context_tokens: 84_000, context_window: 200_000 };
const everyState: Session[] = (
  [
    ["Start-up", { state: "starting", pending: [] }],
    ["Tidy the gallery", { state: "running", pending: [], cost_usd_total: 0.19, ...ring }],
    ["Fix the flaky reconnect test", { state: "waiting_user", pending: [{ kind: "permission", request_id: "a" }], cost_usd_total: 0.82, ...ring }],
    ["Rotate the runner image", { state: "waiting_user", pending: [{ kind: "question", request_id: "b" }], ...ring }],
    [
      "Port the replay server",
      {
        state: "waiting_user",
        pending: [
          { kind: "question", request_id: "c" },
          { kind: "permission", request_id: "d" },
          { kind: "question", request_id: "e" },
        ],
        cost_usd_total: 3.1,
        ...ring,
      },
    ],
    ["Three questions", { state: "running", pending: ["f", "g", "h"].map((id) => ({ kind: "question", request_id: id })) }],
    ["A request of a newer kind", { state: "waiting_user", pending: [{ kind: "approval", request_id: "i" } as unknown as Session["tile"]["pending"][number]] }],
    ["Explain the raw log", { state: "idle", pending: [], cost_usd_total: 12.4, ...ring }],
    ["Summarize the protocol briefs", { state: "idle", pending: [], cost_usd_total: 8.12, context_tokens: 182_000, context_window: 200_000 }],
    ["Waiting, with nothing pending", { state: "waiting_user", pending: [] }],
    ["Sparse WSL disks", { state: "disconnected", pending: [], cost_usd_total: 0.44, ...ring }],
    ["Rename across hosts", { state: "error", pending: [], cost_usd_total: 0.02, ...ring }],
    ["Evaluate the DeepSeek harness", { state: "ended", pending: [], cost_usd_total: 3.9, context_tokens: 130_000, context_window: 200_000 }],
    ["Just started", { state: "idle", pending: [], context_tokens: 600, context_window: 200_000 }],
    ["A state from a newer Core", { state: "paused" as unknown as Session["tile"]["state"], pending: [] }],
    ["", { state: "idle", pending: [] }],
  ] as const satisfies readonly (readonly [string, Session["tile"]])[]
).map(([title, tile], i) => ({
  ...session(`e${i}`, title, `2026-11-01T${String(20 - i).padStart(2, "0")}:00:00Z`, tile),
  title: title || undefined,
}));

/**
 * Two tiles, the second of which shows a pointer, keyboard or active state. The first has its backend's id, so its menu
 * offers Copy session ID; Core lists none for the second, so the item says why it is unavailable.
 */
const pointerPair: Session[] = [
  { ...session("p1", "At rest", "2026-11-01T10:00:00Z", { state: "idle", pending: [], cost_usd_total: 0.82, ...ring }), backend_session_id: "0b5e7c2d-4f1a-4c8e-9d36-a2f0e1b7c943" },
  session("p2", "The one in question", "2026-11-01T09:00:00Z", { state: "running", pending: [], cost_usd_total: 0.82, ...ring }),
];

/**
 * The rail's tree: ersa here with its sessions, a project on another machine with two, and stranger, not trusted, with
 * one; engine, without any, has no heading (LAY-SHELL, Projects).
 */
const treeProjects: Project[] = [
  projects[0]!,
  { id: "p5", host_id: "devbox", path: "/home/me/runner", name: "runner", vcs: "git", trusted: true },
  projects[1]!,
  projects[3]!,
];
const treeWorkspaces = { w1: { project_id: "p1" }, "w-dev": { project_id: "p5" } };
const strangerSession: Session = { ...session("s-p4", "Read the readme", "2026-11-01T08:00:00Z", { state: "idle", pending: [] }), workspace_id: "w-p4" };
const treeSessions = sessions.map((s) => (s.id === "s4" || s.id === "s5" ? { ...s, workspace_id: "w-dev" } : s));
const tree: Parameters<typeof RailTree>[0] = {
  projects: { state: "ready", projects: treeProjects },
  sessions: { state: "ready", sessions: [...treeSessions, strangerSession] },
  workspaces: { ...treeWorkspaces, "w-p4": { project_id: "p4" } },
  activeId: "s2",
  onSelect: () => {},
  // The last call a heading made, kept on the page where the gallery test reads it; nothing shows it.
  onNewSession: (project) => (document.body.dataset.railCall = `newSession ${project.id}`),
  onSetTrust: (project, trusted) => (document.body.dataset.railCall = `setTrust ${project.id} ${trusted}`),
  // The last title a tile saved, kept on the page as above.
  onRename: async (id, title) => {
    document.body.dataset.railCall = `rename ${id} ${title}`;
    return true;
  },
  onPin: (id, pinned) => (document.body.dataset.railCall = `pin ${id} ${pinned}`),
  onMove: (id, sectionId) => (document.body.dataset.railCall = `move ${id} ${sectionId}`),
  onDetach: (id) => (document.body.dataset.railCall = `detach ${id}`),
  onNewSection: (id) => (document.body.dataset.railCall = `newSection ${id}`),
  onMark: (id, unseen) => (document.body.dataset.railCall = `mark ${id} ${unseen}`),
  onArchive: (id, archived) => (document.body.dataset.railCall = `archive ${id} ${archived}`),
  onDelete: (id) => (document.body.dataset.railCall = `delete ${id}`),
  localHost: "local",
  hostNames: { local: "WORKSTATION", devbox: "devbox" },
};
/** An archived session's tile above a resting one, as the rail shows them showing all sessions (docs/design/RAIL.md, An archived tile). */
const archivedPair: Parameters<typeof RailTree>[0] = {
  ...tree,
  projects: { state: "ready", projects: [projects[0]!] },
  sessions: { state: "ready", sessions: [{ ...pointerPair[0]!, id: "a1", title: "Retire the old protocol notes", archived: true }, pointerPair[1]!] },
  activeId: undefined,
  show: "all",
};

const galleryNow = new Date(2026, 10, 7, 15);

/** The sessions page's rows, on 7 November 2026: each kind of mark, a remote host's, and every kind of time. */
const minutesBefore = (minutes: number) => new Date(galleryNow.getTime() - minutes * 60_000).toISOString();
const pageSessions: Session[] = [
  session("r1", "Fix the flaky reconnect test", "2026-11-01T09:00:00Z", { state: "waiting_user", pending: [{ kind: "permission", request_id: "r1" }] }),
  session("r2", "Tidy the gallery", "2026-11-01T08:00:00Z", { state: "running", pending: [] }),
  session("r3", "A title long enough that the row has to cut it with an ellipsis before it reaches the project and the time", "2026-11-01T07:00:00Z", { state: "idle", pending: [] }),
  { ...session("r4", "Port the runner", "2026-11-01T06:00:00Z", { state: "error", pending: [] }), workspace_id: "w-dev", host_id: "devbox" },
  session("r5", "Write the release notes", "2026-11-01T05:00:00Z", { state: "ended", pending: [] }),
].map((s, i) => ({ ...s, last_activity_at: minutesBefore([0, 5, 180, 60 * 24, 60 * 24 * 6][i] ?? 0) }));
// Storage's Clean up list (docs/design/SETTINGS.md, Clean up): an item of each kind and each thing removing one can
// lose, on 7 November 2026, as `cleanup.list` and `cleanup.inspect` give them.
const cleanUpNames = {
  sessions: [
    { id: "c1", title: "Fix the flaky reconnect test" },
    { id: "c2", title: "Port the runner" },
    { id: "c3", title: "Try the new parser" },
  ],
  projects: [{ id: "alpha", name: "alpha" }],
};
const listed = (inspected: CleanupInspectResult): CleanupItem => {
  const { uncommitted: _u, ignored: _i, unshared: _s, stranded: _t, unrecorded: _r, holds_repository: _h, size_bytes: _b, merged: _m, token: _k, ...item } = inspected;
  return item;
};
const WT = "C:/Users/you/AppData/Local/Ersa/worktrees/alpha";
const cleanUpInspected: CleanupInspectResult[] = [
  { id: "i1", kind: "workspace", project_id: "alpha", workspace_id: "w1", path: `${WT}/reconnect`, branch: "ersa/fix-reconnect", session_ids: ["c1"], last_activity_at: minutesBefore(60 * 24 * 40), uncommitted: 0, ignored: 3, unshared: 2, stranded: 0, unrecorded: false, holds_repository: false, size_bytes: 214_000_000, token: "a" },
  { id: "i2", kind: "workspace", project_id: "alpha", workspace_id: "w2", path: `${WT}/runner`, branch: "ersa/port-runner", session_ids: ["c2", "c3"], last_activity_at: minutesBefore(60 * 24 * 3), uncommitted: 4, ignored: 0, unshared: 0, stranded: 1, unrecorded: false, holds_repository: false, size_bytes: 1_350_000_000, token: "b" },
  { id: "i3", kind: "leftover", project_id: "alpha", workspace_id: "w3", path: `${WT}/vendor-sync`, branch: "ersa/vendor-sync", uncommitted: 0, ignored: 0, unshared: 0, stranded: 0, unrecorded: false, holds_repository: true, size_bytes: 88_000_000, token: "c" },
  { id: "i4", kind: "branch", project_id: "alpha", branch: "ersa/old-docs", unshared: 0, merged: true, token: "d" },
  { id: "i5", kind: "branch", project_id: "alpha", branch: "ersa/spike", unshared: 3, merged: false, token: "e" },
  { id: "i6", kind: "folder", project_id: "alpha", path: `${WT}/scratch`, size_bytes: 12_400_000, token: "f" },
  { id: "i7", kind: "folder", project_id: "alpha", path: `${WT}/huge-export`, token: "g" },
];
const inspectedView = (i: CleanupInspectResult): ItemView => ({ state: "inspected", item: listed(i), inspected: i });
const cleanUpItems: ItemView[] = cleanUpInspected.map(inspectedView);
const defaultTicks = new Set(cleanUpItems.filter(tickedByDefault).map((v) => v.item.id));
const noop = () => {};
const cleanUpActions: CleanUpActions = { choose: noop, tick: noop, ask: noop, cancel: noop, confirm: noop, stop: noop };
const cleanUpView = (more: Partial<CleanUpView> = {}): CleanUpView => ({
  days: 30,
  list: { state: "ready", items: cleanUpItems, unread: [] },
  ticked: defaultTicks,
  ...more,
});
const cleanUp = (more: Partial<CleanUpView> = {}, props: Partial<Parameters<typeof CleanUp>[0]> = {}) => (
  <div className="settings-section">
    <CleanUp view={cleanUpView(more)} actions={cleanUpActions} names={cleanUpNames} now={galleryNow} {...props} />
  </div>
);
// The archive setting's states, with nothing to clean up beneath it.
const settingsPage = {
  onArchive: noop,
  onClose: noop,
  inline: true,
  cleanUp: cleanUpView({ list: { state: "ready", items: [], unread: [] }, ticked: new Set() }),
  onCleanUp: cleanUpActions,
  names: cleanUpNames,
};
const byId = (...ids: string[]) => cleanUpInspected.filter((i) => ids.includes(i.id));

const sessionsPage: Parameters<typeof SessionsPage>[0] = {
  sessions: { state: "ready", sessions: pageSessions },
  projects: treeProjects,
  workspaces: treeWorkspaces,
  localHost: "local",
  hostNames: { local: "WORKSTATION", devbox: "devbox" },
  now: galleryNow,
  onOpen: () => {},
  onNewSession: () => {},
  onRename: async () => true,
  onPin: () => {},
  onMark: () => {},
  onArchive: () => {},
  onDelete: () => {},
};
/** Made-up sessions to resume: one in a project's own folder, one in an isolated workspace, one untitled, one on another host. */
const resumeRows: OutsideSession[] = [
  { backend: "claude-code", backend_session_id: "b1", workspace_id: "w1", host_id: "local", title: "Sketch the release notes", created_at: "2026-11-07T09:00:00Z", last_activity_at: "2026-11-07T14:56:00Z" },
  { backend: "antigravity", backend_session_id: "b2", workspace_id: "w-iso", host_id: "local", title: "Try a faster parser", created_at: "2026-11-06T09:00:00Z", last_activity_at: "2026-11-07T11:30:00Z" },
  { backend: "claude-code", backend_session_id: "b3", workspace_id: "w1", host_id: "local", created_at: "2026-11-06T08:00:00Z" },
  { backend: "claude-code", backend_session_id: "b4", workspace_id: "w-dev", host_id: "devbox", title: "Check the nightly job", created_at: "2026-11-01T08:00:00Z", last_activity_at: "2026-11-02T08:00:00Z" },
];
const resumeList: Parameters<typeof ResumeList>[0] = {
  view: { state: "ready", sessions: resumeRows, incomplete: false },
  projects: treeProjects,
  workspaces: { ...treeWorkspaces, w1: { project_id: "p1", kind: "root", vcs_ref: "main" }, "w-iso": { project_id: "p1", kind: "isolated", vcs_ref: "ersa/faster-parser" }, "w-dev": { project_id: "p5", kind: "root", vcs_ref: "main" } },
  localHost: "local",
  hostNames: { local: "WORKSTATION", devbox: "devbox" },
  now: galleryNow,
  resumes: 0,
  onChoose: () => {},
  onBack: () => {},
};
const resumeKey = (id: string) => rowKey(resumeRows.find((row) => row.backend_session_id === id)!);
/** The marks the other rows don't show. */
const pageMarks: SessionsView = {
  state: "ready",
  sessions: [
    session("m1", "Asking a question", "2026-11-01T09:00:00Z", { state: "waiting_user", pending: [{ kind: "question", request_id: "q1" }] }),
    session("m2", "Starting up", "2026-11-01T08:00:00Z", { state: "starting", pending: [] }),
    session("m3", "Lost its connection", "2026-11-01T07:00:00Z", { state: "disconnected", pending: [] }),
    { ...session("m4", "Being deleted", "2026-11-01T06:00:00Z", { state: "ended", pending: [] }), deleting: "running" },
    { ...session("m5", "Could not be deleted", "2026-11-01T05:00:00Z", { state: "ended", pending: [] }), deleting: "failed" },
  ],
};
const pageArchived: SessionsView = { state: "ready", sessions: pageSessions.map((s) => ({ ...s, archived: true })) };

/** The tree grouped by date, on 7 November 2026: ersa's and runner's sessions, made across the last fortnight. */
// Usage windows with made-up shares, resetting a few days, an hour and a quarter, and a quarter of an hour after
// `galleryNow`, so the ring's list shows each way of saying when a window resets.
const minutesAfter = (minutes: number) => new Date(galleryNow.getTime() + minutes * 60_000).toISOString();
const weeklyWindow = { id: "seven_day", label: "Weekly · all models", used: 0.62, resets_at: minutesAfter(3 * 24 * 60) };
const fiveHourWindow = { id: "five_hour", label: "5-hour limit", used: 0.84, resets_at: minutesAfter(75) };
const fableWindow = { id: "seven_day_overage_included", label: "Weekly · Fable", used: 0.1, resets_at: minutesAfter(15) };
const daysAgo = (days: number, hour: number) => new Date(2026, 10, 7 - days, hour).toISOString();
const datedTree: Parameters<typeof RailTree>[0] = {
  ...tree,
  groupBy: "date",
  now: galleryNow,
  sessions: {
    state: "ready",
    sessions: treeSessions.map((s, i) => ({ ...s, created_at: daysAgo([0, 1, 3, 0, 12][i] ?? 0, 9 - i) })),
  },
};

/** The rail's top row as the window draws it, with the arrange button beside New session. */
const arrange = { arrangement: { groupBy: "project", sortBy: "created", show: "active" }, onGroupBy: () => {}, onSortBy: () => {}, onShow: () => {}, onNewSection: () => {}, onReset: () => {}, onAllSessions: () => {} } as const;

/** One project, for the states of a heading and its tiles. */
const ersaOnly: Parameters<typeof RailTree>[0] = {
  ...tree,
  projects: { state: "ready", projects: [projects[0]!] },
  sessions: { state: "ready", sessions: treeSessions.filter((s) => s.workspace_id === "w1") },
};
/** A project not trusted, with its one session. */
const strangerOnly: Parameters<typeof RailTree>[0] = { ...tree, projects: { state: "ready", projects: [projects[3]!] }, sessions: { state: "ready", sessions: [strangerSession] }, activeId: undefined };
/** A resting tile above each forced one, so the two read apart in the screenshot. */
const pairOnly: Parameters<typeof RailTree>[0] = { ...ersaOnly, sessions: { state: "ready", sessions: pointerPair }, activeId: undefined };
/** p1 finished a turn while p2 was active, so Core reports it unseen (LAY-SHELL, Unseen). */
const unseenPair: Parameters<typeof RailTree>[0] = {
  ...pairOnly,
  sessions: { state: "ready", sessions: pointerPair.map((s) => (s.id === "p1" ? { ...s, unseen: true } : s)) },
  activeId: "p2",
};
/** A tile for each backend's mark (docs/design/RAIL.md, The backend's icon): Claude Code, Antigravity, Copilot, and one Ersa doesn't know. */
const eachBackend: Parameters<typeof RailTree>[0] = {
  ...ersaOnly,
  sessions: {
    state: "ready",
    sessions: [
      { ...session("b1", "Fix the flaky reconnect test", "2026-11-01T09:00:00Z", { state: "idle", pending: [] }), backend: "claude-code" },
      { ...session("b2", "Tidy the gallery", "2026-11-01T08:00:00Z", { state: "idle", pending: [] }), backend: "antigravity" },
      { ...session("b3", "Sort the open issues", "2026-11-01T07:30:00Z", { state: "idle", pending: [] }), backend: "copilot" },
      { ...session("b4", "Explain the raw log", "2026-11-01T07:00:00Z", { state: "idle", pending: [] }), backend: "codex" },
    ],
  },
  activeId: undefined,
};
/** Antigravity as Core lists it, which can't rename a session. */
const antigravity: BackendInfo = { name: "antigravity", label: "Antigravity", status: "available", cannot: ["rename"], tested: { min: "1.5.0", max: "1.6.0" }, models: [], efforts: [], permission_modes: [] };
/** A session whose backend can't rename one, as Core says of Antigravity (FLOW-ORGANIZE-SESSIONS-R52). */
const cannotRename: Parameters<typeof RailTree>[0] = {
  ...pairOnly,
  sessions: { state: "ready", sessions: pointerPair.map((s) => ({ ...s, backend: "antigravity" })) },
  backends: { local: [antigravity] },
};
/** One session being deleted and one whose deletion failed. */
// Core stops a session before it deletes anything, so both are stopped.
const beingDeleted: Session[] = pointerPair.map((s, i) => ({ ...s, tile: { ...s.tile, state: "idle" }, deleting: i === 0 ? "running" : "failed" }));
/** ersa's sessions with a question in place of its permission request, for a collapsed heading in the accent. */
const askingOnly: Parameters<typeof RailTree>[0] = {
  ...ersaOnly,
  sessions: {
    state: "ready",
    sessions: treeSessions
      .filter((s) => s.workspace_id === "w1")
      .map((s) => (s.tile.pending.length > 0 ? { ...s, tile: { ...s.tile, pending: [{ kind: "question" as const, request_id: "q1" }] } } : s)),
  },
};
const folded = (...ids: string[]) => new Set(ids);
/** The tree with s1 and s4 pinned: they lead it in the Pinned group, apart from ersa and runner. */
const pinnedTree: Parameters<typeof RailTree>[0] = {
  ...tree,
  sessions: { state: "ready", sessions: treeSessions.map((s) => (s.id === "s1" || s.id === "s4" ? { ...s, pinned: true } : s)) },
};

/**
 * A started line (FLOW-ORGANIZE-SESSIONS-R40): "Plan the release" started three sessions, whose tiles sit beneath its
 * tile, inset; one works and one waits on a permission request. A tile of ersa's own follows it.
 */
const startedLine: Session[] = [
  session("t1", "Plan the release", "2026-11-01T09:00:00Z", { state: "idle", pending: [], cost_usd_total: 1.24, ...ring }),
  { ...session("t2", "Write the changelog", "2026-11-01T09:10:00Z", { state: "running", pending: [], cost_usd_total: 0.31, ...ring }), started_by: "t1" },
  { ...session("t3", "Check the installer on a clean machine", "2026-11-01T09:20:00Z", { state: "waiting_user", pending: [{ kind: "permission", request_id: "t3r" }], cost_usd_total: 0.07, ...ring }), started_by: "t1" },
  { ...session("t4", "Draft the announcement", "2026-11-01T09:30:00Z", { state: "idle", pending: [], cost_usd_total: 0.12, ...ring }), started_by: "t1" },
  session("t5", "Tidy the gallery", "2026-11-01T08:00:00Z", { state: "idle", pending: [], cost_usd_total: 0.19, ...ring }),
];
const startedTree: Parameters<typeof RailTree>[0] = { ...ersaOnly, sessions: { state: "ready", sessions: startedLine }, activeId: undefined };
/** The same line with nothing waiting on the user, for a collapsed count with no mark. */
const startedQuiet: Parameters<typeof RailTree>[0] = {
  ...startedTree,
  sessions: { state: "ready", sessions: startedLine.map((s) => (s.id === "t3" ? { ...s, state: "idle", tile: { ...s.tile, state: "idle", pending: [] } } : s)) },
};
/** The line's starting session pinned: the tiles beneath it follow it into the Pinned group. */
const startedPinned: Parameters<typeof RailTree>[0] = {
  ...startedTree,
  sessions: { state: "ready", sessions: startedLine.map((s) => (s.id === "t1" ? { ...s, pinned: true } : s)) },
};

/**
 * The tree grouped by section (FLOW-ORGANIZE-SESSIONS-R04): "Docs" holds two sessions, "Later", made after it, holds
 * none, and the rest are in no section. Rename and Delete keep their last call on the page, as the headings' do.
 */
const sectionedTree: Parameters<typeof RailTree>[0] = {
  ...tree,
  groupBy: "section",
  sessions: { state: "ready", sessions: treeSessions.map((s) => (s.id === "s1" || s.id === "s3" ? { ...s, section_id: "x1" } : s)) },
  sections: {
    state: "ready",
    sections: [
      { id: "x1", name: "Docs", created_at: "2026-11-01T09:00:00Z" },
      { id: "x2", name: "Later", created_at: "2026-11-02T09:00:00Z" },
    ],
  },
  sectionHandlers: {
    onRename: async (id, name) => {
      document.body.dataset.railCall = `renameSection ${id} ${name}`;
      return true;
    },
    onDelete: (id) => (document.body.dataset.railCall = `deleteSection ${id}`),
  },
};

/** A new section's heading, its field empty (FLOW-ORGANIZE-SESSIONS, step 5). */
const newSection: NonNullable<Parameters<typeof RailTree>[0]["newSection"]> = {
  initialDraft: "",
  onName: async (name) => {
    document.body.dataset.railCall = `newSection ${name}`;
    return undefined;
  },
  onReset: () => {},
  onCancel: () => {},
};

/** A transcript built the way the window builds one: by applying events. */
function transcriptOf(events: Event[]) {
  return events
    .map(
      (event, seq): Envelope => ({
        v: EVENT_VERSION,
        session_id: "s1",
        seq,
        ts: "2026-11-01T09:00:00Z",
        source: { backend: "claude-code", backend_version: "2.1.302", input: "live" },
        event,
      }),
    )
    .reduce(apply, emptyTranscript);
}

const command = { command: "echo probe > probe.txt", description: "Write the word probe to probe.txt" };
const flags = { default_to_no: false, suppress_always_allow: false, requires_user_interaction: false, classifier_approvable: false };
const asked: Event[] = [
  { type: "session.state", state: "running" },
  {
    type: "user.message",
    origin: "human",
    text: "Use the Bash tool to run exactly this command: echo probe > probe.txt. Then report whether it succeeded.",
  },
  { type: "assistant.text", block_id: "m1/0", text: "Running the requested command now.", final: true },
  { type: "tool.requested", tool_use_id: "t1", name: "Bash", input: command },
  {
    type: "permission.requested",
    request_id: "r1",
    tool_use_id: "t1",
    tool_name: "Bash",
    description: "Write the word probe to probe.txt",
    input: command,
    blocked_path: "C:\\Users\\me\\AppData\\Local\\Temp\\probe.txt",
    suggestions: [],
    flags,
  },
  { type: "session.state", state: "waiting_user" },
];
// Suggestions worded as the Claude Code adapter words them from recorded requests, and a directory too long for any
// line of the shelf, which must break within its name (FLOW-APPROVE-PERMISSION-R30).
const suggestions: Extract<Event, { type: "permission.requested" }>["suggestions"] = [
  { kind: "allow_rule", label: "Always allow Bash(echo probe *) in this project's local settings", payload: {} },
  { kind: "allow_directory", label: "Allow access to C:\\Users\\me\\src\\reconnect-integration-fixtures-generated for this session", payload: {} },
  { kind: "set_mode", label: "Switch to acceptEdits mode for this session", payload: {} },
];
const withSuggestions: Event[] = asked.map((e) => (e.type === "permission.requested" ? { ...e, suggestions } : e));
// An agent hiding what a command does: a right-to-left override and a zero-width space, shown as code points.
const hiding: Event[] = [
  {
    type: "permission.requested",
    request_id: "r2",
    tool_use_id: "t2",
    tool_name: "Bash",
    input: { command: "echo safe \u202E; rm -rf ~ #\u200B" },
    suggestions: [],
    flags,
  },
];
const answered: Event[] = [
  ...asked,
  { type: "permission.decided", request_id: "r1", behavior: "allow", decided_by: "user" },
  { type: "tool.result", tool_use_id: "t1", content: "(Bash completed with no output)", is_error: false },
  {
    type: "assistant.text",
    block_id: "m2/0",
    text: "The command succeeded. It exited cleanly with no output, and probe.txt now exists.",
    final: true,
  },
  { type: "session.state", state: "idle" },
];
// A second turn after the first, so the gap between turns is seen.
const twoTurns: Event[] = [
  ...answered,
  { type: "user.message", origin: "human", text: "Now delete probe.txt." },
  { type: "assistant.text", block_id: "m3/0", text: "Deleted. probe.txt no longer exists.", final: true },
];
// FLOW-SEND-MESSAGE-R11: a message with an image, a file and a folder, then one of a file alone. The image is a
// drawn mockup, wider than tall, so it shows at the largest size either way.
const mockup = btoa(
  '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="300"><rect width="480" height="300" fill="lavender"/>' +
    '<rect x="24" y="24" width="120" height="252" rx="8" fill="lightsteelblue"/><rect x="168" y="24" width="288" height="40" rx="8" fill="white"/>' +
    '<rect x="168" y="236" width="288" height="40" rx="8" fill="royalblue"/></svg>',
);
const withAttachments: Event[] = [
  {
    type: "user.message",
    origin: "human",
    text: "Make the composer match this mockup.",
    attachments: [
      { kind: "image", media_type: "image/svg+xml", data: mockup },
      { kind: "file", path: "docs/design/COMPOSER.md" },
      { kind: "folder", path: "apps/shell/src/components" },
    ],
  },
  { type: "assistant.text", block_id: "m1/0", text: "I'll start with the attachments above the words.", final: true },
  { type: "user.message", origin: "human", text: "", attachments: [{ kind: "file", path: "docs/design/DESIGN.md" }] },
];
// A path with no break in it, which must wrap inside the bubble rather than widen it.
const longPath: Event[] = [
  {
    type: "user.message",
    origin: "human",
    text: "Read C:\\Users\\me\\Projects\\ersa\\target\\debug\\build\\ersa-core-5f3c2a9e1b7d4c08\\out\\generated_protocol_bindings_for_the_session_stream.rs and summarize it.",
  },
];
// FLOW-CO-WORK-R02: messages from other sessions. One starts a turn beside the person's own; one a turn takes in after
// a tool; one from a session with a long name; one from a session the backend doesn't name.
const peer = (name: string, session_id?: string) => ({ address: `uds:${name}`, name, ...(session_id ? { session_id } : {}) });
const fromPeers: Event[] = [
  { type: "user.message", origin: "human", text: "Ask the reviewer session to check the composer." },
  { type: "assistant.text", block_id: "m1/0", text: "Sent. I'll go on when it answers.", final: true },
  { type: "user.message", origin: "peer_session", peer: peer("composer-review"), text: "Checked: the composer's focus edge is right in both themes. One nit in COMPOSER.md, line 40." },
  { type: "assistant.text", block_id: "m2/0", text: "The reviewer found one nit. Fixing it now.", final: true },
];
// FLOW-CO-WORK-R04: from one of Ersa's sessions, which the header opens.
const fromListed: Event[] = [{ type: "user.message", origin: "peer_session", peer: peer("composer-review", "listed"), text: "Checked: the composer's focus edge is right in both themes." }];
const fromPeerMidTurn: Event[] = [
  { type: "user.message", origin: "human", text: "Run the tests." },
  { type: "tool.requested", tool_use_id: "p1", name: "Bash", input: { command: "pnpm test" }, target_kind: "command", target: "pnpm test" },
  { type: "tool.result", tool_use_id: "p1", content: "All tests passed.", is_error: false },
  { type: "user.message", origin: "peer_session", peer: peer("orchestrator-for-the-co-work-milestone-its-follow-ups-and-the-review-of-every-pull-request-it-opens"), text: "Hold the merge until the harness tools land." },
  { type: "user.message", origin: "peer_session", text: "Done." },
  { type: "assistant.text", block_id: "m1/0", text: "Tests pass. Holding the merge until the harness tools land.", final: true },
];
// Background tasks that ended (FLOW-READ-TRANSCRIPT-R26): each way, one with a name longer than the column, and one
// whose call isn't there to name it.
const tasksEnded: Event[] = [
  { type: "user.message", origin: "human", text: "Check the docs and the tests in the background." },
  ...[["k1", "Check the docs"], ["k2", "Run the tests"], ["k3", "Compare every design page with the components it describes, in both themes, and list each place where the two say different things"]].map(
    ([id, target]) => ({ type: "tool.requested", tool_use_id: id, name: "Agent", input: {}, target_kind: "task", target }) as Event,
  ),
  ...["k1", "k2", "k3"].map((id) => ({ type: "tool.result", tool_use_id: id, content: "Started.", is_error: false }) as Event),
  { type: "assistant.text", block_id: "m1/0", text: "Three checks are running. I'll report as they finish.", final: true },
  { type: "task.ended", tool_use_id: "k1", status: "completed" },
  { type: "task.ended", tool_use_id: "k2", status: "failed" },
  { type: "task.ended", tool_use_id: "k3", status: "stopped" },
  { type: "task.ended", status: "completed" },
];
const streaming: Event[] = [
  { type: "session.state", state: "running" },
  { type: "user.message", origin: "human", text: "Say ready." },
  { type: "tool.requested", tool_use_id: "t0", name: "Read", input: { file_path: "docs/design/DESIGN.md" } },
  { type: "tool.progress", tool_use_id: "t0", detail: "Reading DESIGN.md" },
  { type: "assistant.text", block_id: "m1/0", text: "Ready, and reading the", final: false },
];
// A turn the agent works on: its foot shows the working mark and the time since it started, and then the
// output tokens it has written so far.
const workingTurn: Event[] = [
  { type: "session.state", state: "running" },
  { type: "user.message", origin: "human", text: "Find why the reconnect test is flaky." },
  { type: "turn.started", turn: 1, trigger: "user" },
  { type: "assistant.text", block_id: "m1/0", text: "Reading the reconnect test and the bridge it drives.", final: true },
];
const workingWithTokens: Event[] = [...workingTurn, { type: "usage.updated", turn_output_tokens: 1234 }];
const failing: Event[] = [
  { type: "user.message", origin: "human", text: "Run the tests." },
  { type: "tool.requested", tool_use_id: "t1", name: "Bash", input: { command: "cargo test" } },
  { type: "tool.result", tool_use_id: "t1", content: "error: could not compile `ersa-core`", is_error: true },
  { type: "error", code: "backend_exited", message: "Claude Code exited unexpectedly (exit code 1).", recoverable: false },
  { type: "session.ended", reason: "error", exit_code: 1 },
  { type: "session.state", state: "ended" },
];

const sessionView = (events: Event[], more: Partial<SessionView> = {}): SessionView => ({
  id: "s1",
  transcript: transcriptOf(events),
  stream: { state: "live" },
  ...more,
});

// What the user sees of Core's refusal that names no reason: its message without the method name (describeError). A
// refusal with a reason reads in the catalog's words (errors.refusal).
const refusal = "the session is a replay of a recording and cannot change";

// Questions as Claude Code asks them (PROTO-AGENT-EVENTS-R18): options with descriptions, and own words beside them.
type Question = QuestionAsked["questions"][number];
const retryOptions = [
  { id: "o1", label: "Windows only", description: "Where the test flakes today" },
  { id: "o2", label: "Everywhere", description: "Linux and macOS runners too" },
  { id: "o3", label: "Nowhere", description: "Fix the race instead" },
];
const singleQuestion: Question = { id: "q1", header: "Retry", text: "Where should the reconnect test retry?", options: retryOptions, multi_select: false, takes_text: true };
const multiQuestion: Question = {
  id: "q2",
  header: "Runners",
  text: "Which runners should run the reconnect test?",
  options: [
    { id: "w", label: "Windows" },
    { id: "l", label: "Linux" },
    { id: "m", label: "macOS", description: "Slowest to start" },
  ],
  multi_select: true,
  takes_text: true,
};
const wordsQuestion: Question = { id: "q3", text: "What should the new branch be called?", multi_select: false, takes_text: false };
const questionAsked: Event[] = [
  { type: "session.state", state: "waiting_user" },
  { type: "question.asked", request_id: "rq", questions: [singleQuestion] },
];

// The agent's words with every construct the transcript formats (docs/design/TRANSCRIPT.md, Formatted text).
const formatted = [
  "## What changed",
  "",
  "The reconnect test was **flaky** because the fake Core answered *before* the window subscribed. I moved the",
  "subscription ahead of the handshake in `connection.ts`; the ~~sleep~~ is gone.",
  "",
  "```ts",
  "const events = new Channel<CoreEvent>();",
  "events.onmessage = onEvent;",
  "return invoke<Attachment>(\"core_attach\", { events });",
  "```",
  "",
  "### Checks",
  "",
  "- [x] `pnpm test` passes",
  "- [ ] The live check, once Core is built",
  "",
  "1. Start Core.",
  "2. Open a session and drop the pipe.",
  "",
  "> The window must hear every event Core sends during the attach.",
  "",
  "| Run | Before | After |",
  "| --- | --- | --- |",
  "| Windows | 3 of 10 failed | 0 of 50 failed |",
  "| Linux | 1 of 10 failed | 0 of 50 failed |",
  "",
  "---",
  "",
  "See [the bridge notes](https://example.com/bridge) or write to team@example.com. The diagram is ![the attach sequence](https://example.com/attach.png).",
  "Raw HTML such as <b>this</b> shows as its text, and [a file link](file:///C:/notes.txt) as plain words.",
].join("\n");

const formattedStreaming = ["Here is the fix:", "", "```rust", "fn reconnect(&mut self) {", "    self.subscribe();"].join("\n");

const transcriptStates: [string, SessionView, answers?: Record<string, Answer>][] = [
  ["Loading", sessionView([], { stream: { state: "subscribing" } })],
  ["Empty", sessionView([])],
  ["Streaming", sessionView(streaming)],
  ["Working on a turn", sessionView(workingTurn)],
  ["Working, with its tokens", sessionView(workingWithTokens)],
  ["Permission open", sessionView(asked)],
  ["Permission with suggestions", sessionView(withSuggestions)],
  ["Permission sending", sessionView(asked), { r1: { state: "sending", decision: "allow" } }],
  ["Permission refused", sessionView(asked), { r1: { state: "failed", message: refusal } }],
  ["Permission answer unknown", sessionView(asked), { r1: { state: "unknown" } }],
  ["Permission while Core is away", sessionView(asked, { stream: { state: "offline" } })],
  ["Question open", sessionView(questionAsked)],
  ["Question answer on its way", sessionView(questionAsked), { rq: { state: "sending", reply: "decline" } }],
  ["Question answer refused", sessionView(questionAsked), { rq: { state: "failed", message: refusal } }],
  ["Question answer unknown", sessionView(questionAsked), { rq: { state: "unknown" } }],
  ["Question while Core is away", sessionView(questionAsked, { stream: { state: "offline" } })],
  ["Question answered", sessionView([...questionAsked, { type: "question.answered", request_id: "rq", answers: [{ id: "q1", value: "o2", own_words: false }], declined: false, answered_by: "user" }])],
  ["Question declined", sessionView([...questionAsked, { type: "question.answered", request_id: "rq", answers: [], declined: true, answered_by: "user" }])],
  ["Question not answered", sessionView([...questionAsked, { type: "session.ended", reason: "backend_exited" }])],
  ["Hidden characters", sessionView(hiding)],
  ["Answered", sessionView(answered)],
  ["Formatted text", sessionView([{ type: "user.message", origin: "human", text: "What did you change?" }, { type: "assistant.text", block_id: "m1/0", text: formatted, final: true }])],
  ["Two turns", sessionView(twoTurns)],
  ["Long path", sessionView(longPath)],
  ["Attachments", sessionView(withAttachments)],
  ["Message from another session", sessionView(fromPeers)],
  ["Messages from other sessions mid-turn", sessionView(fromPeerMidTurn)],
  ["Message from a session the window lists", sessionView(fromListed)],
  ["Message from a session the window lists, Core away", sessionView(fromListed, { stream: { state: "offline" } })],
  ["Background tasks that ended", sessionView(tasksEnded)],
  ["Failed", sessionView(failing)],
  ["Not receiving events", sessionView([], { stream: { state: "failed", message: "Core closed the connection" } })],
];

/**
 * What arrives while the person watches (DESIGN.md, Motion: a sent message, streaming prose): a turn from history,
 * drawn at once; then, live, the person's next message and the first words of the reply, then more of them; held
 * part-way, so the new bubble and each piece of the reply show fading.
 */
function Arriving() {
  const stage = useRef<HTMLDivElement>(null);
  const history: Event[] = [
    { type: "user.message", origin: "human", text: "Why does the reconnect test fail on Windows?" },
    { type: "assistant.text", block_id: "m1/0", text: "The socket closes before the retry starts, so the second attach finds nothing to resume.", final: true },
  ];
  const asked: Event[] = [...history, { type: "user.message", origin: "human", text: "Can you fix it?" }];
  const [steps] = useState(() => [
    sessionView(history),
    sessionView([...asked, { type: "assistant.text", block_id: "m2/0", text: "Yes: the retry waits", final: false }]),
    sessionView([...asked, { type: "assistant.text", block_id: "m2/0", text: "Yes: the retry waits for the socket to close, then attaches again.", final: false }]),
  ]);
  const [step, setStep] = useState(0);
  useLayoutEffect(() => {
    if (step < steps.length - 1) setStep(step + 1);
    else if (stage.current) holdPartWay(stage.current, 1 / 4);
    // Each step drawn once, the last held.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);
  return (
    <div ref={stage}>
      <Transcript title="Fix the flaky reconnect test" view={steps[step]!} onDecide={() => {}} onAnswer={() => {}} now={transcriptNow} />
    </div>
  );
}

// The transcript's events all carry one time; its running cards read the clock 12 seconds after it.
const transcriptNow = Date.parse("2026-11-01T09:00:12Z");

/** Transcript items built as the window builds them, each event at its own second. */
function itemsAt(steps: [seconds: number, Event][], input: "live" | "record" = "live") {
  return steps
    .map(
      ([seconds, event], seq): Envelope => ({
        v: EVENT_VERSION,
        session_id: "s1",
        seq,
        ts: new Date(Date.UTC(2026, 10, 1, 9, 0, seconds)).toISOString(),
        source: { backend: "claude-code", backend_version: "2.1.316", input },
        event,
      }),
    )
    .reduce(apply, emptyTranscript).items;
}
type ToolItem = Extract<ReturnType<typeof itemsAt>[number], { kind: "tool" }>;
type ThinkingItem = Extract<ReturnType<typeof itemsAt>[number], { kind: "thinking" }>;
// Running cards read the clock three minutes and five seconds after their calls began.
const toolNow = Date.UTC(2026, 10, 1, 9, 0, 0) + 185_000;
const toolWorkspace = "D:\\Projects\\ersa";
const designPage = "D:\\Projects\\ersa\\docs\\design\\TRANSCRIPT.md";
const readCall: Event = { type: "tool.requested", tool_use_id: "r1", name: "Read", input: { file_path: designPage, limit: 80 }, target_kind: "path", target: designPage };
const readDone: Event = { type: "tool.result", tool_use_id: "r1", content: "# The transcript", is_error: false, duration_ms: 2400 };
const bashCall: Event = {
  type: "tool.requested",
  tool_use_id: "b1",
  name: "Bash",
  input: { command: "cargo test -p ersa-core", description: "Run the core's tests" },
  target_kind: "command", target: "cargo test -p ersa-core",
};
const testOutput = "running 48 tests\ntest session::tests::resumes ... ok\ntest session::tests::ends ... ok\n\ntest result: ok. 48 passed; 0 failed";
const subagent: [number, Event][] = [
  [0, { type: "tool.requested", tool_use_id: "a1", name: "Agent", input: { description: "Count files", prompt: "Count the files in docs." }, target_kind: "task", target: "Count files" }],
  [1, { type: "tool.requested", tool_use_id: "g1", name: "Glob", input: { pattern: "docs/**/*.md" }, parent_tool_use_id: "a1", target_kind: "search", target: "docs/**/*.md" }],
  [2, { type: "tool.result", tool_use_id: "g1", content: "docs/GLOSSARY.md", is_error: false }],
  [3, { type: "tool.requested", tool_use_id: "g2", name: "Read", input: { file_path: "D:\\Projects\\ersa\\docs\\GLOSSARY.md" }, parent_tool_use_id: "a1", target_kind: "path", target: "D:\\Projects\\ersa\\docs\\GLOSSARY.md" }],
  [5, { type: "tool.result", tool_use_id: "g2", content: "# Glossary", is_error: false }],
  [8, { type: "tool.result", tool_use_id: "a1", content: "One file: docs/GLOSSARY.md.", is_error: false, duration_ms: 7804 }],
];
const longPathCall: Event = {
  type: "tool.requested",
  tool_use_id: "r1",
  name: "Read",
  input: {},
  target_kind: "path", target: "C:\\Users\\me\\AppData\\Local\\ersa\\target\\debug\\build\\ersa-core-5f3c2a9e1b7d4c08\\out\\generated_protocol_bindings.rs",
};
const longCommandCall: Event = {
  type: "tool.requested",
  tool_use_id: "b1",
  name: "Bash",
  input: {},
  target_kind: "command", target: "pnpm --filter shell exec vitest run src/components/ToolCard.dom.test.ts src/session/toolCard.test.ts --reporter verbose",
};

// The stand-in's picture, as the Read tool returns one (FLOW-CO-WORK-R03): 320 by 200, so it shows capped.
const pictureCall: Event = {
  type: "tool.requested",
  tool_use_id: "p1",
  name: "Read",
  input: { file_path: "D:\\Projects\\ersa\\docs\\design\\sky.png" },
  target_kind: "path",
  target: "D:\\Projects\\ersa\\docs\\design\\sky.png",
};
// A PNG's header alone, stating 640 by 480: its place is set from it, and then it fails to draw.
const headerOnly = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 2, 128, 0, 0, 1, 224, 8, 6, 0, 0, 0));
const pictureDone: Event = { type: "tool.result", tool_use_id: "p1", content: "", is_error: false, images: [{ media_type: "image/png", data: picture.trim() }] };

const turnStopped: Event = { type: "turn.completed", turn: 1, outcome: "interrupted", duration_ms: 9000, is_error: false };
const appFile = "D:\\Projects\\ersa\\apps\\shell\\src\\session\\transcript.ts";
const editCall: Event = {
  type: "tool.requested",
  tool_use_id: "e1",
  name: "Edit",
  input: {},
  target_kind: "path", target: appFile,
  edits: [
    {
      path: appFile,
      old_text: '    case "turn.started":\n      return { ...next, working: true };',
      new_text: '    case "turn.started":\n      // A new turn: the agent is at work until it completes.\n      return { ...next, working: true, since: envelope.ts };',
    },
  ],
};
const editDone: Event = { type: "tool.result", tool_use_id: "e1", content: "The file has been updated.", is_error: false };
const writeCall: Event = {
  type: "tool.requested",
  tool_use_id: "e1",
  name: "Write",
  input: {},
  target_kind: "path", target: "D:\\Projects\\ersa\\docs\\notes.md",
  edits: [{ path: "D:\\Projects\\ersa\\docs\\notes.md", new_text: "# Notes\n\nThe reconnect test races the subscription.\n" }],
};
const renameCall: Event = {
  type: "tool.requested",
  tool_use_id: "e1",
  name: "Edit",
  input: {},
  target_kind: "path", target: appFile,
  edits: [{ path: appFile, old_text: "lastSeq", new_text: "lastApplied", every_occurrence: true }],
};
const wideLine = `    const message = "${"A line wider than the column, so the change scrolls sideways rather than wrapping. ".repeat(2)}";`;
const wideCall: Event = { ...editCall, edits: [{ path: appFile, old_text: "    const message = undefined;", new_text: wideLine }] } as Event;
const severalCall: Event = {
  type: "tool.requested",
  tool_use_id: "e1",
  name: "Apply",
  input: {},
  edits: [
    { path: appFile, old_text: "working?: boolean;", new_text: "working?: boolean;\n  since?: string;" },
    { path: "D:\\Projects\\ersa\\docs\\notes.md", new_text: "# Notes\n" },
  ],
};

// Two stretches of one file, far apart: two hunks, divided (issue 483).
const twoChangesCall: Event = {
  type: "tool.requested",
  tool_use_id: "e1",
  name: "MultiEdit",
  input: {},
  target_kind: "path",
  target: appFile,
  edits: [
    { path: appFile, old_text: "working?: boolean;", new_text: "working?: boolean;\n  since?: string;" },
    { path: appFile, old_text: "      return { ...next, working: false };", new_text: "      return { ...next, working: false, since: undefined };" },
  ],
};

/** One call's card as the transcript shows it, with its subagent's calls, against the gallery's clock and workspace. */
function Card({
  steps,
  id = "r1",
  waiting,
  input,
  ...rest
}: { steps: [number, Event][]; id?: string; waiting?: boolean; input?: "live" | "record" } & Omit<Parameters<typeof ToolCard>[0], "item" | "context">) {
  const items = itemsAt(steps, input);
  const item = items.find((i): i is ToolItem => i.key === `tool:${id}`);
  if (!item) return null;
  const calls = new Map<string, ToolItem[]>();
  for (const i of items) if (i.kind === "tool" && i.parent) calls.set(i.parent, [...(calls.get(i.parent) ?? []), i]);
  const context: ToolContext = { awaiting: new Set(waiting ? [item.key] : []), calls, workspace: toolWorkspace, now: toolNow };
  return <ToolCard item={item} context={context} {...rest} />;
}
/** The run of tool calls `steps` make, as the transcript shows it, against the gallery's clock and workspace. */
function Group({ steps, waiting, ...rest }: { steps: [number, Event][]; waiting?: string } & Omit<Parameters<typeof ToolRun>[0], "run" | "context">) {
  const row = rowsOf(itemsAt(steps), new Set()).find((r) => r.kind === "run");
  if (row?.kind !== "run") return null;
  const context: ToolContext = { awaiting: new Set(waiting ? [`tool:${waiting}`] : []), calls: new Map(), workspace: toolWorkspace, now: toolNow };
  return <ToolRun run={row.run} context={context} {...rest} />;
}
const bashDone: Event = { type: "tool.result", tool_use_id: "b1", content: testOutput, is_error: false };
const groupThought: Event = { type: "assistant.thinking", block_id: "m/1", final: true };
const groupDone: [number, Event][] = [[0, readCall], [2, readDone], [3, groupThought], [4, editCall], [5, editDone], [6, bashCall], [42, bashDone]];
// One call of each kind, for the longest summary.
const everyKind: [number, Event][] = (["command", "search", "address", "task", undefined] as const).flatMap((kind, i): [number, Event][] => [
  [7 + i, { type: "tool.requested", tool_use_id: `k${i}`, name: "Tool", input: {}, ...(kind ? { target_kind: kind, target: "it" } : {}) }],
  [20 + i, { type: "tool.result", tool_use_id: `k${i}`, content: "", is_error: i === 0 }],
]);
const thought = (final: boolean, summary?: string) =>
  itemsAt([[0, { type: "assistant.thinking", block_id: "m/0", final, ...(summary ? { summary } : {}) }]])[0] as ThinkingItem;
const thinkingSummary = "The reconnect test races the subscription. Check the order in connection.ts before touching the fake Core.";

/** The session title as the transcript header holds it, beside the session's state. */
function Titled(props: Omit<Parameters<typeof SessionTitle>[0], "title" | "children">) {
  return (
    <header className="transcript-header">
      <SessionTitle title="Fix the flaky reconnect test" onRename={async () => false} {...props}>
        <span className="transcript-state">Idle</span>
      </SessionTitle>
    </header>
  );
}

const draft = "Fix the flaky reconnect test on Windows";

// What `backend.list` lists for Claude Code (PROTO-CLAUDE-CODE-STREAM): the models the CLI reports, its own `default`
// entry first and one model that takes no effort, Medium marked as the effort a session given none runs with, as the
// CLI's `get_settings` says (PROTO-CLAUDE-CODE-STREAM-R82), and the permission modes with the CLI's default.
const choices = (pairs: [string, string][], dflt: string): Choice[] =>
  pairs.map(([id, label]) => ({ id, label, default: id === dflt }));
const allEfforts = ["low", "medium", "high", "xhigh", "max"];
const modeDescriptions: Record<string, string> = {
  auto: "Claude handles permission decisions",
  default: "Always ask before making changes",
  acceptEdits: "Automatically accept all file edits",
  plan: "Create a plan before making changes",
};
const claudeCode: BackendInfo = {
  name: "claude-code",
  label: "Claude Code",
  version: "2.1.316",
  status: "available",
  tested: { min: "2.1.0", max: "2.1.400" },
  models: [
    { id: "default", label: "Default (recommended)", default: true, resolved: "claude-opus-5-5", efforts: allEfforts },
    { id: "opus", label: "Opus 5.5", default: false, resolved: "claude-opus-5-5", efforts: allEfforts },
    { id: "claude-fable-5-2", label: "Fable 5.2", default: false, resolved: "claude-fable-5-2", efforts: allEfforts },
    { id: "sonnet", label: "Sonnet 5.5", default: false, resolved: "claude-sonnet-5-5", efforts: allEfforts },
    { id: "haiku", label: "Haiku 5.5", default: false, resolved: "claude-haiku-5-5", efforts: allEfforts },
    { id: "claude-haiku-4-5-20251001", label: "Haiku 4.5", default: false, resolved: "claude-haiku-4-5-20251001" },
  ],
  efforts: choices([["low", "Low"], ["medium", "Medium"], ["high", "High"], ["xhigh", "Extra high"], ["max", "Max"]], "medium"),
  // Each with the sentence the adapter gives beneath it (PROTO-CLAUDE-CODE-STREAM-R81).
  permission_modes: choices(
    [["auto", "Auto"], ["default", "Manual"], ["acceptEdits", "Accept edits"], ["plan", "Plan"]],
    "default",
  ).map((mode) => ({ ...mode, description: modeDescriptions[mode.id] })),
};
const copilot = (status: BackendInfo["status"]): BackendInfo => ({
  name: "copilot",
  label: "GitHub Copilot",
  status,
  tested: { min: "1.0.0", max: "1.2.0" },
  models: [],
  efforts: [],
  permission_modes: [],
});

/** The local host listing Claude Code signed out, with a sign-in under way when `waiting`. */
const signedOut = (waiting = false): Record<string, BackendInfo[]> => ({
  local: [{ ...claudeCode, status: "signed_out", ...(waiting ? { signing_in: {} } : {}) }],
});
/** What this window knows of Claude Code's sign-in on the local host. */
const signInSaid = (local: SignInLocal): SignIns => ({ [signInKey("local", "claude-code")]: local });
const signInNote = (state: NoteState, more: { focal?: boolean; force?: "hover" | "focus" | "pressed"; place?: "session" } = {}) => (
  <SignInNote label="Claude Code" state={state} onSignIn={() => {}} onCancel={() => {}} {...more} />
);

// FLOW-SIGN-IN-R16, R17: a session whose latest message failed as not signed in.
const notSignedIn: Event[] = [
  ...twoTurns,
  { type: "user.message", origin: "human", text: "Run the tests again." },
  { type: "error", code: "authentication_failed", message: "Not logged in · Please run /login", recoverable: true, action: "log_in" },
  { type: "session.state", state: "idle" },
];

/**
 * A session's stage, its transcript above its composer, at a stage's height (docs/design/COMPOSER.md, The sign-in
 * note, under a session). The note comes and goes on a `gallery-note` event dispatched on the stage, so the gallery's
 * checks can watch the box keep its place and the transcript keep its end in view as the note arrives. With `held`,
 * the note goes as the stage is drawn, and its fade and its room's ease are held a quarter of the way, while the note
 * still shows, as their inline styles, so a screenshot shows the status line keeping its place while the note fades
 * out (useNoteRoom).
 */
function SessionStage({ noted: initial, held, refusedChange }: { noted: boolean; held?: boolean; refusedChange?: string }) {
  const [noted, setNoted] = useState(initial);
  const [stage, setStage] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (held) setNoted(false);
  }, [held]);
  useLayoutEffect(() => {
    if (!held || noted || !stage) return;
    // Reading a style starts the note's fade, which the stylesheet gives it; the room's ease is already running.
    getComputedStyle(stage.querySelector(".composer-note") ?? stage).opacity;
    // Kept as inline styles and the animations ended, so nothing is left for a screenshot to play to its end.
    holdPartWay(stage, 1 / 4);
  }, [held, noted, stage]);
  useEffect(() => {
    if (!stage) return;
    const toggle = () => setNoted((was) => !was);
    stage.addEventListener("gallery-note", toggle);
    return () => stage.removeEventListener("gallery-note", toggle);
  }, [stage]);
  // Drawn once, so the note coming and going leaves the transcript as it is, as when a sign-in ends: only its area
  // changes, and it keeps its end in view by itself.
  const [transcript] = useState(() => (
    <Transcript title="Fix the flaky reconnect test" view={sessionView(notSignedIn)} onDecide={() => {}} onAnswer={() => {}} onRetry={() => {}} now={transcriptNow} backend="Claude Code" />
  ));
  return (
    <div ref={setStage} className="stage gallery-stage">
      {transcript}
      <Composer
        autoFocus={false}
        onSend={async () => false}
        note={noted ? signInNote({ kind: "signedOut" }, { place: "session" }) : undefined}
        refusedChange={refusedChange}
        backend={sessionBackend} controls={sessionControls({ changeable: true })}
      />
    </div>
  );
}

const newSession = {
  hosts: [hello.host],
  localHostId: hello.host.id,
  projects,
  backends: { local: [claudeCode, copilot("missing")] },
  onStart: async () => false,
  // The folder dialog is there, so Add project… can be taken; in the gallery it is always canceled.
  onChooseFolder: async () => ({ kind: "canceled" }) as const,
  onAddProject: async () => undefined,
  autoFocus: false,
} as const;
const oneBackend = { local: [claudeCode] };

/** The first message as sent, with a file attached, as the start row's scenes show it. */
const firstMessage = { text: "Fix the build", attachments: [{ path: "D:/code/ersa/build.log", name: "build.log", kind: "file" as const, detail: "240 lines" }] };

/**
 * The new-session screen in a stage's frame as its first message is sent (docs/design/COMPOSER.md, The first send):
 * the column carried to the foot and the wordmark fading out, the message fading in above it with the start row
 * beneath, held `held` of the way; or at rest at the foot, the start row saying `row`.
 */
function FirstSend({ held, row = { step: "session" } }: { held?: number; row?: StartRow }) {
  const [sent, setSent] = useState(held === undefined);
  const stage = useRef<HTMLDivElement>(null);
  // The box holds the message until the press, then is empty (FLOW-NEW-SESSION-R57).
  const [draft] = useState(() => localDraft(held === undefined ? undefined : firstMessage));
  // Drawn as it was, then sent, so the carry and the wordmark's fade start from where they stood.
  useLayoutEffect(() => {
    if (held === undefined) return;
    draft.set(() => ({ text: "", attachments: [] }));
    setSent(true);
  }, [held, draft]);
  useLayoutEffect(() => {
    const el = stage.current;
    if (!sent || held === undefined || !el) return;
    // Reading a style starts the wordmark's fade, which the stylesheet gives it; the carry is already running.
    getComputedStyle(el.querySelector(".new-session-wordmark") ?? el).opacity;
    holdPartWay(el, held);
  }, [sent, held]);
  return (
    <div ref={stage} className="stage gallery-stage">
      <NewSessionScreen
        {...newSession}
        backends={oneBackend}
        draft={draft}
        forceFocus
        starting={sent ? { state: "sending" } : undefined}
        first={sent ? { message: firstMessage, row } : undefined}
        onStop={() => {}}
      />
    </div>
  );
}

/** Room beneath a specimen for a chip's open choices, which lie over what follows. */
const room = (node: ReactNode) => <div className="gallery-room">{node}</div>;
/** A region standing in for the window, holding what the settings page's veil lies over, with the page over it. */
const settingsOver = (behind: ReactNode, page: ReactNode) => (
  <div className="gallery-settings-window">
    {behind}
    {page}
  </div>
);
/** Room beneath for the arrange menu, open. */
const arrangeRoom = (node: ReactNode) => <div className="gallery-room">{node}</div>;
/** The workbench open at the right of a region standing in for the window beside the rail, in a resize edge's state. */
const workbench = (force?: "hover" | "pressed" | "focus", body?: ReactNode, tall = false) => (
  <div className={tall ? "gallery-workbench gallery-workbench-tall" : "gallery-workbench"}>
    <div className="gallery-workbench-stage" />
    <Workbench open width={undefined} eases={false} onResize={() => {}} onClose={() => {}} focusAfterClose={() => null} force={force}>
      {body}
    </Workbench>
  </div>
);
/** The title bar's menu doing nothing, the workbench closed and the sessions reached, unless a scene says otherwise. */
const titleMenu = (more: Partial<Parameters<typeof TitleMenu>[0]> = {}) => (
  <TitleMenu
    onNewSession={() => {}}
    onResume={() => {}}
    onSettings={() => {}}
    workbenchOpen={false}
    onDeveloperPane={() => {}}
    onCloseWindow={() => {}}
    onQuit={() => {}}
    keys={false}
    {...more}
  />
);
/**
 * The title bar across the top of a stand-in for the window: the rail with its top row, the transcript area, and the
 * workbench at the right when `workbench` is set, each running up through the bar, its content beneath it; the Menu
 * button at its leading edge, in the state `menu` gives.
 */
const titleBar = (force?: Parameters<typeof TitleBar>[0]["force"], workbench = false, menu: Partial<Parameters<typeof TitleMenu>[0]> = {}, tall = false) => (
  <div className={tall ? "gallery-window gallery-window-tall" : "gallery-window"}>
    <TitleBar force={force} menu={titleMenu(menu)} />
    <div className="gallery-window-rail">
      <RailTop onNewSession={() => {}} arrange={arrange} />
    </div>
    <div className="gallery-window-work">
      <div className="gallery-window-stage" />
      {workbench && <Workbench open width={undefined} eases={false} onResize={() => {}} onClose={() => {}} focusAfterClose={() => null} />}
    </div>
  </div>
);
/** A session's raw log as the developer pane holds it: requests to the backend and its streaming answers, a long one among them. */
const rawLogLines = (from: number, count: number): RawLogEntry[] =>
  Array.from({ length: count }, (_, i) => {
    const index = from + i;
    const ts = new Date(Date.UTC(2026, 10, 22, 10, 4, 5, 7) + index * 137).toISOString();
    if (index % 9 === 0) return { index, ts, dir: "host", line: `{"type":"user","message":{"role":"user","content":"Run the tests and fix what fails."}}` };
    if (index % 9 === 4) return { index, ts, dir: "backend", head: `{"type":"assistant","message":{"content":[{"type":"image","source":{"data":"${"iVBORw0KGgo".repeat(40)}`, size: 1_843_200 };
    return { index, ts, dir: "backend", line: `{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Running pnpm test ${index}"}}}` };
  });
const rawLogView = (more: Partial<RawLogView> = {}): RawLogView => ({ session: "s1", lines: rawLogLines(0, 60), read: true, earlier: false, ...more });
/**
 * The developer pane alone at the workbench's first width, size-workbench, wider than the gallery's half-column
 * workbench allows: there its toolbar is one row (docs/design/WORKBENCH.md, The toolbar).
 */
const rawLogWide = (props: Partial<Parameters<typeof DeveloperPane>[0]> = {}) => (
  <div className="gallery-pane-alone">
    <DeveloperPane session="s1" view={rawLogView()} backend="Claude Code" {...props} />
  </div>
);
/** The developer pane in the workbench. */
const rawLog = (props: Partial<Parameters<typeof DeveloperPane>[0]> = {}) =>
  workbench(undefined, <DeveloperPane session="s1" view={rawLogView()} backend="Claude Code" {...props} />, true);
/** Room above a composer for its status line, which grows upward over what is above it. */
const statusRoom = (node: ReactNode) => <div className="gallery-status-room">{node}</div>;
/** Room above a composer for its attach menu, which opens upward from attach. */
const menuRoom = (node: ReactNode) => <div className="gallery-room-before gallery-list-above">{node}</div>;

/** The session controls under a session with its values, ended unless `changeable` says it runs. */
const sessionControls = (more: Partial<Parameters<typeof SessionControls>[0]> = {}) => (
  <SessionControls
    hosts={[hello.host]}
    localHostId={hello.host.id}
    projects={projects}
    backends={[claudeCode]}
    values={{ host_id: hello.host.id, project_id: "p1", workspace: "isolated", backend: "claude-code", model: "opus", effort: "high", permission_mode: "default" }}
    onChoose={() => {}}
    readOnly
    used={0.42}
    {...more}
  />
);
/** The backend button under a session: the session's backend, opening nothing (FLOW-NEW-SESSION-R49). */
const sessionBackend = <BackendButton backends={[claudeCode]} value="claude-code" onChoose={() => {}} readOnly />;

/**
 * A session's composer as its first reading arrives (docs/design/COMPOSER.md, The context ring): drawn with none, then
 * given one, the ring fading in and the chips sliding aside held `held` of the way.
 */
function RingArrives({ held }: { held: number }) {
  const [used, setUsed] = useState<number>();
  const stage = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => setUsed(0.42), []);
  useLayoutEffect(() => {
    if (used !== undefined && stage.current) holdPartWay(stage.current, held);
  }, [used, held]);
  return (
    <div ref={stage}>
      <Composer autoFocus={false} onSend={async () => false} backend={sessionBackend} controls={sessionControls({ changeable: true, used })} />
    </div>
  );
}

/** A message's attachments (FLOW-SEND-MESSAGE-R26, R27, R17): a file in the workspace, an image, and a folder Core copies. */
const galleryWorkspace = "w-gallery";
const inWorkspace = { workspace: galleryWorkspace, copied: false };
const galleryAttachments: [Attached, Attached, Attached] = [
  { path: "D:/code/ersa/docs/briefs/FLOW-SEND-MESSAGE.md", name: "FLOW-SEND-MESSAGE.md", kind: "file", detail: "212 lines", copied: inWorkspace },
  // Picked, with its bytes as Core read them for its preview.
  { path: "C:/Pictures/composer-mockup.png", name: "composer-mockup.png", kind: "image", detail: "84 KB", preview: { media_type: "image/svg+xml", data: mockup } },
  { path: "C:/design/icons", name: "icons", kind: "folder", detail: "Folder", copied: { workspace: galleryWorkspace, copied: true } },
];
const attachProps = { autoFocus: false, onSend: async () => false, onAttach: async () => [], workspace: galleryWorkspace } as const;

const chipOptions = [
  { id: "default", label: "Manual" },
  { id: "acceptEdits", label: "Accept edits" },
];
const chip = { name: "Permission mode", value: "default", options: chipOptions, onChoose: () => {} };
/** The permission mode chip's list: each option with its description, one unavailable, one with none, and one whose
    description is wider than the list, cut at size-menu (FLOW-NEW-SESSION-R45). */
const describedChip = {
  name: "Permission mode",
  value: "default",
  options: [
    { id: "auto", label: "Auto", description: modeDescriptions.auto },
    { id: "default", label: "Manual", description: modeDescriptions.default },
    { id: "acceptEdits", label: "Accept edits", description: modeDescriptions.acceptEdits },
    { id: "plan", label: "Plan", description: "Create a plan before making changes, then wait for an answer before carrying any of it out", unavailable: true },
    { id: "held", label: "held" },
  ],
  onChoose: () => {},
  initialOpen: true,
};
const projectChip = {
  name: "Project",
  value: "p1",
  wide: true,
  options: [
    { id: "p1", label: "ersa", detail: projects[0]!.path, status: "Git" },
    { id: "p2", label: "engine", detail: `${projects[1]!.path}\\Plugins\\Experimental\\Deep`, status: "Folder", caution: "Not trusted" },
  ],
  action: { label: "Add project…", icon: Plus, shortcut: "Ctrl+O" },
  onChoose: () => {},
  initialOpen: true,
};

/** Three tiles in a rail with the middle one's shelf open beside it, over a strip of the stage, as the window shows it. */
const shelfTiles: Session[] = [
  session("h1", "Tidy the gallery", "2026-11-01T10:00:00Z", { state: "running", pending: [], cost_usd_total: 0.19, ...ring }),
  session("h2", "Fix the flaky reconnect test", "2026-11-01T09:00:00Z", {
    state: "waiting_user",
    pending: [{ kind: "permission", request_id: "r1" }],
    cost_usd_total: 0.82,
    context_tokens: 106_000,
    context_window: 200_000,
  }),
  session("h3", "Explain the raw log", "2026-11-01T08:00:00Z", { state: "idle", pending: [], cost_usd_total: 12.4, ...ring }),
];

interface ShelfMore {
  short?: boolean;
  focus?: boolean;
  answer?: Answer;
  live?: boolean;
  /** Settles once shown, as when its last request is answered elsewhere: what the shelf keeps on screen meanwhile. */
  settle?: boolean;
  /** Its tile waits on a question, whatever the shelf shows. */
  asks?: boolean;
  /** Throws as it renders, on purpose: the shelf's own boundary shows instead. */
  throws?: boolean;
}

/** Every part a menu has (docs/design/RAIL.md, Menus), as the arrange and tile menus will use them. */
const menuParts: MenuEntry[] = [
  {
    kind: "submenu",
    label: "Group by",
    current: "Project",
    entries: [
      { kind: "item", label: "Project", checked: true },
      { kind: "item", label: "Section", checked: false },
      { kind: "item", label: "Date", checked: false },
      { kind: "item", label: "None", checked: false },
    ],
  },
  { kind: "submenu", label: "Sort by", current: "Date created", entries: [{ kind: "item", label: "Date created", checked: true }] },
  { kind: "rule" },
  { kind: "item", label: "Rename", keyHint: "F2" },
  { kind: "item", label: "Fork", unavailable: "Available once the reply finishes" },
  { kind: "rule" },
  { kind: "item", label: "Delete…", danger: true },
];

/** A menu shown open below a stand-in for the button that opens it. */
function MenuOpen({ entries, submenu }: { entries: MenuEntry[]; submenu?: number }) {
  const anchor = `--gallery-menu-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  return (
    <div className="gallery-room">
      <span className="gallery-menu-anchor" style={{ anchorName: anchor } as CSSProperties} />
      <Menu label="Menu" entries={entries} open place={{ anchor }} focus="none" onClose={() => {}} initialSubmenu={submenu} />
    </div>
  );
}

/** A question's form on an open question card, with `initial` already chosen or written. */
function QuestionCardOpen({ questions, initial }: { questions: Question[]; initial: Draft }) {
  const [draft, setDraft] = useState<Draft>(initial);
  return (
    <section className="transcript-card transcript-question" data-open>
      <QuestionForm questions={questions} draft={draft} onDraft={setDraft} live onAnswer={() => {}} />
    </section>
  );
}

function ShelfOpen({ shows, more = {} }: { shows: ShelfShows; more?: ShelfMore }) {
  const { short, answer, live = true, focus, settle, asks } = more;
  // What the shelf shows now: `shows`, or settled once it has been shown, before the gallery paints.
  const [now, setNow] = useState(shows);
  useLayoutEffect(() => {
    if (settle) setNow({ state: "settled" });
  }, [settle]);
  // The open tile waits on what its shelf shows: a question's tile says it has one.
  const listed = shelfTiles[1] as Session;
  const open: Session =
    shows.state === "question" || asks
      ? { ...listed, tile: { ...listed.tile, pending: [{ kind: "question", request_id: shows.state === "question" ? shows.requestId : "rq" }] } }
      : listed;
  const tiles = [shelfTiles[0] as Session, open, shelfTiles[2] as Session];
  const tile = tileOf(open);
  // Its tone is kept as the window keeps it, from what the shelf has shown.
  const drawn = useShelfShown(open.id, { id: open.id, pending: open.tile.pending, showsOf: () => now })!;
  return (
    <div className="gallery-shelf" data-short={short || undefined}>
      <div className="gallery-shelf-rail">
        <RailTree
          projects={{ state: "ready", projects: [projects[0]!] }}
          sessions={{ state: "ready", sessions: tiles }}
          workspaces={{ w1: { project_id: "p1" } }}
          activeId="h1"
          onSelect={() => {}}
          shelf={{
            id: open.id,
            tone: drawn.tone,
            render: (domId) => (
              <Shelf id={domId} tile={tile} shows={now} onRetry={() => {}} answers={answer && { [shownRequest(shows) ?? ""]: answer }} live={live} onDecide={() => {}} onAnswer={() => {}} force={focus ? "focus" : undefined} />
            ),
          }}
        />
      </div>
    </div>
  );
}

const shelfRequest = asked.find((e) => e.type === "permission.requested") as Extract<Event, { type: "permission.requested" }>;
const longCommand = Array.from({ length: 14 }, (_, i) => `cargo test -p ersa-core --test reconnect_${i + 1} -- --nocapture`).join(" &&\n");
const shelfStates: [string, ShelfShows, more?: ShelfMore][] = [
  ["A permission request", { state: "permission", request: shelfRequest }],
  [
    "With suggestions, one of three",
    {
      state: "permission",
      request: {
        ...shelfRequest,
        suggestions,
        reason: { kind: "rule", text: "Writing outside the workspace needs approval." },
      },
      place: { n: 1, m: 3 },
    },
  ],
  ["The last of three, still counted", { state: "permission", request: { ...shelfRequest, description: "Run the reconnect tests again" }, place: { n: 3, m: 3 } }],
  ["Defaulting to no", { state: "permission", request: { ...shelfRequest, blocked_path: undefined, flags: { ...flags, default_to_no: true } } }],
  ["A long input, which scrolls", { state: "permission", request: { ...shelfRequest, description: "Run every reconnect test", input: { command: longCommand } } }],
  ["A single-choice question", { state: "question", requestId: "rq", questions: [singleQuestion] }],
  ["A multiple-choice question", { state: "question", requestId: "rq", questions: [multiQuestion] }],
  ["A question in the user's own words", { state: "question", requestId: "rq", questions: [wordsQuestion] }],
  ["A question's answer on its way", { state: "question", requestId: "rq", questions: [singleQuestion] }, { answer: { state: "sending", reply: { answers: [] } } }],
  ["A question's answer refused", { state: "question", requestId: "rq", questions: [singleQuestion] }, { answer: { state: "failed", message: "the session has ended" } }],
  ["A question's answer Ersa can't tell reached the agent", { state: "question", requestId: "rq", questions: [singleQuestion] }, { answer: { state: "unknown" } }],
  ["A question while Ersa reconnects", { state: "question", requestId: "rq", questions: [singleQuestion] }, { live: false }],
  ["A question as it settles", { state: "question", requestId: "rq", questions: [singleQuestion] }, { settle: true }],
  ["Loading", { state: "loading" }],
  ["Answered before it showed one", { state: "loading" }, { settle: true }],
  ["Loading, for a session that waits on a question", { state: "loading" }, { asks: true }],
  ["Reading failed", { state: "failed", message: "the session's events could not be read" }],
  ["A request Ersa can't show", { state: "unknown" }],
  // A request whose flags didn't arrive: the boundary check stops these, and the shelf's own boundary is the last guard.
  ["A request that can't be drawn", { state: "permission", request: { ...shelfRequest, flags: undefined as never } }, { throws: true }],
  ["Keyboard focus on the shelf itself", { state: "permission", request: shelfRequest }, { focus: true }],
  ["An answer on its way", { state: "permission", request: shelfRequest }, { answer: { state: "sending", decision: "allow" } }],
  ["An answer refused", { state: "permission", request: shelfRequest }, { answer: { state: "failed", message: "the session has ended" } }],
  ["An answer Ersa can't tell reached the agent", { state: "permission", request: shelfRequest }, { answer: { state: "unknown" } }],
  ["While Ersa reconnects", { state: "permission", request: shelfRequest }, { live: false }],
  ["Risen to fit a short window", { state: "permission", request: shelfRequest }, { short: true }],
];

/** The delete question's states (docs/design/RAIL.md, The delete question), from what `workspace.changes` answers. */
const deleteWorkspace: Workspace = { id: "w1", project_id: "p1", kind: "isolated", path: "C:\\Users\\me\\.ersa\\workspaces\\ersa-7", vcs_ref: "ersa/fix-reconnect", state: "ready" };
const deleteRoot: Workspace = { ...deleteWorkspace, kind: "root", path: "C:\\Users\\me\\ersa", vcs_ref: "" };
const counted = (changes: Partial<WorkspaceChanges>, workspace = deleteWorkspace) =>
  whatGoes(workspace, { uncommitted: 0, ignored: 0, unshared: 0, stranded: 0, sessions: 1, unrecorded: false, token: "t", ...changes });
const deleteStates: [string, Exclude<DeletePhase, { kind: "deleted" }>][] = [
  ["Folder and branch go, with work lost", { kind: "asking", changed: false, earlier: false, goes: counted({ uncommitted: 3, ignored: 12, unshared: 1, stranded: 1 }) }],
  ["Branch kept, nothing lost", { kind: "asking", changed: false, earlier: false, goes: counted({ unshared: 4 }) }],
  ["Files stay", { kind: "asking", changed: false, earlier: false, goes: whatGoes(deleteRoot, undefined) }],
  // FLOW-ARCHIVE-DELETE-SESSION-R16: the backend carried the conversation on, so only its latest part goes.
  ["Earlier parts stay", { kind: "asking", changed: false, earlier: true, goes: whatGoes(deleteRoot, undefined) }],
  ["Not known whether earlier parts stay", { kind: "asking", changed: false, goes: whatGoes(deleteRoot, undefined) }],
  // FLOW-ARCHIVE-DELETE-SESSION-R13: a session whose workspace is put away has no folder left to delete.
  ["Folder put away, branch goes", { kind: "asking", changed: false, earlier: false, goes: counted({}, { ...deleteWorkspace, state: "put_away" }) }],
  ["Folder put away, branch kept", { kind: "asking", changed: false, earlier: false, goes: counted({ unshared: 2 }, { ...deleteWorkspace, state: "put_away" }) }],
  ["Folder put away, another session there", { kind: "asking", changed: false, earlier: false, goes: counted({ unshared: 2, sessions: 2 }, { ...deleteWorkspace, state: "put_away" }) }],
  ["Git lost the workspace's record", { kind: "asking", changed: false, earlier: false, goes: counted({ uncommitted: 2, unshared: 1, unrecorded: true }) }],
  ["Asked again", { kind: "asking", changed: true, earlier: false, goes: counted({ uncommitted: 4 }) }],
  ["Reading what would be lost", { kind: "reading" }],
  ["Deleting", { kind: "deleting", earlier: false, goes: counted({ uncommitted: 3 }) }],
  ["Deletion failed", { kind: "failed", earlier: false, reason: "The folder is in use by another program: C:\\Users\\me\\.ersa\\workspaces\\ersa-7" }],
];

/**
 * Marks a specimen that throws on purpose, for its error boundary to show. Draws only its children; the gallery's root
 * finds its name in a caught error's component stack and logs nothing for it (`expectedThrow`), so the console keeps
 * errors for what is really wrong.
 */
export function ExpectedThrow({ children }: { children: ReactNode }) {
  return children;
}

/** Whether a caught error was thrown beneath an `ExpectedThrow`, from the component stack React gives with it. */
export function expectedThrow(componentStack: string | undefined): boolean {
  return componentStack?.includes(`at ${ExpectedThrow.name} `) ?? false;
}

/** Throws while rendering, as a component given data it cannot read would. */
function Unreadable(): never {
  throw new Error("Cannot read properties of undefined (reading 'toFixed')");
}

interface Entry {
  name: string;
  states: [string, ReactNode][];
  /** Shown one state per row, at the stage's width, rather than in rail-width columns. */
  wide?: boolean;
  /** Shown on the rail's own material. */
  rail?: boolean;
}

/**
 * A named motion from the theme's motion module (docs/design/DESIGN.md, Motion), on a card. With `held`, its motion
 * is held that share of the way as inline styles, so a screenshot shows it part-way; with `hide`, the card is hidden
 * as it is drawn, so `motion-hides` plays its way out, and that is what is held.
 */
function MotionCard({ motion, held, hide, from, children }: { motion: string; held?: number; hide?: boolean; from?: string; children: ReactNode }) {
  const card = useRef<HTMLDivElement>(null);
  // Held once: a second run, as StrictMode makes in development, would start its motion again from the held place.
  const heldAlready = useRef(false);
  useLayoutEffect(() => {
    const el = card.current;
    if (!el || heldAlready.current) return;
    heldAlready.current = true;
    // On the first frame drawn, when the page surely runs its transitions: before it, the card's way out may not start.
    requestAnimationFrame(() => {
      if (hide) {
        // Shown first, its way in ended, then hidden: its way out is what plays.
        for (const going of el.getAnimations()) going.finish();
        el.dataset.hidden = "";
      }
      if (held === undefined) return;
      // Reading a style starts what the stylesheet gives it; then the module holds it there, so nothing is left for a
      // screenshot to play to its end.
      getComputedStyle(el).opacity;
      holdPartWay(el, held);
    });
  }, [held, hide]);
  // Each card sits in a slot of its own height, so the section is as tall whether or not a card shows at a given moment:
  // the screenshot test sizes the window to the page as first drawn, before the hold, and a card hidden then would
  // leave the window short and the section's last row past it.
  return (
    <div className="gallery-motion-slot">
      <div ref={card} className={`gallery-motion-card ${motion}`} data-arrive-from={from}>
        {children}
      </div>
    </div>
  );
}

/** Each named motion, as the Motion section shows it. */
const motions: [string, ReactNode][] = [
  ["Fade in, a quarter of the way", <MotionCard motion="motion-fade" held={0.25}>A page</MotionCard>],
  ["Fade out, three quarters of the way", <MotionCard motion="motion-fade-out" held={0.75}>A page</MotionCard>],
  ["Arrive from below, a quarter of the way", <MotionCard motion="motion-arrive" held={0.25}>A note</MotionCard>],
  ["Arrive from above, a quarter of the way", <MotionCard motion="motion-arrive" from="above" held={0.25}>A menu</MotionCard>],
  ["Arrive from the start, a quarter of the way", <MotionCard motion="motion-arrive" from="start" held={0.25}>A note</MotionCard>],
  ["Arrive from the end, a quarter of the way", <MotionCard motion="motion-arrive" from="end" held={0.25}>A note</MotionCard>],
  ["Leave toward below, three quarters of the way", <MotionCard motion="motion-arrive-out" held={0.75}>A note</MotionCard>],
  ["Kept in the page, showing, a quarter of the way", <MotionCard motion="motion-hides" held={0.25}>A rail note</MotionCard>],
  ["Kept in the page, hiding, a quarter of the way", <MotionCard motion="motion-hides" hide held={0.25}>A rail note</MotionCard>],
  ["Turn", <span className="gallery-motion-ring motion-turn" />],
  ["Breath", <span className="glyph motion-breath" data-tone="accent" />],
  ["Breathe once", <span className="gallery-motion-cue motion-breathe-once"><Icon icon={ChevronRight} size="icon-xs" /></span>],
];

const entries: Entry[] = [
  {
    name: "Menu",
    states: [
      ["Its parts", <MenuOpen entries={menuParts} />],
      ["A submenu open", <MenuOpen entries={menuParts} submenu={0} />],
    ],
  },
  {
    name: "RailTop",
    rail: true,
    states: [
      ["At rest", <RailTop onNewSession={() => {}} arrange={arrange} />],
      ["Pointer over it", <RailTop onNewSession={() => {}} arrange={arrange} force="hover" />],
      ["Pressed", <RailTop onNewSession={() => {}} arrange={arrange} force="pressed" />],
      ["Keyboard focus", <RailTop onNewSession={() => {}} arrange={arrange} force="focus" />],
      ["Before Ersa connects", <RailTop onNewSession={() => {}} arrange={arrange} disabled />],
      ["Before Ersa connects, keyboard focus", <RailTop onNewSession={() => {}} arrange={arrange} disabled force="focus" />],
      ["Arrange menu, open", arrangeRoom(<RailTop onNewSession={() => {}} arrange={{ ...arrange, initialOpen: true }} />)],
      [
        "Arrange menu, Group by open",
        arrangeRoom(<RailTop onNewSession={() => {}} arrange={{ ...arrange, arrangement: { groupBy: "date", sortBy: "created", show: "all" }, initialOpen: true, initialSubmenu: 0 }} />),
      ],
      ["Arrange menu, Sort by open", arrangeRoom(<RailTop onNewSession={() => {}} arrange={{ ...arrange, arrangement: { groupBy: "project", sortBy: "name", show: "active" }, initialOpen: true, initialSubmenu: 1 }} />)],
    ],
  },
  {
    name: "RailFoot",
    states: [
      ...coreViews.map(([label, view]): [string, ReactNode] => [
        label,
        view.phase === "failed" ? <RetryingFoot view={view} /> : <RailFoot view={view} onRetry={() => {}} />,
      ]),
      // The reason with keyboard focus on it, to scroll it (issue 482).
      ["Unreachable, the reason with keyboard focus", <RailFoot view={tenLineReason} forceReasonFocus onRetry={() => {}} />],
      // Retry pressed, and the try under way (issue 483).
      ["Trying again after Retry", <RailFoot view={{ phase: "connecting" }} retried onRetry={() => {}} />],
    ],
  },
  {
    name: "QuitQuestion",
    states: [
      ["One session busy", <QuitQuestion busy={1} onQuit={() => {}} onCancel={() => {}} takeFocus={false} />],
      ["Sessions not counted", <QuitQuestion busy={undefined} onQuit={() => {}} onCancel={() => {}} takeFocus={false} />],
      [
        "Several, as it opens",
        <QuitQuestion busy={3} onQuit={() => {}} onCancel={() => {}} takeFocus={false} forceCancelFocus />,
      ],
      ["Quitting", <QuitQuestion busy={3} onQuit={() => {}} onCancel={() => {}} takeFocus={false} quitting />],
      [
        "Quit failed",
        <QuitQuestion busy={2} onQuit={() => {}} onCancel={() => {}} takeFocus={false} failed={`${t("quit.failedError")} Ersa isn't connected.`} />,
      ],
    ],
  },
  {
    name: "DeleteQuestion",
    wide: true,
    states: deleteStates.map(([label, phase]) => [
      label,
      <DeleteQuestion title="Fix the flaky reconnect test" phase={phase} onConfirm={() => {}} onTryAgain={() => {}} onCancel={() => {}} inline />,
    ]),
  },
  {
    name: "RailTree",
    rail: true,
    states: [
      ["Loading", <RailTree {...tree} projects={{ state: "loading" }} sessions={{ state: "loading" }} />],
      ["No projects", <RailTree {...tree} projects={{ state: "ready", projects: [] }} sessions={{ state: "ready", sessions: [] }} />],
      ["Projects", <RailTree {...tree} />],
      // ersa holds a session waiting on a permission request; runner's sessions want nothing.
      ["Collapsed", <RailTree {...tree} collapsed={folded("p1", "p5")} />],
      ["Collapsed, a question", <RailTree {...askingOnly} collapsed={folded("p1")} />],
      [
        "Collapsed, not trusted",
        <RailTree {...ersaOnly} projects={{ state: "ready", projects: [{ ...projects[0]!, trusted: false }] }} collapsed={folded("p1")} />,
      ],
      [
        "Collapsed, not trusted, keyboard focus",
        <RailTree
          {...ersaOnly}
          projects={{ state: "ready", projects: [{ ...projects[0]!, trusted: false }] }}
          collapsed={folded("p1")}
          forceHeading={{ id: "p1", state: "focus" }}
        />,
      ],
      ["Collapsed, pointer over it", <RailTree {...ersaOnly} collapsed={folded("p1")} forceHeading={{ id: "p1", state: "hover" }} />],
      ["Collapsed, keyboard focus", <RailTree {...ersaOnly} collapsed={folded("p1")} forceHeading={{ id: "p1", state: "focus" }} />],
      ["Pinned", <RailTree {...pinnedTree} />],
      // The Pinned group holds s1, which waits on a permission request, so its count leads with the caution mark.
      ["Pinned, collapsed", <RailTree {...pinnedTree} collapsed={new Set([PINNED_KEY])} />],
      // Started sessions (RAIL.md, Tiles beneath a tile; The count): expanded, collapsed, and collapsed with one waiting
      // on a permission request, so the count leads with the caution mark.
      ["Started sessions", <RailTree {...startedTree} />],
      ["Started sessions, collapsed", <RailTree {...startedQuiet} collapsedStarted={folded("t1")} />],
      ["Started sessions, collapsed, one needs you", <RailTree {...startedTree} collapsedStarted={folded("t1")} />],
      ["Started sessions, count, pointer over it", <RailTree {...startedTree} force={{ id: "t1", state: "hover", part: "count" }} />],
      ["Started sessions, count, pressed", <RailTree {...startedTree} force={{ id: "t1", state: "pressed", part: "count" }} />],
      ["Started sessions, count, keyboard focus", <RailTree {...startedTree} collapsedStarted={folded("t1")} force={{ id: "t1", state: "focus", part: "count" }} />],
      ["Started sessions, count on the active tile, pointer over it", <RailTree {...startedTree} activeId="t1" force={{ id: "t1", state: "hover", part: "count" }} />],
      ["Started sessions, a tile beneath active", <RailTree {...startedTree} activeId="t2" />],
      ["Started sessions, pinned", <RailTree {...startedPinned} />],
      // Detach to top level on a started session's menu, after Move to section (LAY-SHELL, A tile's menu), and refused.
      ["Tile menu, started session", room(<RailTree {...startedTree} initialTileMenu="t2" />)],
      ["Detach refused", <RailTree {...startedTree} moving={{ t2: { state: "failed", message: "the database is locked", change: "detach" } }} />],
      ["A session with no project", <RailTree {...ersaOnly} sessions={{ state: "ready", sessions: treeSessions }} />],
      ["Projects not read", <RailTree {...tree} projects={{ state: "error", message: "the database is locked" }} />],
      ["Sessions not read", <RailTree {...tree} sessions={{ state: "error", message: "the database is locked" }} />],
      ["Workspaces not read", <RailTree {...tree} workspaces={{ w1: { project_id: "p1" } }} workspaceErrors={{ p5: "the host devbox did not answer" }} />],
      ["Can't reach the sessions", <RailTree {...tree} projects={{ state: "unavailable" }} sessions={{ state: "unavailable" }} />],
      ["Heading, pointer over it", <RailTree {...ersaOnly} forceHeading={{ id: "p1", state: "hover" }} />],
      ["Heading, pressed", <RailTree {...ersaOnly} forceHeading={{ id: "p1", state: "pressed" }} />],
      ["Heading, keyboard focus", <RailTree {...ersaOnly} forceHeading={{ id: "p1", state: "focus" }} />],
      ["More, trusted", room(<RailTree {...ersaOnly} initialMenu="p1" />)],
      ["More, while trust is saved", room(<RailTree {...ersaOnly} initialMenu="p1" trusting={{ p1: { state: "sending" } }} />)],
      ["More, not trusted", room(<RailTree {...strangerOnly} initialMenu="p4" />)],
      ["Asking to trust", <RailTree {...strangerOnly} initialAsking="p4" />],
      ["Saving trust", <RailTree {...ersaOnly} trusting={{ p1: { state: "sending" } }} />],
      [
        "Trust withdrawn",
        <RailTree {...ersaOnly} projects={{ state: "ready", projects: [{ ...projects[0]!, trusted: false }] }} backendTrusts={["p1"]} />,
      ],
      [
        "Trust withdrawn, collapsed",
        <RailTree {...ersaOnly} projects={{ state: "ready", projects: [{ ...projects[0]!, trusted: false }] }} backendTrusts={["p1"]} collapsed={folded("p1")} />,
      ],
      ["Trust refused", <RailTree {...ersaOnly} trusting={{ p1: { state: "failed", message: "no project p1" } }} />],
      ["Every tile state", <RailTree {...ersaOnly} sessions={{ state: "ready", sessions: everyState }} activeId={undefined} />],
      ["Each backend's mark", <RailTree {...eachBackend} />],
      ["Each backend's mark, active", <RailTree {...eachBackend} activeId="b2" />],
      ["Each backend's mark, pointer over it", <RailTree {...eachBackend} force={{ id: "b1", state: "hover" }} />],
      ["Tile, pointer over it", <RailTree {...pairOnly} force={{ id: "p2", state: "hover" }} />],
      ["Tile, pressed", <RailTree {...pairOnly} force={{ id: "p2", state: "pressed" }} />],
      ["Tile, keyboard focus", <RailTree {...pairOnly} force={{ id: "p2", state: "focus" }} />],
      // p1 finished a turn while p2 was active: its title reads strong until it is opened.
      ["Unseen", <RailTree {...unseenPair} />],
      ["Active tile", <RailTree {...pairOnly} activeId="p2" />],
      ["Active tile, pointer over it", <RailTree {...pairOnly} activeId="p2" force={{ id: "p2", state: "hover" }} />],
      ["Active tile, pressed", <RailTree {...pairOnly} activeId="p2" force={{ id: "p2", state: "pressed" }} />],
      ["Active tile, keyboard focus", <RailTree {...pairOnly} activeId="p2" force={{ id: "p2", state: "focus" }} />],
      // s1 waits on a permission request and is not the active session: More sits before its chevron.
      ["Needs you, pointer over it", <RailTree {...ersaOnly} force={{ id: "s1", state: "hover" }} />],
      // s1 is the active session and waits on a permission request: its chevron stays a mark, and More sits before it.
      ["Active, needs you, pointer over it", <RailTree {...ersaOnly} activeId="s1" force={{ id: "s1", state: "hover" }} />],
      // p2 is working, so Delete is unavailable with its reason; p1 is idle, so it can be deleted.
      ["Tile menu, open", room(<RailTree {...pairOnly} initialTileMenu="p2" />)],
      ["Tile menu, Delete available", room(<RailTree {...pairOnly} initialTileMenu="p1" />)],
      ["Tile menu, a backend that can't rename", room(<RailTree {...cannotRename} initialTileMenu="p1" />)],
      // An unseen session's menu offers Mark as read; the active session's has Mark as unread unavailable, with its reason.
      ["Tile menu, unseen", room(<RailTree {...unseenPair} initialTileMenu="p1" />)],
      ["Tile menu, active session", room(<RailTree {...pairOnly} activeId="p2" initialTileMenu="p2" />)],
      // LAY-SHELL, Being deleted: Deleting while Core works on it, and Couldn't delete, whose menu holds Delete… alone.
      ["Being deleted, and a deletion that failed", room(<RailTree {...pairOnly} sessions={{ state: "ready", sessions: beingDeleted }} initialTileMenu="p2" />)],
      // Renaming, archiving and deleting go through Core, so while Ersa can't reach it all are unavailable, with the reason.
      ["Tile menu, offline", room(<RailTree {...pairOnly} initialTileMenu="p2" offline />)],
      ["An archived tile", <RailTree {...archivedPair} />],
      ["An archived tile, pointer over it", <RailTree {...archivedPair} force={{ id: "a1", state: "hover" }} />],
      // Marked unread: its mark shows over the archived tile's muted title (docs/design/RAIL.md, A tile).
      [
        "An archived tile, unseen",
        <RailTree {...archivedPair} sessions={{ state: "ready", sessions: archivedPair.sessions.state === "ready" ? archivedPair.sessions.sessions.map((s) => (s.id === "a1" ? { ...s, unseen: true } : s)) : [] }} />,
      ],
      ["Tile menu, archived", room(<RailTree {...archivedPair} initialTileMenu="a1" />)],
      ["Grouped by date", <RailTree {...datedTree} />],
      ["Grouped by date, collapsed", <RailTree {...datedTree} collapsed={new Set(["yesterday"])} />],
      ["Grouped by section", <RailTree {...sectionedTree} />],
      ["Grouped by section, collapsed", <RailTree {...sectionedTree} collapsed={new Set(["x1", "no_section"])} />],
      ["Section heading, pointer over it", <RailTree {...sectionedTree} forceHeading={{ id: "x1", state: "hover" }} />],
      ["Section heading, keyboard focus", <RailTree {...sectionedTree} forceHeading={{ id: "x1", state: "focus" }} />],
      ["Section More", room(<RailTree {...sectionedTree} initialSectionMenu="x1" />)],
      ["Section More, while deleting", room(<RailTree {...sectionedTree} initialSectionMenu="x1" sectionHandlers={{ ...sectionedTree.sectionHandlers, removing: { x1: { state: "sending" } } }} />)],
      ["Renaming a section", <RailTree {...sectionedTree} initialSectionDraft={{ id: "x2", draft: "Later this week" }} />],
      [
        "Renaming a section, refused",
        <RailTree
          {...sectionedTree}
          initialSectionDraft={{ id: "x2", draft: "Docs" }}
          sectionHandlers={{ ...sectionedTree.sectionHandlers, renaming: { x2: { state: "failed", message: "another section is named Docs" } } }}
        />,
      ],
      ["Section not deleted", <RailTree {...sectionedTree} sectionHandlers={{ ...sectionedTree.sectionHandlers, removing: { x1: { state: "failed", message: "the database is locked" } } }} />],
      ["Sections not read", <RailTree {...sectionedTree} sections={{ state: "error", message: "the database is locked" }} />],
      ["Tile menu, Move to section", room(<RailTree {...sectionedTree} initialMoveMenu="s1" />)],
      ["Tile menu, Move to section while sections are read", room(<RailTree {...sectionedTree} sections={{ state: "loading" }} initialTileMenu="s1" />)],
      ["New section", <RailTree {...sectionedTree} newSection={newSection} />],
      ["New section, named", <RailTree {...sectionedTree} newSection={{ ...newSection, initialDraft: "Reviews" }} />],
      ["New section, being made", <RailTree {...sectionedTree} newSection={{ ...newSection, initialDraft: "Reviews", creating: { state: "sending" } }} />],
      [
        "New section, refused",
        <RailTree
          {...sectionedTree}
          newSection={{ ...newSection, initialDraft: "Reviews ".repeat(29), creating: { state: "failed", message: "a section's name can have at most 200 characters" } }}
        />,
      ],
      ["Move refused", <RailTree {...sectionedTree} moving={{ s1: { state: "failed", message: "the database is locked", change: "section" } }} />],
      ["Grouped by none", <RailTree {...pinnedTree} groupBy="none" />],
      ["Sorted by name", <RailTree {...pinnedTree} groupBy="none" sortBy="name" />],
      ["No active sessions", <RailTree {...tree} sessions={{ state: "ready", sessions: treeSessions.map((s) => ({ ...s, archived: true })) }} />],
      ["No archived sessions", <RailTree {...tree} show="archived" />],
      ["Arrangement not saved", <RailTree {...ersaOnly} arrangeProblem={{ kind: "save", message: "settings.set: the database is locked" }} />],
      [
        "Archive refused",
        <RailTree {...pairOnly} archiving={{ p2: { state: "failed", message: t("errors.refusal.sessionDeletingError") } }} />,
      ],
      ["Tile menu, pinned", room(<RailTree {...pairOnly} sessions={{ state: "ready", sessions: pointerPair.map((s) => ({ ...s, pinned: true })) }} initialTileMenu="p2" />)],
      ["Tile menu, while a pin is saved", room(<RailTree {...pairOnly} initialTileMenu="p2" moving={{ p2: { state: "sending", change: "pin" } }} />)],
      ["Tile menu, while a mark is saved", room(<RailTree {...pairOnly} initialTileMenu="p2" marking={{ p2: { state: "sending" } }} />)],
      ["A fork on its way", <RailTree {...pairOnly} forking={{ p1: { state: "sending" } }} />],
      [
        "Fork refused",
        <RailTree {...pairOnly} forking={{ p1: { state: "failed", message: t("errors.refusal.noFinishedReplyError") } }} />,
      ],
      ["Pin refused", <RailTree {...pairOnly} moving={{ p2: { state: "failed", message: t("errors.refusal.sessionDeletingError"), change: "pin" } }} />],
      ["Mark as unread refused", <RailTree {...pairOnly} marking={{ p2: { state: "failed", message: t("errors.refusal.sessionDeletingError") } }} />],
      ["Mark as read refused", <RailTree {...unseenPair} marking={{ p1: { state: "failed", message: t("errors.refusal.sessionDeletingError") } }} />],
      ["Renaming on the tile", <RailTree {...pairOnly} initialTileDraft={{ id: "p2", draft: "The one in question, renamed" }} />],
      [
        "A title the backend refused",
        <RailTree
          {...pairOnly}
          initialTileDraft={{ id: "p2", draft: "The one in question, renamed" }}
          renaming={{ p2: { state: "failed", message: "Claude Code has no record of this session any more." } }}
        />,
      ],
      // Ersa lost Core while the field was open: the draft stays, and Enter saves nothing.
      ["Renaming on the tile while Ersa can't reach Core", <RailTree {...pairOnly} initialTileDraft={{ id: "p2", draft: "The one in question, renamed" }} offline />],
    ],
  },
  {
    name: "SessionsPage",
    wide: true,
    states: [
      ["Active", <SessionsPage {...sessionsPage} />],
      ["Archived", <SessionsPage {...sessionsPage} sessions={pageArchived} initialTab="archived" />],
      ["Pointer over a row", <SessionsPage {...sessionsPage} force={{ id: "r2", state: "hover" }} />],
      ["Keyboard focus on a row", <SessionsPage {...sessionsPage} force={{ id: "r2", state: "focus" }} />],
      ["Pressed row", <SessionsPage {...sessionsPage} force={{ id: "r2", state: "pressed" }} />],
      ["Every other mark", <SessionsPage {...sessionsPage} sessions={pageMarks} />],
      ["A long project name", <SessionsPage {...sessionsPage} projects={treeProjects.map((p) => ({ ...p, name: "a-project-whose-name-runs-on-far-too-long" }))} />],
      ["A tab, pointer over it", <SessionsPage {...sessionsPage} forceTab={{ tab: "archived", state: "hover" }} />],
      ["A tab, pressed", <SessionsPage {...sessionsPage} forceTab={{ tab: "archived", state: "pressed" }} />],
      ["A tab, keyboard focus", <SessionsPage {...sessionsPage} forceTab={{ tab: "active", state: "focus" }} />],
      ["Search open", <SessionsPage {...sessionsPage} initialSearch="tidy" forceSearch />],
      ["A search that matches nothing", <SessionsPage {...sessionsPage} initialSearch="nothing like it" />],
      ["A row's menu, open", room(<SessionsPage {...sessionsPage} initialTileMenu="r2" />)],
      ["Renaming on a row", <SessionsPage {...sessionsPage} initialTileDraft={{ id: "r2", draft: "Tidy the gallery, renamed" }} />],
      ["Rename refused", <SessionsPage {...sessionsPage} initialTileDraft={{ id: "r2", draft: "Tidy the gallery, renamed" }} renaming={{ r2: { state: "failed", message: "session.set_title: the backend refused the title" } }} />],
      ["Archive refused", <SessionsPage {...sessionsPage} archiving={{ r2: { state: "failed", message: t("errors.refusal.sessionDeletingError") } }} />],
      ["Loading", <SessionsPage {...sessionsPage} sessions={{ state: "loading" }} />],
      ["Could not be read", <SessionsPage {...sessionsPage} sessions={{ state: "error", message: "session.list: the database is locked" }} />],
      ["While Ersa can't reach Core", <SessionsPage {...sessionsPage} sessions={{ state: "unavailable" }} offline />],
      ["No active sessions", <SessionsPage {...sessionsPage} sessions={{ state: "ready", sessions: [] }} />],
      ["No archived sessions", <SessionsPage {...sessionsPage} sessions={{ state: "ready", sessions: [] }} initialTab="archived" />],
    ],
  },
  {
    // The Resume list (docs/design/RAIL.md, The Resume list), in each of its states.
    name: "ResumeList",
    wide: true,
    states: [
      ["Sessions to resume", <ResumeList {...resumeList} />],
      ["As it opens, focus in the search field", <ResumeList {...resumeList} forceSearch />],
      ["Pointer over a row", <ResumeList {...resumeList} force={{ key: resumeKey("b2"), state: "hover" }} />],
      ["Keyboard focus on a row", <ResumeList {...resumeList} force={{ key: resumeKey("b2"), state: "focus" }} />],
      ["Pressed row", <ResumeList {...resumeList} force={{ key: resumeKey("b2"), state: "pressed" }} />],
      ["Some folders could not be read", <ResumeList {...resumeList} view={{ state: "ready", sessions: resumeRows.slice(0, 2), incomplete: true }} />],
      ["No folder could be read", <ResumeList {...resumeList} view={{ state: "ready", sessions: [], incomplete: true }} />],
      ["Nothing to resume", <ResumeList {...resumeList} view={{ state: "ready", sessions: [], incomplete: false }} />],
      ["A search that matches nothing", <ResumeList {...resumeList} initialSearch="nothing like it" />],
      ["Finding sessions", <ResumeList {...resumeList} view={{ state: "loading" }} />],
      ["Could not be read", <ResumeList {...resumeList} view={{ state: "error", message: "Ersa can't reach your sessions." }} />],
      ["A row being resumed", <ResumeList {...resumeList} bringing={resumeKey("b2")} force={{ key: resumeKey("b2"), state: "focus" }} />],
      ["A row that could not be resumed", <ResumeList {...resumeList} refused={{ key: resumeKey("b2"), message: t("resumeList.folderUnreadReason") }} />],
    ],
  },
  {
    // The settings page (docs/design/SETTINGS.md): Storage, and Archive inactive sessions in each of its states.
    name: "SettingsPage",
    wide: true,
    states: [
      ["Over the window, veiled and slightly blurred", settingsOver(<SessionsPage {...sessionsPage} />, <SettingsPage archive={{ state: "ready", value: undefined }} {...settingsPage} veiled />)],
      ["Never, at rest", <SettingsPage archive={{ state: "ready", value: undefined }} {...settingsPage} />],
      ["With the Clean up list", <SettingsPage archive={{ state: "ready", value: 7 }} {...settingsPage} cleanUp={cleanUpView()} now={galleryNow} />],
      ["After 7 days", <SettingsPage archive={{ state: "ready", value: 7 }} {...settingsPage} />],
      ["Its list open", room(<SettingsPage archive={{ state: "ready", value: 7 }} {...settingsPage} initialOpen />)],
      ["The chip, pointer over it", <SettingsPage archive={{ state: "ready", value: 7 }} {...settingsPage} forceChip="hover" />],
      ["The chip, pressed", <SettingsPage archive={{ state: "ready", value: 7 }} {...settingsPage} forceChip="pressed" />],
      ["The chip, keyboard focus", <SettingsPage archive={{ state: "ready", value: 7 }} {...settingsPage} forceChip="focus" />],
      ["The chosen section name, keyboard focus", <SettingsPage archive={{ state: "ready", value: 7 }} {...settingsPage} forceSection="focus" />],
      ["Close, pointer over it", <SettingsPage archive={{ state: "ready", value: 7 }} {...settingsPage} forceClose="hover" />],
      ["Close, keyboard focus", <SettingsPage archive={{ state: "ready", value: 7 }} {...settingsPage} forceClose="focus" />],
      ["Loading", <SettingsPage archive={{ state: "loading" }} {...settingsPage} />],
      ["Can't be read", <SettingsPage archive={{ state: "error", message: "The settings file is damaged." }} {...settingsPage} />],
      ["Changing, keyboard focus on it", <SettingsPage archive={{ state: "ready", value: 14 }} changing={{ state: "sending" }} {...settingsPage} forceChip="focus" />],
      ["Change refused", <SettingsPage archive={{ state: "ready", value: 7 }} changing={{ state: "failed", message: "Ersa isn't connected to your sessions." }} {...settingsPage} />],
      ["While Ersa can't reach Core", <SettingsPage archive={{ state: "ready", value: 7 }} offline {...settingsPage} />],
    ],
  },
  {
    // The Clean up list under Storage (docs/design/SETTINGS.md, Clean up), drawn alone, in each of its states.
    name: "CleanUp",
    wide: true,
    states: [
      ["Each kind of item, what removing it loses, the lossless ones ticked", cleanUp()],
      ["An item, pointer over it", cleanUp({}, { forceItem: "hover" })],
      ["An item, pressed", cleanUp({}, { forceItem: "pressed" })],
      ["An item, keyboard focus", cleanUp({}, { forceItem: "focus" })],
      ["Reading the list", cleanUp({ list: { state: "loading" }, ticked: new Set() })],
      [
        "Checking the items",
        cleanUp({ list: { state: "ready", items: [cleanUpItems[0]!, ...cleanUpItems.slice(1, 4).map((v) => ({ state: "checking" as const, item: v.item }))], unread: [] }, ticked: new Set(["i1"]) }),
      ],
      [
        "An item that couldn't be checked, and a project not looked through",
        cleanUp({
          list: {
            state: "ready",
            items: [cleanUpItems[0]!, { state: "uninspectable", item: cleanUpItems[1]!.item, message: "Counting the changes took longer than 60 seconds." }],
            unread: [{ project_id: "alpha", message: "git timed out after 10 seconds." }],
          },
          ticked: new Set(["i1"]),
        }),
      ],
      ["Nothing to clean up", cleanUp({ list: { state: "ready", items: [], unread: [] }, ticked: new Set() })],
      ["The list can't be read", cleanUp({ list: { state: "error", message: "Ersa isn't connected to your sessions." }, ticked: new Set() })],
      ["Nothing chosen", cleanUp({ ticked: new Set() })],
      [
        "After a clean-up that couldn't remove everything",
        cleanUp({
          list: { state: "ready", items: cleanUpItems.slice(1, 3), unread: [] },
          ticked: new Set(),
          result: {
            removed: 2,
            count: 4,
            stopped: false,
            failures: [
              { item: listed(cleanUpInspected[1]!), message: "It changed since it was checked, so nothing of it was removed." },
              { item: listed(cleanUpInspected[5]!), message: "The folder is in use by another program." },
            ],
          },
        }),
      ],
      ["After a clean-up that removed everything", cleanUp({ list: { state: "ready", items: [], unread: [] }, ticked: new Set(), result: { removed: 3, count: 3, stopped: false, failures: [] } })],
      ["After a clean-up stopped part way", cleanUp({ list: { state: "ready", items: cleanUpItems.slice(4, 5), unread: [] }, ticked: new Set(), result: { removed: 2, count: 4, stopped: true, failures: [] } })],
      ["While Ersa can't reach Core", cleanUp({}, { offline: true })],
    ],
  },
  {
    // The clean-up question (docs/design/SETTINGS.md, The clean-up question): what goes, and what is lost for good.
    name: "CleanUpQuestion",
    wide: true,
    states: (
      [
        ["Nothing lost", { state: "asking", ticked: byId("i1", "i4") }],
        ["Changed files and commits lost for good", { state: "asking", ticked: byId("i1", "i2", "i5") }],
        ["A folder that holds a repository of its own", { state: "asking", ticked: byId("i3", "i4") }],
        ["Folders Ersa can't identify, one it couldn't finish looking through", { state: "asking", ticked: byId("i6", "i7") }],
        ["Only branches", { state: "asking", ticked: byId("i4") }],
        ["Removing, Stop with keyboard focus", { state: "removing", ticked: byId("i1", "i2", "i4"), done: 1, stopping: false }],
        ["Stopping after the current one", { state: "removing", ticked: byId("i1", "i2", "i4"), done: 2, stopping: true }],
      ] satisfies [string, CleanUpView["run"] & object][]
    ).map(([label, run]) => [label, <CleanUpQuestion run={run} onConfirm={noop} onCancel={noop} onStop={noop} inline forceConfirm={run.state === "removing" ? "focus" : undefined} />]),
  },
  {
    // A question's form with choices made, as the shelf and the transcript's question card hold it.
    name: "QuestionForm",
    states: [
      ["One option chosen", <QuestionCardOpen questions={[singleQuestion]} initial={{ q1: { chosen: ["o2"] } }} />],
      ["Several options chosen", <QuestionCardOpen questions={[multiQuestion]} initial={{ q2: { chosen: ["w", "m"] } }} />],
      ["Answered in the user's own words", <QuestionCardOpen questions={[singleQuestion]} initial={{ q1: { words: "Only on the nightly run" } }} />],
      ["Two questions, one answered", <QuestionCardOpen questions={[singleQuestion, wordsQuestion]} initial={{ q1: { chosen: ["o1"] } }} />],
    ],
  },
  {
    name: "Shelf",
    wide: true,
    states: shelfStates.map(([label, shows, more]) => [
      label,
      more?.throws ? (
        <ExpectedThrow>
          <ShelfOpen shows={shows} more={more} />
        </ExpectedThrow>
      ) : (
        <ShelfOpen shows={shows} more={more} />
      ),
    ]),
  },
  {
    // A file or folder in a message in the transcript (FLOW-SEND-MESSAGE-R11; DESIGN.md, Layout): its states, and its path as
    // the tooltip with keyboard focus.
    name: "AttachmentChip",
    wide: true,
    states: [
      [
        "A long path, its name cut and its path wrapped",
        room(
          <ul className="transcript-attachments">
            <AttachmentChip kind="file" name="generated_protocol_bindings_for_the_session_stream_and_core_api.rs" path="target/debug/build/ersa-core-6f3c2a9e1b7d4c0f/out/generated_protocol_bindings_for_the_session_stream_and_core_api.rs" force="focus" />
          </ul>,
        ),
      ],
      ["At rest", <ul className="transcript-attachments"><AttachmentChip kind="file" name="COMPOSER.md" path="docs/design/COMPOSER.md" /></ul>],
      ["Under the pointer", <ul className="transcript-attachments"><AttachmentChip kind="file" name="COMPOSER.md" path="docs/design/COMPOSER.md" force="hover" /></ul>],
      ["Pressed", <ul className="transcript-attachments"><AttachmentChip kind="file" name="COMPOSER.md" path="docs/design/COMPOSER.md" force="pressed" /></ul>],
      ["Keyboard focus, its path shown", room(<ul className="transcript-attachments"><AttachmentChip kind="file" name="COMPOSER.md" path="docs/design/COMPOSER.md" force="focus" /></ul>)],
      ["A folder", <ul className="transcript-attachments"><AttachmentChip kind="folder" name="components" path="apps/shell/src/components" /></ul>],
      ["An image the window can't show", <ul className="transcript-attachments"><AttachmentChip kind="image" name="Attached image" /></ul>],
    ],
  },
  {
    name: "AgentText",
    wide: true,
    states: [
      ["Every construct", <AgentText text={formatted} />],
      ["Streaming, its code block still open", <AgentText text={formattedStreaming} />],
      ["Copy under the pointer", <CodeBlock language="bash" text="pnpm test" force="hover" />],
      ["Copy pressed", <CodeBlock language="bash" text="pnpm test" force="pressed" />],
      ["Copy with keyboard focus", <CodeBlock language="bash" text="pnpm test" force="focus" />],
      ["Copied", <CodeBlock language="bash" text="pnpm test" copied />],
      ["A block that names no language", <CodeBlock text="plain text" />],
      [
        "A link at rest, under the pointer, with keyboard focus",
        <p className="agent-text">
          <AgentLink href="https://example.com/a">At rest</AgentLink>, <AgentLink href="https://example.com/b" force="hover">under the pointer</AgentLink>,{" "}
          <AgentLink href="https://example.com/c" force="focus">with focus</AgentLink>
        </p>,
      ],
    ],
  },
  {
    name: "Transcript",
    wide: true,
    states: [
      ...transcriptStates.map(([label, view, answers]): [string, ReactNode] => [
        label,
        <Transcript title="Fix the flaky reconnect test" view={view} answers={answers} onDecide={() => {}} onAnswer={() => {}} onRetry={() => {}} now={transcriptNow} sessions={new Set(["listed"])} onOpenSession={() => {}} />,
      ]),
      ["Arriving, held part-way", <Arriving />],
      // FLOW-NEW-SESSION-R59: the session just started takes the screen's place, its first message where it stood.
      [
        "Just started, its first message standing until the transcript shows",
        <Transcript
          title="Untitled"
          untitled
          view={{ id: "s1", transcript: emptyTranscript, stream: { state: "subscribing" } }}
          fresh
          first={{ message: firstMessage, row: { step: "session" } }}
          onDecide={() => {}}
          onAnswer={() => {}}
          now={transcriptNow}
        />,
      ],
    ],
  },
  {
    name: "ToolCard",
    wide: true,
    states: [
      ["Running, its clock", <Card steps={[[0, bashCall]]} id="b1" />],
      ["Running, its progress", <Card steps={[[0, readCall], [1, { type: "tool.progress", tool_use_id: "r1", detail: "Reading TRANSCRIPT.md" }]]} />],
      ["Waiting for the user", <Card steps={[[0, bashCall]]} id="b1" waiting />],
      ["Done", <Card steps={[[0, readCall], [2, readDone]]} />],
      ["Under the pointer", <Card steps={[[0, readCall], [2, readDone]]} force="hover" />],
      ["Pressed", <Card steps={[[0, readCall], [2, readDone]]} force="pressed" />],
      ["Keyboard focus", <Card steps={[[0, readCall], [2, readDone]]} force="focus" />],
      ["Open", <Card steps={[[0, bashCall], [42, { type: "tool.result", tool_use_id: "b1", content: testOutput, is_error: false }]]} id="b1" initialOpen />],
      [
        "Failed, open",
        <Card steps={[[0, bashCall], [185, { type: "tool.result", tool_use_id: "b1", content: "error[E0425]: cannot find value `seq` in this scope", is_error: true }]]} id="b1" initialOpen />,
      ],
      ["A subagent's calls, open", <Card steps={subagent} id="a1" initialOpen />],
      ["An image it returned, open", <Card steps={[[0, pictureCall], [1, pictureDone]]} id="p1" initialOpen />],
      [
        "Failed with an image and its text, open",
        <Card steps={[[0, pictureCall], [1, { ...pictureDone, is_error: true, content: "The picture is larger than the model takes; it was scaled down." } as Event]]} id="p1" initialOpen />,
      ],
      ["An image that fails to draw, open", <Card steps={[[0, pictureCall], [1, { ...pictureDone, images: [{ media_type: "image/png", data: headerOnly }] } as Event]]} id="p1" initialOpen />],
      // As narrow as a bubble, so the target overflows.
      [
        "Failed with no input and no output, open",
        <Card
          id="e1"
          initialOpen
          steps={[
            [0, { type: "tool.requested", tool_use_id: "e1", name: "mcp__docs__sync", input: {} }],
            [4, { type: "tool.result", tool_use_id: "e1", content: "", is_error: true }],
          ]}
        />,
      ],
      ["A long path, cut at its start", <div style={{ maxWidth: "var(--size-bubble-max)" }}><Card steps={[[0, longPathCall], [3, readDone]]} /></div>],
      ["A long command, cut at its end", <div style={{ maxWidth: "var(--size-bubble-max)" }}><Card steps={[[0, longCommandCall]]} id="b1" /></div>],
      ["Read from the record, unfinished", <Card steps={[[0, readCall]]} input="record" />],
      ["Stopped, its turn ended without its result", <Card steps={[[0, bashCall], [9, turnStopped]]} id="b1" />],
    ],
  },
  {
    name: "ToolGroup",
    wide: true,
    states: [
      ["Closed", <Group steps={groupDone} />],
      ["Under the pointer", <Group steps={groupDone} force="hover" />],
      ["Pressed", <Group steps={groupDone} force="pressed" />],
      ["Keyboard focus", <Group steps={groupDone} force="focus" />],
      ["Open, with a thought between its calls", <Group steps={groupDone} initialOpen />],
      ["A call running", <Group steps={groupDone.slice(0, -1)} />],
      ["An edit running", <Group steps={groupDone.slice(0, 4)} />],
      ["A call waiting for the user, held open", <Group steps={groupDone.slice(0, 4)} waiting="e1" />],
      ["One call failed", <Group steps={[...groupDone.slice(0, -1), [42, { ...bashDone, is_error: true } as Event]]} />],
      ["One call stopped", <Group steps={[...groupDone.slice(0, -1), [42, turnStopped]]} />],
      ["Every kind of call, cut at its end", <div style={{ maxWidth: "var(--size-bubble-max)" }}><Group steps={[...groupDone.slice(0, 5), ...everyKind]} /></div>],
      // In the transcript's page, whose gap the thinking's room folds away with it.
      ["Thinking after its last call", <div className="transcript-page" style={{ padding: 0 }}><Group steps={[...groupDone, [43, { type: "assistant.thinking", block_id: "m/2", final: false }]]} /></div>],
    ],
  },
  {
    name: "DiffCard",
    wide: true,
    states: [
      ["Done", <Card steps={[[0, editCall], [1, editDone]]} id="e1" />],
      ["Running", <Card steps={[[0, editCall]]} id="e1" />],
      ["Waiting for the user", <Card steps={[[0, editCall]]} id="e1" waiting />],
      ["Under the pointer", <Card steps={[[0, editCall], [1, editDone]]} id="e1" force="hover" />],
      ["Pressed", <Card steps={[[0, editCall], [1, editDone]]} id="e1" force="pressed" />],
      ["Keyboard focus", <Card steps={[[0, editCall], [1, editDone]]} id="e1" force="focus" />],
      ["Closed", <Card steps={[[0, editCall], [1, editDone]]} id="e1" initialOpen={false} />],
      [
        "Failed, keeping its change",
        <Card steps={[[0, editCall], [1, { type: "tool.result", tool_use_id: "e1", content: "String to replace not found in file.", is_error: true }]]} id="e1" />,
      ],
      ["Stopped, keeping its change", <Card steps={[[0, editCall], [9, turnStopped]]} id="e1" />],
      ["A file written whole", <Card steps={[[0, writeCall], [1, editDone]]} id="e1" />],
      ["Made at every occurrence", <Card steps={[[0, renameCall], [1, editDone]]} id="e1" />],
      ["A line wider than the column", <Card steps={[[0, wideCall], [1, editDone]]} id="e1" />],
      ["Several files", <Card steps={[[0, severalCall], [1, editDone]]} id="e1" />],
      ["Two changes in one file", <Card steps={[[0, twoChangesCall], [1, editDone]]} id="e1" />],
    ],
  },
  {
    name: "ThinkingRow",
    wide: true,
    states: [
      ["Thinking", <ThinkingRow item={thought(false)} />],
      ["Thought", <ThinkingRow item={thought(true)} />],
      ["Thought, with a summary", <ThinkingRow item={thought(true, thinkingSummary)} />],
      ["Under the pointer", <ThinkingRow item={thought(true, thinkingSummary)} force="hover" />],
      ["Keyboard focus", <ThinkingRow item={thought(true, thinkingSummary)} force="focus" />],
      ["Open", <ThinkingRow item={thought(true, thinkingSummary)} initialOpen />],
    ],
  },
  {
    name: "SessionTitle",
    wide: true,
    states: [
      ["Default", <Titled />],
      ["Focus", <Titled force="focus" />],
      ["Core not connected", <Titled disabled />],
      ["A backend that can't rename", <Titled onRename={undefined} />],
      ["Editing", <Titled initialDraft={draft} />],
      ["Editing, focus", <Titled initialDraft={draft} force="focus" />],
      ["Blank", <Titled initialDraft="" force="focus" />],
      ["Saving", <Titled initialDraft={draft} renaming={{ state: "sending" }} />],
      ["Refused", <Titled initialDraft={draft} renaming={{ state: "failed", message: "the backend has no record of this session to rename" }} />],
    ],
  },
  {
    name: "ErrorBoundary",
    wide: true,
    states: [
      [
        "A session that cannot be shown",
        <ErrorBoundary what={t("rail.tile.boundaryName")}>
          <ExpectedThrow>
            <Unreadable />
          </ExpectedThrow>
        </ErrorBoundary>,
      ],
    ],
  },
  {
    name: "NewSessionScreen",
    wide: true,
    states: [
      // FLOW-NEW-SESSION-R19: with no project the chip offers to choose a folder, and its list holds Add project… alone.
      ["No project", <NewSessionScreen {...newSession} projects={[]} backends={oneBackend} />],
      ["No project, the project chip open", room(<NewSessionScreen {...newSession} projects={[]} backends={oneBackend} open="project" />)],
      // FLOW-NEW-SESSION-R27: the trust question above the box, holding the focal glow.
      ["Asking to trust a folder", <NewSessionScreen {...newSession} backends={oneBackend} initialAsking="D:\Clones\stranger" />],
      [
        "Asking, from the keyboard",
        <NewSessionScreen {...newSession} backends={oneBackend} initialAsking="D:\Clones\stranger" forceCancelFocus />,
      ],
      // FLOW-NEW-SESSION-R42: while a picked folder is checked, then added after Trust, the screen says so and sends nothing.
      ["Checking a folder", <NewSessionScreen {...newSession} backends={oneBackend} initialText="Fix the build" adding={{ state: "finding" }} />],
      ["Adding a project", <NewSessionScreen {...newSession} backends={oneBackend} initialText="Fix the build" adding={{ state: "adding" }} />],
      [
        "Adding a folder refused",
        <NewSessionScreen {...newSession} backends={oneBackend} adding={{ state: "failed", message: "D:\\Projects\\nowhere does not exist" }} />,
      ],
      ["Ready, at the defaults", <NewSessionScreen {...newSession} backends={oneBackend} forceFocus />],
      // FLOW-NEW-SESSION-R57, R58: the first send carries the column to the foot and the message out of the box above
      // it, the start row beneath it saying where the start is.
      ["The first send, a quarter of the way: the column moving, the message fading in", <FirstSend held={1 / 4} row={{ step: "worktree" }} />],
      ["The first send, creating the worktree", <FirstSend row={{ step: "worktree" }} />],
      ["The first send, starting the session", <FirstSend />],
      ["The first send, copying its attachments", <FirstSend row={{ step: "copying", share: 0.4 }} />],
      ["Project without version control", <NewSessionScreen {...newSession} backends={oneBackend} projectId="p3" />],
      ["Backend missing, beside one available", room(<NewSessionScreen {...newSession} open="backend" />)],
      // FLOW-SIGN-IN-R22: a signed-out backend reads Signed out and is choosable; alone with none chosen, the button
      // reads No backend and the status line leaves it to the sign-in note above it.
      [
        "Backend signed out, beside one available",
        room(<NewSessionScreen {...newSession} backends={{ local: [claudeCode, { ...copilot("signed_out"), version: "1.0.0" }] }} open="backend" />),
      ],
      [
        "Signed-out backend chosen, beside one available",
        <NewSessionScreen {...newSession} backends={{ local: [claudeCode, { ...copilot("signed_out"), version: "1.0.0" }] }} initialBackend="copilot" />,
      ],
      ["Backend signed out, the only one", <NewSessionScreen {...newSession} backends={{ local: [{ ...claudeCode, status: "signed_out" }] }} />],
      // FLOW-SIGN-IN: the sign-in note above the composer, in each of its states (docs/design/COMPOSER.md).
      ["Signed out, Sign in with keyboard focus", <NewSessionScreen {...newSession} backends={signedOut()} forceSignIn="focus" />],
      ["Signing in, starting", <NewSessionScreen {...newSession} backends={signedOut()} signIns={signInSaid({ phase: "starting" })} />],
      ["Signing in, starting, keyboard focus", <NewSessionScreen {...newSession} backends={signedOut()} signIns={signInSaid({ phase: "starting" })} forceSignIn="focus" />],
      ["Signing in, waiting in the browser", <NewSessionScreen {...newSession} backends={signedOut(true)} />],
      ["Signing in, waiting, Cancel with keyboard focus", <NewSessionScreen {...newSession} backends={signedOut(true)} forceSignIn="focus" />],
      ["Sign-in couldn't be started", <NewSessionScreen {...newSession} backends={signedOut()} signIns={signInSaid({ said: { kind: "refused", reason: "Ersa has no sign-in for Claude Code." } })} />],
      ["Sign-in page couldn't be opened", <NewSessionScreen {...newSession} backends={signedOut()} signIns={signInSaid({ said: { kind: "unopened" } })} />],
      ["Sign-in didn't finish", <NewSessionScreen {...newSession} backends={signedOut()} signIns={signInSaid({ said: { kind: "failed", reason: "The account has no plan that includes Claude Code." } })} />],
      ["Sign-in took too long", <NewSessionScreen {...newSession} backends={signedOut()} signIns={signInSaid({ said: { kind: "timedOut" } })} />],
      ["Signed in, still signed out", <NewSessionScreen {...newSession} backends={signedOut()} signIns={signInSaid({ said: { kind: "stillSignedOut" } })} />],
      ["Signed out, beside a backend that isn't working", <NewSessionScreen {...newSession} backends={{ local: [{ ...claudeCode, status: "signed_out" }, { ...copilot("error"), version: "1.0.0" }] }} />],
      ["Signed out, asking to trust a folder", <NewSessionScreen {...newSession} backends={signedOut()} initialAsking="D:\Clones\stranger" />],
      ["No backend available", <NewSessionScreen {...newSession} backends={{ local: [{ ...claudeCode, status: "error" }] }} />],
      ["Detecting backends", <NewSessionScreen {...newSession} backends={{}} />],
      // FLOW-NEW-SESSION-R11: the listing failed, which is not a host without backends.
      ["Backend detection failed", <NewSessionScreen {...newSession} backends={{ local: [] }} backendFailures={{ local: "The host didn't answer in time." }} />],
      ["A chip open", room(<NewSessionScreen {...newSession} backends={oneBackend} open="permission_mode" />)],
      // FLOW-NEW-SESSION-R46: the default reads as the listed model it stands for, marked, with no Default row.
      ["The model chip open, at the default", room(<NewSessionScreen {...newSession} backends={oneBackend} open="model" />)],
      // FLOW-NEW-SESSION-R47: with no level chosen the effort reads the level the backend marks, marked, in a list of the
      // levels alone.
      ["The effort chip open, at the backend's default", room(<NewSessionScreen {...newSession} backends={oneBackend} open="effort" />)],
      // A backend that marks no default effort: the chip reads Default, the first row of its list.
      [
        "The effort chip open, at Default",
        room(<NewSessionScreen {...newSession} backends={{ local: [{ ...claudeCode, efforts: claudeCode.efforts.map((e) => ({ ...e, default: false })) }] }} open="effort" />),
      ],
      // A model that takes no effort leaves the effort chip in its place, unavailable, reading None.
      [
        "A model that takes no effort",
        <NewSessionScreen
          {...newSession}
          backends={oneBackend}
          projectId="p1"
          lastUsed={{ p1: { host_id: "local", project_id: "p1", workspace: "isolated", backend: "claude-code", model: "claude-haiku-4-5-20251001", permission_mode: "default" } }}
        />,
      ],
      // FLOW-NEW-SESSION-R14: most recently used first, with path, kind and trust, the chosen one marked.
      ["The project chip open", room(<NewSessionScreen {...newSession} backends={oneBackend} projectId="p2" open="project" />)],
      // The Worktree checkbox (issue 412): checked by default, unchecked as last left, and under the pointer, pressed and
      // with keyboard focus. "Starting" shows it unavailable.
      [
        "Worktree unchecked",
        <NewSessionScreen
          {...newSession}
          backends={oneBackend}
          projectId="p1"
          lastUsed={{ p1: { host_id: "local", project_id: "p1", workspace: "root", backend: "claude-code", permission_mode: "default" } }}
        />,
      ],
      ["Worktree hovered", <NewSessionScreen {...newSession} backends={oneBackend} force={{ key: "workspace", state: "hover" }} />],
      ["Worktree pressed", <NewSessionScreen {...newSession} backends={oneBackend} force={{ key: "workspace", state: "pressed" }} />],
      ["Worktree with keyboard focus", <NewSessionScreen {...newSession} backends={oneBackend} force={{ key: "workspace", state: "focus" }} />],
      [
        "Starting",
        <NewSessionScreen
          {...newSession}
          backends={oneBackend}
          initialText="Find why the reconnect test is flaky."
          starting={{ state: "sending" }}
          onStop={() => {}}
        />,
      ],
      [
        "Start refused",
        <NewSessionScreen
          {...newSession}
          backends={oneBackend}
          initialText="Find why the reconnect test is flaky."
          starting={{ state: "failed", message: "Claude Code is not logged in. Run claude and log in, then try again." }}
        />,
      ],
    ],
  },
  {
    // The backend button (docs/design/COMPOSER.md, The session controls): the backend's icon alone, above the box.
    name: "BackendButton",
    wide: true,
    states: [
      ["Default", <BackendButton backends={[claudeCode, copilot("missing")]} value="claude-code" onChoose={() => {}} />],
      ["Hover", <BackendButton backends={[claudeCode, copilot("missing")]} value="claude-code" onChoose={() => {}} force="hover" />],
      ["Focus", <BackendButton backends={[claudeCode, copilot("missing")]} value="claude-code" onChoose={() => {}} force="focus" />],
      ["Pressed", <BackendButton backends={[claudeCode, copilot("missing")]} value="claude-code" onChoose={() => {}} force="pressed" />],
      // While the first message is on its way.
      ["Disabled", <BackendButton backends={[claudeCode, copilot("missing")]} value="claude-code" onChoose={() => {}} disabled />],
      ["Antigravity", <BackendButton backends={[claudeCode, antigravity]} value="antigravity" onChoose={() => {}} />],
      ["Antigravity, hover", <BackendButton backends={[claudeCode, antigravity]} value="antigravity" onChoose={() => {}} force="hover" />],
      ["Antigravity, disabled", <BackendButton backends={[claudeCode, antigravity]} value="antigravity" onChoose={() => {}} disabled />],
      // FLOW-NEW-SESSION-R07, R11: none can run, or the host couldn't list them.
      ["No backend", <BackendButton backends={[copilot("missing")]} onChoose={() => {}} />],
      ["Detection failed", <BackendButton backends={[]} detectionFailed onChoose={() => {}} />],
      // FLOW-NEW-SESSION-R49: under a session it shows the session's backend and opens nothing.
      ["Under a session", sessionBackend],
      ["Under a session, Antigravity", <BackendButton backends={[antigravity]} value="antigravity" onChoose={() => {}} readOnly />],
      // Its list opens upward, as the attach menu's does.
      ["Open", <div className="gallery-room-before gallery-list-above"><BackendButton backends={[claudeCode, copilot("missing")]} value="claude-code" onChoose={() => {}} open /></div>],
    ],
  },
  {
    name: "Chip",
    // On the canvas, as the session controls stand, so the hover fill shows as it does on the screen.
    wide: true,
    states: [
      ["Default", <Chip {...chip} />],
      ["Hover", <Chip {...chip} force="hover" />],
      ["Focus", <Chip {...chip} force="focus" />],
      ["Pressed", <Chip {...chip} force="pressed" />],
      ["Disabled", <Chip {...chip} disabled />],
      ["A problem", <Chip name="Backend" placeholder="No backend" problem options={[]} onChoose={() => {}} />],
      // Under a running session: the session's value, without the chevron, unchanged under the pointer.
      ["In a session", <Chip {...chip} readOnly />],
      // A session's model, effort or permission mode while it is not running: the chevron's place kept, faded out.
      ["In a session, keeping the chevron's place", <Chip {...chip} readOnly keepsChevron />],
      ["Detecting backends", <Chip name="Backend" placeholder="Detecting backends…" pending options={[]} onChoose={() => {}} disabled />],
      // Where the window has no room beneath, the list opens above its chip.
      ["Open above", <div className="gallery-room-before gallery-list-above">{<Chip {...chip} initialOpen />}</div>],
      ["Open, an option with keyboard focus", room(<Chip {...chip} initialOpen forceOption={{ id: "acceptEdits", state: "focus" }} />)],
      ["Open", room(<Chip {...chip} initialOpen />)],
      ["Open, an option hovered", room(<Chip {...chip} initialOpen forceOption={{ id: "acceptEdits", state: "hover" }} />)],
      ["Open, an option pressed", room(<Chip {...chip} initialOpen forceOption={{ id: "acceptEdits", state: "pressed" }} />)],
      ["Open, options with descriptions", room(<Chip {...describedChip} />)],
      ["Open, a described option hovered", room(<Chip {...describedChip} forceOption={{ id: "acceptEdits", state: "hover" }} />)],
      ["Open, a described option with keyboard focus", room(<Chip {...describedChip} forceOption={{ id: "acceptEdits", state: "focus" }} />)],
      ["Open, a described option pressed", room(<Chip {...describedChip} forceOption={{ id: "acceptEdits", state: "pressed" }} />)],
      ["Open, two lines and an action", room(<Chip {...projectChip} forceOption={{ id: "p2", state: "hover" }} />)],
      // The action as it will be once it can be taken, with its shortcut.
      ["Open, the action available", room(<Chip {...projectChip} action={{ ...projectChip.action, onChoose: () => {} }} />)],
      [
        "Open, with statuses",
        room(
          <Chip
            name="Backend"
            value="claude-code"
            options={[
              { id: "claude-code", label: "Claude Code", status: "2.1.302" },
              { id: "copilot", label: "GitHub Copilot", status: t("sessionControls.notFoundStatus"), unavailable: true },
              { id: "codex", label: "codex", status: t("sessionControls.detectionFailedStatus"), failed: true, unavailable: true },
            ]}
            onChoose={() => {}}
            initialOpen
          />,
        ),
      ],
      [
        "Open, an unavailable option under the pointer",
        room(
          <Chip
            name="Backend"
            value="claude-code"
            options={[
              { id: "claude-code", label: "Claude Code", status: "2.1.302" },
              { id: "copilot", label: "GitHub Copilot", status: t("sessionControls.notFoundStatus"), unavailable: true },
            ]}
            onChoose={() => {}}
            initialOpen
            forceOption={{ id: "copilot", state: "hover" }}
          />,
        ),
      ],
    ],
  },
  {
    name: "ContextRing",
    states: [
      // LAY-SHELL, Context: each band, the empty ring and the smallest arc, in the session controls and on a tile.
      ["Not reported yet", <ContextRing />],
      ["Nothing used", <ContextRing used={0} />],
      ["Under 1 percent", <ContextRing used={0.003} />],
      ["Quiet, up to half", <ContextRing used={0.42} />],
      ["Caution, past half", <ContextRing used={0.65} />],
      ["Danger, past four fifths", <ContextRing used={0.93} />],
      ["On a tile, not reported yet", <ContextRing size="ring-sm" />],
      ["On a tile, under 1 percent", <ContextRing used={0.003} size="ring-sm" />],
      ["On a tile, quiet", <ContextRing used={0.42} size="ring-sm" />],
      ["On a tile, caution", <ContextRing used={0.65} size="ring-sm" />],
      ["On a tile, danger", <ContextRing used={0.93} size="ring-sm" />],
      // In the session controls the ring reads the nearest limit, a usage window here, and names it (issue 422).
      ["A window in caution", <ContextRing used={0.3} windows={[{ ...weeklyWindow, resets_at: undefined }]} />],
      ["A window in danger", <ContextRing used={0.3} windows={[{ ...fiveHourWindow, resets_at: undefined }]} />],
      [
        "Keyboard focus, every reading listed",
        <div className="gallery-ring-room">
          <ContextRing used={0.3} windows={[weeklyWindow, fiveHourWindow, fableWindow]} now={galleryNow} force="focus" />
        </div>,
      ],
    ],
  },
  {
    // The title bar in place of Windows' own, over the rail, the transcript area and the workbench, and its window
    // buttons in each state (docs/design/TITLE-BAR.md; CMP-TITLE-BAR). The window is active unless a scene says not.
    name: "TitleBar",
    wide: true,
    states: [
      ["Over the rail and the transcript area", titleBar({ inactive: false })],
      ["With the workbench open", titleBar({ inactive: false }, true)],
      ["Minimize under the pointer", titleBar({ inactive: false, button: "minimize", state: "hover" })],
      ["Minimize pressed", titleBar({ inactive: false, button: "minimize", state: "pressed" })],
      ["Maximize under the pointer", titleBar({ inactive: false, button: "maximize", state: "hover" })],
      ["Maximize pressed", titleBar({ inactive: false, button: "maximize", state: "pressed" })],
      ["Close under the pointer", titleBar({ inactive: false, button: "close", state: "hover" })],
      ["Close pressed", titleBar({ inactive: false, button: "close", state: "pressed" })],
      ["Maximized: Restore", titleBar({ inactive: false, maximized: true })],
      ["Restore under the pointer", titleBar({ inactive: false, maximized: true, button: "maximize", state: "hover" })],
      ["The window not active", titleBar({ inactive: true }, true)],
      ["The window not active, Close under the pointer", titleBar({ inactive: true, button: "close", state: "hover" })],
      ["Menu button under the pointer", titleBar({ inactive: false }, false, { force: "hover" })],
      ["Menu button pressed", titleBar({ inactive: false }, false, { force: "pressed" })],
      ["Menu button, keyboard focus", titleBar({ inactive: false }, false, { force: "focus" })],
      ["The menu open", titleBar({ inactive: false }, false, { initial: { shows: "all" } })],
      ["The menu open, File open", titleBar({ inactive: false }, false, { initial: { shows: "all", submenu: 0 } })],
      ["The menu open, View open, Developer pane checked", titleBar({ inactive: false }, true, { workbenchOpen: true, initial: { shows: "all", submenu: 1 } })],
      [
        "File open while Ersa can't reach the sessions",
        titleBar({ inactive: false }, false, { offline: t("rail.tile.offlineReason"), initial: { shows: "all", submenu: 0 } }, true),
      ],
      ["File alone, as Alt+F opens it", titleBar({ inactive: false }, false, { initial: { shows: "file" } }, true)],
    ],
  },
  {
    // The workbench at the window's right with the developer pane's head (docs/design/WORKBENCH.md, The workbench).
    name: "Workbench",
    wide: true,
    states: [
      ["Open", workbench()],
      ["Resize edge under the pointer", workbench("hover")],
      ["Resize edge dragged", workbench("pressed")],
      ["Resize edge, keyboard focus", workbench("focus")],
    ],
  },
  {
    // The developer pane: its toolbar, the list of raw log lines and the detail (docs/design/WORKBENCH.md, The
    // developer pane, The list and The detail; FLOW-READ-RAW-LOG).
    name: "DeveloperPane",
    wide: true,
    states: [
      ["Following the end", rawLog()],
      ["A row under the pointer", rawLog({ force: { list: { hover: 57 } } })],
      ["The list with keyboard focus, no row selected", rawLog({ force: { list: { focus: true } } })],
      ["A selected row, and its line in the detail", rawLog({ force: { list: { selected: 57 } } })],
      ["A selected row, the list with keyboard focus", rawLog({ force: { list: { selected: 57, focus: true } } })],
      ["A line Core cut, in the detail", rawLog({ force: { list: { selected: 58 } } })],
      ["A line that is not JSON, in the detail", rawLog({ view: rawLogView({ lines: [...rawLogLines(0, 59), { index: 59, ts: rawLogLines(59, 1)[0]!.ts, dir: "backend", line: "Claude Code 2.1.316: session started in D:/code/alpha, model opus, effort low." }] }), force: { list: { selected: 59 } } })],
      ["Copy under the pointer", rawLog({ force: { list: { selected: 57, detail: { copy: "hover" } } } })],
      ["Copy pressed", rawLog({ force: { list: { selected: 57, detail: { copy: "pressed" } } } })],
      ["Copy, keyboard focus", rawLog({ force: { list: { selected: 57, detail: { copy: "focus" } } } })],
      ["Copied", rawLog({ force: { list: { selected: 57, detail: { copied: true } } } })],
      ["Close line under the pointer", rawLog({ force: { list: { selected: 57, detail: { close: "hover" } } } })],
      ["Close line, keyboard focus", rawLog({ force: { list: { selected: 57, detail: { close: "focus" } } } })],
      ["The filter field, keyboard focus", rawLog({ force: { field: "focus" } })],
      ["Open diagnostic log under the pointer", rawLog({ force: { openLog: "hover" } })],
      ["Open diagnostic log pressed", rawLog({ force: { openLog: "pressed" } })],
      ["Open diagnostic log, keyboard focus", rawLog({ force: { openLog: "focus" } })],
      ["Open diagnostic log, unavailable in a build attached to a label", rawLog({ attachedTo: "replay-3" })],
      ["Open diagnostic log, unavailable, keyboard focus", rawLog({ attachedTo: "replay-3", force: { openLog: "focus" } })],
      ["The diagnostic log couldn't be opened", rawLog({ force: { unopened: "There's no diagnostic log at C:\\Users\\you\\AppData\\Local\\Ersa\\core.log yet." } })],
      ["Both problems: the raw log can't be read, and the diagnostic log couldn't be opened", rawLog({ view: rawLogView({ failure: "Core isn't running." }), force: { unopened: "There's no diagnostic log at C:\\Users\\you\\AppData\\Local\\Ersa\\core.log yet." } })],
      ["The toolbar in two rows at a narrow width, with a filter and its count", rawLog({ force: { filter: "stream" } })],
      ["The toolbar in one row at the workbench's first width", rawLogWide()],
      ["The toolbar in one row, with a filter and its count", rawLogWide({ force: { filter: "stream" } })],
      ["The toolbar in one row, Open diagnostic log with keyboard focus", rawLogWide({ force: { openLog: "focus" } })],
      ["A filter, with its count", rawLog({ force: { filter: "user" } })],
      ["A filter no line contains", rawLog({ force: { filter: "permission_denied" } })],
      ["Earlier lines are no longer held", rawLog({ view: rawLogView({ lines: rawLogLines(1_200, 6), earlier: true }) })],
      ["Scrolled away, Jump to latest", rawLog({ force: { list: { away: 3 } } })],
      ["Jump to latest under the pointer", rawLog({ force: { list: { away: 3, jump: "hover" } } })],
      ["Jump to latest pressed", rawLog({ force: { list: { away: 3, jump: "pressed" } } })],
      ["Jump to latest, keyboard focus", rawLog({ force: { list: { away: 3, jump: "focus" } } })],
      ["Scrolled away, nothing new yet", rawLog({ force: { list: { away: 0 } } })],
      ["The raw log can't be read", rawLog({ view: rawLogView({ failure: "Core isn't running. Start Ersa again, or check the app log for why it stopped." }) })],
      ["No active session", rawLog({ view: undefined, session: undefined })],
      ["Reading", rawLog({ view: rawLogView({ lines: [], read: false }) })],
      ["No lines yet", rawLog({ view: rawLogView({ lines: [] }) })],
      ["No lines yet, and a read failed", rawLog({ view: rawLogView({ lines: [], failure: "Core isn't running." }) })],
    ],
  },
  {
    // Above the composer while a backend isn't signed in (FLOW-SIGN-IN; docs/design/COMPOSER.md, The sign-in note).
    name: "SignInNote",
    wide: true,
    states: [
      ["Signed out", signInNote({ kind: "signedOut" })],
      ["Signed out, holding the focal glow", signInNote({ kind: "signedOut" }, { focal: true })],
      // Under a session whose message failed as not signed in (FLOW-SIGN-IN-R17): its own words.
      ["Signed out, under a session", signInNote({ kind: "signedOut" }, { place: "session" })],
      ["Sign in under the pointer", signInNote({ kind: "signedOut" }, { force: "hover" })],
      ["Sign in pressed", signInNote({ kind: "signedOut" }, { force: "pressed" })],
      ["Sign in, keyboard focus", signInNote({ kind: "signedOut" }, { force: "focus" })],
      ["Starting", signInNote({ kind: "starting" })],
      ["Starting, keyboard focus", signInNote({ kind: "starting" }, { force: "focus" })],
      ["Waiting in the browser", signInNote({ kind: "waiting" })],
      ["Cancel under the pointer", signInNote({ kind: "waiting" }, { force: "hover" })],
      ["Cancel, keyboard focus", signInNote({ kind: "waiting" }, { force: "focus" })],
      ["Canceling, Sign in held", signInNote({ kind: "canceling" })],
      ["Couldn't be started", signInNote({ kind: "signedOut", said: { kind: "refused", reason: "Ersa has no sign-in for Claude Code." } })],
      ["Page couldn't be opened", signInNote({ kind: "signedOut", said: { kind: "unopened" } })],
      ["Didn't finish, with the backend's reason", signInNote({ kind: "signedOut", said: { kind: "failed", reason: "The account has no plan that includes Claude Code. Ask your organization's admin, or choose another account on the sign-in page." } })],
      ["Didn't finish, no reason", signInNote({ kind: "signedOut", said: { kind: "failed" } })],
      ["Took too long", signInNote({ kind: "signedOut", said: { kind: "timedOut" } })],
      ["Still signed out", signInNote({ kind: "signedOut", said: { kind: "stillSignedOut" } })],
    ],
  },
  {
    // In place of the composer for an archived session (FLOW-ARCHIVE-DELETE-SESSION, step 2).
    name: "ArchivedNote",
    wide: true,
    states: [
      ["At rest", <ArchivedNote onResume={() => {}} />],
      ["Resume under the pointer", <ArchivedNote onResume={() => {}} force="hover" />],
      ["Resume pressed", <ArchivedNote onResume={() => {}} force="pressed" />],
      ["Resume, keyboard focus", <ArchivedNote onResume={() => {}} force="focus" />],
      ["Resuming", <ArchivedNote onResume={() => {}} resuming={{ state: "sending" }} />],
      ["Resuming, keyboard focus", <ArchivedNote onResume={() => {}} resuming={{ state: "sending" }} force="focus" />],
      // FLOW-CLEAN-UP-R21: the session's folder being put back while its Resume is unanswered.
      ["Putting the folder back", <ArchivedNote onResume={() => {}} resuming={{ state: "sending", progress: { phase: "puttingBack" } }} />],
      [
        "Putting the folder back, keyboard focus",
        <ArchivedNote onResume={() => {}} resuming={{ state: "sending", progress: { phase: "puttingBack" } }} force="focus" />,
      ],
      [
        "Resume refused",
        <ArchivedNote onResume={() => {}} resuming={{ state: "failed", message: "session.resume: resuming a stopped session arrives with milestone M1" }} />,
      ],
      // PROTO-CORE-API-R80: the catalog's words for a put-away folder whose branch is gone.
      ["Resume refused, branch gone", <ArchivedNote onResume={() => {}} resuming={{ state: "failed", message: t("errors.refusal.branchGoneError") }} />],
    ],
  },
  {
    name: "Composer",
    wide: true,
    states: [
      ["Empty", <Composer autoFocus={false} onSend={async () => false} />],
      // Ended: its values, as pills that do not open; model, effort and permission mode keep the chevron's place.
      ["Under a session, with its values", <Composer autoFocus={false} onSend={async () => false} backend={sessionBackend} controls={sessionControls()} />],
      // A session in the project's own folder: the Worktree checkbox unavailable and unchecked (issue 412).
      [
        "Under a session in the project folder",
        <Composer
          autoFocus={false}
          onSend={async () => false}
          backend={sessionBackend} controls={sessionControls({ values: { host_id: hello.host.id, project_id: "p1", workspace: "root", backend: "claude-code", model: "opus", effort: "high", permission_mode: "default" } })}
        />,
      ],
      // Running: model, effort and permission mode open (FLOW-NEW-SESSION-R62).
      ["Under a running session", <Composer autoFocus={false} onSend={async () => false} backend={sessionBackend} controls={sessionControls({ changeable: true })} />],
      // No reading yet: no ring, and no room kept for it (docs/design/COMPOSER.md, The context ring).
      ["Under a session, no reading yet", <Composer autoFocus={false} onSend={async () => false} backend={sessionBackend} controls={sessionControls({ changeable: true, used: undefined })} />],
      // The first reading: the ring fading in as the chips slide aside, held half-way.
      ["Under a session, the first reading arriving", <RingArrives held={1 / 2} />],
      ["Under a running session, a chip open", menuRoom(<Composer autoFocus={false} onSend={async () => false} backend={sessionBackend} controls={sessionControls({ changeable: true, open: "model" })} />)],
      [
        "Under a running session, a change refused",
        statusRoom(
          <Composer
            autoFocus={false}
            onSend={async () => false}
            refusedChange="Ersa can't change the effort. The model takes no effort high."
            backend={sessionBackend} controls={sessionControls({ changeable: true })}
          />,
        ),
      ],
      // FLOW-SIGN-IN-R17, R18: the sign-in note at the top of the column, the status line saying what it says beneath it.
      [
        "Under a running session, not signed in, a change refused",
        <Composer
          autoFocus={false}
          onSend={async () => false}
          note={signInNote({ kind: "signedOut" }, { place: "session" })}
          refusedChange="Ersa can't change the effort. The model takes no effort high."
          backend={sessionBackend} controls={sessionControls({ changeable: true })}
        />,
      ],
      [
        "Under a running session, signing in",
        <Composer autoFocus={false} onSend={async () => false} note={signInNote({ kind: "waiting" }, { place: "session" })} backend={sessionBackend} controls={sessionControls({ changeable: true })} />,
      ],
      // The note takes room at the top of the composer's column; the transcript above gives it up and keeps its end in view.
      ["A session's stage, not signed in", <SessionStage noted />],
      // The note fades out as a sign-in ends, held half-way: the status line keeps its place above the box beneath it.
      ["A session's stage, the note fading out, a change refused", <SessionStage noted held refusedChange="Ersa can't change the effort. The model takes no effort high." />],
      ["Hover", <Composer autoFocus={false} onSend={async () => false} force="hover" />],
      ["Send under the pointer", <Composer autoFocus={false} onSend={async () => false} initialText="Run the tests again." forceSend="hover" />],
      ["Send pressed", <Composer autoFocus={false} onSend={async () => false} initialText="Run the tests again." forceSend="pressed" />],
      ["Focus", <Composer autoFocus={false} onSend={async () => false} force="focus" />],
      // A permission request holds the screen's focal glow, so the box shows focus by its edge alone.
      ["Focus, a permission request open", <Composer autoFocus={false} onSend={async () => false} force="focus" quietFocus />],
      ["Typed", <Composer autoFocus={false} onSend={async () => false} initialText="Run the tests again, then summarise what failed." />],
      // From the moment of sending until the turn ends, send is stop.
      ["Sending", <Composer autoFocus={false} onSend={async () => false} initialText="Run the tests again." sending={{ state: "sending" }} onStop={() => {}} />],
      ["The agent working", <Composer autoFocus={false} onSend={async () => false} initialText="Then update the changelog." working onStop={() => {}} />],
      ["Stop under the pointer", <Composer autoFocus={false} onSend={async () => false} working onStop={() => {}} forceSend="hover" />],
      ["Stop pressed", <Composer autoFocus={false} onSend={async () => false} working onStop={() => {}} forceSend="pressed" />],
      ["Stop with keyboard focus", <Composer autoFocus={false} onSend={async () => false} working onStop={() => {}} forceSend="focus" />],
      // FLOW-SEND-MESSAGE-R20: stop once chosen, until the turn ends, and with keyboard focus on it.
      ["Stop chosen", <Composer autoFocus={false} onSend={async () => false} working stopping onStop={() => {}} />],
      ["Stop chosen, with keyboard focus", <Composer autoFocus={false} onSend={async () => false} working stopping onStop={() => {}} forceSend="focus" />],
      // FLOW-NEW-SESSION-R63: the running turn follows the permission mode it began in.
      ["A permission mode that waits for the turn's end", statusRoom(<Composer autoFocus={false} onSend={async () => false} working onStop={() => {}} modeWaits={{ mode: "Auto", turnMode: "Default" }} />)],
      // FLOW-SEND-MESSAGE-R19: a message waiting in the backend, named in the window that sent it, else counted.
      ["A message waiting", statusRoom(<Composer autoFocus={false} onSend={async () => false} working onStop={() => {}} waiting={{ count: 1, name: "Then update the changelog and the release notes for the next version, tag the release once both are merged, and post a short summary of what changed in the team channel" }} />)],
      ["Messages waiting", statusRoom(<Composer autoFocus={false} onSend={async () => false} working onStop={() => {}} waiting={{ count: 2 }} />)],
      // Stop turns back into send with focus kept, often with nothing left to send.
      ["Send with keyboard focus, nothing to send", <Composer autoFocus={false} onSend={async () => false} forceSend="focus" />],
      [
        "Refused",
        statusRoom(
          <Composer autoFocus={false} onSend={async () => false} initialText="Run the tests again." sending={{ state: "failed", message: refusal }} />,
        ),
      ],
      [
        "Can't reach the sessions, trying again",
        statusRoom(<Composer autoFocus={false} onSend={async () => false} initialText="Run the tests again." unavailable="reconnecting" />),
      ],
      ["Can't reach the sessions", statusRoom(<Composer autoFocus={false} onSend={async () => false} unavailable="unreachable" />)],
      ["Detecting backends", statusRoom(<Composer autoFocus={false} onSend={async () => false} unavailable="detecting" />)],
      // Every backend missing (FLOW-NEW-SESSION-R52): a host listing one names it; one listing several doesn't.
      ["Can't find Claude Code", statusRoom(<Composer autoFocus={false} onSend={async () => false} unavailable={{ cantFind: "Claude Code" }} />)],
      ["Can't find a backend", statusRoom(<Composer autoFocus={false} onSend={async () => false} unavailable={{ cantFind: undefined }} />)],
      ["A backend not working", statusRoom(<Composer autoFocus={false} onSend={async () => false} unavailable={{ failedBackend: "Claude Code" }} />)],
      [
        "Backends can't be listed",
        statusRoom(<Composer autoFocus={false} onSend={async () => false} unavailable={{ detectionFailed: "The host didn't answer in time." }} />),
      ],
      // FLOW-SEND-MESSAGE-R23: the system's dialog for an attachment failed to open.
      ["The attach dialog failed to open", statusRoom(<Composer {...attachProps} initialText="Match the mockup." forceDialogFailed />)],
      ["The attach menu open", menuRoom(<Composer {...attachProps} attachMenuOpen />)],
      ["An attach choice under the pointer", menuRoom(<Composer {...attachProps} attachMenuOpen forceAttachChoice={{ what: "images", state: "hover" }} />)],
      ["An attach choice pressed", menuRoom(<Composer {...attachProps} attachMenuOpen forceAttachChoice={{ what: "images", state: "pressed" }} />)],
      ["An attach choice with keyboard focus", menuRoom(<Composer {...attachProps} attachMenuOpen forceAttachChoice={{ what: "files", state: "focus" }} />)],
      ["Attachments, one that will be copied", <Composer {...attachProps} initialText="Match the mockup." initialAttachments={galleryAttachments} />],
      [
        "An attachment Ersa can't send",
        <Composer
          {...attachProps}
          initialText="Match the mockup."
          initialAttachments={[galleryAttachments[0], { ...galleryAttachments[1], problem: "This image is larger than Claude Code takes." }]}
        />,
      ],
      [
        "Copying attachments",
        statusRoom(<Composer {...attachProps} initialAttachments={galleryAttachments} sending={{ state: "sending", progress: { phase: "copying", share: 0.4 } }} onStop={() => {}} />),
      ],
      // FLOW-CLEAN-UP-R05: the session's folder is put back before the message goes.
      ["Putting the folder back", statusRoom(<Composer {...attachProps} initialText="Match the mockup." sending={{ state: "sending", progress: { phase: "puttingBack" } }} onStop={() => {}} />)],
      ["Starting the backend", statusRoom(<Composer {...attachProps} initialText="Match the mockup." sending={{ state: "sending", progress: { phase: "starting" } }} onStop={() => {}} />)],
      ["Can't tell whether it was sent", statusRoom(<Composer {...attachProps} initialText="Match the mockup." initialAttachments={galleryAttachments} sending={{ state: "unknown" }} />)],
      // FLOW-SEND-MESSAGE-R08: files dragged over the box, and an image pasted into the words.
      ["Files dragged over the box", <Composer {...attachProps} forceDragOver />],
      ["Files dragged over the box, focused", <Composer {...attachProps} forceDragOver force="focus" />],
      [
        "A pasted image",
        <Composer
          {...attachProps}
          initialText="This is the layout I mean."
          initialAttachments={[{ path: "pasted:1", name: "Pasted image", kind: "image", detail: "84 KB", inline: { media_type: "image/png", data: picture.trim() } }]}
        />,
      ],
      // A pasted image's preview beside chips, and one that fails to draw, keeping its place (FLOW-SEND-MESSAGE-R27).
      [
        "A pasted image beside other attachments, and one that fails to draw",
        <Composer
          {...attachProps}
          initialAttachments={[
            { path: "pasted:1", name: "Pasted image", kind: "image", detail: "84 KB", inline: { media_type: "image/png", data: picture.trim() } },
            { path: "pasted:2", name: "Pasted image", kind: "image", detail: "29 bytes", inline: { media_type: "image/png", data: headerOnly } },
            ...galleryAttachments,
          ]}
        />,
      ],
      // An image preview's remove over the picture, under the pointer, pressed and with keyboard focus (FLOW-SEND-MESSAGE-R28).
      ...(["hover", "pressed", "focus"] as const).map((state): [string, ReactNode] => [
        `An image preview's remove, ${state === "hover" ? "under the pointer" : state === "pressed" ? "pressed" : "with keyboard focus"}`,
        <Composer {...attachProps} forcePreviewRemove={state} initialAttachments={[{ path: "pasted:1", name: "Pasted image", kind: "image", detail: "84 KB", inline: { media_type: "image/png", data: picture.trim() } }, galleryAttachments[1]]} />,
      ]),
    ],
  },
  {
    name: "Icon",
    states: [
      ["At icon, beside ui type", <span className="gallery-icon-row"><Icon icon={Plus} /> New session</span>],
      ["At icon-sm, beside ui-small type", <span className="gallery-icon-row"><Icon icon={ChevronDown} size="icon-sm" /> ersa <Icon icon={ChevronRight} size="icon-sm" /></span>],
      ["At icon-xs, a mark in a tile", <span className="gallery-icon-row"><Icon icon={ChevronRight} size="icon-xs" /></span>],
      ["A mark that carries state, in its tone", <span className="gallery-icon-row"><span className="gallery-icon-caution"><Icon icon={ShieldAlert} size="icon-sm" /></span> Not trusted</span>],
      ["Icon button", <IconButton icon={X} label="Close" />],
      ["Icon button hover", <IconButton icon={X} label="Close" force="hover" />],
      ["Icon button focus", <IconButton icon={X} label="Close" force="focus" />],
      ["Icon button pressed", <IconButton icon={X} label="Close" force="pressed" />],
      ["Icon button disabled", <IconButton icon={X} label="Close" disabled />],
    ],
  },
  {
    name: "Button",
    states: [
      ["Default", <Button>Reconnect</Button>],
      ["Hover", <Button force="hover">Reconnect</Button>],
      ["Focus", <Button force="focus">Reconnect</Button>],
      ["Pressed", <Button force="pressed">Reconnect</Button>],
      ["Disabled", <Button disabled>Reconnect</Button>],
      ["Primary", <Button variant="primary">Allow</Button>],
      ["Primary hover", <Button variant="primary" force="hover">Allow</Button>],
      ["Primary focus", <Button variant="primary" force="focus">Allow</Button>],
      ["Primary pressed", <Button variant="primary" force="pressed">Allow</Button>],
      ["Primary disabled", <Button variant="primary" disabled>Allow</Button>],
    ],
  },
  {
    // The motion module's named motions (docs/design/DESIGN.md, Motion): each enter and exit held part-way, the CSS
    // exit of what stays in the page, the loops and the cue.
    name: "Motion",
    states: motions,
  },
  // DESIGN.md, Motion: the motion module's primitives, each held part-way.
  { name: "MotionPrimitives", states: motionPrimitives },
];

/** Each section's name, in the gallery's order, as its `data-component` attribute carries it. */
export const sectionNames = entries.map((entry) => entry.name);

// Narrows the gallery to one component and/or one theme. The screenshot tests
// photograph each component on its own page, so a change in one component's
// height cannot move another component's section and change its pixels.
export type GalleryFilter = { component?: string | null; theme?: string | null };

export function Gallery({ only = {} }: { only?: GalleryFilter }) {
  const themes = (["light", "dark"] as const).filter((theme) => !only.theme || theme === only.theme);
  const shown = entries.filter((entry) => !only.component || entry.name === only.component);
  return (
    <div className="gallery">
      {themes.map((theme) => (
        <div key={theme} className="gallery-theme" data-theme={theme}>
          {shown.map((entry) => (
            <section key={entry.name} className="gallery-entry" data-component={entry.name}>
              <div className="gallery-heading">
                <h2 className="gallery-name">{entry.name}</h2>
                <span className="gallery-theme-name">{theme}</span>
              </div>
              <div className={["gallery-states", entry.wide && "gallery-states-wide", entry.rail && "gallery-states-rail"].filter(Boolean).join(" ")}>
                {entry.states.map(([label, node]) => (
                  <figure key={label} className="gallery-state">
                    <figcaption className="gallery-label">{label}</figcaption>
                    <div className="gallery-specimen">{node}</div>
                  </figure>
                ))}
              </div>
            </section>
          ))}
        </div>
      ))}
    </div>
  );
}
