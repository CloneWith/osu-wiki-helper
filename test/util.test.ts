import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { osuWikiPageUrl } from '../src/core/links';
import { CancellationSource, CancelledError, withCancellation } from '../src/util/cancel';
import { httpGetText } from '../src/util/http';

describe('osu! website links', () => {
  it('builds osu.ppy.sh wiki URLs for the selected locale', () => {
    expect(osuWikiPageUrl('zh', 'Beatmap/Title_text')).toBe('https://osu.ppy.sh/wiki/zh/Beatmap/Title_text');
    expect(osuWikiPageUrl('en', 'History_of_osu!/2015')).toBe('https://osu.ppy.sh/wiki/en/History_of_osu!/2015');
    expect(osuWikiPageUrl('zh-tw', 'Gameplay/Game_modifier/Relax_(lazer)')).toBe(
      'https://osu.ppy.sh/wiki/zh-tw/Gameplay/Game_modifier/Relax_(lazer)',
    );
  });

  it('percent-encodes segments that are unsafe in a URL path', () => {
    expect(osuWikiPageUrl('pt-br', 'Foo Bar/Baz#1')).toBe('https://osu.ppy.sh/wiki/pt-br/Foo%20Bar/Baz%231');
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('cancellation helpers', () => {
  it('fires listeners once and invokes late listeners immediately', () => {
    const source = new CancellationSource();
    const listener = vi.fn();
    const off = source.onCancel(listener);
    expect(source.cancelled).toBe(false);
    source.cancel();
    source.cancel();
    expect(source.cancelled).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    off(); // unregistering after firing is harmless
    let late = 0;
    source.onCancel(() => {
      late++;
    });
    expect(late).toBe(1);
  });

  it('stops calling a listener after its disposer runs', () => {
    const source = new CancellationSource();
    const listener = vi.fn();
    const off = source.onCancel(listener);
    off();
    source.cancel();
    expect(listener).not.toHaveBeenCalled();
  });

  it('withCancellation rejects promptly on cancel and ignores the late resolution', async () => {
    const source = new CancellationSource();
    const pending = deferred<string>();
    const wrapped = withCancellation(pending.promise, source);
    const settled = vi.fn();
    wrapped.then(settled, settled);
    source.cancel();
    await expect(wrapped).rejects.toBeInstanceOf(CancelledError);
    expect(settled).toHaveBeenCalledTimes(1);

    pending.resolve('too late');
    await pending.promise;
    await Promise.resolve();
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it('withCancellation forwards the real error when not cancelled', async () => {
    const source = new CancellationSource();
    const failing = Promise.reject(new Error('boom'));
    failing.catch(() => undefined);
    await expect(withCancellation(failing, source)).rejects.toThrow('boom');
  });

  it('withCancellation rejects immediately for an already cancelled token', async () => {
    const source = new CancellationSource();
    source.cancel();
    const pending = deferred<number>();
    await expect(withCancellation(pending.promise, source)).rejects.toBeInstanceOf(CancelledError);
  });
});

describe('httpGetText timeout and cancellation', () => {
  let server: Server;
  let url: string;

  beforeAll(async () => {
    // Accepts connections but never responds, simulating a hung status page.
    server = createServer(() => undefined);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    url = `http://127.0.0.1:${port}/status/zh`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('rejects with a timeout error instead of hanging forever', async () => {
    const started = Date.now();
    await expect(httpGetText(url, {}, 150)).rejects.toThrow(/Timed out after 150 ms/);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('rejects immediately when the cancel token fires', async () => {
    const source = new CancellationSource();
    const started = Date.now();
    const pending = httpGetText(url, {}, 30_000, source);
    setTimeout(() => source.cancel(), 30);
    await expect(pending).rejects.toBeInstanceOf(CancelledError);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
