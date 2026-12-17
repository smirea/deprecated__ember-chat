import { isEmailAddress, isKeepableFileName, type Card, type CardPart } from "@ember/protocol";
import { bodyFromPlainText } from "@ember/richtext";
import { parseFragment, type DefaultTreeAdapterMap } from "parse5";
import { credentialsOf, isCrossSite } from "./auth";
import { escapeHtml } from "./encoding";
import type { Env } from "./env";
import { objectKey, type AttachedFile } from "./files/blobs";
import { sanitizedFilename } from "./files/filename";
import { identifiedOf, keptAs } from "./files/uploads";
import { base36 } from "./ids";
import { workspace } from "./workspace";

interface Envelope {
  channel: string;
  sender: string;
  id: string;
  subject: string;
  date?: string;
  to: string;
  cc: string;
  text?: string;
  html?: string;
}

export interface MailFile {
  file: AttachedFile;
  metadata: string;
}

const omitted = new Set(["head", "style", "script", "noscript", "iframe", "object", "svg", "template", "form", "title"]);
const inline = new Set(["strong", "b", "i", "em", "u", "s", "code", "pre", "blockquote", "ul", "ol", "li", "p"]);
const blocks = new Set(["div", "section", "article", "header", "footer", "address", "tr", "table", "main"]);

