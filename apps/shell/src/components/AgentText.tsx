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
const built = new WeakMap<object, { text: string; onOpenLink?: OpenLink; element: ReactElement }>();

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
    const fading = pieces.starts.length > 0;
    const kept = item && !fading && built.get(item);
    if (kept && kept.text === text && kept.onOpenLink === onOpenLink) return kept.element;
    // The sync Markdown component is a plain function of its props, with no hooks, so its element can be kept.
    const fresh = Markdown({
      remarkPlugins: PLUGINS,
      // Wraps each piece in spans of its own, which fade.
      rehypePlugins: [[markPieces, pieces]],
      components: stableComponents(onOpenLink),
      children: text,
    });
    if (item && !fading) built.set(item, { text, onOpenLink, element: fresh });
    return fresh;
    // `pieces` is one object for the component's life; a new piece comes with new text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, onOpenLink, item]);
  return <div className="agent-text">{element}</div>;
});

/**
 * Where each piece of the words that arrived live begins in the words as written (where they ended before the change
 * that brought it), and when it arrived; and the words as last written.
 */
interface Pieces {
  starts: number[];
  at: number[];
  text: string;
}

/**
 * The pieces of these words that fade, for as long as they are drawn here: one each time they grow while `arriving`;
 * words that arrive live whole are one piece from their start.
 */
function usePieces(text: string, arriving: boolean | undefined): Pieces {
  const pieces = useRef<Pieces>(undefined);
  if (pieces.current === undefined) {
    // First drawn: arriving, all of it fades; else it was there already.
    const whole = arriving && text !== "";
    pieces.current = { starts: whole ? [0] : [], at: whole ? [performance.now()] : [], text };
  } else if (text !== pieces.current.text) {
    // Grown while the person watches: what it wrote from where the words ended is a piece. Drawn twice for one change
    // (React's strict mode), the second sees the text already taken.
    if (arriving && text.length > pieces.current.text.length) {
      pieces.current.starts.push(pieces.current.text.length);
      pieces.current.at.push(performance.now());
    }
    pieces.current.text = text;
  }
  return pieces.current;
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

/** Where a node of the drawn tree came from in the words as written, when Markdown says. */
const placeOf = (node: TreeNode) => {
  const { start, end } = node.position ?? {};
  return start?.offset !== undefined && end?.offset !== undefined ? { start: start.offset, end: end.offset } : undefined;
};

/**
 * Where each character of a drawn text was written, between `from` and `to` in the words as written: each is found in
 * order, passing over what is written but not drawn (a mark, an escape, an indent). One not found there takes the
 * place the search stands at, so one odd character never throws off the rest.
 */
function writtenAt(value: string, source: string, from: number, to: number): number[] {
  const places: number[] = [];
  let k = from;
  for (const c of value) {
    const found = source.indexOf(c, k);
    if (found >= 0 && found < to) {
      places.push(found);
      k = found + 1;
    } else {
      places.push(k);
    }
  }
  return places;
}

/**
 * A rehype plugin: puts each piece's words in spans of their own. Each drawn character's place in the words as written
 * is found within the text node it is in, which Markdown places in the source (a code block's or an autolink's text,
 * which it doesn't, within the nearest element it does, from where the text before it ended), so a piece is exactly
 * what its change wrote whatever shape Markdown gives the words, and a link's address, never drawn, is never matched.
 * A piece still fading has the fade's class, so it fades from when it arrived; one that has faded keeps its span
 * without it, so the spans after it keep their place, and so their fade, and a piece drawn afresh as its Markdown
 * changes shape shows at once rather than fading again. Text that is only white space is never wrapped: between a
 * list's items or a table's cells a span has no place.
 */
function markPieces(pieces: Pieces) {
  return (tree: TreeNode) => {
    // Words with no piece, as history is, are drawn as they are: every message of a long session is parsed so.
    if (pieces.starts.length === 0) return;
    const now = performance.now();
    const fading = pieces.at.map((at) => now - at < fadeLength());
    // How far through the words as written the text drawn so far came from.
    let read = 0;
    const visit = (node: TreeNode, within: { start: number; end: number }) => {
      if (!node.children) return;
      node.children = node.children.flatMap((child) => {
        const place = placeOf(child);
        if (child.type !== "text") {
          if (place) read = Math.max(read, place.start);
          visit(child, place ?? within);
          return [child];
        }
        const value = child.value ?? "";
        const from = place ? place.start : Math.max(read, within.start);
        const places = writtenAt(value, pieces.text, from, place ? place.end : within.end);
        read = Math.max(read, place ? place.end : (places.at(-1) ?? from) + 1);
        return wrap(value, places, pieces.starts, pieces.at, fading);
      });
    };
    visit(tree, { start: 0, end: pieces.text.length });
  };
}

/**
 * A drawn text, each character with its place in the words as written, cut where it passes from one piece to the next:
 * each piece's part in its span, which names when its piece arrived (`since`).
 */
function wrap(value: string, places: readonly number[], starts: readonly number[], since: readonly number[], fading: readonly boolean[]): TreeNode[] {
  // The piece a place belongs to: the last that begins at or before it; -1 before the first.
  const pieceAt = (place: number) => {
    let piece = -1;
    while (piece + 1 < starts.length && starts[piece + 1]! <= place) piece++;
    return piece;
  };
  const parts: TreeNode[] = [];
  let from = 0;
  for (let i = 1; i <= value.length; i++) {
    const piece = pieceAt(places[from]!);
    if (i < value.length && pieceAt(places[i]!) === piece) continue;
    const part = value.slice(from, i);
    from = i;
    if (piece < 0 || part.trim() === "") {
      parts.push({ type: "text", value: part });
      continue;
    }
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
type TreeNode = {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: TreeNode[];
  position?: { start?: { offset?: number }; end?: { offset?: number } };
};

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
