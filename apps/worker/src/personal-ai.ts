import { HISTORY_PAGE_SIZE, MAX_USER_NAME_LENGTH, type Message } from "@ember/protocol";
import { credentialsOf } from "./auth";
import { storeAvatar } from "./avatars";
import { jsonBodyOf } from "./bodies";
import { markdownHtml } from "./bots/markdown";
import type { Env } from "./env";
import { objectKey } from "./files/blobs";
import { pictureFormOf } from "./files/pictures";
import { fileAddressOf, isSignedAddress, servedFile } from "./files/serving";
import { isLoopback } from "./loopback";
import { checkHost, resolveOverHttps } from "./unfurl/guard";
import { AI_BATCH_SIZE } from "./store";
import { workspace } from "./workspace";

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const fail = (error: string, status = 400) => json({ error }, status);

const validName = (name: unknown): name is string => typeof name === "string" && !!name.trim() && name.length <= MAX_USER_NAME_LENGTH && !/[\r\n]/.test(name);

export async function manageAi(request: Request, env: Env, path: string) {
  const credentials = await credentialsOf(request, env);
  if (!credentials) return fail("Sign in first", 401);
  const ws = workspace(env);
  const action = path.slice("/api/users/me/ai".length);
  const method = request.method;
  let change: Parameters<typeof ws.personalAi>[1];
  if (action === "" && method === "GET") change = "view";
  else if (action === "" && method === "PATCH") {
    const data = await jsonBodyOf(request);
    if (!data || typeof data !== "object" || !("name" in data) || !validName(data.name)) return fail("Choose a valid display name.");
    change = { name: data.name.trim() };
  } else if (action === "/avatar" && method === "PUT") {
    if (!env.FILES || !(await ws.authenticate(credentials))) return fail("Upload unavailable", 403);
    const form = await pictureFormOf(request);
    if (!(form instanceof FormData)) return fail(form.error, form.status);
    const avatar = await storeAvatar(env, env.FILES, form);
    if ("error" in avatar) return fail(avatar.error, avatar.status);
    change = { avatar };
  } else if (action === "/avatar" && method === "DELETE") change = { avatar: null };
  else if (action === "/rotate" && method === "POST") change = "rotate";
  else if (action === "/token" && method === "POST") change = "token";
  else if (action === "/pair" && method === "POST") change = "pair";
  else return fail("Unknown operation", 404);
  const result = await ws.personalAi(credentials, change);
  if (result === "reserved") return fail("That name is reserved.");
  return result ? json(result) : fail("A member account is required.", 403);
}

function messageOf({ id, aiActivity, mentions, creator, createdAt, plainText, parentId, deleted, attachment }: Message, ownerId: string, botId: string) {
  if (deleted) return { id, deleted };
  const sender = creator.id === ownerId ? "owner" : creator.id === botId ? "self" : "other";
  const activity = aiActivity?.find((entry) => entry.bot.id === botId);
  const status = !activity ? undefined : activity.failure ? "failed" : activity.finishedAt ? "done" : activity.startedAt ? "working" : "delivering";
  return { id, status, failure: activity?.failure, creator, sender, mentioned: mentions.some((user) => user.id === botId), createdAt, text: plainText, parentId, file: attachment?.name, visual: attachment?.visual };
}

