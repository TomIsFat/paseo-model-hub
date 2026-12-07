import type { HealthSnapshot } from "../shared/health";

/** Event-driven, latest-only delivery. Slow clients hold one dirty bit, never a queue. */
export class HealthFeed {
  private listeners = new Set<() => void>();
  private stops = new Set<() => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;

  constructor(private snapshot: () => HealthSnapshot) {}

  changed() {
    if (this.closed || this.timer || !this.listeners.size) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      for (const listener of this.listeners) listener();
    }, 100);
    this.timer.unref();
  }

  subscribe(push: (value: HealthSnapshot) => Promise<void>, signal: AbortSignal) {
    if (this.closed || signal.aborted) return;
    let stopped = false;
    let busy = false;
    let dirty = false;
    const stop = () => {
      stopped = true;
      this.listeners.delete(notify);
      this.stops.delete(stop);
      signal.removeEventListener("abort", stop);
    };
    const notify = () => {
      if (stopped) return;
      dirty = true;
      if (busy) return;
      busy = true;
      void (async () => {
        try {
          while (dirty && !stopped) {
            dirty = false;
            await push(this.snapshot());
          }
        } catch { stop(); }
        finally { busy = false; }
      })();
    };
    this.listeners.add(notify);
    this.stops.add(stop);
    signal.addEventListener("abort", stop, { once: true });
    notify();
  }

  dispose() {
    this.closed = true;
    clearTimeout(this.timer);
    for (const stop of this.stops) stop();
  }
}
