#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

async function install() {
  const [site, handle, ownerId] = process.argv.slice(2);
  const origin = new URL(site);
  if (origin.origin !== site || !(origin.protocol === "https:" || ["localhost", "127.0.0.1"].includes(origin.hostname)))
    throw Error("Expected the Ember HTTPS origin");
  if (!/^[a-z0-9][a-z0-9_.-]*-ai$/.test(handle ?? "") || !ownerId)
    throw Error("Expected the AI handle without @ and the owner ID from Copy setup");

  const files = ["ember-setup.mjs", "ember-ai.mjs", "ember-router.mjs", "ember-orchestrator/WORKER.md", "ember-orchestrator/SKILL.md"];
  const sources = await Promise.all(files.map(async path => {
    const response = await fetch(site + "/" + path, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw Error(path + " returned HTTP " + response.status);
    const source = await response.text();
    if (!source.trim() || source.trimStart().startsWith("<")) throw Error("Unexpected response for " + path);
    if (path.endsWith(".mjs")) new Bun.Transpiler({ loader: "js" }).transformSync(source);
    return [basename(path), source];
  }));

  const folder = join(homedir(), ".agents", "skills", "ember-orchestrator");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const stage = mkdtempSync(join(folder, ".install-"));
  try {
    for (const [name, source] of sources) writeFileSync(join(stage, name), source, { mode: 0o600 });
    const router = "ember-router.mjs";
    const check = Bun.spawnSync([process.execPath, join(stage, router), site, handle, "setup", ownerId, "--check"]);
    if (!check.success) throw Error(check.stderr.toString().trim() || "Could not check T3 setup");
    const result = JSON.parse(check.stdout.toString());
    for (const [name] of sources) renameSync(join(stage, name), join(folder, name));
    console.log(JSON.stringify({ folder, ...result }));
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

install().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
