import { afterEach, describe, expect, it } from 'vitest';
import {
  describeOp,
  enqueueOfflineScan,
  flushOfflineQueue,
  listOfflineQueue,
  newOpId,
  retryOfflineScan,
  setOfflineQueueOwner,
  forgetOfflinePins,
  PIN_FORGOTTEN,
  AFTER_REFUSED,
  sendOrQueue,
} from '@/lib/c/offlineQueue';

// Unit 08: ordered replay, de-dup per action, conflicts kept in "Cần xử lý", hard errors stop.
function mem(): Storage {
  const m = new Map<string, string>();
  return { get length() { return m.size; }, clear: () => m.clear(), getItem: (k) => m.get(k) ?? null, key: (i) => [...m.keys()][i] ?? null, removeItem: (k) => { m.delete(k); }, setItem: (k, v) => { m.set(k, v); } };
}
const T = '2026-12-05T08:00:00.000Z';

describe('offline queue (unit 08)', () => {
  afterEach(() => setOfflineQueueOwner(undefined));

  it('ops made in the same millisecond replay in the order they were made', async () => {
    const st = mem();
    enqueueOfflineScan({ kind: 'handover_receive', handoverId: 1, code: 'A-P1', queuedAt: T }, st);
    enqueueOfflineScan({ kind: 'handover_receive', handoverId: 1, code: 'A-P2', queuedAt: T }, st);
    enqueueOfflineScan({ kind: 'handover_confirm', handoverId: 1, allowMissing: false, queuedAt: T }, st);
    const sent: string[] = [];
    await flushOfflineQueue(async (it) => { sent.push(describeOp(it)); return { ok: true }; }, st);
    expect(sent).toEqual(['Nhận A-P1 (bàn giao #1)', 'Nhận A-P2 (bàn giao #1)', 'Xác nhận bàn giao #1']);
  });

  it('a repeated action on the same thing is kept once; incidents are not merged', () => {
    const st = mem();
    const add = (i: Parameters<typeof enqueueOfflineScan>[0]) => enqueueOfflineScan(i, st).added;
    expect(add({ kind: 'box_seal', boxCode: 'B1', sealNo: 'S1' })).toBe(true);
    expect(add({ kind: 'box_seal', boxCode: 'B1', sealNo: 'S2' })).toBe(false);
    expect(add({ kind: 'bag_add', bagCode: 'G1', boxCode: 'B1' })).toBe(true);
    expect(add({ kind: 'bag_add', bagCode: 'G1', boxCode: 'B1' })).toBe(false);
    expect(add({ kind: 'pickup', orderCode: 'O1', pin: '123456', parcels: ['O1-P1'] })).toBe(true);
    expect(add({ kind: 'pickup', orderCode: 'O1', pin: '123456', parcels: ['O1-P1'] })).toBe(false);
    expect(add({ kind: 'handover_confirm', handoverId: 3, allowMissing: true })).toBe(true);
    expect(add({ kind: 'handover_confirm', handoverId: 3, allowMissing: true })).toBe(false);
    expect(add({ kind: 'incident', subject: 'box:B1', incidentType: 'damaged', note: 'móp' })).toBe(true);
    expect(add({ kind: 'incident', subject: 'box:B1', incidentType: 'damaged', note: 'móp' })).toBe(true);
    expect(listOfflineQueue(st)).toHaveLength(6);
  });

  it('a server refusal goes to "Cần xử lý" and the replay continues; a hard error stops it', async () => {
    const st = mem();
    for (const c of ['O1', 'O2', 'O3', 'O4']) enqueueOfflineScan({ kind: 'box_add', boxCode: 'B1', orderOrParcelCode: c, parcels: 1, queuedAt: T }, st);
    const sent: string[] = [];
    const res = await flushOfflineQueue(async (it) => {
      const c = it.kind === 'box_add' ? it.orderOrParcelCode : '';
      sent.push(c);
      if (c === 'O2') return { ok: false, error: 'Thùng đã niêm phong, không thêm được.' };
      if (c === 'O3') return { ok: false, error: 'Phiên đăng nhập đã hết hạn.', hard: true };
      return { ok: true };
    }, st);
    expect(sent).toEqual(['O1', 'O2', 'O3']);
    expect(res).toEqual({ synced: 1, failed: 2 });
    const left = listOfflineQueue(st);
    expect(left.map((i) => [i.kind === 'box_add' && i.orderOrParcelCode, Boolean(i.conflict), i.lastError ?? null])).toEqual([
      ['O2', true, 'Thùng đã niêm phong, không thêm được.'],
      ['O3', false, 'Phiên đăng nhập đã hết hạn.'],
      ['O4', false, null],
    ]);

    // Next replay skips the conflict; "Thử lại" puts it back at its original place.
    sent.length = 0;
    await flushOfflineQueue(async (it) => { sent.push(it.kind === 'box_add' ? it.orderOrParcelCode : ''); return { ok: true }; }, st);
    expect(sent).toEqual(['O3', 'O4']);
    retryOfflineScan(left[0].id, st);
    await flushOfflineQueue(async (it) => { sent.push(it.kind === 'box_add' ? it.orderOrParcelCode : ''); return { ok: true }; }, st);
    expect(sent).toEqual(['O3', 'O4', 'O2']);
    expect(listOfflineQueue(st)).toEqual([]);
  });

  it('a seal or confirm waits when an earlier op on the same box / handover was refused; other things go on', async () => {
    const st = mem();
    enqueueOfflineScan({ kind: 'box_add', boxCode: 'B1', orderOrParcelCode: 'O1', parcels: 1, queuedAt: T }, st);
    enqueueOfflineScan({ kind: 'box_add', boxCode: 'B1', orderOrParcelCode: 'O2', parcels: 1, queuedAt: T }, st);
    enqueueOfflineScan({ kind: 'box_seal', boxCode: 'B1', sealNo: 'S1', queuedAt: T }, st);
    enqueueOfflineScan({ kind: 'handover_receive', handoverId: 7, code: 'X-P1', queuedAt: T }, st);
    enqueueOfflineScan({ kind: 'handover_confirm', handoverId: 7, allowMissing: true, queuedAt: T }, st);
    enqueueOfflineScan({ kind: 'box_seal', boxCode: 'B2', sealNo: 'S2', queuedAt: T }, st);
    const sent: string[] = [];
    await flushOfflineQueue(async (it) => {
      sent.push(describeOp(it));
      const refuse = (it.kind === 'box_add' && it.orderOrParcelCode === 'O1') || it.kind === 'handover_receive';
      return refuse ? { ok: false, error: 'Đơn đang bị chặn.' } : { ok: true };
    }, st);
    expect(sent).toEqual(['Bỏ O1 vào thùng B1', 'Bỏ O2 vào thùng B1', 'Nhận X-P1 (bàn giao #7)', 'Niêm phong thùng B2']);
    const waiting = listOfflineQueue(st).filter((i) => i.lastError === AFTER_REFUSED).map(describeOp);
    expect(waiting).toEqual(['Niêm phong thùng B1', 'Xác nhận bàn giao #7']);
  });

  it('a live send queues behind scans still waiting, so it cannot overtake them', async () => {
    const st = mem();
    enqueueOfflineScan({ kind: 'handover_receive', handoverId: 1, code: 'A-P1', queuedAt: '2020-01-01T00:00:00.000Z' }, st);
    let called = false;
    const r = await sendOrQueue({ kind: 'handover_confirm', handoverId: 1, allowMissing: true }, async () => { called = true; return { ok: true }; }, st);
    expect(r).toEqual({ queued: true });
    expect(called).toBe(false);
    expect(listOfflineQueue(st).map(describeOp)).toEqual(['Nhận A-P1 (bàn giao #1)', 'Xác nhận bàn giao #1']);
  });

  it('a media id saved during replay survives a failed op, so the photo is not uploaded twice', async () => {
    const st = mem();
    enqueueOfflineScan({ kind: 'box_seal', boxCode: 'B1', sealNo: 'S1', photoUrl: '/api/c-media?owner=box%3AB1&purpose=seal_departure' }, st);
    await flushOfflineQueue(async (_it, save) => { save({ mediaId: 'm-1' }); throw new TypeError('Failed to fetch'); }, st);
    const [it] = listOfflineQueue(st);
    expect(it.mediaId).toBe('m-1');
    expect(it.attempts).toBe(1);
    expect(it.conflict).toBeFalsy();
  });

  it('op ids name the account that made them', () => {
    setOfflineQueueOwner(42);
    expect(newOpId()).toMatch(/^u42-[A-Za-z0-9-]+$/);
    expect(newOpId().length).toBeLessThanOrEqual(64);
  });

  it('unit 10a: logout strips the customer pickup code from queued pickups and parks them', () => {
    const st = mem();
    enqueueOfflineScan({ kind: 'pickup', orderCode: 'O1', pin: '123456', parcels: ['O1-P1'] }, st);
    enqueueOfflineScan({ kind: 'box_add', boxCode: 'B1', orderOrParcelCode: 'O2', parcels: 1 }, st);
    forgetOfflinePins(st);
    expect(JSON.stringify(listOfflineQueue(st))).not.toContain('123456');
    const pick = listOfflineQueue(st).find((i) => i.kind === 'pickup')!;
    expect(pick.conflict).toBe(true);
    expect(pick.lastError).toBe(PIN_FORGOTTEN);
    expect(listOfflineQueue(st).find((i) => i.kind === 'box_add')!.conflict).toBeFalsy();
  });
});
