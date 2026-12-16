import { Database } from "bun:sqlite";
import assert from "node:assert/strict";

// Bun can load the Worker's actual query definitions without starting workerd.
Bun.plugin({
  name: "workspace-sql",
  setup(build) {
    build.module("cloudflare:workers", () => ({ exports: { DurableObject: class {}, waitUntil() {} }, loader: "object" }));
    build.onLoad({ filter: /\.sql$/ }, async ({ path }) => ({ contents: "export default " + JSON.stringify(await Bun.file(path).text()), loader: "js" }));
  },
});

const { MIGRATIONS } = await import("../apps/worker/src/migrations");
const { AVATAR_OWNER, MESSAGE_BOTS, BOT_WEBHOOK, MENTIONABLE_MEMBERS } = await import("../apps/worker/src/workspace-store");
const { AI_CLAIM, AI_PROVISION, AI_RECORD, AI_ROOM, AI_HANDLE_TAKEN, AI_TARGET } = await import("../apps/worker/src/personal-ai-store");

for (const upgrade of [false, true]) {
  const db = new Database(":memory:");
  for (const migration of MIGRATIONS) {
    if (migration.scope !== "workspace") continue;
    if (upgrade && migration.name === "0101_personal_ai.sql") {
      db.exec(`INSERT INTO users (id, name, role, guest, created_at, updated_at) VALUES
        ('human', 'Member', 0, 0, '', ''), ('admin', 'Admin', 1, 0, '', ''), ('bot', 'Bot', 2, 0, '', ''), ('guest', 'Guest', 0, 1, '', '')`);
    }
    db.exec(migration.sql);
  }
  assert.deepEqual(db.query("SELECT owner_id FROM personal_ai ORDER BY owner_id").values(), upgrade ? [["admin"], ["human"]] : []);
  for (const [name, sql] of Object.entries({
    AI_CLAIM,
    AI_PROVISION,
    AI_RECORD,
    AI_ROOM,
    AI_HANDLE_TAKEN,
    AI_TARGET,
    AVATAR_OWNER,
    MESSAGE_BOTS,
    BOT_WEBHOOK,
    MENTIONABLE_MEMBERS,
  })) {
    const plan = db.query("EXPLAIN QUERY PLAN " + sql).all() as { detail: string }[];
    const scans = plan.filter(({ detail }) => /^SCAN (?:webhooks|agents|personal_ai|a|b|u|m|owner|users|memberships|r|rooms)\b/.test(detail));
    assert.deepEqual(scans, [], name + " must use indexed lookups: " + JSON.stringify(scans));
  }
  assert.deepEqual(db.query("PRAGMA foreign_key_check").all(), []);
  db.close();
  console.log(upgrade ? "Upgrade and indexes OK" : "Fresh schema and indexes OK");
}
