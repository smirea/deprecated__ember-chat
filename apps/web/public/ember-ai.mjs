#!/usr/bin/env bun
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { choices, setupFor } from "./ember-setup.mjs";

const [site, handle, action, room, id, placement] = process.argv.slice(2);
if (!site || !/^[a-z0-9][a-z0-9_.-]*-ai$/.test(handle ?? ""))
  throw Error("Usage: ember-ai.mjs ORIGIN HANDLE connect|brief|rooms|read|before|file|thread|reply|seen|send|to [ROOM_OR_HANDLE] [MESSAGE_ID] [--channel|--thread]");
const origin = new URL(site);
if (origin.origin !== site || !(origin.protocol === "https:" || ["localhost", "127.0.0.1"].includes(origin.hostname))) throw Error("Expected an HTTPS origin");
const setup = setupFor(site, handle);
const { dir, identity: file } = setup;
const stdin = async () => (await Bun.stdin.text()).trim();
const pairing = action === "connect" ? JSON.parse(await stdin()) : null;
const saved = pairing ? null : JSON.parse(readFileSync(file, "utf8"));
const key = pairing ? pairing.code : saved.token;
if (!key) throw Error("Missing credential");
async function call(path, data) {
  const response = await fetch(site + "/ai/v1/" + path, {
    method: data ? "POST" : "GET",
    redirect: "error",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: data ? JSON.stringify(data) : undefined,
  });
  if (!response.ok) throw Error((await response.json().catch(() => null))?.error ?? "Ember returned HTTP " + response.status);
  return action === "file" ? response : response.json();
}

if (action === "connect") {
  const { ownerId, name, mission, webhookUrl, orchestrator } = pairing;
  const guided = ownerId !== undefined || mission !== undefined || name !== undefined;
  if (guided && (!ownerId || typeof mission !== "string" || !mission.trim() || mission.length > 4000))
    throw Error("Provide ownerId and a mission of up to 4,000 characters");
  const { token, ...identity } = await call("connect", guided ? { webhookUrl, ownerId, handle, name } : { webhookUrl });
  if (identity.handle !== handle || (guided && identity.ownerId !== ownerId) || !token) throw Error("Unexpected AI handle or missing token");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  await setup.update(identity, profile => {
    const answers = choices({ ...profile, ...pairing, name: identity.name });
    Object.assign(profile, answers);
    if (orchestrator) profile.orchestrator = orchestrator;
  });
  const tmp = file + "." + crypto.randomUUID();
  writeFileSync(tmp, JSON.stringify({ ...identity, token }), { mode: 0o600, flag: "wx" });
  renameSync(tmp, file);
  console.log(JSON.stringify(identity));
} else if (action === "brief") {
  const { id, ownerId, ownerHandle, handle } = saved;
  const profile = setup.read(saved) ?? await setup.update(saved);
  console.log(JSON.stringify({ id, ownerId, ownerHandle, handle, ...choices(profile) }));
} else if (action === "rooms") {
  console.log(JSON.stringify(await call("rooms")));
} else if (action === "file" && room && id) {
  if (process.stdout.isTTY) throw Error("Redirect file output to a private file");
  const response = await call("file?" + new URLSearchParams({ room, id }));
  await Bun.write(Bun.stdout, response);
} else if (action === "before" && room && id) {
  console.log(JSON.stringify(await call("messages?" + new URLSearchParams({ room, before: id }))));
} else if (room && (action === "read" || action === "thread")) {
  const params = new URLSearchParams({ room });
  if (action === "thread" && !id) throw Error("Expected a thread root");
  if (id) params.set(action === "read" ? "id" : "thread", id);
  if (action === "thread" && placement && placement !== "--all") params.set("before", placement);
  const page = await call("messages?" + params);
  if (action === "thread" && placement === "--all") {
    const [root, ...latest] = page.messages;
    const pages = [latest];
    while (page.older) {
      params.set("before", page.older);
      const older = await call("messages?" + params);
      pages.push(older.messages);
      page.older = older.older;
    }
    page.messages = [root, ...pages.reverse().flat()];
  }
  console.log(JSON.stringify(page));
} else if (action === "seen" && room && id) {
  console.log(JSON.stringify(await call("seen", { room, id })));
} else if (action === "reply" && room && id) {
  if (placement && !["--room", "--channel", "--thread"].includes(placement)) throw Error("Choose --channel or --thread");
  const text = await stdin();
  if (!text) throw Error("Expected reply text on stdin");
  console.log(JSON.stringify(await call("messages", { room, replyTo: id, text, inRoom: placement === "--room" || placement === "--channel" })));
} else if (room && (action === "send" || action === "to")) {
  const text = await stdin();
  const destination = action === "send" ? { room, thread: id } : { to: room };
  console.log(JSON.stringify(await call("messages", { ...destination, replyTo: null, text })));
} else throw Error("Unknown operation or missing room");
