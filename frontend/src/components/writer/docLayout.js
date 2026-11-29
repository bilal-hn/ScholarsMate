// Pure layout helpers for the writer (kept DOM-free so `node --test` can run them).

// Pages = explicit page breaks + 1, or however many sheets the content height fills, whichever is
// larger. `contentHeight` is the height the content needs, NOT the canvas height: the canvas has a
// sheet-sized min-height, so measuring it would report a short document as a full page, and its
// editor has a 600px min-height that must not count either.
export function countPages(contentHeight, pageHeight, breaks = 0) {
  const byHeight = pageHeight > 0 ? Math.ceil((contentHeight || 0) / pageHeight) : 1;
  return Math.max(1, 1 + breaks, byHeight);
}
