import { tokenDigest } from "./auth";
import type { Db } from "./db";
import { timingSafeEqual } from "./runtime";

export const MAIL_SENDER = `SELECT id, name, email_address, email_verified_at, updated_at, status, guest, role
  FROM users WHERE lower(email_address) = lower(?) LIMIT 2`;

export const MAIL_ROOM = `SELECT id, EXISTS (SELECT 1 FROM memberships WHERE room_id = rooms.id AND user_id = ?2) AS member
  FROM rooms WHERE kind <> 'direct' AND lower(replace(trim(name), ' ', '-')) = ?1
  UNION ALL
  SELECT id, EXISTS (SELECT 1 FROM memberships WHERE room_id = rooms.id AND user_id = ?2)
  FROM rooms WHERE id = ?1 AND kind <> 'direct' AND lower(replace(trim(name), ' ', '-')) <> ?1 LIMIT 2`;

export const VERIFY_SENDER = `UPDATE users SET email_verified_at = ?1 WHERE id = ?2 AND email_address = ?3
  AND updated_at = ?4 AND email_verified_at IS NULL AND status = 0 AND guest = 0 AND role IN (0, 1) RETURNING id`;

interface Sender {
  id: string;
  name: string;
  email_address: string;
  email_verified_at: string | null;
  updated_at: string;
  status: number;
  guest: number;
  role: number;
}

const signature = (secret: string, person: Sender, expires: number) =>
  tokenDigest(JSON.stringify(["channel-email", person.id, person.email_address, person.updated_at, expires]), secret);

export async function channelSender(db: Db, secret: string, address: string, destination: string) {
  const authorizedAt = Date.now();
  const [sender, duplicate] = await db.all<Sender>(MAIL_SENDER, address);
  if (!sender || duplicate || sender.status !== 0 || sender.guest || ![0, 1].includes(sender.role)) {
    return "Send from the verified email address of an active Ember account.";
  }
  if (!sender.email_verified_at) {
    const expires = authorizedAt + 30 * 60_000;
    const token = expires + "." + await signature(secret, sender, expires);
    return `Your Ember email address is unverified. Sign in to Ember, verify within 30 minutes, then resend your email.\n\nhttps://chat.stf.lol/verify-email?token=${token}`;
  }
  const [room, other] = await db.all<{ id: string; member: number }>(MAIL_ROOM, destination, sender.id);
  if (!room || (!room.member && !other?.member)) return "Check the channel name and make sure you are a member of that channel.";
  if (other) return "More than one channel matches. Use chat+<room-id>@stf.lol with the ID from the channel URL.";
  return { roomId: room.id, user: { id: sender.id, name: sender.name }, authorizedAt };
}

export async function verifySender(db: Db, secret: string, userId: string, token: string) {
  if (!/^\d{13}\.[\w-]{43}$/.test(token)) return false;
  const expires = Number(token.slice(0, 13));
  if (expires <= Date.now()) return false;
  const [sender] = await db.all<Sender>("SELECT id, email_address, updated_at FROM users WHERE id = ?", userId);
  if (!sender?.email_address) return false;
  const encode = new TextEncoder();
  if (!timingSafeEqual(encode.encode(token.slice(14)), encode.encode(await signature(secret, sender, expires)))) return false;
  return (await db.all(VERIFY_SENDER, new Date().toISOString(), userId, sender.email_address, sender.updated_at)).length === 1;
}
