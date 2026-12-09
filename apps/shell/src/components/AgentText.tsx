import { Square, SquareCheck } from "lucide-react";
import { type ReactElement, type ReactNode, memo, useMemo } from "react";
import Markdown, { type Components, type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import { t } from "../catalog";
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
export const AgentText = memo(function AgentText({ text, onOpenLink, item }: { text: string; onOpenLink?: OpenLink; item?: object }) {
  const element = useMemo(() => {
    const kept = item && built.get(item);
    if (kept && kept.text === text && kept.onOpenLink === onOpenLink) return kept.element;
    // The sync Markdown component is a plain function of its props, with no hooks, so its element can be kept.
    const fresh = Markdown({ remarkPlugins: PLUGINS, components: stableComponents(onOpenLink), children: text });
    if (item) built.set(item, { text, onOpenLink, element: fresh });
    return fresh;
  }, [text, onOpenLink, item]);
  return <div className="agent-text">{element}</div>;
});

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
      const { language, text } = codeOf(node);
      return <CodeBlock language={language} text={text} />;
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

/** A minimal view of the syntax tree's nodes, enough to read a code block's text. */
type TreeNode = { type: string; value?: string; tagName?: string; properties?: Record<string, unknown>; children?: TreeNode[] };

/** The text under a node, as it was written. */
function textOf(node: TreeNode | undefined): string {
  if (!node) return "";
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(textOf).join("");
}

/**
 * A code block's language (from its `language-…` class, which a fence's info string gives) and its text without its
 * fences. The tree ends a block's text with one newline the Markdown did not have, which is dropped (R04).
 */
function codeOf(pre: ExtraProps["node"]): { language?: string; text: string } {
  const tree = pre as TreeNode | undefined;
  const code = tree?.children?.find((child) => child.type === "element" && child.tagName === "code");
  const classes = code?.properties?.className;
  const language = Array.isArray(classes)
    ? classes.map(String).find((name) => name.startsWith("language-"))?.slice("language-".length)
    : undefined;
  return { language, text: textOf(code ?? tree).replace(/\n$/, "") };
}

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
}: {
  language?: string;
  text: string;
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
        <code>{text}</code>
      </pre>
    </div>
  );
}
