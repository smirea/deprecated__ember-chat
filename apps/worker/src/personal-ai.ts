import { MAX_USER_NAME_LENGTH, type Message } from "@ember/protocol";
import { MENTION_CONTENT_TYPE, mentionSgid } from "@ember/richtext";
import { credentialsOf } from "./auth";
import { storeAvatar } from "./avatars";
import { jsonBodyOf } from "./bodies";
import { markdownHtml } from "./bots/markdown";
import type { Env } from "./env";
import { pictureFormOf } from "./files/pictures";
import { fileAddressOf, isSignedAddress, servedFile } from "./files/serving";
import { isLoopback } from "./loopback";
import { checkHost, resolveOverHttps } from "./unfurl/guard";
import { workspace } from "./workspace";

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const fail = (error: string, status = 400) => json({ error }, status);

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
    if (
      !data ||
      typeof data !== "object" ||
      !("name" in data) ||
      typeof data.name !== "string" ||
      !data.name.trim() ||
      data.name.length > MAX_USER_NAME_LENGTH ||
      /[\r\n]/.test(data.name)
    )
      return fail("Choose a valid display name.");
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

const messageOf = ({ id, creator, createdAt, plainText, parentId, deleted, attachment }: Message) =>
  deleted ? { id, deleted } : { id, creator, createdAt, text: plainText, parentId, file: attachment?.name };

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
      !/^\/(?:api\/hooks|v1\/hooks\/[a-f0-9]{16})\/(?:[\w-]|%3A|:)+\/[\w.-]+$/i.test(hook.pathname)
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
    const linked = await ws.connectAi(token, hook.href);
    return linked ? json(linked) : fail("Invalid or expired pairing code or token.", 401);
  }
  if (path === "/ai/v1/rooms" && request.method === "GET") {
    const access = await ws.aiAccess(token);
    return access && typeof access !== "string" ? json(access) : fail("Reconnect your AI.", 401);
  }
  const download = path === "/ai/v1/file" && request.method === "GET";
  if (!download && (path !== "/ai/v1/messages" || (!write && request.method !== "GET"))) return fail("Unknown operation", 404);
  if (download && !field("id")) return fail("Specify a message ID.");
  const room = field("room");
  const to = field("to").replace(/^@/, "").toLowerCase();
  const thread = field("thread");
  const text = field("text");
  if ((!room && !to) || (to && (!write || room || thread)) || (write && (!text || text.length > 20000)))
    return fail("Specify a room or recipient and a message of up to 20,000 characters.");
  const access = await ws.aiAccess(token, room, write, to);
  if (access === "limited") return fail("Too many messages.", 429);
  if (access === "public") return fail("Address the other AI by handle with to. Bot to bot is public to the workspace.", 409);
  if (!access || !access.roomId || !access.authorizedAt) return fail("Check the token and conversation access.", 403);
  const roomId = access.roomId;
  const chat = env.CHAT_ROOM.getByName(roomId);
  if (write) {
    const mention = access.target
      ? `<p><action-text-attachment sgid="${mentionSgid(access.target)}" content-type="${MENTION_CONTENT_TYPE}"></action-text-attachment></p>`
      : "";
    const result = await chat.createBotMessage(
      roomId,
      { bot: access.bot, ownerId: access.ownerId, authorizedAt: access.authorizedAt },
      mention + markdownHtml(text),
      [],
      thread || undefined,
    );
    if (!result || typeof result === "string") return fail(result || "Unknown thread", 422);
    return json({ room: roomId, message: messageOf(result) }, 201);
  }
  const id = field("id");
  const page = id || thread ? null : await chat.outsidePage(roomId, { before: field("before") || undefined });
  const messages = id ? [await chat.aiMessage(roomId, id)] : thread ? await chat.botThread(roomId, thread) : page?.messages;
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
  return json({ messages: messages.map(messageOf), older: page?.hasMore ? page.messages[0]?.id : null });
}
