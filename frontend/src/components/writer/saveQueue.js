// Autosave plumbing shared by every DocumentWriter instance (kept apart from the component so
// it can be tested without React).
//
// - One PUT per source at a time, oldest first, even across an unmount/remount of the editor.
// - A snapshot whose save failed is parked here, keyed by source, until a newer save lands or a
//   retry succeeds. The editor that made it may be gone, so the next mount of the source re-sends it.
// - Per source, the highest seq that reached the server is remembered: an older snapshot behind it
//   is skipped and never parked, so a late retry cannot put old content over a newer save.
// ponytail: parked snapshots live in memory only, so a reload with a failed save still loses them
// (beforeunload warns first, whether or not an editor is mounted). Persist them to localStorage if that is not enough.
// A 404 (document or chat deleted, or an expired token falling back to a guest user) stays parked, so a
// token expiry does not silently lose edits; the notice offers Dismiss, which is the only way to drop it.

// Network errors and 5xx/408/429 are worth retrying; any other 4xx (deleted, too big) is not.
export const isRetryable = (err) => {
  const status = err?.response?.status;
  return !status || status === 408 || status === 429 || status >= 500;
};

// Module-wide so snapshots from different editor instances of one source compare correctly.
let lastSeq = 0;
export const nextSeq = () => ++lastSeq;

export const sourceKeyOf = (type, id) => `${type}:${id}`;

export function createSaveQueue(persist) {
  const inFlight = new Map(); // key -> promise (never rejects) that settles when the queued saves end
  const failed = new Map(); // key -> newest snapshot that could not be saved
  const failedStatus = new Map(); // key -> HTTP status of that failure (undefined for a network error)
  const floor = new Map(); // key -> highest seq that is saved, or was discarded: nothing at or below it may park
  let editors = 0; // mounted DocumentWriters; with none, App shows the notice itself
  const listeners = new Set();
  const notify = () => listeners.forEach((fn) => fn());
  const drop = (key) => {
    failedStatus.delete(key);
    return failed.delete(key);
  };

  // Snapshot: { seq, sourceType, sourceId, ... }. Resolves when saved (or when a newer save already
  // covers it), rejects when it failed.
  const send = (snap) => {
    const key = sourceKeyOf(snap.sourceType, snap.sourceId);
    const before = inFlight.get(key);
    const run = (async () => {
      await before;
      if (snap.seq <= (floor.get(key) ?? 0)) {
        // A newer snapshot landed (or the source was discarded) while this one waited.
        if ((failed.get(key)?.seq ?? Infinity) <= snap.seq && drop(key)) notify();
        return;
      }
      try {
        await persist(snap);
      } catch (err) {
        // Park it unless a newer snapshot is already parked or the source was discarded meanwhile.
        if (snap.seq > (floor.get(key) ?? 0) && (!failed.get(key) || failed.get(key).seq <= snap.seq)) {
          failed.set(key, snap);
          failedStatus.set(key, err?.response?.status);
          notify();
        }
        throw err;
      }
      floor.set(key, Math.max(floor.get(key) ?? 0, snap.seq));
      // Saved: it supersedes any parked snapshot that is not newer.
      if ((failed.get(key)?.seq ?? 0) <= snap.seq && drop(key)) notify();
    })();
    const settled = run.then(() => {}, () => {});
    inFlight.set(key, settled);
    settled.then(() => {
      if (inFlight.get(key) === settled) inFlight.delete(key);
    });
    return run;
  };

  return {
    send,
    settled: (key) => inFlight.get(key), // await it before reading the server copy of a source
    parked: (key) => failed.get(key) || null,
    parkedSnapshots: () => [...failed.values()],
    statusOf: (key) => failedStatus.get(key),
    retryParked: () => Promise.allSettled([...failed.values()].map(send)),
    // The source is gone (deleted, or the user dismissed the notice): forget its parked snapshot and
    // refuse anything already queued for it.
    discard: (key, upToSeq = lastSeq) => {
      floor.set(key, Math.max(floor.get(key) ?? 0, upToSeq));
      if (drop(key)) notify();
    },
    // A rename that happened outside the editor: a parked snapshot must not send the old title back.
    retitle: (key, title) => {
      const snap = failed.get(key);
      if (snap) failed.set(key, { ...snap, title, titleEdited: false });
    },
    attachEditor: () => {
      editors += 1;
      notify();
      return () => {
        editors -= 1;
        notify();
      };
    },
    hasEditor: () => editors > 0,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

// The queue every writer uses. DocumentWriter supplies the save function (it owns the API calls),
// so this module stays importable without the network layer (tests, App's notice).
let persistImpl = async () => {
  throw new Error('no persist function registered');
};
export const setPersist = (fn) => {
  persistImpl = fn;
};
export const saveQueue = createSaveQueue((snap) => persistImpl(snap));

// Leaving the page with a parked snapshot loses it, even when no editor is mounted any more.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => {
    if (saveQueue.parkedSnapshots().length > 0) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}
