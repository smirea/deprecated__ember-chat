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
const { MAIL_SENDER, MAIL_ROOM, VERIFY_SENDER, FORWARDING_ADDRESSES, ADD_FORWARDING, REMOVE_FORWARDING, VERIFY_FORWARDING } =
  await import("../apps/worker/src/channel-email-access");
const { AVATAR_OWNER, MESSAGE_BOTS, BOT_WEBHOOK, MENTIONABLE_MEMBERS } = await import("../apps/worker/src/workspace-store");
const { AI_CLAIM, AI_PROVISION, AI_RECORD, AI_ROOM, AI_HANDLE_TAKEN, AI_TARGET } = await import("../apps/worker/src/personal-ai-store");
const { UNDELIVERED_EVENTS } = await import("../apps/worker/src/room-log");
const { MESSAGE_BY_ID, NEWEST_MESSAGES, NEWEST_REPLIES, AI_MESSAGES, AI_DELTA, NEXT_AI_RETRY, AI_INPUTS, DEFER_AI, DELIVER_TO_AI, PENDING_REPLIES, START_AI_REPLY, FINISH_AI_REPLY, FAIL_AI_REPLY } = await import("../apps/worker/src/store");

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
    MAIL_SENDER, MAIL_ROOM, VERIFY_SENDER,
    FORWARDING_ADDRESSES, ADD_FORWARDING, REMOVE_FORWARDING, VERIFY_FORWARDING,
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
    const scans = plan.filter(({ detail }) => /^SCAN (?:webhooks|agents|personal_ai|forwarding_addresses|a|b|u|m|owner|users|memberships|r|rooms)\b/.test(detail));
    assert.deepEqual(scans, [], name + " must use indexed lookups: " + JSON.stringify(scans));
  }
  assert.deepEqual(db.query("PRAGMA foreign_key_check").all(), []);
  db.close();

  const room = new Database(":memory:");
  for (const migration of MIGRATIONS) {
    if (migration.scope !== "room") continue;
    if (upgrade && migration.name === "0102_ai_activity.sql") {
      room.exec(`INSERT INTO messages (id, room_id, client_message_id, creator_id, creator_name, body, created_at, updated_at)
        VALUES ('ping', 'room', 'client', 'owner', 'Owner', 'Hello', '', '');
        INSERT INTO boosts VALUES ('marker', 'room', 'ping', 'ai', 'Bot', '👀', '')`);
    }
    room.exec(migration.sql);
  }
  const deliveries = room.query("EXPLAIN QUERY PLAN " + UNDELIVERED_EVENTS).all() as { detail: string }[];
  assert.ok(!deliveries.some(({ detail }) => /^SCAN (room_events|messages|thread)\b/.test(detail)), JSON.stringify(deliveries));
  for (const sql of [MESSAGE_BY_ID, NEWEST_MESSAGES, NEWEST_REPLIES, AI_MESSAGES, AI_DELTA, NEXT_AI_RETRY, AI_INPUTS, DEFER_AI, PENDING_REPLIES, START_AI_REPLY, FINISH_AI_REPLY, FAIL_AI_REPLY]) {
    const plan = room.query("EXPLAIN QUERY PLAN " + sql).all() as { detail: string }[];
    assert.ok(plan.some(({ detail }) => detail.startsWith("SEARCH boosts ")), JSON.stringify(plan));
    assert.ok(!plan.some(({ detail }) => /^SCAN (boosts|messages|replies|later|latest|parents)\b/.test(detail)), JSON.stringify(plan));
  }
  assert.deepEqual(room.query(PENDING_REPLIES).values("room", "ai"), []);
  if (upgrade) {
    room.run(DELIVER_TO_AI, ["activity", "room", "ping", "ai", "Bot", "sent", "ping", 123]);
    room.run(START_AI_REPLY, ["start", "room", "activity"]);
    assert.deepEqual(room.query(PENDING_REPLIES).values("room", "ai"), [["ping"]]);
    room.run(FINISH_AI_REPLY, ["finish", "room", "activity"]);
    assert.deepEqual(room.query(PENDING_REPLIES).values("room", "ai"), []);
    assert.deepEqual(room.query("SELECT ai_started_at, ai_finished_at FROM boosts WHERE id = 'activity'").values(), [["start", "finish"]]);
  }
  room.close();
  console.log(upgrade ? "Upgrade and indexes OK" : "Fresh schema and indexes OK");
}
