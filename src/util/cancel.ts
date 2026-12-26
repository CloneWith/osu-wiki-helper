/** Cooperative cancellation primitives shared by the loaders, HTTP helper and controller. */

export class CancelledError extends Error {
  constructor(message = 'cancelled') {
    super(message);
    this.name = 'CancelledError';
  }
}

export interface CancelToken {
  readonly cancelled: boolean;
  /** Registers a listener fired at most once when the token is cancelled. Returns a disposer. */
  onCancel(listener: () => void): () => void;
}

export class CancellationSource implements CancelToken {
  private _cancelled = false;
  private readonly listeners = new Set<() => void>();

  get cancelled(): boolean {
    return this._cancelled;
  }

  cancel(): void {
    if (this._cancelled) return;
    this._cancelled = true;
    const pending = [...this.listeners];
    this.listeners.clear();
    for (const listener of pending) {
      try {
        listener();
      } catch {
        // a failing listener must not block the others
      }
    }
  }

  onCancel(listener: () => void): () => void {
    if (this._cancelled) {
      listener();
      return () => undefined;
    }
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

/** Throws when the token is already cancelled. */
export function throwIfCancelled(token?: CancelToken): void {
  if (token?.cancelled) throw new CancelledError();
}

/**
 * Rejects as soon as the token is cancelled instead of waiting for `promise`
 * to settle. The underlying promise is still observed (no unhandled rejection).
 */
export function withCancellation<T>(promise: Promise<T>, token: CancelToken): Promise<T> {
  if (token.cancelled) {
    promise.catch(() => undefined);
    return Promise.reject(new CancelledError());
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const off = token.onCancel(() => {
      if (settled) return;
      settled = true;
      reject(new CancelledError());
    });
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        off();
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        off();
        reject(err);
      },
    );
  });
}
