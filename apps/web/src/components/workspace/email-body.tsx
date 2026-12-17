import { createElement, Fragment, useMemo, useState, type ReactNode } from "react";
import { emailContent, parseDom } from "@ember/richtext/dom";
import { cn } from "@/lib/utils";
import { Marked } from "./search-marks";

type MailNode = ReturnType<typeof emailContent>["nodes"][number];
const attributes: Record<string, string> = { colspan: "colSpan", rowspan: "rowSpan", cellpadding: "cellPadding", cellspacing: "cellSpacing" };

function inlineStyle(style: string) {
  return Object.fromEntries(style.split(";").map(pair => {
    const [key, value] = pair.split(":");
    return [key!.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()), value];
  }));
}

function render(nodes: MailNode[], images: boolean): ReactNode {
  return nodes.map((node, key) => {
    if (node.kind === "text") return <Marked key={key}>{node.value}</Marked>;
    if (node.kind !== "element") return null;
    const props: Record<string, unknown> = { key };
    for (const { name, value } of node.attrs) {
      if (name === "style") props.style = inlineStyle(value);
      else if (name === "data-remote") {
        if (!images) return node.attrs.find(a => a.name === "alt")?.value ?? null;
        props.src = value;
      } else props[attributes[name] ?? name] = value;
    }
    if (node.name === "a") Object.assign(props, { target: "_blank", rel: "noopener noreferrer" });
    if (node.name === "img") Object.assign(props, { referrerPolicy: "no-referrer", loading: "lazy" });
    return createElement(node.name, props, node.children.length ? render(node.children, images) : undefined);
  });
}

export function EmailBody({ html, subject }: { html: string; subject: string }) {
  const [images, setImages] = useState(false);
  const mail = useMemo(() => emailContent(parseDom, html, { subject, host: location.hostname }), [html, subject]);
  const styled = / (?:bgcolor|color)="| style="[^"]*(?:color|background):/i.test(html);
  return (
    <>
      {mail.headers.length > 0 && (
        <dl className="mb-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 border-b pb-3 text-[13px] leading-5">
          {mail.headers.map(([label, value], i) => (
            <Fragment key={i}>
              <dt className="text-message-muted">{label}</dt>
              <dd className={cn("min-w-0 wrap-anywhere text-message-ink", i === 0 && "font-semibold")}><Marked>{value}</Marked></dd>
            </Fragment>
          ))}
        </dl>
      )}
      {mail.remoteImages && !images && (
        <button type="button" className="cursor-pointer self-start text-sm text-link hover:underline" onClick={() => setImages(true)}>Show remote images</button>
      )}
      <div
        className={cn(
          "isolate min-w-0 overflow-x-auto text-[15px] leading-6 wrap-anywhere [&_a]:text-link [&_a]:underline [&_img]:max-w-full [&_table]:max-w-full",
          "[&_p+p]:mt-3 [&_ul]:list-inside [&_ul]:list-disc [&_ol]:list-inside [&_ol]:list-decimal [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_pre]:whitespace-pre-wrap",
          "[&_h1]:text-xl [&_h2]:text-lg [&_:is(h1,h2,h3,h4,h5,h6)]:my-2 [&_:is(h1,h2,h3,h4,h5,h6)]:font-bold",
          styled ? "rounded-md bg-[Canvas] p-3 text-[CanvasText] scheme-light [&_a]:text-[LinkText]" : "text-message-ink",
        )}
      >
        {render(mail.nodes, images)}
      </div>
    </>
  );
}
