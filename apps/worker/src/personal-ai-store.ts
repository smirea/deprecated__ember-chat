import { usernameFrom } from "@ember/protocol";
import { statement, type Db } from "./db";
import { hmacKey } from "./hmac";
import { toHex } from "./encoding";
import { isBotToken } from "./bots/keys";

export const COMMON_ROOM = "botstobotspublic";

export const AI_HANDLE_TAKEN = `SELECT 1 FROM users WHERE username = ?1 UNION ALL SELECT 1 FROM personal_ai WHERE handle = ?1 LIMIT 1`;
export const AI_PROVISION = `INSERT INTO personal_ai (owner_id, id, seed, handle)
  VALUES (?2, lower(hex(randomblob(8))), hex(randomblob(32)), CASE WHEN EXISTS (${AI_HANDLE_TAKEN}) THEN ?3 ELSE ?1 END)`;
export const AI_CLAIM = "SELECT owner_id FROM personal_ai WHERE claim = ? AND expires > ?";

export function provisionAi(owner: { id: string; name: string; username?: string | null }) {
  const base = (owner.username || usernameFrom(owner.name)).slice(0, 18);
  return statement(AI_PROVISION, base + "-ai", owner.id, base.slice(0, 11) + "-" + owner.id.slice(-6) + "-ai");
}

export const AI_RECORD = `SELECT a.id, a.owner_id, a.seed, a.handle, a.connected_at, u.name AS owner_name,
  u.username, b.name, b.status, b.avatar_key IS NOT NULL AS custom_avatar
  FROM personal_ai a JOIN users u ON u.id = a.owner_id LEFT JOIN users b ON b.id = a.id
  WHERE a.owner_id = ? AND u.status = 0 AND u.guest = 0 AND u.role <> 2`;

export const AI_TARGET = `SELECT u.id, u.name, u.role, u.ai_owner FROM users u
  WHERE (u.username = ?1 OR u.id = ?2) AND u.status = 0 AND
    (u.role <> 2 OR EXISTS (SELECT 1 FROM users owner WHERE owner.id = u.ai_owner AND owner.status = 0))`;

export interface AiRecord {
  id: string;
  owner_id: string;
  seed: string;
  handle: string | null;
  connected_at: string | null;
  owner_name: string;
  username: string | null;
  name: string | null;
  status: number | null;
  custom_avatar: number;
}

export function aiOwner(ai: AiRecord) {
  return { ownerId: ai.owner_id, ownerHandle: ai.username ?? ai.owner_name };
}

export async function aiToken(secret: string, ai: AiRecord) {
  const signed = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(JSON.stringify(["personal-ai", ai.owner_id, ai.seed])));
  return `ember_${ai.owner_id}.${toHex(new Uint8Array(signed))}`;
}

export async function authenticateAi(db: Db, secret: string, token: string) {
  const id = /^ember_([a-z0-9]+)\.[a-f0-9]{64}$/.exec(token)?.[1];
  if (!id) return null;
  const [ai] = await db.all<AiRecord>(AI_RECORD, id);
  return ai && isBotToken(token, await aiToken(secret, ai)) ? ai : null;
}

export async function reserveHandle(db: Db, ai: AiRecord): Promise<string> {
  if (ai.handle) return ai.handle;
  const base = (ai.username || usernameFrom(ai.owner_name)).slice(0, 18);
  let handle = base + "-ai";
  if ((await db.all(AI_HANDLE_TAKEN, handle)).length) handle = base.slice(0, 11) + "-" + ai.id.slice(-6) + "-ai";
  await db.run("UPDATE personal_ai SET handle = ? WHERE owner_id = ?", handle, ai.owner_id);
  return handle;
}

export function aiIdentity(ai: AiRecord, handle: string, name: string, now: string, activate: boolean) {
  return statement(
    `INSERT INTO users(id, name, username, ai_owner, role, status, rooms_picked, bot_token, created_at, updated_at)
    VALUES (?1, ?2, ?3, ?4, 2, ?5, 1, 'personal', ?6, ?6)
    ON CONFLICT (id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at,
    status = CASE WHEN ?5 = 0 THEN 0 ELSE users.status END WHERE users.ai_owner = ?4`,
    ai.id,
    name,
    handle,
    ai.owner_id,
    activate ? 0 : 1,
    now,
  );
}

export const AI_ROOM = `SELECT r.kind, CASE WHEN r.kind = 'direct' THEN EXISTS (
  SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
  WHERE m.room_id = r.id AND u.role = 2 AND u.id <> ?3
) END AS peer FROM rooms r WHERE r.id = ?1 AND
  (EXISTS (SELECT 1 FROM memberships WHERE user_id = ?2 AND room_id = ?1)
   OR (r.kind = 'direct' AND EXISTS (SELECT 1 FROM memberships WHERE room_id = ?1 AND user_id = ?3)))`;
