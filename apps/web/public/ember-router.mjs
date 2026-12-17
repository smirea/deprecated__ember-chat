#!/usr/bin/env bun
import { choices, setupFor } from "./ember-setup.mjs";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const [site, handle, command, room, id, target] = process.argv.slice(2);
const origin = new URL(site);
const local = ["localhost", "127.0.0.1"].includes(origin.hostname);
if (site !== origin.origin || (!local && origin.protocol !== "https:") || !/^[a-z0-9][a-z0-9_.-]*-ai$/.test(handle ?? ""))
  throw Error("Expected Ember origin and AI handle");
const home = process.env.T3CODE_HOME || join(homedir(), ".t3");
const t3 = Bun.which("t3") ?? Bun.which(join(home, "bin", "t3")) ?? Bun.which(join(homedir(), ".local", "bin", "t3"));
const setup = setupFor(site, handle);
const identity = Bun.file(setup.identity);
const helper = join(import.meta.dir, "ember-ai.mjs");
const skill = join(import.meta.dir, "SKILL.md");
const worker = join(import.meta.dir, "WORKER.md");
const name = setup.workflow;

function save(file, text) {
  const tmp = file + "." + crypto.randomUUID();
  writeFileSync(tmp, text, { flag: "wx", mode: 0o600 });
  renameSync(tmp, file);
}

async function run(args, input) {
  const proc = Bun.spawn(args, { stdin: input ? new Blob([input]) : "ignore", stdout: "pipe", stderr: "pipe", timeout: 25000 });
  const [out, err, code] = await Promise.all([proc.stdout.text(), proc.stderr.text(), proc.exited]);
  if (code) throw Error(err.trim() || "Command failed");
  return JSON.parse(out);
}

async function cli(...args) {
  if (!t3) throw Error("Cannot find t3 on this machine. Run setup on the T3 server with its CLI installed.");
  try {
    return await run([t3, ...args, "--json"]);
  } catch (error) {
    throw Error("t3 " + args.slice(0, 2).join(" ") + " failed: " + error.message);
  }
}

async function hookBase() {
  if (local) {
    const runtime = await Bun.file(join(home, "userdata/server-runtime.json")).json();
    return new URL("/api/hooks/", runtime.origin);
  }
  const connect = await cli("connect", "status");
  if (!connect.linked || !connect.relayUrl) throw Error("Enable T3 Connect on the server running this thread");
  const config = await optional(join(home, "userdata/secrets/cloud-endpoint-runtime-config.bin"));
  const endpoint = config?.tunnelName?.split("-").at(-1);
  if (!/^[a-f0-9]{16}$/.test(endpoint ?? "")) throw Error("Missing T3 Connect endpoint. Check T3CODE_HOME and T3 Connect on this machine.");
  return new URL("/v1/hooks/" + endpoint + "/", connect.relayUrl);
}

const messageHook = hooks => hooks.find(hook => hook.workflow === name && hook.name === "message");

async function available(threadId) {
  if (!/^(?:mcp:launch:[a-f0-9]{64}|(?:mcp:)?[a-zA-Z0-9][\w-]{0,127})$/.test(threadId ?? "")) throw Error("Expected a T3 thread ID");
  const { thread } = await cli("thread", "show", threadId, "--messages", "0");
  return thread.threadId === threadId && !thread.archived && !thread.settled && thread.pendingRequestCount === 0;
}

function definition() {
  const args = [process.execPath, import.meta.path, site, handle, "deliver"];
  return `import { execFile } from "node:child_process";
import { promisify } from "node:util";

const route = async (room, id, runId) => {
  const [bun, ...args] = ${JSON.stringify(args)};
  const { stdout } = await promisify(execFile)(bun, [...args, room, id, runId], {
    env: { ...process.env, T3CODE_HOME: ${JSON.stringify(home)}, PATH: ${JSON.stringify(dirname(t3))} + ":" + process.env.PATH },
    timeout: 7400000,
  });
  return stdout.trim();
};

function event(request) {
  const { event, room, id, thread = id } = JSON.parse(request.body);
  if (request.method !== "POST" || event !== "ember.message" ||
      ![room, id, thread].every(v => typeof v === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(v))) throw Error("Expected Ember message");
  return { room, id, thread };
}

T3.workflow("${name}", {
  version: 1, payload: T3.WebhookRequest,
  triggers: [T3.webhook("message", { key: request => {
    const { room, id } = event(request);
    return room + ":" + id;
  } })],
}, Effect.fn(function* (request, run) {
  const { room, id, thread } = event(request);
  yield* Effect.sleep("800 millis");
  return yield* T3.within("${name}:" + room + ":" + thread, { limit: 1 },
    T3.step("route", { returns: Schema.String }, Effect.tryPromise(() => route(room, id, run.id))));

}));
`;
}

