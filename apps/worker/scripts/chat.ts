import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dataOf } from "./jsonc.ts";

const { compatibility_date, compatibility_flags, assets, durable_objects, migrations } = dataOf(readFileSync("wrangler.jsonc", "utf8")) as {
  compatibility_date: string;
  compatibility_flags: string[];
  assets: object;
  durable_objects: { bindings: object[] };
  migrations: object[];
};

const [command = "deploy", ...args] = process.argv.slice(2);
const domain = "chat.stf.lol";
const cutover = migrations.findIndex((migration) => "tag" in migration && migration.tag === "v7");
if (cutover < 0) throw new Error("Missing Ember v7 migration before chat-quota-v1");
migrations.splice(cutover + 1, 0, { tag: "chat-quota-v1", new_sqlite_classes: ["ChatQuota"] });

// Allowlist production bindings so a new upstream service cannot silently start charging this account.
const config = {
  name: "ember",
  main: "apps/worker/src/chat.ts",
  compatibility_date,
  compatibility_flags,
  workers_dev: false,
  preview_urls: false,
  routes: command === "dev" ? [] : [{ pattern: domain, custom_domain: true }],
  define: { CHAT_DOMAIN: JSON.stringify(command === "dev" ? null : domain) },
  observability: { enabled: false },
  assets,
  send_email: [{ name: "EMAIL", allowed_sender_addresses: ["chat@stf.lol"] }],
  r2_buckets: [{ binding: "CHAT_FILES", bucket_name: "ember" }],
  durable_objects: { bindings: [...durable_objects.bindings, { name: "QUOTA", class_name: "ChatQuota" }] },
  migrations,
  vars: {
    STORAGE_BACKEND: "do-sqlite",
    GITHUB_REPOSITORY: "smirea/chat.stf.lol",
    GIT_BRANCH: "master",
    UPDATE_WORKFLOW: "true",
    BETA_WORKFLOW: "false",
  },
};
if (!["deploy", "dev", "types"].includes(command)) throw new Error("Expected deploy, dev or types");
const file = `chat.${process.pid}.deploy.json`;
try {
  writeFileSync(file, JSON.stringify(config), { flag: "wx" });
  const result = spawnSync("pnpm", ["exec", "wrangler", command, "--config", file, ...args], { stdio: "inherit" });
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(file, { force: true });
}
