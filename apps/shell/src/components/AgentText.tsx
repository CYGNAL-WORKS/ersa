import { Square, SquareCheck } from "lucide-react";
import { type ReactElement, type ReactNode, memo, useMemo, useRef, useState } from "react";
import Markdown, { type Components, type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import { t } from "../catalog";
import { milliseconds } from "../theme/motion";
import { CopyButton } from "./CopyButton";
import { Icon } from "./Icon";
import "./AgentText.css";

/** Opens an address in the system's default handler; only ever given one `isOpenable` accepts. */
export type OpenLink = (url: string) => void;

// GitHub's extensions: tables, strikethrough, task lists and autolinks (FLOW-READ-TRANSCRIPT-R01). No plugin that
// passes raw HTML through is ever added (ADR 0034): without one, react-markdown turns raw HTML into text.
const PLUGINS = [remarkGfm];

/** The schemes a link may open (FLOW-READ-TRANSCRIPT-R03): a web address in the browser, an email address in the mail app. */
const OPENABLE = new Set(["http:", "https:", "mailto:"]);

/** Whether a link's address may be opened: an absolute address with an openable scheme. A relative one never is. */
export function isOpenable(href: string): boolean {
  try {
    return OPENABLE.has(new URL(href).protocol);
  } catch {
    return false;
  }
}

/**
 * The elements each transcript item's words were built into, with the link handler they were built for: a session
 * chosen again mounts its whole transcript afresh, and parsing every message again is most of what that costs. Kept
 * by the item, which keeps its identity until its own event changes it, so a message still streaming is let go with
 * the item each delta replaces.
 */
const built = new WeakMap<object, { text: string; onOpenLink?: OpenLink; element: ReactElement; drawn: string }>();

/**
 * The agent's words as formatted text (FLOW-READ-TRANSCRIPT-R01; docs/design/TRANSCRIPT.md, Formatted text): Markdown
 * with GitHub's extensions, built into React elements and never inserted as HTML (ADR 0034). Memoized on its text, so
 * while the agent streams only the growing message is parsed again; React keeps the elements of what came before, so
 * earlier text does not change as the rest arrives (R05). `item`, the transcript item the words are of, keeps what
 * they were built into for the next time the transcript is shown.
 */
export const AgentText = memo(function AgentText({
  text,
  onOpenLink,
  item,
  arriving,
}: {
  text: string;
  onOpenLink?: OpenLink;
  item?: object;
  /**
   * The words arrived live in this change, while the person watches: what they gained fades in as one piece
   * (DESIGN.md, Motion: streaming prose). Words drawn without it, as history is, appear at once.
   */
  arriving?: boolean;
}) {
  const pieces = usePieces(text, arriving);
  const element = useMemo(() => {
    // Words with pieces fading are never kept: drawn again later, as history, they appear at once.
    const fading = pieces.starts.length > 0 || pieces.next !== undefined;
    const kept = item && !fading && built.get(item);
    if (kept && kept.text === text && kept.onOpenLink === onOpenLink) {
      // The words as drawn when built, against which a piece that arrives next is placed.
      pieces.drawn = kept.drawn;
      return kept.element;
    }
    // The sync Markdown component is a plain function of its props, with no hooks, so its element can be kept.
    const fresh = Markdown({
      remarkPlugins: PLUGINS,
      // Counts the words' characters as drawn, and wraps each piece in its own span, which fades.
      rehypePlugins: [[markPieces, pieces]],
      components: stableComponents(onOpenLink),
      children: text,
    });
    if (item && !fading) built.set(item, { text, onOpenLink, element: fresh, drawn: pieces.drawn });
    return fresh;
    // `pieces` is one object for the component's life; a new piece comes with new text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, onOpenLink, item]);
  return <div className="agent-text">{element}</div>;
});

/**
 * Where each piece of the words that arrived live begins, counted in characters of the words as drawn (not as
 * written, since Markdown's marks are not drawn and a code block's text has no place in the source), and when it
 * arrived; the words as last drawn, and as last written; and the piece that has just arrived, until the words are
 * drawn and it is placed: when it came, and what it added to the words as written.
 */
interface Pieces {
  starts: number[];
  at: number[];
  drawn: string;
  text: string;
  next?: { at: number; added: string };
}

/**
 * The pieces of these words that fade, for as long as they are drawn here: one each time they grow while `arriving`;
 * words that arrive live whole are one piece from their start.
 */
function usePieces(text: string, arriving: boolean | undefined): Pieces {
  const pieces = useRef<Pieces>(undefined);
  if (pieces.current === undefined) {
    // First drawn: arriving, all of it fades; else it was there already. What it comes to is kept as it is drawn.
    const whole = arriving && text !== "";
    pieces.current = { starts: whole ? [0] : [], at: whole ? [performance.now()] : [], drawn: "", text };
  } else if (text !== pieces.current.text) {
    // Grown while the person watches: a new piece, placed once the words are drawn. Drawn twice for one change
    // (React's strict mode), the second sees the text already taken.
    if (arriving && text.length > pieces.current.text.length) {
      pieces.current.next = { at: performance.now(), added: text.slice(pieces.current.text.length) };
    }
    pieces.current.text = text;
  }
  return pieces.current;
}

const blank = (c: string | undefined) => c !== undefined && /\s/.test(c);

/**
 * Where the words a change added begin in the words as drawn now. Walking back from the end, each drawn character is
 * found, in order, among the characters the change added as written, so their marks, drawn or not, are passed over
 * and the words shown before are never taken for new. White space is drawn where Markdown puts it (between a list's
 * items, a table's cells), not where it was written, so it is passed over too; the new words take the spaces just
 * before them on their line.
 */
function newWordsIn(drawn: string, added: string): number {
  let start = drawn.length;
  let j = added.length - 1;
  for (let i = drawn.length - 1; i >= 0; i--) {
    if (blank(drawn[i])) continue;
    while (j >= 0 && added[j] !== drawn[i]) j--;
    if (j < 0) break;
    j--;
    start = i;
  }
  while (start > 0 && start < drawn.length && (drawn[start - 1] === " " || drawn[start - 1] === "\t")) start--;
  return start;
}

/**
 * Where each place in the words as last drawn is in the words as drawn now, before `end`, where the new words begin:
 * the two are matched in order, character by character, passing over white space and what is no longer drawn, such
 * as an emphasis's or a link's marks once it closes. A place maps to where the first character kept at or after it now
 * is, or, when none is, to `end`.
 */
function movedIn(before: string, drawn: string, end: number): (place: number) => number {
  const to = new Array<number>(before.length + 1).fill(-1);
  let i = 0;
  for (let j = 0; j < before.length; j++) {
    if (i < end && before[j] === drawn[i]) {
      to[j] = i++;
      continue;
    }
    if (blank(before[j])) continue;
    while (i < end && blank(drawn[i])) i++;
    if (i < end && before[j] === drawn[i]) to[j] = i++;
  }
  let next = end;
  for (let j = before.length; j >= 0; j--) {
    if (to[j]! >= 0) next = to[j]!;
    to[j] = next;
  }
  return (place) => to[Math.min(place, before.length)]!;
}

/** The class of a piece's span while it fades; its stylesheet gives it the stream's fade. */
const PIECE = "agent-text-arrived";

/**
 * How long a piece fades, `motion-stream`, read from the theme once it can be: a piece older than that has faded, and
 * fades no more. Where no stylesheet gives it, as in a test's DOM, a piece never stops fading.
 */
let streamMs: number | undefined;
function fadeLength(): number {
  if (streamMs === undefined && typeof document !== "undefined") {
    const ms = milliseconds(getComputedStyle(document.documentElement).getPropertyValue("--motion-stream"));
    if (ms > 0) streamMs = ms;
  }
  return streamMs ?? Infinity;
}

/**
 * A rehype plugin: keeps the words as drawn (every text in the drawn tree, in order) in `pieces.drawn`, places the
 * pieces in them, and puts the text from each piece's start in a span of its own. A piece still fading has the fade's class, so it fades from when
 * it arrived; one that has faded keeps its span without it, so the spans after it keep their place, and so their fade,
 * and a piece drawn afresh as its Markdown changes shape (an emphasis or a table closing) shows at once rather than
 * fading again. Text that is only white space is never wrapped: between a list's items or a table's cells a span has
 * no place.
 */
function markPieces(pieces: Pieces) {
  return (tree: TreeNode) => {
    const drawn = textOf(tree);
    const before = pieces.drawn;
    pieces.drawn = drawn;
    // Words with no piece, as history is, are only kept as drawn: every message of a long session is parsed so.
    if (pieces.starts.length === 0 && pieces.next === undefined) return;
    // The new piece from where the words it added begin; each piece before it where its words now are, since
    // Markdown may have stopped drawing marks, or drawn white space, before them.
    const end = pieces.next ? newWordsIn(drawn, pieces.next.added) : drawn.length;
    // (Words first drawn here have no place before; a piece they began with stays at their start.)
    if (before !== "") pieces.starts = pieces.starts.map(movedIn(before, drawn, end));
    if (pieces.next !== undefined) {
      if (end < drawn.length) {
        pieces.starts.push(end);
        pieces.at.push(pieces.next.at);
      }
      pieces.next = undefined;
    }
    const now = performance.now();
    const fading = pieces.at.map((at) => now - at < fadeLength());
    let at = 0;
    const visit = (node: TreeNode) => {
      if (!node.children) return;
      node.children = node.children.flatMap((child) => {
        if (child.type !== "text") {
          visit(child);
          return [child];
        }
        const value = child.value ?? "";
        const from = at;
        at += value.length;
        return wrap(value, from, pieces.starts, pieces.at, fading);
      });
    };
    visit(tree);
  };
}

/**
 * A text that begins `from` characters into the words, split where pieces begin, each piece's part in its span, which
 * names when its piece arrived (`since`).
 */
function wrap(value: string, from: number, starts: readonly number[], since: readonly number[], fading: readonly boolean[]): TreeNode[] {
  const to = from + value.length;
  const first = starts[0];
  if (first === undefined || to <= first) return [{ type: "text", value }];
  // Where the text is cut: at each piece's start inside it.
  const cuts = [from, ...starts.filter((start) => start > from && start < to), to];
  const parts: TreeNode[] = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const cut = cuts[i]!;
    const part = value.slice(cut - from, cuts[i + 1]! - from);
    if (cut < first || part.trim() === "") {
      parts.push({ type: "text", value: part });
      continue;
    }
    // The piece this part belongs to: the last that begins at or before it.
    let piece = 0;
    while (piece + 1 < starts.length && starts[piece + 1]! <= cut) piece++;
    const properties: Record<string, unknown> = { dataPiece: true, dataSince: since[piece], ...(fading[piece] ? { className: [PIECE] } : {}) };
    parts.push({ type: "element", tagName: "span", properties, children: [{ type: "text", value: part }] });
  }
  return parts;
}

/**
 * A piece of the words that arrived live. While it fades, its fade is set back by how long ago its piece arrived, fixed
 * when it is drawn: a span kept as the words grow keeps its fade's timing, and one drawn afresh part-way, as when its
 * Markdown changes shape (an emphasis or a link closing), goes on from where its piece's fade has got to rather than
 * starting again (DESIGN.md, Motion: a motion interrupted starts the next from where the element is).
 */
function PieceSpan({ since, fading, children }: { since: number; fading: boolean; children: ReactNode }) {
  const [behind] = useState(() => Math.max(0, Math.round(performance.now() - since)));
  return (
    <span data-piece="" className={fading ? PIECE : undefined} style={fading && behind > 0 ? { animationDelay: `-${behind}ms` } : undefined}>
      {children}
    </span>
  );
}

// One set of components for each link handler, so React keeps a link's or a code block's elements as the text around
// them streams rather than mounting them again on each delta.
const withoutHandler = componentsFor();
const componentsBy = new WeakMap<OpenLink, Components>();
function stableComponents(onOpenLink?: OpenLink): Components {
  if (!onOpenLink) return withoutHandler;
  let components = componentsBy.get(onOpenLink);
  if (!components) componentsBy.set(onOpenLink, (components = componentsFor(onOpenLink)));
  return components;
}

/** The elements Ersa draws its own way: links, images, code blocks, tables and task boxes. */
function componentsFor(onOpenLink?: OpenLink): Components {
  return {
    // A piece's span (markPieces): it fades from when its piece arrived.
    span: ({ node: _node, children, ...props }) => {
      const since = (props as Record<string, unknown>)["data-since"];
      if (since === undefined) return <span {...props}>{children}</span>;
      return (
        <PieceSpan since={Number(since)} fading={props.className === PIECE}>
          {children}
        </PieceSpan>
      );
    },
    a: ({ href, children }) => (
      <AgentLink href={href} onOpenLink={onOpenLink}>
        {children}
      </AgentLink>
    ),
    // An image is never loaded, so the agent's words can't make the window fetch anything (R02, ADR 0034): it shows
    // as its alternative text linked to its address, or as the address when it has no alternative text.
    img: ({ src, alt }) => {
      const address = typeof src === "string" ? src : undefined;
      return (
        <AgentLink href={address} onOpenLink={onOpenLink}>
          {alt || address}
        </AgentLink>
      );
    },
    pre: ({ node }) => {
      const { language, text, parts } = codeOf(node);
      return <CodeBlock language={language} text={text} parts={parts} />;
    },
    // A wide table scrolls sideways inside the column rather than widening it.
    table: ({ node: _node, ...props }) => (
      <div className="agent-table">
        <table {...props} />
      </div>
    ),
    // A task item's box, drawn and unchangeable (TRANSCRIPT.md, Lists). Other inputs never come from Markdown.
    input: ({ type, checked }) =>
      type === "checkbox" ? (
        <span className="agent-task-box" role="checkbox" aria-checked={checked === true} aria-disabled="true">
          <Icon icon={checked ? SquareCheck : Square} size="icon-sm" />
        </span>
      ) : null,
  };
}

/**
 * A link in the agent's words. One with an openable scheme opens through the Shell, never in the window (R03); any
 * other shows as its text and opens nothing.
 */
export function AgentLink({
  href,
  onOpenLink,
  force,
  children,
}: {
  href?: string;
  onOpenLink?: OpenLink;
  /** For the gallery: show a pointer or keyboard state without one. */
  force?: "hover" | "focus";
  children: ReactNode;
}) {
  if (href === undefined || !isOpenable(href)) return <>{children}</>;
  return (
    <a
      className="agent-link"
      href={href}
      title={href}
      data-force={force}
      onClick={(event) => {
        // The window never follows the link itself; the Shell hands it to the system.
        event.preventDefault();
        onOpenLink?.(href);
      }}
    >
      {children}
    </a>
  );
}

/** A minimal view of the drawn tree's nodes, enough to read a code block's text and wrap a piece's. */
type TreeNode = { type: string; value?: string; tagName?: string; properties?: Record<string, unknown>; children?: TreeNode[] };

/** The text under a node, as it was written. */
function textOf(node: TreeNode | undefined): string {
  if (!node) return "";
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(textOf).join("");
}

/** A part of a code block's text, and whether it is a piece that arrived live and fades. */
type CodePart = { text: string; since?: number; fading?: true };

/**
 * A code block's language (from its `language-…` class, which a fence's info string gives) and its text without its
 * fences, whole and, when pieces of it arrived live, in parts, each such piece a part of its own. The tree ends a
 * block's text with one newline the Markdown did not have, which is dropped (R04).
 */
function codeOf(pre: ExtraProps["node"]): { language?: string; text: string; parts?: CodePart[] } {
  const tree = pre as TreeNode | undefined;
  const code = tree?.children?.find((child) => child.type === "element" && child.tagName === "code");
  const classes = code?.properties?.className;
  const language = Array.isArray(classes)
    ? classes.map(String).find((name) => name.startsWith("language-"))?.slice("language-".length)
    : undefined;
  const text = textOf(code ?? tree).replace(/\n$/, "");
  const children = (code ?? tree)?.children ?? [];
  if (!children.some(isPiece)) return { language, text };
  const parts: CodePart[] = children.map((child) =>
    !isPiece(child) ? { text: textOf(child) } : { text: textOf(child), since: Number(child.properties?.dataSince), ...(isFading(child) ? { fading: true as const } : {}) },
  );
  const last = parts[parts.length - 1];
  if (last) last.text = last.text.replace(/\n$/, "");
  return { language, text, parts: parts.filter((part) => part.text !== "") };
}

/** Whether a node of the drawn tree is a piece's span (markPieces). */
const isPiece = (node: TreeNode) => node.type === "element" && node.tagName === "span" && node.properties?.dataPiece === true;
const isFading = (node: TreeNode) => Array.isArray(node.properties?.className) && node.properties.className.includes(PIECE);

/**
 * A code block (TRANSCRIPT.md, Formatted text): a head row with its language and Copy, then its code, unwrapped and
 * without syntax colors. Copy puts the code on the clipboard exactly (R04), then shows a check and says "Copied" until
 * the pointer leaves it or focus moves.
 */
export function CodeBlock({
  language,
  text,
  force,
  copied,
  parts,
}: {
  language?: string;
  text: string;
  /** The text in parts when pieces of it arrived live: each such piece fades as the agent's words do. */
  parts?: readonly CodePart[];
  /** For the gallery: show Copy under the pointer, pressed, or with keyboard focus, without one. */
  force?: "hover" | "focus" | "pressed";
  /** For the gallery: show Copy as it is just after copying. */
  copied?: boolean;
}) {
  return (
    <div className="code-block">
      <div className="code-block-head">
        <span className="code-block-language">{language}</span>
        <CopyButton text={text} label={t("transcript.markdown.copyCodeButton")} force={force} copied={copied} />
      </div>
      <pre className="code-block-code">
        {/* Parts by their place, so a piece keeps its span, and its fade, as the code after it arrives. */}
        <code>
          {parts
            ? parts.map((part, i) =>
                part.since !== undefined ? (
                  <PieceSpan key={i} since={part.since} fading={part.fading === true}>
                    {part.text}
                  </PieceSpan>
                ) : (
                  part.text
                ),
              )
            : text}
        </code>
      </pre>
    </div>
  );
}