async function install(orchestrator) {
  const refresh = command === "upgrade" && !orchestrator;
  if (!refresh && !await available(orchestrator)) throw Error("Use an open orchestrator thread without a pending question");
  for (const file of [helper, skill, worker]) if (!await Bun.file(file).exists()) throw Error("Missing " + file);
  const hooks = await cli("workflow", "hooks");
  if (refresh && !messageHook(hooks))
    throw Error("No installed workflow. Use upgrade THREAD to connect this AI.");
  const base = refresh ? null : await hookBase();
  const folder = process.env.T3CODE_WORKFLOWS || join(home, "workflows");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  save(join(folder, name + ".ts"), definition());
  if (refresh) return;
  for (let attempt = 0; attempt < 20; attempt++) {
    await Bun.sleep(500);
    const hook = messageHook(await cli("workflow", "hooks"));
    if (!hook) continue;
    if (!hook.path.startsWith("/api/hooks/wf-" + name + ".message/")) throw Error("Unexpected workflow path");
    return new URL(hook.path.slice("/api/hooks/".length), base).href;
  }
  throw Error("T3 did not load " + name + ". Check Workflows → Definitions.");
}

async function optional(path) {
  const file = Bun.file(path);
  return await file.exists() ? file.json() : null;
}

async function messageBody(args) {
  const options = {};
  while (args.length) {
    const flag = args.shift();
    if (["--channel", "--room", "--thread"].includes(flag)) {
      if ("inRoom" in options) throw Error("Choose one of --channel or --thread");
      options.inRoom = flag !== "--thread";
    } else if (["--html", "--title", "--height"].includes(flag) && args[0]) options[flag.slice(2)] = args.shift();
    else throw Error("Expected [--channel|--thread] [--html FILE --title TITLE --height PX]");
  }
  if (options.html) {
    const page = Bun.file(options.html);
    if (page.size > 524288) throw Error("HTML exceeds 512 KiB");
    options.html = (await page.text()).trim();
    if (!options.html) throw Error("Empty HTML document");
    if (options.height) options.height = Number(options.height);
  } else if (options.title || options.height) throw Error("Use --html FILE with --title or --height");
  const text = process.stdin.isTTY ? "" : (await Bun.stdin.text()).trim();
  if (!options.html && !text) throw Error("Provide Markdown on stdin or --html FILE");
  return { ...options, text };
}

