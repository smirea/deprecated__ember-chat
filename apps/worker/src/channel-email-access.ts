import type { Db } from "./db";

export const MAIL_SENDER = `SELECT id, name, email_verified_at, status, guest, role FROM users WHERE lower(email_address) = lower(?1)
  UNION ALL
  SELECT id, name, email_verified_at, status, guest, role FROM users
  WHERE id = (SELECT user_id FROM forwarding_addresses WHERE email_address = lower(?1) AND challenge IS NULL)
    AND NOT EXISTS (SELECT 1 FROM users WHERE lower(email_address) = lower(?1)) LIMIT 2`;

export const MAIL_ROOM = `SELECT id, EXISTS (SELECT 1 FROM memberships WHERE room_id = rooms.id AND user_id = ?2) AS member
  FROM rooms WHERE kind <> 'direct' AND lower(replace(trim(name), ' ', '-')) = ?1
  UNION ALL
  SELECT id, EXISTS (SELECT 1 FROM memberships WHERE room_id = rooms.id AND user_id = ?2)
  FROM rooms WHERE id = ?1 AND kind <> 'direct' AND lower(replace(trim(name), ' ', '-')) <> ?1 LIMIT 2`;

interface Sender {
  id: string;
  name: string;
  email_verified_at: string | null;
  status: number;
  guest: number;
  role: number;
}

export async function channelSender(db: Db, address: string, destination: string) {
  const authorizedAt = Date.now();
  const [sender, duplicate] = await db.all<Sender>(MAIL_SENDER, address);
  if (!sender || duplicate || sender.status !== 0 || sender.guest || ![0, 1].includes(sender.role)) {
    return "Send from an email address on your Ember profile at https://chat.stf.lol/users/me/profile";
  }
  if (!sender.email_verified_at) return "Your Ember account needs a verified primary email address to post by email.";
  const [room, other] = await db.all<{ id: string; member: number }>(MAIL_ROOM, destination, sender.id);
  if (!room || (!room.member && !other?.member)) return "Check the channel name and make sure you are a member of that channel.";
  if (other) return "More than one channel matches. Use chat+<room-id>@stf.lol with the ID from the channel URL.";
  return { roomId: room.id, user: { id: sender.id, name: sender.name }, authorizedAt };
}
