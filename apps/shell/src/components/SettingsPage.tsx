import { HardDrive, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef } from "react";
import { t } from "../catalog";
import { ARCHIVE_DAYS, type ArchiveDays, type ArchiveView } from "../session/archiveInactive";
import type { Sending } from "../session/follow";
import { Chip } from "./Chip";
import { CleanUp, type CleanUpNames } from "./CleanUp";
import { Icon, IconButton } from "./Icon";
import type { CleanUpActions, CleanUpView } from "../session/cleanupList";
import { Problem } from "./RailTree";
import "./Page.css";
import "./SettingsPage.css";

/** Never's id in the chip; the days are their numbers. */
const NEVER = "never";

const ARCHIVE_OPTIONS = [
  { id: NEVER, label: t("settings.storage.archiveNeverLabel") },
  ...ARCHIVE_DAYS.map((days) => ({ id: String(days), label: t("settings.storage.daysLabel", { count: days }) })),
];

const daysOf = (id: string): ArchiveDays | undefined => ARCHIVE_DAYS.find((d) => String(d) === id);

/**
 * The settings page (LAY-SHELL, The settings page; docs/design/SETTINGS.md): a dialog over the window, which is veiled,
 * slightly blurred and out of reach behind it, as Claude Desktop's settings are. Its head holds the heading and Close;
 * beneath, the names of its sections and the chosen section's settings, which scroll. Close, Escape or a press on the
 * veil closes it. Storage is the only section so far, with Archive inactive sessions
 * (FLOW-CLEAN-UP, step 4; R15) and the Clean up list (steps 5 to 7). A setting takes effect when it is changed: the page has no Save.
 */
