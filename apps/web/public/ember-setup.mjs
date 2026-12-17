import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const folder = join(homedir(), ".chat.stf.lol");
const file = join(folder, "setup.json");
const lock = file + ".lock";
const filled = value => typeof value === "string" && !!value.trim();
const object = value => value && typeof value === "object" && !Array.isArray(value);
const selection = value => object(value) && filled(value.instanceId) && filled(value.model)
  && (value.options === undefined || object(value.options));

export function choices({ name, mission, orchestratorModel, newThreadModel }) {
  return {
    name: filled(name) && name.length <= 100 && !/[\r\n]/.test(name) ? name.trim() : undefined,
    mission: filled(mission) && mission.length <= 4000 ? mission.trim() : undefined,
    orchestratorModel: orchestratorModel === "keep" || selection(orchestratorModel) ? orchestratorModel : undefined,
    newThreadModel: filled(newThreadModel) || selection(newThreadModel) ? newThreadModel : undefined,
  };
}

function profiles() {
  if (!existsSync(file)) return {};
  const data = JSON.parse(readFileSync(file, "utf8"));
  if (object(data) && !Object.keys(data).length) return {};
  if (!object(data) || !object(data.profiles)) throw Error("Invalid " + file);
  return data.profiles;
}

export function setupFor(site, handle) {
  const dir = join(homedir(), ".config", "ember-ai", encodeURIComponent(site));
  const identity = join(dir, handle + ".json");
  const workflow = "ember-" + createHash("sha256").update(site + "/" + handle).digest("hex").slice(0, 20);
  const runtime = bot => join(dir, workflow, bot.id);
  const key = ownerId => site + "/" + handle + "/" + ownerId;

  function initial(bot) {
    const routes = {};
    if (bot.orchestrator && existsSync(runtime(bot))) {
      for (const entry of readdirSync(runtime(bot))) {
        if (!entry.endsWith(".json")) continue;
        const route = JSON.parse(readFileSync(join(runtime(bot), entry), "utf8"));
        routes[route.room + "." + route.root] = route;
      }
    }
    return { ...choices(bot), botId: bot.id, orchestrator: bot.orchestrator, routes };
  }

  function read(bot, all = profiles()) {
    const profile = all[key(bot.ownerId)];
    if (!profile || profile.botId !== bot.id) return;
    profile.routes ??= {};
    if (!object(profile.routes)) throw Error("Invalid routes in " + file);
    return profile;
  }

  // T3 serializes a single root, but different roots can be assigned concurrently.
  async function update(bot, edit) {
    if (!filled(bot.ownerId) || !filled(bot.id)) throw Error("Missing Ember identity");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    chmodSync(folder, 0o700);
    const tmp = file + "." + crypto.randomUUID();
    for (let i = 0; ; i++) {
      try {
        mkdirSync(lock, { mode: 0o700 });
        break;
      } catch (error) {
        if (error.code !== "EEXIST" || i >= 100) throw error;
        await Bun.sleep(25);
      }
    }
    try {
      const all = profiles();
      const profile = read(bot, all) ?? initial(bot);
      edit?.(profile);
      all[key(bot.ownerId)] = profile;
      writeFileSync(tmp, JSON.stringify({ profiles: all }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      renameSync(tmp, file);
      return profile;
    } finally {
      rmSync(tmp, { force: true });
      rmSync(lock, { recursive: true });
    }
  }

  async function inspect(ownerId) {
    if (!filled(ownerId)) throw Error("Supply the owner ID from Copy setup");
    const bot = existsSync(identity) ? JSON.parse(readFileSync(identity, "utf8")) : null;
    const profile = bot?.ownerId === ownerId ? read(bot) ?? await update(bot) : profiles()[key(ownerId)];
    const answers = choices(profile ?? {});
    const missing = Object.keys(answers).filter(field => answers[field] === undefined);
    return { ...answers, complete: !missing.length, missing, orchestrator: profile?.orchestrator, paired: !!bot?.token && bot.ownerId === ownerId && bot.id === profile?.botId };
  }

  return { dir, identity, workflow, runtime, read, update, inspect };
}
