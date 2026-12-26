export {
  CancelledError,
  CancellationSource,
  throwIfCancelled,
  withCancellation,
  type CancelToken,
} from './cancel';

/**
 * Runs async workers over a list with bounded concurrency, preserving order.
 */
export async function mapPool<T, R>(items: readonly T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const size = Math.max(1, Math.min(limit, items.length));
  const runners: Promise<void>[] = [];
  for (let r = 0; r < size; r++) {
    runners.push(
      (async () => {
        for (;;) {
          const i = next++;
          if (i >= items.length) return;
          results[i] = await worker(items[i], i);
        }
      })(),
    );
  }
  await Promise.all(runners);
  return results;
}
