import { MAX_FORWARDING_ADDRESSES, type ForwardingAddresses } from "@ember/protocol";
import { tokenDigest } from "./auth";
import type { Db } from "./db";
import { base36 } from "./ids";
import { timingSafeEqual } from "./runtime";

const eligible = "status = 0 AND guest = 0 AND role IN (0, 1) AND email_address IS NOT NULL AND email_verified_at IS NOT NULL";

export const MAIL_SENDER = `SELECT id, name, email_address, email_verified_at, updated_at, status, guest, role
  FROM users WHERE lower(email_address) = lower(?1)
  UNION ALL
  SELECT id, name, email_address, email_verified_at, updated_at, status, guest, role FROM users
  WHERE id = (SELECT user_id FROM forwarding_addresses WHERE email_address = lower(?1) AND challenge IS NULL)
    AND ${eligible} AND NOT EXISTS (SELECT 1 FROM users WHERE lower(email_address) = lower(?1)) LIMIT 2`;

export const FORWARDING_ADDRESSES = `SELECT u.email_address AS primary_address, u.email_verified_at, u.updated_at, a.email_address, a.challenge,
    EXISTS (SELECT 1 FROM users WHERE lower(email_address) = lower(a.email_address))
      OR EXISTS (SELECT 1 FROM forwarding_addresses WHERE email_address = a.email_address AND challenge IS NULL AND user_id <> u.id) AS unavailable
  FROM users u LEFT JOIN forwarding_addresses a ON a.user_id = u.id
  WHERE u.id = ? AND u.status = 0 AND u.guest = 0 AND u.role IN (0, 1) ORDER BY a.email_address`;

export const ADD_FORWARDING = `INSERT INTO forwarding_addresses (user_id, email_address, challenge)
  SELECT id, ?2, ?3 FROM users WHERE id = ?1 AND ${eligible}
    AND (SELECT count(*) FROM forwarding_addresses WHERE user_id = ?1) < ${MAX_FORWARDING_ADDRESSES}
    AND NOT EXISTS (SELECT 1 FROM users WHERE lower(email_address) = ?2)
    AND NOT EXISTS (SELECT 1 FROM forwarding_addresses WHERE email_address = ?2 AND challenge IS NULL)
  ON CONFLICT (user_id, email_address) DO NOTHING RETURNING user_id`;

export const REMOVE_FORWARDING = "DELETE FROM forwarding_addresses WHERE user_id = ? AND email_address = ?";

export const VERIFY_FORWARDING = `UPDATE forwarding_addresses SET challenge = NULL
  WHERE challenge = ?1 AND email_address = lower(?2)
    AND EXISTS (SELECT 1 FROM users WHERE id = forwarding_addresses.user_id AND ${eligible})
    AND NOT EXISTS (SELECT 1 FROM users WHERE lower(email_address) = lower(?2))
    AND NOT EXISTS (SELECT 1 FROM forwarding_addresses WHERE email_address = lower(?2) AND challenge IS NULL)
  RETURNING user_id`;

const verificationAddress = (challenge: string) => `chat+verify-${challenge}@stf.lol`;

async function primaryChallenge(secret: string, userId: string, email: string, updatedAt: string) {
  const digest = await tokenDigest(JSON.stringify(["primary-email", userId, email, updatedAt]), secret);
  return digest.slice(0, 32).toLowerCase();
}

export async function forwardingAddresses(db: Db, userId: string, secret: string): Promise<ForwardingAddresses | null> {
  const rows = await db.all<{
    primary_address: string | null; email_verified_at: string | null; updated_at: string;
    email_address: string | null; challenge: string | null; unavailable: number;
  }>(
    FORWARDING_ADDRESSES, userId,
  );
  const owner = rows[0];
  if (!owner) return null;
  return {
    primaryVerified: !!owner.email_verified_at,
    primaryVerificationAddress: owner.primary_address && !owner.email_verified_at
      ? verificationAddress(await primaryChallenge(secret, userId, owner.primary_address, owner.updated_at)) : null,
    addresses: rows.flatMap(row => row.email_address ? [{
      emailAddress: row.email_address,
      verificationAddress: row.challenge ? verificationAddress(row.challenge) : null,
      unavailable: !!row.unavailable,
    }] : []),
  };
}

export async function manageForwarding(db: Db, userId: string, secret: string, change?: { add: boolean; address: string }) {
  if (change?.add) {
    const added = await db.all(ADD_FORWARDING, userId, change.address, base36(32));
    if (!added.length) {
      const current = await forwardingAddresses(db, userId, secret);
      if (!current?.primaryVerified) return "Verify your primary email address first.";
      if (current.addresses.length >= MAX_FORWARDING_ADDRESSES) return "Remove an address before adding another.";
      return "That email address is already in use.";
    }
  } else if (change) {
    await db.run(REMOVE_FORWARDING, userId, change.address);
  }
  return forwardingAddresses(db, userId, secret);
}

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
  const verification = /^verify-([a-z0-9_-]{32})$/.exec(destination);
  const [sender, duplicate] = await db.all<Sender>(MAIL_SENDER, address);
  if (verification) {
    if (sender && !duplicate && !sender.email_verified_at &&
        verification[1] === await primaryChallenge(secret, sender.id, sender.email_address, sender.updated_at)) {
      const verified = await db.all(VERIFY_SENDER, new Date().toISOString(), sender.id, sender.email_address, sender.updated_at);
      if (verified.length) return null;
    }
    const confirmed = await db.all(VERIFY_FORWARDING, verification[1]!, address);
    return confirmed.length ? null : "Check your From address and use the verification address shown in your Ember profile.";
  }
  if (!sender || duplicate || sender.status !== 0 || sender.guest || ![0, 1].includes(sender.role)) {
    return "Send from your verified Ember address or add this address under Forwarding addresses in your profile at https://chat.stf.lol/users/me/profile";
  }
  if (!sender.email_verified_at) {
    const expires = authorizedAt + 30 * 60_000;
    const token = expires + "." + await signature(secret, sender, expires);
    return `Verify your primary address at https://chat.stf.lol/users/me/profile and resend your email.\n\nOr sign in to Ember and use this link within 30 minutes.\nhttps://chat.stf.lol/verify-email?token=${token}`;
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
