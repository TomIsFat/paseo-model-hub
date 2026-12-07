/** Some ACP clients finish successfully after rendering their executor error as
 * an assistant message. Recognize only the observed Antigravity envelope, at
 * the start of a message. Never classify arbitrary mentions of HTTP errors.
 * One fixed-size prefix is kept temporarily; no response text is persisted. */
const MAX_PREFIX = 256;
const MAX_MESSAGE_ID = 2048;
const ENVELOPE = /^\s*⚠\uFE0F?\s+agent executor error:\s*generating and executing:\s*\S/;

export class ResponseErrorDetector {
  private key?: string;
  private prefix = "";
  private scanned = 0;
  private closed = false;
  detected = false;

  constructor(private readonly enabled: boolean) {}

  text(delta: string, messageId?: string) {
    if (!this.enabled || this.detected || !delta.length) return;
    if (messageId && messageId.length > MAX_MESSAGE_ID) { this.boundary(); return; }
    if (messageId !== this.key) {
      this.boundary();
      this.key = messageId;
    }
    if (this.closed) return;
    const remaining = MAX_PREFIX - this.scanned;
    const chunk = delta.slice(0, remaining);
    this.scanned += chunk.length;
    this.prefix += chunk;
    // Discard ordinary prose immediately. Whitespace-only or partial warning
    // prefixes stay bounded even when the response arrives one character at a time.
    const start = this.prefix.trimStart();
    if (start && start[0] !== "⚠") this.closed = true;
    else if (ENVELOPE.test(this.prefix)) {
      this.detected = true;
      this.closed = true;
    } else if (this.scanned >= MAX_PREFIX) this.closed = true;
    if (this.closed) this.prefix = "";
  }

  boundary() {
    this.key = undefined;
    this.prefix = "";
    this.scanned = 0;
    this.closed = false;
  }
}
