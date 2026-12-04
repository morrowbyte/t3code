import type { Element, Nodes, Root } from "hast";
import { toJsxRuntime, type Components } from "hast-util-to-jsx-runtime";
import { urlAttributes } from "html-url-attributes";
import type { ReactElement } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { type PluggableList, unified } from "unified";
import { VFile } from "vfile";

import { remarkParseWithoutUnusedSyntax } from "./markdownSyntaxGates";

export type MarkdownUrlTransform = (url: string, key: string, node: Element) => string;

interface MarkdownRendererOptions {
  readonly remarkPlugins: PluggableList;
  readonly rehypePlugins: PluggableList;
  readonly components: Partial<Components>;
  readonly urlTransform: MarkdownUrlTransform;
}

// Parsing is most of the cost of rendering markdown. Reuse prepared trees across mounts
// rather than React elements: development JSX elements carry their owner fiber and can keep
// the previous conversation alive. The same text budget bounds prepared tree memory.
const MAX_CACHED_CHARS = 500_000;
const prepared = new Map<string, Root>();
let cachedChars = 0;
let nextRendererId = 0;

// A short block still holds a whole syntax tree.
const ENTRY_OVERHEAD_CHARS = 200;
const entrySize = (key: string) => key.length + ENTRY_OVERHEAD_CHARS;

function remember(key: string, tree: Root) {
  // One huge message would otherwise evict everything else.
  if (entrySize(key) > MAX_CACHED_CHARS / 4) return;
  prepared.set(key, tree);
  cachedChars += entrySize(key);
  for (const oldest of prepared.keys()) {
    if (cachedChars <= MAX_CACHED_CHARS) break;
    prepared.delete(oldest);
    cachedChars -= entrySize(oldest);
  }
}

/** Renders markdown as react-markdown does, with one processor per plugin set. */
export function createMarkdownRenderer({
  remarkPlugins,
  rehypePlugins,
  components,
  urlTransform,
}: MarkdownRendererOptions) {
  const processor = unified()
    .use(remarkParse)
    .use(remarkParseWithoutUnusedSyntax)
    .use(remarkPlugins)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypePlugins)
    .freeze();
  const keyPrefix = `${nextRendererId++}\u0000`;

  // Literal raw HTML that survived the rehype plugins, and URL attributes, as react-markdown treats them.
  const prepare = (node: Nodes) => {
    if (!("children" in node)) return;
    const { children } = node;
    for (let index = 0; index < children.length; index++) {
      const child = children[index]!;
      if (child.type === "raw") {
        children[index] = { type: "text", value: child.value };
        continue;
      }
      if (child.type !== "element") continue;
      const { properties } = child;
      for (const key in properties) {
        if (!Object.hasOwn(urlAttributes, key)) continue;
        const tags = urlAttributes[key];
        if (tags === null || tags?.includes(child.tagName)) {
          properties[key] = urlTransform(String(properties[key] || ""), key, child);
        }
      }
      prepare(child);
    }
  };

  // A committed render promotes its prepared tree; uncommitted trees are held only while
  // their rendered element is reachable so streamed prefixes never grow the global cache.
  const uncommitted = new WeakMap<ReactElement, { key: string; tree: Root }>();
  const render = (text: string): ReactElement => {
    const key = keyPrefix + text;
    let tree = prepared.get(key);
    const cached = tree !== undefined;
    if (tree !== undefined) {
      // Refresh its place in the eviction order.
      prepared.delete(key);
      prepared.set(key, tree);
    } else {
      const file = new VFile(text);
      tree = processor.runSync(processor.parse(file), file) as Root;
      prepare(tree);
    }
    const element = toJsxRuntime(tree, {
      Fragment,
      components,
      ignoreInvalidStyle: true,
      jsx,
      jsxs,
      passKeys: true,
      passNode: true,
    });
    if (!cached) uncommitted.set(element, { key, tree });
    return element;
  };

  return Object.assign(render, {
    remember(text: string, element: ReactElement) {
      const key = keyPrefix + text;
      const candidate = uncommitted.get(element);
      if (candidate?.key === key && !prepared.has(key)) remember(key, candidate.tree);
    },
  });
}
