import { useEffect, useState } from 'react';
import { saveQueue, sourceKeyOf, isRetryable } from './saveQueue';

const LINK = 'underline underline-offset-2 hover:text-red-200 cursor-pointer';
const named = (items) => (items.length === 1 ? `“${items[0].title}”` : `${items.length} other documents`);

const readParked = (exclude) =>
  saveQueue
    .parkedSnapshots()
    .map((p) => ({ key: sourceKeyOf(p.sourceType, p.sourceId), title: p.title || 'Untitled' }))
    .filter((p) => p.key !== exclude)
    .map((p) => {
      const status = saveQueue.statusOf(p.key);
      // Any non-retryable status (404 deleted/expired, 422 too large, ...) can only be dismissed.
      return { ...p, gone: status != null && !isRetryable({ response: { status } }) };
    });

/**
 * Parked (unsaved) snapshots of other sources, with Retry. A 404 means the document or chat was
 * deleted or the session expired (data routes fall back to a guest user), so its text says so and
 * offers Dismiss, the only way to drop edits that cannot be saved. Renders inline spans.
 */
export default function ParkedNotice({ exclude = null }) {
  const [items, setItems] = useState(() => readParked(exclude));
  useEffect(() => {
    const read = () => setItems(readParked(exclude));
    read();
    return saveQueue.subscribe(read);
  }, [exclude]);

  const live = items.filter((p) => !p.gone);
  const gone = items.filter((p) => p.gone);
  return (
    <>
      {live.length > 0 && (
        <span className="flex items-center gap-2">
          Couldn&apos;t save your latest changes to {named(live)}.
          <button type="button" onClick={() => saveQueue.retryParked()} className={LINK}>
            Retry
          </button>
        </span>
      )}
      {gone.length > 0 && (
        <span className="flex flex-wrap items-center gap-x-2">
          {named(gone)} can&apos;t be saved: it may have been deleted, be too large, or your session expired. Sign in again, then
          <button type="button" onClick={() => saveQueue.retryParked()} className={LINK}>
            Retry
          </button>
          or
          <button type="button" onClick={() => gone.forEach((p) => saveQueue.discard(p.key))} className={LINK}>
            Dismiss
          </button>
          to discard those edits.
        </span>
      )}
    </>
  );
}

// App-level notice for when no editor is mounted (left /writer, closed the chat writer panel).
export function ParkedToast() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const read = () => setShow(saveQueue.parkedSnapshots().length > 0 && !saveQueue.hasEditor());
    read();
    return saveQueue.subscribe(read);
  }, []);
  if (!show) return null;
  return (
    <div
      role="alert"
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[100] max-w-[min(42rem,calc(100vw-2rem))] flex flex-col gap-1 px-4 py-2 rounded-lg bg-red-950 border border-red-900 text-xs text-red-200 shadow-xl"
    >
      <ParkedNotice />
    </div>
  );
}