export function SettingsPage({
  archive,
  changing,
  offline,
  onArchive,
  cleanUp,
  onCleanUp,
  names,
  onClose,
  behind,
  inline = false,
  veiled = false,
  forceClose,
  now,
  forceChip,
  forceItem,
  forceSection,
  initialOpen,
}: {
  /** Archive inactive sessions as last read from Core: a number of days, or undefined for Never. */
  archive: ArchiveView;
  /** A change on its way, or why Core refused the last one. */
  changing?: Sending;
  /** Ersa can't reach Core: the settings keep what was read and can't be changed. */
  offline?: boolean;
  /** Sends a choice to Core: a number of days, or undefined for Never. */
  onArchive: (days: ArchiveDays | undefined) => void;
  /** The Clean up list (FLOW-CLEAN-UP, steps 5 to 7), its actions, and the names it shows items by. */
  cleanUp: CleanUpView;
  onCleanUp: CleanUpActions;
  names: CleanUpNames;
  /** Close, Escape or a press on the veil: the window behind shows again. */
  onClose: () => void;
  /** A question stands over the window, the clean-up question say: the page is out of reach behind it. */
  behind?: boolean;
  /** For the gallery: drawn in place without the veil, taking no focus, rather than over the window. */
  inline?: boolean;
  /** For the gallery, with `inline`: drawn with its veil over a region standing in for the window. */
  veiled?: boolean;
  /** For the gallery: Close's pointer or keyboard state. */
  forceClose?: "hover" | "focus" | "pressed";
  /** For the gallery: the time the list counts "last active" from, and its first item's pointer or keyboard state. */
  now?: Date;
  forceItem?: "hover" | "focus" | "pressed";
  /** For the gallery: the chip's pointer or keyboard state, the section name's keyboard focus, and the chip's list open. */
  forceChip?: "hover" | "focus" | "pressed";
  forceSection?: "focus";
  initialOpen?: boolean;
}) {
  const storageId = useId();
  const headingId = useId();
  const sending = changing?.state === "sending";
  const ready = archive.state === "ready";
  const unavailable = !ready || offline === true;

  // The chip turns unavailable when Ersa loses Core, and goes when the setting can't be read. With keyboard focus on it
  // (or in its list), focus would fall to the window, so the chosen section name takes it, as the sessions page's
  // chosen tab does. Focus the user has put elsewhere stays there.
  const row = useRef<HTMLDivElement>(null);
  const chosenSection = useRef<HTMLButtonElement>(null);
  const focusInRow = useRef(false);
  useLayoutEffect(() => {
    if (!unavailable || !focusInRow.current) return;
    focusInRow.current = false;
    const now = document.activeElement;
    if (now !== null && now !== document.body && !row.current?.contains(now)) return;
    chosenSection.current?.focus({ preventScroll: true });
  }, [unavailable]);

  // Opened, keyboard focus goes to the chosen section name, as a dialog's first control takes it.
  useEffect(() => {
    if (!inline) chosenSection.current?.focus({ preventScroll: true });
  }, [inline]);

  // Escape closes the page, unless something inside took it first, as an open chip's list does.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.stopPropagation();
    onClose();
  };

  const dialog = (
    <section
      className="settings-page"
      role="dialog"
      aria-modal={!inline || undefined}
      aria-labelledby={headingId}
      data-inline={(inline && !veiled) || undefined}
      onKeyDown={onKeyDown}
    >
      <header className="settings-page-head">
        <h1 id={headingId} className="settings-page-heading">
          {t("settings.settingsHeading")}
        </h1>
        <IconButton icon={X} label={t("settings.closeButton")} onClick={onClose} force={forceClose} />
      </header>
      <div className="settings-page-body">
        {/* The section names, Storage first and the one the page opens on. There is one so far. */}
        <nav className="settings-page-sections" aria-label={t("settings.sectionsLabel")}>
          <button ref={chosenSection} type="button" className="page-tab settings-page-section" aria-current="true" data-force={forceSection}>
            <Icon icon={HardDrive} />
            <span>{t("settings.storage.storageHeading")}</span>
          </button>
        </nav>
        <div className="settings-page-content">
          <section className="settings-section" aria-labelledby={storageId}>
            <h2 id={storageId} className="settings-section-heading">
              {t("settings.storage.storageHeading")}
            </h2>
            <div className="setting">
              <div
                ref={row}
                className="setting-row"
                onFocus={() => {
                  focusInRow.current = true;
                }}
                onBlur={(event) => {
                  // Focus moved on by the user; one that went to nothing may be the chip turning unavailable.
                  if (event.relatedTarget !== null && !row.current?.contains(event.relatedTarget)) focusInRow.current = false;
                }}
              >
                <div className="setting-words">
                  <span className="setting-label">{t("settings.storage.archiveInactiveLabel")}</span>
                  <span className="setting-description">{t("settings.storage.archiveInactiveDescription")}</span>
                </div>
                {/* A setting that can not be read has no value to show: the problem beneath says why. */}
                {archive.state !== "error" && (
                <Chip
                  name={t("settings.storage.archiveInactiveLabel")}
                  // The value in force, or the choice on its way (docs/design/SETTINGS.md, Changing).
                  value={ready ? (archive.value === undefined ? NEVER : String(archive.value)) : undefined}
                  placeholder={archive.state === "loading" ? t("settings.loadingProgress") : undefined}
                  pending={archive.state === "loading"}
                  options={ARCHIVE_OPTIONS}
                  onChoose={(id) => onArchive(daysOf(id))}
                  waiting={sending}
                  disabled={!ready || offline}
                  force={forceChip}
                  initialOpen={initialOpen}
                />
                )}
              </div>
              {archive.state === "error" && (
                <div className="setting-problem">
                  <Problem lead={t("settings.readError")} reason={archive.message} />
                </div>
              )}
              {ready && changing?.state === "failed" && (
                <div className="setting-problem">
                  <Problem lead={t("settings.changeError")} reason={changing.message} />
                </div>
              )}
            </div>
            <CleanUp view={cleanUp} actions={onCleanUp} names={names} offline={offline} now={now} forceItem={forceItem} />
          </section>
        </div>
      </div>
    </section>
  );

  if (inline && !veiled) return dialog;
  // The glass veils and blurs the window and takes a press beside the dialog. It is the dialog's sibling, not its
  // ancestor: a blur on an ancestor would become the frame of the chip's list, which is placed against the window.
  return (
    <div className="settings-veil" inert={behind}>
      <div className="settings-glass" aria-hidden="true" onClick={onClose} />
      {dialog}
    </div>
  );
}
