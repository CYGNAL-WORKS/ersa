import { Square, SquareCheck } from "lucide-react";
import { type ReactElement, type ReactNode, memo, useMemo, useRef } from "react";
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
const built = new WeakMap<object, { text: string; onOpenLink?: OpenLink; element: ReactElement; drawn: number }>();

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
    if (kept && kept.text === text && kept.onOpenLink === onOpenLink) {
      // What they came to when built, where a piece that arrives next begins.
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
    // `pieces` is one object for the component's life; a new piece changes its count of starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, onOpenLink, item, pieces.starts.length]);
  return <div className="agent-text">{element}</div>;
});

/**
 * Where each piece of the words that arrived live begins, counted in characters of the words as drawn (not as
 * written, since Markdown's marks are not drawn and a code block's text has no place in the source), and when it
 * arrived; and how many characters the words came to when last drawn.
 */
interface Pieces {
  starts: number[];
  at: number[];
  drawn: number;
  text: string;
}

/**
 * The pieces of these words that fade, for as long as they are drawn here. A piece begins where the words ended when
 * last drawn, each time they grow while `arriving`; words that arrive live whole are one piece from their start.
 */
function usePieces(text: string, arriving: boolean | undefined): Pieces {
  const pieces = useRef<Pieces>(undefined);
  if (pieces.current === undefined) {
    // First drawn: arriving, all of it fades; else it was there already. What it came to is counted as it is drawn.
    const whole = arriving && text !== "";
    pieces.current = { starts: whole ? [0] : [], at: whole ? [performance.now()] : [], drawn: 0, text };
  } else if (text !== pieces.current.text) {
    // Grown while the person watches: the new piece begins where the words ended. Drawn twice for one change (React's
    // strict mode), the second sees the text already taken.
    if (arriving && text.length > pieces.current.text.length) {
      pieces.current.starts.push(pieces.current.drawn);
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

/**
 * A rehype plugin: counts the characters of every text in the drawn tree, in order, into `pieces.drawn`, and puts the
 * text from each piece's start in a span of its own. A piece still fading has the fade's class, so it fades from when
 * it arrived; one that has faded keeps its span without it, so the spans after it keep their place, and so their fade,
 * and a piece drawn afresh as its Markdown changes shape (an emphasis or a table closing) shows at once rather than
 * fading again. Text that is only white space is never wrapped: between a list's items or a table's cells a span has
 * no place.
 */
function markPieces(pieces: Pieces) {
  return (tree: TreeNode) => {
    // Words with no piece, as history is, are only counted: every message of a long session is parsed so.
    if (pieces.starts.length === 0) {
      pieces.drawn = textOf(tree).length;
      return;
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
        return wrap(value, from, pieces.starts, fading);
      });
    };
    visit(tree);
    pieces.drawn = at;
  };
}

/** A text that begins `from` characters into the words, split where pieces begin, each piece's part in its span. */
function wrap(value: string, from: number, starts: readonly number[], fading: readonly boolean[]): TreeNode[] {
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
    const properties: Record<string, unknown> = { dataPiece: true, ...(fading[piece] ? { className: [PIECE] } : {}) };
    parts.push({ type: "element", tagName: "span", properties, children: [{ type: "text", value: part }] });
  }
  return parts;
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
type CodePart = { text: string; piece?: true; fading?: true };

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
    !isPiece(child) ? { text: textOf(child) } : { text: textOf(child), piece: true, ...(isFading(child) ? { fading: true as const } : {}) },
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
                part.piece ? (
                  <span key={i} data-piece="" className={part.fading ? PIECE : undefined}>
                    {part.text}
                  </span>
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