async function route() {
  if (command === "setup") {
    const saved = await setup.inspect(room);
    if (id !== "--check") return saved;
    const hooks = await cli("workflow", "hooks");
    await hookBase();
    return { ...saved, workflowInstalled: !!messageHook(hooks) };
  }
  if (command === "pair" || command === "upgrade") {
    const input = command === "pair" ? JSON.parse(await Bun.stdin.text()) : await identity.json();
    const { ownerId, code, token } = input;
    const previous = await setup.inspect(ownerId);
    const answers = choices(command === "pair" ? { ...previous, ...input } : previous);
    if (command === "pair") {
      if (!code || !answers.mission) throw Error("Supply the pairing code and mission");
      for (const field of Object.keys(answers))
        if (field in input && !answers[field]) throw Error("Invalid " + field);
    }
    // The owner may have renamed the bot on a different machine since this setup was saved.
    if (command === "upgrade" || !("name" in input)) delete answers.name;
    const webhookUrl = await install(room);
    if (!webhookUrl) return { updated: name };
    return run([process.execPath, helper, site, handle, "connect"], JSON.stringify({
      ...answers, ownerId, code: code ?? token, webhookUrl, orchestrator: room,
    }));
  }

  const bot = await identity.json();
  const profile = setup.read(bot) ?? await setup.update(bot);
  const routes = setup.runtime(bot);
  const batchFile = key => {
    if (!/^[a-f0-9]{32}$/.test(key ?? "")) throw Error("Expected a T3 workflow run ID");
    return join(routes, key + ".batch");
  };
  const cursorFile = (room, root) => join(routes, room + "." + root + ".cursor");
  async function api(path, body) {
    const response = await fetch(site + "/ai/v1/" + path, {
      method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + bot.token, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined, redirect: "error", signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Error((await response.json().catch(() => null))?.error ?? "Ember returned HTTP " + response.status);
    return response.json();
  }
  if (command === "publish" || command === "update") {
    if (!room || (command === "update" && !id)) throw Error("Use publish ROOM [ROOT] or update ROOM MESSAGE");
    const destination = command === "update" ? { replace: id } : { thread: id?.startsWith("--") ? undefined : id };
    const body = await messageBody(process.argv.slice(destination.replace || destination.thread ? 7 : 6));
    if (!body.html || "inRoom" in body || (destination.replace && body.text)) throw Error("Supply --html FILE. Updates preserve the original caption.");
    const { message } = await api("messages", { ...body, ...destination, room, replyTo: null });
    return { messageId: message.id };
  }
  if (["pickup", "reply", "seen"].includes(command)) {
    const file = batchFile(room);
    const batch = await Bun.file(file).json();
    const { room: channel, root, ids, thread, generation, last } = batch;
    const through = ids.at(-1);
    if (command === "pickup") {
      const params = new URLSearchParams({ room: channel, thread: root, through });
      const after = id === "--full" ? undefined : last;
      if (after && after < ids[0]) params.set("after", after);
      const pages = [];
      let older;
      do {
        if (older) params.set("before", older);
        const page = await api("messages?" + params);
        pages.push(page.messages);
        older = page.older;
      } while (older);
      const messages = pages.reverse().flat().filter(m => !after || m.id > after || ids.includes(m.id));
      await api("pickup", { room: channel, ids });
      // A placement hint can require a decision, but message text alone must never widen the audience.
      const chooseDestination = messages.some(m => ids.includes(m.id) &&
        /\b(?:in|to|into|on) (?:this |the |our )?(?:main )?(?:channel|room)\b|\b(?:not in|outside|instead of) (?:a |the |this )?thread\b/i.test(m.text));
      save(file, JSON.stringify({ ...batch, pickedUp: true, chooseDestination }));
      const placement = chooseDestination ? "Choose --channel for a top-level post here or --thread for a threaded reply. Applies to HTML too." : undefined;
      return { room: channel, root, inputs: ids, placement, messages };
    }
    if (!batch.pickedUp) throw Error("Pick up this delivery before finishing it");
    const body = { room: channel, ids };
    let messageId, channelPost;
    if (command === "reply") {
      const content = await messageBody(process.argv.slice(6));
      if (batch.chooseDestination && !("inRoom" in content))
        throw Error("The request mentions reply placement. Retry reply " + room + " with --channel for this channel or --thread for the thread. Nothing was sent.");
      const { message } = await api("messages", { ...body, ...content, replyTo: through });
      messageId = message.id;
      channelPost = content.inRoom && !message.parentId;
    } else await api("seen", body);
    const cursor = cursorFile(channel, root);
    const previous = await optional(cursor);
    if (previous?.generation !== generation || previous.thread !== thread || previous.lastProcessedMessageId < through)
      save(cursor, JSON.stringify({ thread, generation, lastProcessedMessageId: through }));
    rmSync(file, { force: true });
    if (channelPost && generation !== "dispatcher") {
      try {
        await setup.update(bot, current => {
          const source = current.routes[channel + "." + root];
          if (source?.thread === thread && (source.generation ?? "legacy") === generation)
            current.routes[channel + "." + messageId] ??= { room: channel, root: messageId, thread, generation: crypto.randomUUID() };
        });
      } catch (error) {
        return { handled: ids, messageId, warning: "Already posted. Could not bind follow-ups: " + error.message };
      }
    }
    return { handled: ids, messageId };
  }
  if (command === "list") return Object.values(profile.routes);
  if (!["deliver", "forward", "bind", "unbind"].includes(command) ||
      ![room, id].every(value => /^[a-zA-Z0-9_-]{1,128}$/.test(value ?? "")))
    throw Error("Use pair|upgrade THREAD, list, bind|forward ROOM ID THREAD or unbind ROOM ROOT");

  if (command === "unbind") {
    await setup.update(bot, current => { delete current.routes[room + "." + id]; });
    rmSync(cursorFile(room, id), { force: true });
    return "unbound";
  }
  const params = new URLSearchParams({ room, id, delivery: "1" });
  const response = await fetch(site + "/ai/v1/messages?" + params, {
    headers: { Authorization: "Bearer " + bot.token }, redirect: "error", signal: AbortSignal.timeout(10000),
  });
  if (response.status === 404 && command === "deliver") return "gone";
  if (!response.ok) throw Error("Ember delivery lookup failed: " + response.status);
  const { root, pending, ids } = await response.json();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(root ?? "")) throw Error("Expected Ember thread root");
  if (command !== "bind" && !pending) return "ignored";
  const routeKey = room + "." + root;
  const assigned = profile.routes[routeKey];
  let dispatch = command === "deliver";
  const runId = dispatch ? target : undefined;
  let destination = dispatch ? profile.orchestrator : target;
  if (dispatch && assigned && await available(assigned.thread).catch(() => false)) {
    destination = assigned.thread;
    dispatch = false;
  }
  const failed = async (reason, result) => {
    const report = await fetch(site + "/ai/v1/failed", {
      method: "POST", headers: { Authorization: "Bearer " + bot.token, "Content-Type": "application/json" },
      body: JSON.stringify({ room, ids, reason, runId }), redirect: "error", signal: AbortSignal.timeout(10000),
    });
    if (!report.ok) throw Error("Could not report T3 failure: " + report.status);
    rmSync(batchFile(runId), { force: true });
    // Raw provider diagnostics stay on the T3 host. Only the reason code and trace ID go to chat.
    return { room, id, reason, runId, destination, agentRunId: result?.runId, status: result?.status, error: typeof result?.error === "string" ? result.error.slice(0, 4000) : undefined };
  };
  if (dispatch && !await available(destination).catch(() => false)) return failed("unavailable");
  if (command !== "deliver" && !await available(destination)) throw Error("T3 thread unavailable or waiting for input");
  const binding = { room, root, thread: destination };
  async function enqueue(key) {
    const request = { method: "POST", headers: {}, query: "", body: JSON.stringify({ event: "ember.message", room, id, thread: root }) };
    await cli("workflow", "start", name, "--key", key, "--input", JSON.stringify(request));
  }
  if (command !== "deliver") {
    await setup.update(bot, current => {
      current.routes[routeKey] = { ...binding, generation: crypto.randomUUID() };
    });
    if (command === "forward") await enqueue("forward:" + room + ":" + id);
    return binding;
  }
  if (!ids?.length) throw Error("Ember did not return a pending batch");
  mkdirSync(routes, { recursive: true, mode: 0o700 });
  const generation = dispatch ? "dispatcher" : assigned.generation ?? "legacy";
  const cursor = await optional(cursorFile(room, root));
  const last = cursor?.thread === destination && cursor.generation === generation ? cursor.lastProcessedMessageId : undefined;
  if (id > ids.at(-1)) await enqueue("continue:" + room + ":" + id + ":" + ids.at(-1));
  const file = batchFile(runId);
  save(file, JSON.stringify({ ...binding, generation, ids, last }));
  const routerCommand = `bun ${JSON.stringify(import.meta.path)} ${site} ${handle}`;
  const helperCommand = `bun ${JSON.stringify(helper)} ${site} ${handle}`;
  const role = dispatch
    ? `Route only. Follow ${skill}. Assign with ${routerCommand} forward ${room} ${ids.at(-1)} THREAD and end immediately. Never answer the user or follow the worker.`
    : `You own this messenger conversation. Read all relevant context first, then reply briefly in Ember yourself. No dispatcher reports. Follow ${worker} for chat and HTML. Use --channel for “in this channel” or “in this room”, including HTML. Otherwise default to --thread. Finish with ${routerCommand} reply ${runId} [--channel|--thread] [--html FILE] or seen ${runId}.`;
  const prompt = `Ember @${handle} at ${site}. ${role}
Room ${room}, root ${root}. Run both:
${helperCommand} brief
${routerCommand} pickup ${runId}`;
  const proc = Bun.spawn([t3, "thread", "send", destination, "-", "--wait", "--json"], {
    stdin: new Blob([prompt]), stdout: "pipe", stderr: "pipe", timeout: 7200000,
  });
  const [output, error, code] = await Promise.all([proc.stdout.text(), proc.stderr.text(), proc.exited]);
  let result;
  try {
    result = JSON.parse(output);
  } catch {
    return failed(proc.signalCode ? "timeout" : "dispatch", { error });
  }
  if (code === 2) return { ...binding, status: "waiting" };
  if (code !== 0) return failed(proc.signalCode ? "timeout" : result?.runId ? "agent" : "dispatch", result);
  if (await Bun.file(file).exists()) {
    const current = setup.read(bot)?.routes[routeKey];
    if (current?.generation !== assigned?.generation) rmSync(file, { force: true });
    else return failed("agent", result);
  }
  return { ...binding, status: result?.status, dispatch };
}

try {
  console.log(JSON.stringify(await route()));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
