import { isEmailAddress, isKeepableFileName, type Card, type CardPart } from "@ember/protocol";
import { bodyFromPlainText, emailContent, parseHtml } from "@ember/richtext";
import { fileSigner } from "./files/addresses";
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
  contentIds?: (string | null)[];
}

export interface MailFile {
  file: AttachedFile;
  metadata: string;
}

function paragraphs(text: string) {
  return text.split(/\n[ \t]*\n/).map(paragraph => {
    if (/^>/.test(paragraph)) return "<blockquote>" + bodyFromPlainText(paragraph.replace(/^> ?/gm, "")) + "</blockquote>";
    return bodyFromPlainText(paragraph);
  }).join("");
}

function letter(email: Envelope, inline: Map<string, string>): CardPart[] {
  if (email.html && email.html.length <= 200_000) {
    try {
      const { html: markup } = emailContent(parseHtml, email.html, { inline });
      if (markup.length <= 90_000 && (markup.replace(/<[^>]*>/g, "").trim() || markup.includes("<img "))) return [{ kind: "text", html: markup }];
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
  if (typeof access === "string") return refused(access);
  const files = data.getAll("file");
  if (email.subject.length > 3000 || (email.text?.length ?? 0) > 90_000 || email.to.length + email.cc.length > 6000) return refused("Email too long. Send the longer content as an attachment.");
  if (files.length > 10) return refused("Send at most 10 attachments per email.");
  const bucket = env.FILES!;
  const uploaded: MailFile[] = [];
  let discard = true;
  try {
    const inline = new Map<string, string>();
    for (const [index, source] of files.entries()) {
      if (typeof source === "string" || !isKeepableFileName(source.name)) return refused("Invalid attachment name. Try a shorter filename.");
      const name = sanitizedFilename(source.name) || "attachment";
      const id = base36(28);
      const bytes = new Uint8Array(await source.arrayBuffer());
      const { contentType, metadata } = identifiedOf(bytes, name, source.type);
      const { width, height } = JSON.parse(metadata);
      const cid = email.contentIds?.[index]?.replace(/^<|>$/g, "");
      if (cid && width && height && contentType.startsWith("image/")) {
        const sign = await fileSigner(env.SESSION_SECRET);
        inline.set(cid, (await sign(access.roomId, id, name)).url);
      }
      await bucket.put(objectKey(id), bytes, keptAs(contentType, name));
      uploaded.push({ file: { id, name, byteSize: source.size, contentType, ...(width && height && { width, height }) }, metadata });
    }
    const body = letter(email, inline);
    if (!body.length && email.html?.trim()) return refused("Ember could not read the message body. Please resend as plain text.");
    const card = emailCard(email, body, files.length);
    if (JSON.stringify(card).length > 99_000) return refused("Email too long. Send the longer content as an attachment.");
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
