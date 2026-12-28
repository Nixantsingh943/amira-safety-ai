import { store } from '../services/redisClient';

export class TimeoutError extends Error {
  constructor(label: string, timeoutMs: number) {
    super(`${label} timed out after ${timeoutMs}ms`);
    this.name = 'TimeoutError';
  }
}

export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TimeoutError(label, timeoutMs)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export type BreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

/**
 * Per-tool Circuit Breaker to fail fast into fallback channels when an
 * external provider (Twilio SMS, Overpass, Whisper) degrades under load.
 */
export class CircuitBreaker {
  private state: BreakerState = 'CLOSED';
  private failureCount = 0;
  private openedAt = 0;

  constructor(
    public readonly name: string,
    private readonly failureThreshold = 3,
    private readonly resetTimeoutMs = 30_000
  ) {}

  public getStatus(): BreakerState {
    if (this.state === 'OPEN' && Date.now() - this.openedAt >= this.resetTimeoutMs) {
      this.state = 'HALF_OPEN';
    }
    return this.state;
  }

  public async exec<T>(fn: () => Promise<T>): Promise<T> {
    const current = this.getStatus();
    if (current === 'OPEN') {
      throw new Error(`CircuitBreaker[${this.name}] is OPEN; failing fast`);
    }

    try {
      const result = await fn();
      this.failureCount = 0;
      this.state = 'CLOSED';
      return result;
    } catch (err) {
      this.failureCount += 1;
      if (this.failureCount >= this.failureThreshold || current === 'HALF_OPEN') {
        this.state = 'OPEN';
        this.openedAt = Date.now();
      }
      throw err;
    }
  }
}

export interface RetryOptions {
  maxAttempts: number;
  baseDelayMs: number;
  timeoutMs: number;
  idempotencyKey?: string;
  onRetry?: (attempt: number, error: Error, nextDelayMs: number) => Promise<void> | void;
}

/**
 * Executes a tool call with idempotency lock, per-attempt timeout, and
 * exponential backoff + jitter.
 */
export async function executeWithRetry<T>(
  label: string,
  fn: (attempt: number) => Promise<T>,
  opts: RetryOptions
): Promise<T> {
  if (opts.idempotencyKey) {
    const cached = await store.get(`tool_idemp:${opts.idempotencyKey}`);
    if (cached) {
      return JSON.parse(cached) as T;
    }
  }

  let lastError: Error = new Error(`${label} failed`);
  for (let attempt = 1; attempt <= opts.maxAttempts; attempt++) {
    try {
      const result = await withTimeout(fn(attempt), opts.timeoutMs, label);
      if (opts.idempotencyKey) {
        await store.set(`tool_idemp:${opts.idempotencyKey}`, JSON.stringify(result), 3600);
      }
      return result;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt >= opts.maxAttempts) break;

      const jitter = Math.floor(Math.random() * 80);
      const delayMs = opts.baseDelayMs * 2 ** (attempt - 1) + jitter;
      if (opts.onRetry) {
        await opts.onRetry(attempt, lastError, delayMs);
      }
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  throw lastError;
}