export async function agentApi(request: Request, env: Env, path: string) {
  const token = /^Bearer ([a-zA-Z0-9_.]+)$/.exec(request.headers.get("Authorization") ?? "")?.[1];
  if (!token) return fail("A bearer token is required.", 401);
  const ws = workspace(env);
  const url = new URL(request.url);
  const write = request.method === "POST";
  const data = write ? await jsonBodyOf(request) : null;
  if (write && (!data || typeof data !== "object")) return fail("Expected a JSON object.");
  const field = (name: string) => {
    const value: unknown = write ? (data as Record<string, unknown>)[name] : url.searchParams.get(name);
    return typeof value === "string" ? value.trim() : "";
  };
  if (path === "/ai/v1/connect" && write) {
    const hook = URL.parse(field("webhookUrl"));
    if (
      !hook ||
      hook.href.length > 2048 ||
      hook.username ||
      hook.password ||
      hook.search ||
      hook.hash ||
      !/^\/(?:api\/hooks|v1\/hooks\/[a-f0-9]{16})\/(?:wf-[\w-]+\.[\w-]+|(?:[\w-]|%3A|:)+)\/[\w.-]+$/i.test(hook.pathname)
    )
      return fail("Use the webhook URL from T3 Code.");
    if (!(isLoopback(url) && isLoopback(hook) && hook.protocol === "http:")) {
      if (hook.protocol !== "https:" || hook.port) return fail("Use a public HTTPS webhook.");
      if (!(await ws.canPairAi(token))) return fail("Invalid or expired pairing code or token.", 401);
      try {
        await checkHost(hook.hostname, (host) => resolveOverHttps(host, fetch));
      } catch {
        return fail("The webhook host must resolve to a public address.");
      }
    }
    const ownerId = field("ownerId");
    const handle = field("handle");
    const name = field("name");
    if (data && typeof data === "object" && "name" in data && !validName(data.name)) return fail("Choose a valid display name.");
    const setup = ownerId || handle || name ? { ownerId, handle, name: name || undefined } : undefined;
    const linked = await ws.connectAi(token, hook.href, setup);
    if (linked === "reserved") return fail("That name is reserved. Choose a different display name.");
    return linked ? json(linked) : fail("Invalid or expired pairing code or token.", 401);
  }
  if (path === "/ai/v1/rooms" && request.method === "GET") {
    const access = await ws.aiAccess(token);
    return access && typeof access !== "string" ? json(access) : fail("Reconnect your AI.", 401);
  }
  const pickup = path === "/ai/v1/pickup";
  const ids = data && typeof data === "object" && "ids" in data ? data.ids : undefined;
  if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.length > AI_BATCH_SIZE ||
      ids.some((id, i) => typeof id !== "string" || !/^[a-z0-9]+$/.test(id) || (i && id <= ids[i - 1])))) return fail("Expected ordered message IDs.");
  if (write && (pickup || path === "/ai/v1/seen" || path === "/ai/v1/failed")) {
    const reasons = new Map([
      ["unavailable", "The T3 orchestrator is closed or waiting for input"],
      ["dispatch", "T3 couldn’t accept the message"],
      ["agent", "The T3 agent stopped before replying"],
      ["timeout", "The T3 agent timed out before replying"],
    ]);
    const failure = path === "/ai/v1/failed" ? reasons.get(field("reason")) : undefined;
    if (path === "/ai/v1/failed" && !failure) return fail("Unknown failure reason.");
    const room = field("room");
    const id = field("id");
    if (!room || (!id && !ids)) return fail("Specify a room and message.");
    const access = await ws.aiAccess(token, room);
    if (!access || typeof access === "string" || !access.authorizedAt || !access.roomId) return fail("Unknown conversation.", 403);
    const handled = await env.CHAT_ROOM.getByName(room).acknowledgeAi(room, ids ?? [id], {
      bot: access.bot, ownerId: access.ownerId, authorizedAt: access.authorizedAt,
    }, pickup, failure ? { message: failure, ...(/^[a-f0-9]{32}$/.test(field("runId")) && { runId: field("runId") }) } : undefined);
    return handled ? json({ status: pickup ? "working" : failure ? "failed" : "done" }) : fail("Unknown delivery.", 404);
  }
  const download = path === "/ai/v1/file" && request.method === "GET";
  if (!download && (path !== "/ai/v1/messages" || (!write && request.method !== "GET"))) return fail("Unknown operation", 404);
  if (download && !field("id")) return fail("Specify a message ID.");
  const room = field("room");
  const to = field("to").replace(/^@/, "").toLowerCase();
  const thread = field("thread");
  const html = field("html");
  const title = field("title") || "Interactive view";
  const text = field("text") || (html ? title : "");
  const replace = field("replace");
  const height = data && typeof data === "object" && "height" in data ? data.height : 320;
  if (replace && (!html || !room || ids || thread || field("replyTo"))) return fail("Replace a visual separately from a reply.");
  if (html && (!write || title.length > 150 || /[\r\n]/.test(title) || typeof height !== "number" ||
      !Number.isInteger(height) || height < 80 || height > 2000)) return fail("Use a title up to 150 characters and height 80–2000.");
  if ((!room && !to) || (to && (!write || room || thread)) || (write && (!text || text.length > 20000)))
    return fail("Specify a room or recipient and a message of up to 20,000 characters.");
  const access = await ws.aiAccess(token, room, write, to);
  if (access === "limited") return fail("Too many messages.", 429);
  if (access === "public") return fail("Address the other AI by handle with to. Bot to bot is public to the workspace.", 409);
  if (!access || !access.roomId || !access.authorizedAt) return fail("Check the token and conversation access.", 403);
  const roomId = access.roomId;
  const chat = env.CHAT_ROOM.getByName(roomId);
  if (write) {
    const source = data && typeof data === "object" && "replyTo" in data ? data.replyTo : undefined;
    if (source != null && (typeof source !== "string" || !source.trim())) return fail("Invalid replyTo.");
    if (ids && (to || ids.at(-1) !== source)) return fail("Reply to the latest input.");
    const inRoom = !!data && typeof data === "object" && "inRoom" in data && data.inRoom === true;
    if (inRoom && (!source || thread || to)) return fail("Use inRoom with a room and replyTo.");
    const author = { bot: access.bot, ownerId: access.ownerId, authorizedAt: access.authorizedAt };
    let visual;
    if (html) {
      if (!env.FILES) return fail("File storage unavailable.", 503);
      const bytes = new TextEncoder().encode(html);
      if (bytes.length > 512 * 1024) return fail("HTML exceeds 512 KiB.", 413);
      const filename = "visual.html";
      const started = await chat.startBotUpload(roomId, author, { filename, declaredType: "text/html" }, replace || undefined);
      if (typeof started === "string") return fail("Cannot attach visual.", 422);
      const stored = await env.FILES.put(objectKey(started.key), bytes, {
        httpMetadata: { contentType: "text/html" },
        customMetadata: { filename, emberVisual: "1" },
      });
      if (!stored) return fail("Could not store visual.", 503);
      visual = { key: started.key, byteSize: bytes.length, display: { title, height: Number(height) }, replace };
    }
    const result = await chat.createBotMessage(
      roomId,
      author,
      markdownHtml(text),
      [],
      thread || undefined,
      { source: visual && source === undefined ? null : source, recipient: access.target, inRoom, ids },
      visual,
    );
    if (visual && (!result || typeof result === "string")) await env.FILES!.delete([objectKey(visual.key)]);
    if (!result || typeof result === "string") return fail(result || "Unknown thread", 422);
    return json({ room: roomId, message: messageOf(result, access.ownerId, access.bot.id) }, 201);
  }
  const id = field("id");
  const delivery = !download && field("delivery") === "1";
  if (delivery && !id) return fail("Specify a message ID.");
  if (delivery) {
    const pending = await chat.aiDelivery(roomId, id, access.bot.id);
    return pending ? json(pending) : fail("Unknown message.", 404);
  }
  const before = field("before");
  const delta = thread && (url.searchParams.has("after") || field("through"));
  // IDs are base36. The suffix turns the inclusive snapshot boundary into an exclusive page cursor.
  const page = id ? null : delta ? await chat.aiHistory(roomId, thread, field("after"), before || field("through") + "~")
    : thread ? await chat.threadReplies(roomId, thread, before || undefined, HISTORY_PAGE_SIZE)
    : await chat.outsidePage(roomId, { before: before || undefined });
  const older = page?.hasMore ? page.messages[0]?.id : null;
  const messages = id ? [await chat.aiMessage(roomId, id, download ? undefined : access.bot.id)] : page?.messages;
  if (thread && !id && !delta && !before && messages) {
    const parent = await chat.aiMessage(roomId, thread);
    if (!parent || parent.parentId) return fail("Unknown thread.", 404);
    messages.unshift(parent);
  }
  if (!messages?.every((m): m is Message => !!m)) return fail("Unknown message or thread.", 404);
  const current = await ws.aiAccess(token, roomId);
  if (!current || typeof current === "string") return fail("Access changed.", 403);
  if (download) {
    const attachment = messages[0]?.attachment;
    const address = attachment && fileAddressOf(new URL(attachment.url, url).pathname);
    if (!address || address.roomId !== roomId || !(await isSignedAddress(env.SESSION_SECRET, address))) return fail("Unknown attachment.", 404);
    const file = await servedFile(request, env, address);
    file.headers.set("Cache-Control", "private, no-store");
    return file;
  }
  return json({ messages: messages.map((message) => messageOf(message, access.ownerId, access.bot.id)), older });
}
