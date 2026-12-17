const bootstrap = `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">
<style>
:root{color-scheme:light dark;font:14px/1.5 var(--font-sans,system-ui);color:var(--foreground,CanvasText)}
body{margin:0;display:flow-root}*{box-sizing:border-box}img,svg,canvas{max-width:100%}
button,input,textarea,select{font:inherit;color:inherit}
</style>
<script>
(() => {
  const send = (type, value) => parent.postMessage({type:"ember."+type,value},"*");
  window.ember = Object.freeze({
    send(text, data) {
      if (!navigator.userActivation.isActive || typeof text !== "string" || !text.trim()) return false;
      const draft = text + (data === undefined ? "" : "\\n"+JSON.stringify(data));
      if (draft.length > 4000) return false;
      send("draft", draft);
      return true;
    }
  });
  addEventListener("message", e => {
    if (e.source !== parent || e.data?.type !== "ember.theme") return;
    const root = document.documentElement;
    root.style.colorScheme = e.data.dark ? "dark" : "light";
    for (const [name,value] of Object.entries(e.data.variables)) root.style.setProperty("--"+name,value);
  });
  let last;
  function measure() {
    const root = document.documentElement;
    const height = Math.ceil(Math.max(root.getBoundingClientRect().height,root.scrollHeight > root.clientHeight ? root.scrollHeight : 0));
    if (height !== last) send("height",last=height);
  }
  addEventListener("DOMContentLoaded", () => {
    const observer = new ResizeObserver(measure);
    observer.observe(document.documentElement);
    observer.observe(document.body);
    measure();
  });
  addEventListener("keydown", e => { if(e.key === "Escape") send("escape"); });
  send("ready");
})();
</script>`;

export function visualDocument(html: string) {
  return new Response(bootstrap + html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "private, no-store",
      "X-DNS-Prefetch-Control": "off",
      "Vary": "Cookie, Sec-Fetch-Dest",
    },
  });
}
