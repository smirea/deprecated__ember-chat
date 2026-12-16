import {
  authorizeQuotaControl, createQuotaGate, DEFAULT_ROWS_READ_LIMIT, DEFAULT_ROWS_WRITTEN_LIMIT, handleQuotaControl,
  meteredStorage, quotaTrippedResponse, utcDay, type QuotaController,
} from "sync-engine/cloudflare/quota";
import { FileBudget } from "./files/budget";
import type { Env } from "./env";
import { DurableObject } from "./runtime";

const project = "chat.stf.lol";
const gate = createQuotaGate({ project });
const today = () => utcDay(Date.now());

type Budget = { day: string; reads: number; writes: number; tripped: boolean };

export class ChatQuota extends DurableObject<Env> {
  private budget: Budget | undefined;
  private readonly files = new FileBudget(this.ctx.storage.kv);

  reserveFile(kind: "classA" | "classB", bytes: number) {
    return this.files.reserve(today(), kind, bytes);
  }

  storedFile(key: string, bytes: number) {
    this.files.stored(key, bytes);
  }

  deletedFiles(keys: string[]) {
    this.files.deleted(keys);
  }

  status() {
    return { sql: this.current(), files: this.files.status(today()) };
  }

  private current() {
    this.budget ??= this.ctx.storage.kv.get<Budget>("budget");
    if (this.budget?.day !== today()) this.budget = { day: today(), reads: 0, writes: 0, tripped: false };
    return this.budget;
  }

  blocked() {
    return this.current().tripped;
  }

  reserve(reads: number, writes: number) {
    const budget = this.current();
    if (budget.tripped) return false;
    budget.reads += reads;
    budget.writes += writes + 1;
    budget.tripped = budget.reads > DEFAULT_ROWS_READ_LIMIT || budget.writes > DEFAULT_ROWS_WRITTEN_LIMIT;
    this.ctx.storage.kv.put("budget", budget);
    return !budget.tripped;
  }

  override async fetch(request: Request) {
    const body = await request.json<{ day?: string }>().catch(() => null);
    if (body?.day !== today()) return Response.json({ error: "Expected today's UTC date" }, { status: 400 });
    const budget = this.current();
    budget.tripped = true;
    this.ctx.storage.kv.put("budget", budget);
    return Response.json({ ok: true, project, day: budget.day });
  }
}

const exhausted = () => quotaTrippedResponse({ project, day: today() });
let checkedUntil = 0;

export async function checkQuota(request: Request, env: Env) {
  const quota = env.QUOTA!.getByName(project);
  if (new URL(request.url).pathname === "/internal/quota") {
    return authorizeQuotaControl(request, env.QUOTA_TRIP_SECRET) ??
      Response.json(await quota.status(), { headers: { "Cache-Control": "no-store" } });
  }
  const control = await handleQuotaControl(request, {
    secret: env.QUOTA_TRIP_SECRET, gate, reset: false, forward: (request) => quota.fetch(request),
  });
  if (control) return control;
  const denied = gate.check();
  if (denied) return denied;
  if (Date.now() >= checkedUntil) {
    if (await quota.blocked()) return gate.observe(exhausted());
    checkedUntil = Date.now() + 60_000;
  }
  return null;
}

export function quotaFailure(error: unknown) {
  if (error instanceof Error && error.message.includes("R2 budget exceeded:")) {
    return Response.json({ error: "File storage quota reached" }, {
      status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "3600", "X-Quota-Tripped": "r2" },
    });
  }
  // Durable Object RPC preserves the message but drops custom error properties.
  if (!(error instanceof Error) || !error.message.includes(`Quota exceeded for ${project}`)) return null;
  return gate.observe(exhausted());
}

export function meter(env: Env, storage: DurableObjectStorage) {
  return meteredStorage(storage, {
    project,
    ...(env.QUOTA ? {} : {
      limits: { rowsRead: Infinity, rowsWritten: Infinity },
      checkpointReads: Infinity,
      checkpointWrites: Infinity,
    }),
  });
}

// Rooms, search and the workspace share one daily budget. Reserve in blocks so an ordinary query
// doesn't require a second round trip. Unused reservations expire on eviction or at UTC midnight.
export function admission(namespace: DurableObjectNamespace<ChatQuota>, quota: QuotaController) {
  let day = "";
  let reads = 0;
  let writes = 0;
  let pending: Promise<void> | undefined;
  let expires = 0;
  return function admit(): Promise<void> | undefined {
    if (pending) return pending;
    const current = quota.snapshot();
    if (current.day !== day) {
      day = current.day;
      reads = current.rowsRead;
      writes = current.rowsWritten;
    }
    const readBlock = current.rowsRead >= reads ? current.rowsRead - reads + 256 : 0;
    const writeBlock = current.rowsWritten >= writes ? current.rowsWritten - writes + 32 : 0;
    if (!readBlock && !writeBlock && Date.now() < expires) return;
    const shared = namespace.getByName(project);
    const allowed = readBlock || writeBlock ? shared.reserve(readBlock, writeBlock) : shared.blocked().then((blocked) => !blocked);
    pending = allowed.then((ok) => {
      if (!ok) {
        quota.tripLocally("external", 1, 1);
        throw new Error(`Quota exceeded for ${project}`);
      }
      reads += readBlock;
      writes += writeBlock;
      expires = Date.now() + 60_000;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}
