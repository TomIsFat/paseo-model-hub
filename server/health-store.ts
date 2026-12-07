import { createHash } from "node:crypto";
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { HISTORY_WINDOW, healthKey, healthSampleSchema, modelHealthSchema, type HealthSample, type HealthSnapshot } from "../shared/health";

export interface HealthTarget { provider: string; model: string; fingerprint: string; runtimeModel: string }
const storedRow = modelHealthSchema.extend({ fingerprint: z.string().regex(/^[a-f0-9]{64}$/) });
const documentSchema = z.object({ version: z.literal(1), rows: z.array(storedRow) });
type StoredRow = z.infer<typeof storedRow>;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Read at most the cap, even if a file grows after stat(). No secret-bearing errors escape. */
export async function readBoundedJson(path: string): Promise<unknown> {
  const file = await open(path, "r");
  try {
    if ((await file.stat()).size > MAX_FILE_BYTES) throw new Error("File exceeds observation limit");
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const chunk = Buffer.alloc(Math.min(64 * 1024, MAX_FILE_BYTES + 1 - total));
      const { bytesRead } = await file.read(chunk);
      if (!bytesRead) break;
      total += bytesRead;
      if (total > MAX_FILE_BYTES) throw new Error("File exceeds observation limit");
      chunks.push(chunk.subarray(0, bytesRead));
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally { await file.close(); }
}

/** One compact snapshot, never an append-only log. The allowed catalog owns lifetime. */
export class HealthStore {
  private rows = new Map<string, StoredRow>();
  private allowed = new Map<string, HealthTarget>();
  private dirty = false;
  private revision = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private writing = Promise.resolve();
  private loaded = false;
  private writable = true;
  available = true;
  constructor(readonly root: string, private onChange = () => {}) {}
  get path() { return join(this.root, "model-health.v1.json"); }

  async load() {
    if (this.loaded) return;
    this.loaded = true;
    // One fixed temporary file also bounds crash leftovers across restarts.
    await rm(`${this.path}.tmp`, { force: true }).catch(() => {});
    try {
      const data = documentSchema.parse(await readBoundedJson(this.path));
      for (const row of data.rows) this.rows.set(healthKey(row.provider, row.model), row);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        // Do not overwrite a damaged or newer-version file.
        this.available = false;
        this.writable = false;
      }
    }
  }

  reconcile(targets: readonly HealthTarget[]) {
    this.allowed = new Map(targets.map((t) => [healthKey(t.provider, t.model), t]));
    for (const [key, row] of this.rows) {
      if (this.allowed.get(key)?.fingerprint !== row.fingerprint) {
        this.rows.delete(key);
        this.changed();
      }
    }
  }

  record(target: HealthTarget, sample: HealthSample) {
    const key = healthKey(target.provider, target.model);
    if (!this.writable || this.allowed.get(key)?.fingerprint !== target.fingerprint) return;
    const parsed = healthSampleSchema.safeParse(sample);
    if (!parsed.success) return;
    const row = this.rows.get(key) ?? { provider: target.provider, model: target.model, fingerprint: target.fingerprint, samples: [] };
    if (row.samples.some((s) => s.id === sample.id)) return;
    row.samples = [...row.samples, parsed.data].sort((a, b) => a.at - b.at).slice(-HISTORY_WINDOW);
    this.rows.set(key, row);
    this.changed();
  }

  snapshot(): HealthSnapshot {
    return { available: this.available, rows: [...this.rows.values()].map(({ fingerprint: _, ...row }) => structuredClone(row)) };
  }

  private changed() {
    this.onChange();
    this.dirty = true;
    this.revision += 1;
    if (!this.timer && this.writable) {
      this.timer = setTimeout(() => { this.timer = undefined; void this.flush(); }, 1000);
      this.timer.unref();
    }
  }

  flush(): Promise<void> {
    this.writing = this.writing.then(async () => {
      if (!this.dirty || !this.writable) return;
      const revision = this.revision;
      const body = JSON.stringify({ version: 1, rows: [...this.rows.values()] });
      const temp = `${this.path}.tmp`;
      const wasAvailable = this.available;
      try {
        if (Buffer.byteLength(body) > MAX_FILE_BYTES) throw new Error("History exceeds limit");
        await mkdir(this.root, { recursive: true, mode: 0o700 });
        await writeFile(temp, body, { mode: 0o600, flag: "wx" });
        await rename(temp, this.path);
        this.available = true;
        if (revision === this.revision) this.dirty = false;
      } catch { this.available = false; }
      finally {
        if (wasAvailable !== this.available) this.onChange();
        await rm(temp, { force: true }).catch(() => {});
      }
    });
    return this.writing;
  }

  async dispose() {
    clearTimeout(this.timer);
    this.timer = undefined;
    await this.flush();
  }
}
