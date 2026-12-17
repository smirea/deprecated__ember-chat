import { cardAddress } from "./attachments";
import type { HtmlParser } from "./markup";
import { toHtml } from "./serialize";
import { createElement, createFragment, createText, getAttr, hasAttr, HTML_NAMESPACE, setAttr, setChildren, textContent, type Element, type Node } from "./tree";

const tags = new Set("a address article b blockquote br caption center code col colgroup dd del div dl dt em font footer h1 h2 h3 h4 h5 h6 header hr i img li main ol p pre s section small span strong sub sup table tbody td tfoot th thead tr u ul".split(" "));
const skip = new Set("head script style noscript title template iframe object form embed video audio".split(" "));
const attributes = new Set("align valign bgcolor color face width height colspan rowspan border cellpadding cellspacing dir alt title".split(" "));
const properties = /^(?:background(?:-color)?|color|display|font(?:-size|-weight|-family|-style)?|line-height|letter-spacing|text-(?:align|decoration|transform)|vertical-align|border(?:-[a-z]+){0,2}|(?:margin|padding)(?:-left|-right|-top|-bottom)?|(?:max-)?width|height|white-space|list-style-type)$/;

// CSS stays inside the message. Allow literal values and color functions, never resource loads or custom properties.
function styles(value: string) {
  return value.split(";").flatMap(declaration => {
    const [name, raw, extra] = declaration.split(":");
    const property = name!.trim().toLowerCase();
    const v = raw?.replace(/\s*!important\s*$/i, "").trim();
    if (!properties.test(property) || !v || extra !== undefined) return [];
    if (!/^[\w\s#%.,'"-]+$/.test(v) && !/^(?:rgb|hsl)a?\([\d.,%\s/]+\)$/i.test(v)) return [];
    return [property + ":" + v];
  }).join(";");
}

interface Options {
  inline?: Map<string, string>;
  host?: string;
  subject?: string;
}

export function emailContent(parse: HtmlParser, html: string, { inline, host = "", subject }: Options = {}) {
  let remoteImages = false;
  const headers: [string, string][] = [];
  function clean(node: Node, depth: number): Node[] {
    if (depth > 80) throw new Error("Email nesting limit");
    if (node.kind === "text") return [createText(node.value)];
    if (node.kind !== "element" || node.namespace !== HTML_NAMESPACE || skip.has(node.name)) return [];
    const style = getAttr(node, "style") ?? "";
    if (hasAttr(node, "hidden") || /display\s*:\s*none/i.test(style)) return [];
    if (subject && !headers.length && node.name === "div") {
      const fields = forwardedHeaders(node, subject);
      if (fields.length) {
        headers.push(...fields);
        return [];
      }
    }
    const children = node.children.flatMap(child => clean(child, depth + 1));
    if (!tags.has(node.name)) return children;
    const el = createElement(node.name, node.attrs.filter(a => attributes.has(a.name)));
    const css = styles(style);
    if (css) setAttr(el, "style", css);
    if (el.name === "a") {
      const href = cardAddress(getAttr(node, "href") ?? "", host);
      if (href) setAttr(el, "href", href);
    }
    if (el.name === "img") {
      const src = getAttr(node, "src") ?? getAttr(node, "data-remote") ?? "";
      const local = inline
        ? /^cid:/i.test(src) && inline.get(src.slice(4))
        : /^\/files\/[a-z0-9]+\/[a-z0-9]+\/[\w-]+\/[^/]+$/.test(src) && src;
      if (local) setAttr(el, "src", local);
      else if (/^https:\/\//i.test(src) && cardAddress(src, host)) {
        setAttr(el, "data-remote", src);
        remoteImages = true;
      } else return [createText(getAttr(el, "alt") ?? "")];
    }
    setChildren(el, children);
    return [el];
  }

  const root = createFragment(parse(html).children.flatMap(node => clean(node, 0)));
  if (headers.length) trimLeadingSpace(root.children);
  return { html: toHtml(root, { escapeAttributeBrackets: true }), nodes: root.children, headers, remoteImages };
}

// Gmail wraps the original headers in their own div. Leave the message intact if the divider and body share a container.
function forwardedHeaders(node: Element, subject: string): [string, string][] {
  if (node.children[0]?.kind !== "text" || !/^-{2,} *Forwarded message *-{2,}\s*$/i.test(node.children[0].value.trim())) return [];
  const lines = node.children.map(child => child.kind === "element" && child.name === "br" ? "\n" : textContent(child)).join("").trim().split("\n");
  const fields: [string, string][] = [];
  for (const line of lines.slice(1)) {
    const match = /^(From|Date|Sent|Subject|To|Cc|Reply-To):\s*(.+)$/i.exec(line.trim());
    if (!match) return [];
    if (match[1]!.toLowerCase() === "subject" && match[2] === subject.replace(/^fwd?:\s*/i, "")) continue;
    fields.push([match[1]!, match[2]!]);
  }
  return fields.some(([label]) => label.toLowerCase() === "from") ? fields : [];
}

function trimLeadingSpace(nodes: Node[]) {
  const first = nodes.findIndex(node => {
    if (node.kind === "text") return !!node.value.trim();
    if (node.kind !== "element" || node.name === "br") return false;
    if (node.name !== "div") return true;
    trimLeadingSpace(node.children);
    return node.children.length > 0;
  });
  nodes.splice(0, first < 0 ? nodes.length : first);
}
