import { afterEach, describe, expect, it } from 'vitest';
import {
  enqueueOfflineScan,
  flushOfflineQueue,
  listOfflineQueue,
  sendOrQueue,
  setOfflineQueueOwner,
} from '@/lib/c/offlineQueue';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(map.keys())[i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
  };
}

describe('Offline-First chronological scan queue (spec 3.B)', () => {
  it('sorts queued scans chronologically, deduplicates, and retains failed items', async () => {
    const storage = createMemoryStorage();

    // Enqueue out-of-order timestamps to verify strict chronological replay
    const r2 = enqueueOfflineScan(
      { kind: 'handover_receive', handoverId: 5, code: '01-261118-0002-P1', queuedAt: '2026-11-18T10:05:00.000Z' },
      storage,
    );
    const r1 = enqueueOfflineScan(
      { kind: 'handover_receive', handoverId: 5, code: '01-261118-0001-P1', queuedAt: '2026-11-18T10:01:00.000Z' },
      storage,
    );
    const dup = enqueueOfflineScan(
      { kind: 'handover_receive', handoverId: 5, code: '01-261118-0001-P1', queuedAt: '2026-11-18T10:09:00.000Z' },
      storage,
    );
    const r3 = enqueueOfflineScan(
      { kind: 'box_add', boxCode: '01-ABC12345', orderOrParcelCode: '01-261118-0003', parcels: 2, queuedAt: '2026-11-18T10:10:00.000Z' },
      storage,
    );

    expect(r1.added).toBe(true);
    expect(r2.added).toBe(true);
    expect(dup.added).toBe(false);
    expect(r3.added).toBe(true);

    const queued = listOfflineQueue(storage);
    expect(queued.map((x) => (x.kind === 'handover_receive' ? x.code : x.kind === 'box_add' ? x.orderOrParcelCode : ''))).toEqual([
      '01-261118-0001-P1',
      '01-261118-0002-P1',
      '01-261118-0003',
    ]);

    const replayed: string[] = [];
    const result = await flushOfflineQueue(async (item) => {
      const code = item.kind === 'handover_receive' ? item.code : item.kind === 'box_add' ? item.orderOrParcelCode : '';
      replayed.push(code);
      if (code === '01-261118-0002-P1') {
        return { ok: false, error: 'Đang khóa tạm' };
      }
      return { ok: true };
    }, storage);

    expect(replayed).toEqual(['01-261118-0001-P1', '01-261118-0002-P1', '01-261118-0003']);
    expect(result).toEqual({ synced: 2, failed: 1 });

    const remaining = listOfflineQueue(storage);
    expect(remaining).toHaveLength(1);
    expect(remaining[0].attempts).toBe(1);
    expect(remaining[0].lastError).toBe('Đang khóa tạm');
  });
});

describe('flush keeps scans queued while it runs (fix)', () => {
  function mem(): Storage {
    const m = new Map<string, string>();
    return { get length() { return m.size; }, clear: () => m.clear(), getItem: (k) => m.get(k) ?? null, key: (i) => [...m.keys()][i] ?? null, removeItem: (k) => { m.delete(k); }, setItem: (k, v) => { m.set(k, v); } };
  }

  it('a scan enqueued during the flush survives it', async () => {
    const st = mem();
    enqueueOfflineScan({ kind: 'box_add', boxCode: 'B1', orderOrParcelCode: 'O1', parcels: 1, queuedAt: '2026-11-18T10:00:00.000Z' }, st);
    const res = await flushOfflineQueue(async () => {
      enqueueOfflineScan({ kind: 'box_add', boxCode: 'B1', orderOrParcelCode: 'O2', parcels: 1, queuedAt: '2026-11-18T10:01:00.000Z' }, st);
      return { ok: true };
    }, st);
    expect(res.synced).toBe(1);
    expect(listOfflineQueue(st).map((i) => i.kind === 'box_add' && i.orderOrParcelCode)).toEqual(['O2']);
  });

  it('a connection error stops the flush and keeps every later scan in order', async () => {
    const st = mem();
    for (const [i, c] of ['O1', 'O2', 'O3'].entries()) enqueueOfflineScan({ kind: 'box_add', boxCode: 'B1', orderOrParcelCode: c, parcels: 1, queuedAt: `2026-11-18T10:0${i}:00.000Z` }, st);
    const sent: string[] = [];
    const res = await flushOfflineQueue(async (it) => {
      const c = it.kind === 'box_add' ? it.orderOrParcelCode : '';
      if (c === 'O2') throw new Error('offline');
      sent.push(c);
      return { ok: true };
    }, st);
    expect(sent).toEqual(['O1']);
    expect(res).toEqual({ synced: 1, failed: 1 });
    const left = listOfflineQueue(st);
    expect(left.map((i) => i.kind === 'box_add' && i.orderOrParcelCode)).toEqual(['O2', 'O3']);
    expect(left[0].attempts).toBe(1);
  });
});

describe('send or keep (Wi-Fi without internet) and per-account queue', () => {
  function mem(): Storage {
    const m = new Map<string, string>();
    return { get length() { return m.size; }, clear: () => m.clear(), getItem: (k) => m.get(k) ?? null, key: (i) => [...m.keys()][i] ?? null, removeItem: (k) => { m.delete(k); }, setItem: (k, v) => { m.set(k, v); } };
  }
  afterEach(() => setOfflineQueueOwner(undefined));

  it('a request that does not get through is kept, with the same id the server may already have seen', async () => {
    const st = mem();
    let sentId = '';
    const r = await sendOrQueue({ kind: 'box_add', boxCode: 'B1', orderOrParcelCode: 'O1', parcels: 1 }, async (id) => { sentId = id; throw new TypeError('Failed to fetch'); }, st);
    expect(r.queued).toBe(true);
    expect(listOfflineQueue(st).map((i) => i.id)).toEqual([sentId]);
  });

  it('a refusal by the server is shown, not queued', async () => {
    const st = mem();
    const r = await sendOrQueue({ kind: 'box_add', boxCode: 'B1', orderOrParcelCode: 'O1', parcels: 1 }, async () => ({ ok: false, error: 'Đơn khác tuyến' }), st);
    expect(r).toEqual({ queued: false, result: { ok: false, error: 'Đơn khác tuyến' } });
    expect(listOfflineQueue(st)).toEqual([]);
  });

  it('only the account that queued a scan sees and sends it', async () => {
    const st = mem();
    setOfflineQueueOwner(7);
    enqueueOfflineScan({ kind: 'box_add', boxCode: 'B1', orderOrParcelCode: 'O1', parcels: 1 }, st);
    setOfflineQueueOwner(8);
    expect(listOfflineQueue(st)).toEqual([]);
    const sent: string[] = [];
    expect(await flushOfflineQueue(async (it) => { sent.push(it.id); return { ok: true }; }, st)).toEqual({ synced: 0, failed: 0 });
    expect(sent).toEqual([]);
    setOfflineQueueOwner(7);
    expect(listOfflineQueue(st)).toHaveLength(1);
    expect((await flushOfflineQueue(async () => ({ ok: true }), st)).synced).toBe(1);
  });
});
