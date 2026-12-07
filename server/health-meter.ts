import type { HealthSample } from "../shared/health";

const MAX_PAUSES = 128;
const MIN_STREAM_MS = 100;

/** Bounded counters and pause identities; never retains text, tokens, tool arguments or errors. */
export class HealthMeter {
  private firstResponseMs?: number;
  private responseKind?: HealthSample["responseKind"];
  firstTextMs?: number;
  private chars = 0;
  private stream?: { key: string | undefined; first: number; last: number; chars: number };
  private streamChars = 0;
  private streamMs = 0;
  private lastTextAt?: number;
  private pausedAt?: number;
  private pausedMs = 0;
  private pauses = new Set<string>();
  private endedPauses = new Set<string>();
  private speedIntact = true;
  private speedApproximate = false;
  private lastPauseAt: number;
  private intact = true;
  constructor(readonly startedAt: number) { this.lastPauseAt = startedAt; }

  response(kind: NonNullable<HealthSample["responseKind"]>, at: number) {
    if (kind === "reasoning") this.endTextSegment();
    if (!this.intact || at < this.startedAt || this.firstResponseMs !== undefined) return;
    this.firstResponseMs = at - this.startedAt;
    this.responseKind = kind;
  }

  text(text: string, at: number, messageId?: string) {
    if (!this.intact || !text.length || at < this.startedAt) return;
    if (text.length > 1024 * 1024) { this.invalidate(); return; }
    this.response("text", at);
    this.firstTextMs ??= at - this.startedAt;
    // Public timeline events carry text deltas. Count every Unicode code point,
    // including the first/only chunk, without allocating or retaining the text.
    let chars = 0;
    for (const _ of text) chars += 1;
    this.chars += chars;
    if (this.lastTextAt !== undefined && at < this.lastTextAt) this.invalidateSpeed();
    this.lastTextAt = at;
    if (!this.speedIntact) return;
    if (messageId && messageId.length > 2048) { this.endTextSegment(); return; }
    if (this.stream && this.stream.key !== messageId) this.endTextSegment();
    if (!this.stream) this.stream = { key: messageId, first: at, last: at, chars: 0 };
    else {
      // The first arrival (including its same-ms batch) has no observed generation
      // interval. Only subsequent growth pays for first->last delivery time.
      if (at > this.stream.first) this.stream.chars += chars;
      this.stream.last = at;
    }
  }

  private endTextSegment() {
    if (this.stream && this.stream.last - this.stream.first >= MIN_STREAM_MS) {
      this.streamChars += this.stream.chars;
      this.streamMs += this.stream.last - this.stream.first;
    }
    this.stream = undefined;
  }

  /** Subtract the union of tool and permission intervals, never their sum.
   * Repeated status updates are idempotent; both identity sets have a fixed cap. */
  pause(kind: "tool" | "permission", id: string, running: boolean, at: number) {
    if (!this.intact || !this.speedIntact) return;
    if (!id || id.length > 2048 || at < this.lastPauseAt) { this.invalidateSpeed(); return; }
    this.lastPauseAt = at;
    const key = `${kind}:${id}`;
    if (this.endedPauses.has(key)) return;
    if (running) {
      if (this.pauses.has(key)) return;
      this.endTextSegment();
      if (this.pauses.size >= MAX_PAUSES) { this.invalidateSpeed(); return; }
      if (!this.pauses.size) this.pausedAt = at;
      this.pauses.add(key);
    } else {
      this.endTextSegment();
      // Timeline tools also represent instantaneous notifications and messages.
      // Without a start there is no interval to subtract, not a lost text stream.
      const hadStart = this.pauses.delete(key);
      if (!hadStart) this.speedApproximate = true;
      else if (!this.pauses.size) {
        this.pausedMs += at - this.pausedAt!;
        this.pausedAt = undefined;
      }
      this.endedPauses.add(key);
      if (this.endedPauses.size > MAX_PAUSES) this.endedPauses.delete(this.endedPauses.values().next().value!);
    }
  }

  private invalidateSpeed() {
    this.speedIntact = false;
    this.stream = undefined;
    this.streamChars = 0; this.streamMs = 0;
    this.pauses.clear(); this.endedPauses.clear(); this.pausedAt = undefined;
  }
  invalidate() { this.intact = false; this.firstResponseMs = undefined; this.firstTextMs = undefined; this.invalidateSpeed(); }
  metrics(endedAt: number): Pick<HealthSample, "timingVersion" | "firstResponseMs" | "responseKind" | "firstTextMs" | "charsPerSecond" | "speedApproximate" | "streamCharsPerSecond"> {
    if (!this.intact) return {};
    const span = endedAt - this.startedAt - this.pausedMs - (this.pausedAt === undefined ? 0 : endedAt - this.pausedAt);
    const openMs = this.stream ? this.stream.last - this.stream.first : 0;
    const streamMs = this.streamMs + (openMs >= MIN_STREAM_MS ? openMs : 0);
    const streamChars = this.streamChars + (openMs >= MIN_STREAM_MS ? this.stream!.chars : 0);
    const valid = this.speedIntact && endedAt >= Math.max(this.lastPauseAt, this.lastTextAt ?? this.startedAt);
    return {
      timingVersion: 4,
      ...(this.firstResponseMs === undefined ? {} : { firstResponseMs: this.firstResponseMs, responseKind: this.responseKind }),
      ...(this.firstTextMs === undefined ? {} : { firstTextMs: this.firstTextMs }),
      ...(valid && streamMs > 0 && streamChars > 0 ? { streamCharsPerSecond: streamChars * 1000 / streamMs } : {}),
      ...(valid && span > 0 && this.chars > 0 ? {
        charsPerSecond: this.chars * 1000 / span,
        ...(this.speedApproximate ? { speedApproximate: true } : {}),
      } : {}),
    };
  }
}

export function failureCategory(message: string): HealthSample["failure"] {
  if (/\b(401|403)\b|unauthori[sz]ed|invalid.api.key|authentication/i.test(message)) return "auth";
  if (/\b429\b|rate.limit|quota|insufficient.*(credit|balance)/i.test(message)) return "rate_limit";
  if (/timeout|timed.out|ECONN|ENOTFOUND|network|fetch failed/i.test(message)) return "network";
  return "other";
}
