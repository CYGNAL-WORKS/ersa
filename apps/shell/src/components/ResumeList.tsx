import { LoaderCircle } from "lucide-react";
import { type KeyboardEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { t } from "../catalog";
import type { OutsideSession, Project, Workspace } from "../protocol/core-api.gen";
import { type ResumeView, rowKey } from "../session/resumeList";
import { lastActive, newestMatching, placeOf } from "../session/sessionsPage";
import { backendLabel, titleOf } from "../session/tile";
import { BackendMark } from "./BackendMark";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { Problem } from "./RailTree";
import type { Backends } from "./SessionTile";
import { useMinute } from "./SessionsPage";
import "./Page.css";
import "./SessionsPage.css";
import "./ResumeList.css";

/**
 * The Resume list (FLOW-RESUME-SESSION-R34, R35, R37; docs/design/RAIL.md, The Resume list): the sessions a backend
 * holds for the user's projects that Ersa does not, newest first, with a search field and Cancel. Choosing a row
 * resumes the session; the window brings it in and opens it.
 */
export function ResumeList({
  view,
  projects,
  workspaces,
  localHost,
  hostNames,
  backends,
  resumes,
  bringing,
  refused,
  onChoose,
  onBack,
  now: fixedNow,
  initialSearch = "",
  force,
  forceSearch,
}: {
  view: ResumeView;
  /** The projects as last read, to name each row's; a row whose project is not known names none. */
  projects?: readonly Project[];
  workspaces: Readonly<Record<string, Pick<Workspace, "project_id" | "kind" | "vcs_ref">>>;
  /** The local machine's host id: a row on any other host is named with its host. */
  localHost?: string;
  hostNames?: Readonly<Record<string, string>>;
  backends?: Backends;
  /** Changes each time Resume a session is taken, which puts keyboard focus in the search field again (R37). */
  resumes: number;
  /** The row being brought in, by `rowKey`: every row and Cancel wait, and Escape does nothing (R35). */
  bringing?: string;
  /** The last refusal and its row, by `rowKey`, said beneath that row (R35). */
  refused?: { key: string; message: string };
  onChoose: (session: OutsideSession) => void;
  /** Escape with the field empty, or Cancel: what stands behind the list shows again (R37). */
  onBack: () => void;
  /** For the gallery: a fixed now, the search field's text, and a row's pointer or keyboard state. */
  now?: Date;
  initialSearch?: string;
  force?: { key: string; state: "hover" | "focus" | "pressed" };
  /** For the gallery: the search field drawn with keyboard focus, as the list opens. */
  forceSearch?: boolean;
}) {
  const minute = useMinute();
  const now = fixedNow ?? minute;
  const [search, setSearch] = useState(initialSearch);
  const busy = bringing !== undefined;
  const headingId = useId();

  // Focus goes to the search field when the list shows and each time Resume a session is taken again (R37). The
  // gallery's entries take none.
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (resumes > 0) field.current?.focus({ preventScroll: true });
  }, [resumes]);

  // Escape anywhere in the list: it clears the field's text when it holds any, and leaves the list when it holds
  // none, as Cancel does. While a row is being brought in it does nothing (R35).
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    if (busy) return;
    if (search === "") return onBack();
    setSearch("");
    field.current?.focus({ preventScroll: true });
  };

  const places = { projects, workspaces, localHost, hostNames };
  const rows = view.state === "ready" ? newestMatching(view.sessions, search) : [];
  return (
    <section className="page resume-list" aria-labelledby={headingId} onKeyDown={escape}>
      <div className="page-column">
        <h1 id={headingId} className="page-heading">
          {t("resumeList.resumeHeading")}
        </h1>
        <div className="resume-list-bar">
          <input
            ref={field}
            className="sessions-page-search resume-list-search"
            data-force={forceSearch ? "focus" : undefined}
            type="search"
            aria-label={t("resumeList.searchLabel")}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <Button aria-disabled={busy || undefined} onClick={() => !busy && onBack()}>
            {t("resumeList.cancelButton")}
          </Button>
        </div>
        <div className="resume-list-body">
          {view.state === "loading" && (
            <p className="rail-note" role="status">
              {t("resumeList.loadingProgress")}
            </p>
          )}
          {view.state === "error" && <Problem lead={t("resumeList.readError")} reason={view.message} />}
          {view.state === "ready" && view.incomplete && (
            <p className="resume-list-incomplete glyph-line" role="status">
              <span className="glyph" data-tone="caution" aria-hidden="true" />
              <span>{t("resumeList.incompleteNote")}</span>
            </p>
          )}
          {view.state === "ready" && rows.length === 0 && (view.sessions.length > 0 || !view.incomplete) && (
            <p className="rail-note" role="status">
              {view.sessions.length > 0 ? t("rail.sessionsPage.noMatchEmpty") : t("resumeList.noneEmpty")}
            </p>
          )}
          {rows.length > 0 && (
            <ul className="resume-list-rows">
              {rows.map((s) => {
                const key = rowKey(s);
                const workspace = workspaces[s.workspace_id];
                const { project, host } = placeOf(s, places);
                const branch = workspace?.kind === "isolated" ? workspace.vcs_ref : undefined;
                return (
                  <li key={key} className="resume-list-row">
                    <button
                      type="button"
                      className="resume-list-choice"
                      data-force={force?.key === key ? force.state : undefined}
                      data-chosen={bringing === key || undefined}
                      aria-disabled={busy || undefined}
                      aria-busy={bringing === key || undefined}
                      onClick={() => !busy && onChoose(s)}
                    >
                      <span className="resume-list-backend" role="img" aria-label={backendLabel(s, backends ?? {})}>
                        <BackendMark backend={s.backend} />
                      </span>
                      <span className="resume-list-title">{titleOf(s)}</span>
                      <span className="resume-list-facts">
                        {project !== undefined && <span className="resume-list-fact">{project}</span>}
                        {host !== undefined && <span className="resume-list-fact">{host}</span>}
                        {branch !== undefined && <span className="resume-list-fact resume-list-branch">{branch}</span>}
                        <span className="resume-list-time">{lastActive(s, now)}</span>
                        <span className="resume-list-ring" data-shown={bringing === key || undefined} aria-hidden="true">
                          <Icon icon={LoaderCircle} size="icon-xs" />
                        </span>
                      </span>
                    </button>
                    {refused?.key === key && (
                      <div className="resume-list-refusal">
                        <Problem lead={t("resumeList.resumeError")} reason={refused.message} />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
