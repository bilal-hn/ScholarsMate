import test from 'node:test';
import assert from 'node:assert/strict';
import { createSaveQueue, isRetryable, nextSeq, sourceKeyOf } from './saveQueue.js';

const snap = (id = 'a') => ({ seq: nextSeq(), sourceType: 'doc', sourceId: id });
const KEY = sourceKeyOf('doc', 'a');

test('isRetryable: network, 408, 429 and 5xx retry; other 4xx do not', () => {
  assert.equal(isRetryable(new Error('Network Error')), true);
  for (const status of [408, 429, 500, 503]) assert.equal(isRetryable({ response: { status } }), true);
  for (const status of [400, 401, 404, 422]) assert.equal(isRetryable({ response: { status } }), false);
});

test('saves for one source run one at a time, oldest first', async () => {
  const log = [];
  let active = 0;
  const q = createSaveQueue(async (s) => {
    active += 1;
    assert.equal(active, 1);
    log.push(`start ${s.seq}`);
    await new Promise((r) => setTimeout(r, 5));
    log.push(`end ${s.seq}`);
    active -= 1;
  });
  const [s1, s2] = [snap(), snap()];
  await Promise.all([q.send(s1), q.send(s2)]);
  assert.deepEqual(log, [`start ${s1.seq}`, `end ${s1.seq}`, `start ${s2.seq}`, `end ${s2.seq}`]);
  assert.equal(q.settled(KEY), undefined);
});

test('a failed snapshot is parked and cleared by a newer successful save', async () => {
  let fail = true;
  const q = createSaveQueue(async () => {
    if (fail) throw new Error('boom');
  });
  const s1 = snap();
  await assert.rejects(q.send(s1));
  assert.equal(q.parked(KEY), s1);
  fail = false;
  await q.send(snap());
  assert.equal(q.parked(KEY), null);
});

test('an older failure never replaces a newer parked snapshot, and a retry clears it', async () => {
  let fail = true;
  const q = createSaveQueue(async () => {
    if (fail) throw new Error('boom');
  });
  const older = snap();
  const newer = snap();
  await assert.rejects(q.send(newer));
  await assert.rejects(q.send(older));
  assert.equal(q.parked(KEY), newer);
  fail = false;
  await q.retryParked();
  assert.equal(q.parked(KEY), null);
  assert.deepEqual(q.parkedSnapshots(), []);
});

test('subscribers hear about parking and clearing', async () => {
  let fail = true;
  const q = createSaveQueue(async () => {
    if (fail) throw new Error('boom');
  });
  let calls = 0;
  q.subscribe(() => (calls += 1));
  await assert.rejects(q.send(snap()));
  fail = false;
  await q.retryParked();
  assert.equal(calls, 2);
});

const delay = (ms = 5) => new Promise((r) => setTimeout(r, ms));

test('retrying a parked snapshot behind a newer save does not overwrite it', async () => {
  let server = null;
  let failNext = true;
  const q = createSaveQueue(async (s) => {
    await delay();
    if (failNext) {
      failNext = false;
      throw new Error('offline');
    }
    server = s.html;
  });
  const older = { ...snap(), html: 'older' };
  await assert.rejects(q.send(older));
  const newer = { ...snap(), html: 'newer' };
  const pNewer = q.send(newer); // on the wire
  const pRetry = q.retryParked(); // the notice's Retry meanwhile
  await Promise.all([pNewer, pRetry]);
  assert.equal(server, 'newer');
  assert.equal(q.parked(KEY), null);
});

test('a stale retry that would fail is skipped, not parked again', async () => {
  let server = null;
  let calls = 0;
  const q = createSaveQueue(async (s) => {
    calls += 1;
    await delay();
    if (calls === 1 || calls === 3) throw new Error('offline');
    server = s.html;
  });
  await assert.rejects(q.send({ ...snap(), html: 'older' }));
  const pNewer = q.send({ ...snap(), html: 'newer' });
  const pRetry = q.retryParked();
  await Promise.all([pNewer, pRetry]);
  assert.equal(calls, 2); // the retry never reached persist
  assert.equal(q.parked(KEY), null);
  assert.equal(server, 'newer');
});

test('a 404 stays parked with its status until discarded; discard refuses queued older saves', async () => {
  const q = createSaveQueue(async () => {
    throw Object.assign(new Error('gone'), { response: { status: 404 } });
  });
  let calls = 0;
  q.subscribe(() => (calls += 1));
  const s = snap();
  await assert.rejects(q.send(s));
  assert.equal(q.parked(KEY), s);
  assert.equal(q.statusOf(KEY), 404);
  q.discard(KEY);
  assert.equal(q.parked(KEY), null);
  assert.equal(q.statusOf(KEY), undefined);
  assert.equal(calls, 2);
  await q.send(s); // at or below the discard floor: resolves without a request
  assert.equal(q.parked(KEY), null);
});

test('a save in flight when its source is discarded does not park on failure', async () => {
  const q = createSaveQueue(async () => {
    await delay();
    throw Object.assign(new Error('gone'), { response: { status: 404 } });
  });
  const p = q.send(snap());
  await delay(1); // the request is on the wire
  q.discard(KEY);
  await assert.rejects(p);
  assert.equal(q.parked(KEY), null);
});

test('after a delete-discard, a new source reusing the id (SQLite rowid reuse) still saves', async () => {
  const sent = [];
  const q = createSaveQueue(async (s) => { sent.push(s); });
  q.discard(KEY); // the old doc was deleted
  const fresh = snap(); // the new doc got the same id; its seq is higher than the floor
  await q.send(fresh);
  assert.deepEqual(sent, [fresh]);
});

test('retitle patches the parked snapshot; the same snapshot re-failing keeps the patched copy', async () => {
  let fail = true;
  const sent = [];
  const q = createSaveQueue(async (s) => {
    sent.push(s);
    if (fail) throw new Error('boom');
  });
  const s = { ...snap(), title: 'old', titleEdited: true };
  await assert.rejects(q.send(s));
  q.retitle(KEY, 'renamed');
  assert.equal(q.parked(KEY).title, 'renamed');
  assert.equal(q.parked(KEY).titleEdited, false);
  await q.retryParked().then(() => {});
  assert.equal(sent.at(-1).title, 'renamed');
  // The editor re-adopts the patched copy (same seq) and it fails again: the copy stays parked.
  const adopted = { ...q.parked(KEY), title: 'renamed again' };
  await assert.rejects(q.send(adopted));
  assert.equal(q.parked(KEY), adopted);
  fail = false;
  await q.retryParked();
  assert.equal(q.parked(KEY), null);
});

test('attachEditor counts mounted editors and notifies', () => {
  const q = createSaveQueue(async () => {});
  let calls = 0;
  q.subscribe(() => (calls += 1));
  assert.equal(q.hasEditor(), false);
  const detach = q.attachEditor();
  assert.equal(q.hasEditor(), true);
  detach();
  assert.equal(q.hasEditor(), false);
  assert.equal(calls, 2);
});
