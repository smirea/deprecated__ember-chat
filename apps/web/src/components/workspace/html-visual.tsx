import { useEffect, useRef, useState } from "react";
import type { StoredFile } from "@ember/protocol";
import { Collapse, Download, Expand } from "@/components/icons/iconoir";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

const tokens = [
  "background", "foreground", "card", "card-foreground", "muted", "muted-foreground", "popover", "popover-foreground",
  "secondary", "secondary-foreground", "primary", "primary-foreground", "accent", "accent-foreground", "destructive",
  "ring", "border", "link", "radius", "warning", "positive", "negative", "font-sans", "font-mono",
];

function sendTheme(frame: HTMLIFrameElement) {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const variables = Object.fromEntries(tokens.map(name => [name, style.getPropertyValue("--" + name)]));
  variables.success = variables.positive!;
  variables.info = variables.link!;
  variables["code-background"] = variables.muted!;
  ["link", "positive", "warning", "negative", "mention", "muted-foreground"].forEach((name, i) => {
    variables["chart-" + (i + 1)] = style.getPropertyValue("--" + name);
  });
  frame.contentWindow?.postMessage({ type: "ember.theme", dark: root.classList.contains("dark"), variables }, "*");
}

const control = "rounded-md p-1.5 hover:bg-hover hover:text-foreground";

export function HtmlVisual({ file, onReply }: { file: StoredFile; onReply?: (text: string) => boolean }) {
  const { title, height } = file.visual!;
  const frame = useRef<HTMLIFrameElement>(null);
  const panel = useRef<HTMLDialogElement>(null);
  const [size, setSize] = useState(height);
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState<string>();
  const [failed, setFailed] = useState(false);

  function expand(full: boolean) {
    const dialog = panel.current!;
    // Keep the same iframe mounted so expanding never resets the reader's work.
    dialog.close();
    if (full) dialog.showModal();
    else dialog.show();
    setExpanded(full);
  }

  const canReply = !!onReply;
  useEffect(() => {
    const element = frame.current!;
    const theme = () => sendTheme(element);
    const observer = new MutationObserver(theme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
    let ready = false;
    const receive = (event: MessageEvent) => {
      if (event.source !== element.contentWindow || event.origin !== "null") return;
      const { type, value } = event.data ?? {};
      if (type === "ember.ready") {
        ready = true;
        setFailed(false);
        theme();
      } else if (type === "ember.height" && Number.isFinite(value)) {
        setSize(Math.max(80, Math.min(900, Math.ceil(value))));
      } else if (type === "ember.escape" && panel.current?.matches(":modal")) {
        expand(false);
      } else if (canReply && type === "ember.draft" && typeof value === "string" && value.length <= 4000 &&
          document.activeElement === element && navigator.userActivation.isActive) {
        if (panel.current?.matches(":modal")) expand(false);
        setDraft(current => current ?? value);
      }
    };
    const loaded = () => {
      if (!ready) setFailed(true);
      theme();
    };
    window.addEventListener("message", receive);
    element.addEventListener("load", loaded);
    return () => {
      observer.disconnect();
      window.removeEventListener("message", receive);
      element.removeEventListener("load", loaded);
    };
  }, [canReply]);

  return (
    <>
      <dialog
        ref={panel}
        open
        aria-label={title}
        onCancel={event => { event.preventDefault(); expand(false); }}
        className={expanded
          ? "fixed inset-0 m-0 flex h-dvh max-h-none w-full max-w-none flex-col bg-background p-4 text-foreground"
          : "static m-0 my-1 w-full max-w-full bg-transparent p-0 text-foreground"}
      >
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <span className="me-auto truncate font-medium">{title}</span>
          <a href={file.downloadUrl} download className={control} aria-label="Download HTML" title="Download HTML"><Download className="size-4" /></a>
          <button type="button" className={control} aria-label={expanded ? "Collapse visual" : "Expand visual"} onClick={() => expand(!expanded)}>
            {expanded ? <Collapse className="size-4" /> : <Expand className="size-4" />}
          </button>
        </div>
        {failed && <button type="button" className="text-sm text-link" onClick={() => {
          setFailed(false);
          frame.current!.src = file.url + "?render=1";
        }}>Reload visual</button>}
        <iframe
          ref={frame}
          title={title}
          loading="lazy"
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          src={file.url + "?render=1"}
          className="block min-h-0 w-full flex-1 border-0"
          style={{ height: failed ? 0 : size }}
        />
      </dialog>
      <Dialog open={draft !== undefined} onOpenChange={open => { if (!open) setDraft(undefined); }}>
        <DialogContent>
          <DialogTitle>Reply in thread</DialogTitle>
          <DialogDescription>Review the visual’s draft before posting it as yourself.</DialogDescription>
          <textarea className="min-h-32 rounded-md border bg-background p-3" aria-label="Thread reply" maxLength={4000}
            value={draft ?? ""} onChange={e => setDraft(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setDraft(undefined)}>Cancel</Button>
            <Button disabled={!draft?.trim()} onClick={() => { if (draft && onReply?.(draft.trim())) setDraft(undefined); }}>Send reply</Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
