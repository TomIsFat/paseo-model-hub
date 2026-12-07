import { z } from "zod";

export const HISTORY_WINDOW = 10;
export const STALE_MS = 7 * 24 * 60 * 60 * 1000;
const measurement = z.number().finite().nonnegative();
export const healthSampleSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  at: measurement,
  outcome: z.enum(["completed", "failed", "canceled", "interrupted"]),
  // Versioned measurements: pre-v2 firstTextMs meant waiting for body text,
  // which can include a whole tool workflow. Never use it as response latency.
  // v3 keeps v2 response timing and measures all body text / time excluding tools and permissions.
  // v4 adds an independent body-stream rate; v3 whole-turn efficiency is unchanged.
  timingVersion: z.union([z.literal(2), z.literal(3), z.literal(4)]).optional(),
  firstResponseMs: measurement.optional(),
  responseKind: z.enum(["text", "reasoning", "tool"]).optional(),
  firstTextMs: measurement.optional(),
  charsPerSecond: measurement.optional(),
  streamCharsPerSecond: measurement.optional(),
  // Only observed tool/permission intervals could be subtracted in this turn.
  speedApproximate: z.boolean().optional(),
  failure: z.enum(["auth", "rate_limit", "network", "other"]).optional(),
  // An explicit executor failure rendered as assistant text despite a completed hook.
  failureSource: z.literal("response_error").optional(),
});
export const modelHealthSchema = z.object({
  provider: z.string().max(256),
  model: z.string().max(2048),
  samples: z.array(healthSampleSchema).max(HISTORY_WINDOW),
});
export const healthSnapshotSchema = z.object({
  rows: z.array(modelHealthSchema),
  available: z.boolean(),
  // Ephemeral counters only; running turns do not consume the persisted window.
  active: z.array(z.object({
    provider: z.string().max(256),
    model: z.string().max(2048),
    count: z.number().int().positive().max(128),
  })).max(128).optional(),
});
export type HealthSample = z.infer<typeof healthSampleSchema>;
export type ModelHealth = z.infer<typeof modelHealthSchema>;
export type HealthSnapshot = z.infer<typeof healthSnapshotSchema>;
export const healthKey = (provider: string, model: string) => JSON.stringify([provider, model]);

function median(values: number[]): number | undefined {
  if (!values.length) return undefined;
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

export function summarizeHealth(row?: ModelHealth, now = Date.now()) {
  const samples = row?.samples ?? [];
  const decided = samples.filter((s) => s.outcome === "completed" || s.outcome === "failed");
  const success = decided.filter((s) => s.outcome === "completed");
  const recent = decided.filter((s) => now - s.at <= STALE_MS);
  const recentSuccess = recent.filter((s) => s.outcome === "completed");
  const measured = success.filter((s) => s.timingVersion !== undefined);
  const recentMeasured = recentSuccess.filter((s) => s.timingVersion !== undefined);
  const responses = measured.flatMap((s) => s.firstResponseMs === undefined ? [] : [s.firstResponseMs]);
  const speeds = measured.flatMap((s) => (s.timingVersion !== 3 && s.timingVersion !== 4) || s.charsPerSecond === undefined ? [] : [s.charsPerSecond]);
  const recentResponses = recentMeasured.flatMap((s) => s.firstResponseMs === undefined ? [] : [s.firstResponseMs]);
  const recentSpeeds = recentMeasured.flatMap((s) => (s.timingVersion !== 3 && s.timingVersion !== 4) || s.charsPerSecond === undefined ? [] : [s.charsPerSecond]);
  const streams = measured.flatMap((s) => s.timingVersion === 4 && s.streamCharsPerSecond !== undefined ? [s.streamCharsPerSecond] : []);
  const recentStreams = recentMeasured.flatMap((s) => s.timingVersion === 4 && s.streamCharsPerSecond !== undefined ? [s.streamCharsPerSecond] : []);
  return {
    total: samples.length,
    success: success.length,
    failed: decided.length - success.length,
    canceled: samples.filter((s) => s.outcome === "canceled").length,
    interrupted: samples.filter((s) => s.outcome === "interrupted").length,
    firstResponseMs: median(responses),
    responseCount: responses.length,
    charsPerSecond: median(speeds),
    speedCount: speeds.length,
    approximateSpeedCount: measured.filter((s) => (s.timingVersion === 3 || s.timingVersion === 4) && s.charsPerSecond !== undefined && s.speedApproximate).length,
    streamCharsPerSecond: median(streams),
    streamSpeedCount: streams.length,
    recentStreamCharsPerSecond: median(recentStreams),
    recentStreamSpeedCount: recentStreams.length,
    legacyTimingCount: success.length - measured.length,
    lastAt: samples.at(-1)?.at,
    stale: decided.length > 0 && recent.length === 0,
    // A small symmetric prior stops a single success beating a well-tested model.
    score: recent.length ? (recentSuccess.length + 1) / (recent.length + 2) : 0.5,
    recentCount: recent.length,
    recentFirstResponseMs: median(recentResponses),
    recentResponseCount: recentResponses.length,
    recentCharsPerSecond: median(recentSpeeds),
    recentSpeedCount: recentSpeeds.length,
  };
}

/** Display-only order: reliability, response, body stream rate, whole-turn efficiency.
 * Missing measurements never win a speed tie; the caller keeps catalog order on ties. */
export function compareHealth(a?: ModelHealth, b?: ModelHealth, now = Date.now()): number {
  const x = summarizeHealth(a, now), y = summarizeHealth(b, now);
  if (x.score !== y.score) return y.score - x.score;
  const latencyX = x.recentResponseCount >= 3 ? x.recentFirstResponseMs ?? Infinity : Infinity;
  const latencyY = y.recentResponseCount >= 3 ? y.recentFirstResponseMs ?? Infinity : Infinity;
  if (latencyX !== latencyY) return latencyX < latencyY ? -1 : 1;
  const streamX = x.recentStreamSpeedCount >= 3 ? x.recentStreamCharsPerSecond ?? -Infinity : -Infinity;
  const streamY = y.recentStreamSpeedCount >= 3 ? y.recentStreamCharsPerSecond ?? -Infinity : -Infinity;
  if (streamX !== streamY) return streamX > streamY ? -1 : 1;
  const speedX = x.recentSpeedCount >= 3 ? x.recentCharsPerSecond ?? -Infinity : -Infinity;
  const speedY = y.recentSpeedCount >= 3 ? y.recentCharsPerSecond ?? -Infinity : -Infinity;
  if (speedX !== speedY) return speedX > speedY ? -1 : 1;
  return 0;
}