// Keep only the content Ember can display. In particular, never make readers
// fetch remote images or interpret sender-supplied Ember mentions.
function readable(node: DefaultTreeAdapterMap["childNode"], depth = 0, pre = false): string {
  if (depth > 80) throw new Error("Email nesting limit");
  if ("value" in node) return escapeHtml(pre ? node.value : node.value.replace(/[\t\n\r ]+/g, " "));
  if (!("tagName" in node) || omitted.has(node.tagName)) return "";
  const tag = node.tagName;
  const attr = (key: string) => node.attrs.find(a => a.name === key)?.value;
  if (attr("hidden") !== undefined || /display\s*:\s*none/i.test(attr("style") ?? "")) return "";
  if (tag === "br" || tag === "hr") return "<br>";
  if (tag === "img") return attr("alt") ? " " + escapeHtml(attr("alt")!) + " " : "";
  const children = node.childNodes.map(child => readable(child, depth + 1, pre || tag === "pre")).join("");
  if (!children.trim()) return children;
  if (tag === "a") {
    const href = attr("href") ?? "";
    if (/^https?:\/\//i.test(href)) return `<a href="${escapeHtml(href)}">${children}</a>`;
  }
  if (/^h[1-6]$/.test(tag)) return `<p><strong>${children}</strong></p>`;
  if (tag === "td" || tag === "th") return children.trim() + "\u2003";
  if (blocks.has(tag)) return `<div>${children.trim()}</div>`;
  return inline.has(tag) ? `<${tag}>${children}</${tag}>` : children;
}

function paragraphs(text: string) {
  return text.split(/\n[ \t]*\n/).map(paragraph => {
    if (/^>/.test(paragraph)) return "<blockquote>" + bodyFromPlainText(paragraph.replace(/^> ?/gm, "")) + "</blockquote>";
    return bodyFromPlainText(paragraph);
  }).join("");
}

function letter(email: Envelope): CardPart[] {
  if (email.html && email.html.length <= 200_000) {
    try {
      const markup = parseFragment(email.html).childNodes.map(node => readable(node)).join("").trim();
      if (markup.replace(/<[^>]*>/g, "").trim() && markup.length <= 90_000) return [{ kind: "text", html: markup }];
    } catch {
      // Prefer the plain part over dropping deeply nested HTML.
    }
  }
  const text = email.text?.trim().replace(/\r\n?/g, "\n");
  if (!text) return [];
  const marker = /^(?:-{2,} *Forwarded message *-{2,}|Begin forwarded message:) *$/im.exec(text);
  if (marker) {
    const note = text.slice(0, marker.index).trim();
    const original = text.slice(marker.index + marker[0].length).trim();
    const headers = /^(?:(?:From|To|Cc|Date|Sent|Subject|Reply-To):[^\n]*\n)+/i.exec(original);
    if (headers && /^From:/im.test(headers[0])) {
      const parts: CardPart[] = [];
      if (note) parts.push({ kind: "section", html: paragraphs(note) }, { kind: "divider" });
      const metadata = escapeHtml(headers[0].trim()).replace(/^([^:\n]+:)/gm, "<strong>$1</strong>").replaceAll("\n", "<br>");
      parts.push({ kind: "author", name: "Forwarded message" }, { kind: "context", items: [{ html: metadata }] });
      const rest = original.slice(headers[0].length).trim();
      if (rest) parts.push({ kind: "text", html: paragraphs(rest) });
      return parts;
    }
  }
  return [{ kind: "text", html: paragraphs(text) }];
}

function emailCard(email: Envelope, body: CardPart[], files: number): Card {
  const parts: CardPart[] = [{ kind: "header", text: email.subject }];
  const recipients = [email.to && "To " + email.to, email.cc && "Cc " + email.cc].filter(Boolean);
  if (recipients.length) parts.push({ kind: "context", items: recipients.map(text => ({ html: bodyFromPlainText(text) })) });
  if (body.length) parts.push({ kind: "divider" }, ...body);
  const date = Date.parse(email.date ?? "");
  const details = files ? files === 1 ? "1 attachment in thread" : files + " attachments in thread" : "";
  if (details || Number.isFinite(date)) parts.push({ kind: "footer", ...(details && { text: details }), ...(Number.isFinite(date) && { at: Math.floor(date / 1000) }) });
  return { source: "blocks", parts };
}

const refused = (reason: string) => new Response(reason, { status: 422 });

export async function receiveEmail(request: Request, env: Env) {
  const data = await request.formData();
  const email: Envelope = JSON.parse(String(data.get("email")));
  if (!isEmailAddress(email.sender) || !/^[a-z0-9_.-]{1,59}$/.test(email.channel) || !/^[a-f0-9]{64}$/.test(email.id)) return refused("Invalid sender, channel or email ID.");
  const access = await workspace(env).channelEmailSender(email.sender, email.channel);
  if (access === null) return new Response(null, { status: 204 });
  if (typeof access === "string") return refused(access);
  const files = data.getAll("file");
  if (email.subject.length > 3000 || (email.text?.length ?? 0) > 90_000 || email.to.length + email.cc.length > 6000) return refused("Email too long. Send the longer content as an attachment.");
  const body = letter(email);
  if (!body.length && email.html?.trim()) return refused("Ember could not read the message body. Please resend as plain text.");
  const card = emailCard(email, body, files.length);
  if (JSON.stringify(card).length > 99_000) return refused("Email too long. Send the longer content as an attachment.");
  if (files.length > 10) return refused("Send at most 10 attachments per email.");
  const bucket = env.FILES!;
  const uploaded: MailFile[] = [];
  let discard = true;
  try {
    for (const source of files) {
      if (typeof source === "string" || !isKeepableFileName(source.name)) return refused("Invalid attachment name. Try a shorter filename.");
      const name = sanitizedFilename(source.name) || "attachment";
      const id = base36(28);
      const bytes = new Uint8Array(await source.arrayBuffer());
      const { contentType, metadata } = identifiedOf(bytes, name, source.type);
      const { width, height } = JSON.parse(metadata);
      await bucket.put(objectKey(id), bytes, keptAs(contentType, name));
      uploaded.push({ file: { id, name, byteSize: source.size, contentType, ...(width && height && { width, height }) }, metadata });
    }
    const room = env.CHAT_ROOM.getByName(access.roomId);
    // If an RPC response is lost, a committed message may already reference the files.
    discard = false;
    const result = await room.deliverEmail(access, "mail-" + email.id, card, uploaded);
    discard = result !== "posted";
    if (discard && result !== "duplicate") return refused(result);
    return new Response(null, { status: 204 });
  } finally {
    if (discard && uploaded.length) await bucket.delete(uploaded.map(({ file }) => objectKey(file.id)));
  }
}

export async function confirmEmail(request: Request, env: Env) {
  const page = (content: string, status = 200) => new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Verify email · Ember</title>
    <style>:root{color-scheme:light dark;font:17px/1.5 system-ui}main{max-width:30rem;margin:12vh auto;padding:1.5rem}button{font:inherit;padding:.5em 1em;cursor:pointer}</style>
    <main><h1>Ember</h1>${content}</main></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "origin", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'" } },
  );
  const credentials = await credentialsOf(request, env);
  if (!credentials) return page('<a href="/" target="_blank" rel="noopener">Sign in to Ember</a>, then open your email link again.', 401);
  if (request.method === "GET") return page('<p>Verify the email address on your signed-in account to post to your channels by email.</p><form method="post"><button>Verify my email</button></form>');
  if (request.method !== "POST" || isCrossSite(request)) return page("Open the link in your email to verify.", 403);
  const token = new URL(request.url).searchParams.get("token") ?? "";
  return await workspace(env).verifyChannelEmail(credentials, token)
    ? page('<p>Email verified. Resend your email to post it in the channel.</p><a href="/">Open Ember</a>')
    : page("The link expired, was already used or belongs to another account. Send your email again to try again.", 400);
}
