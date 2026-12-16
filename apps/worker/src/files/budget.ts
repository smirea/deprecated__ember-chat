import type { Env } from "../env";
import type { FileMultipartUpload, FileStore, StoredObject } from "../runtime";

export const limits = { bytes: 2_500_000_000, classA: 250_000, classB: 2_500_000 };
type Operations = { classA: number; classB: number };
type Usage = { bytes: number; days: Record<string, Operations> };
type Kind = keyof Operations;

// Both avatar objects were already in the bucket at cutover. Include setup and inspection requests.
const initial = (): Usage => ({ bytes: 80_044, days: { "2026-12-16": { classA: 100, classB: 100 } } });

export class FileBudget {
  private readonly kv: SyncKvStorage;
  private readonly usage: Usage;
  private prepaidReads = 0;
  private readDay = "";

  constructor(kv: SyncKvStorage) {
    this.kv = kv;
    this.usage = kv.get<Usage>("r2") ?? initial();
  }

  private totals(day: string) {
    const since = new Date(Date.parse(day) - 30 * 86_400_000).toISOString().slice(0, 10);
    const total = { classA: 0, classB: 0, bytes: this.usage.bytes };
    for (const [date, counts] of Object.entries(this.usage.days)) {
      if (date < since) delete this.usage.days[date];
      else {
        total.classA += counts.classA;
        total.classB += counts.classB;
      }
    }
    return total;
  }

  status(day: string) {
    return { limits, reserved: this.totals(day) };
  }

  reserve(day: string, kind: Kind, bytes: number) {
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error("Invalid file size");
    if (kind === "classB" && this.readDay === day && this.prepaidReads > 0 && !bytes) {
      this.prepaidReads--;
      return null;
    }
    const used = this.totals(day);
    if (used.bytes + bytes > limits.bytes) return "storage";
    if (used[kind] >= limits[kind]) return kind;
    // Persist before touching R2. A restart may waste the tail of a block, never grant it twice.
    const count = kind === "classB" ? Math.min(64, limits.classB - used.classB) : 1;
    const counts = this.usage.days[day] ??= { classA: 0, classB: 0 };
    counts[kind] += count;
    this.usage.bytes += bytes;
    this.kv.put("r2", this.usage);
    if (kind === "classB") {
      this.readDay = day;
      this.prepaidReads = count - 1;
    }
    return null;
  }

  stored(key: string, bytes: number) {
    this.kv.put(`object:${key}`, bytes);
  }

  deleted(keys: string[]) {
    let released = 0;
    for (const key of keys) {
      const size = this.kv.get<number>(`object:${key}`);
      if (size !== undefined && this.kv.delete(`object:${key}`)) released += size;
    }
    if (released) {
      this.usage.bytes -= released;
      this.kv.put("r2", this.usage);
    }
  }
}

const sizeOf = (value: Parameters<FileStore["put"]>[1]) => {
  if (value === null) return 0;
  if (typeof value === "string") return new TextEncoder().encode(value).length;
  if (value instanceof Blob) return value.size;
  if (value instanceof ReadableStream) throw new Error("A metered upload needs a known size");
  return value.byteLength;
};

export function withFiles(env: Env): Env {
  if (!env.CHAT_FILES || !env.QUOTA) return env;
  const bucket = env.CHAT_FILES;
  const quota = () => env.QUOTA!.getByName("chat.stf.lol");
  async function reserve(kind: Kind, bytes = 0) {
    const denied = await quota().reserveFile(kind, bytes);
    if (denied) throw new Error(`R2 budget exceeded: ${denied}`);
  }
  async function stored<T extends StoredObject | null>(object: T) {
    if (object) await quota().storedFile(object.key, object.size);
    return object;
  }
  const multipart = (upload: FileMultipartUpload): FileMultipartUpload => ({
    key: upload.key,
    uploadId: upload.uploadId,
    async uploadPart(number, value) {
      await reserve("classA", sizeOf(value));
      return upload.uploadPart(number, value);
    },
    async complete(parts) {
      await reserve("classA");
      return stored(await upload.complete(parts));
    },
    abort: () => upload.abort(),
  });
  const FILES: FileStore = {
    async head(key) {
      await reserve("classB");
      return bucket.head(key);
    },
    async get(key, options) {
      await reserve("classB");
      return bucket.get(key, options);
    },
    async list(options) {
      await reserve("classA");
      return bucket.list(options);
    },
    async put(key, value, options) {
      await reserve("classA", sizeOf(value));
      return stored(await bucket.put(key, value, options));
    },
    async createMultipartUpload(key, options) {
      await reserve("classA");
      return multipart(await bucket.createMultipartUpload(key, options));
    },
    resumeMultipartUpload: (key, id) => multipart(bucket.resumeMultipartUpload(key, id)),
    async delete(keys) {
      await bucket.delete(keys);
      await quota().deletedFiles(typeof keys === "string" ? [keys] : keys);
    },
  };
  return { ...env, FILES };
}
