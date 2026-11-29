import { escapeHtml } from '../../utils/citationFormat.js';

// Turns a chat answer (Markdown-ish text) into editor HTML paragraphs.
// ponytail: strips emphasis/headings only; lists, tables and code fences stay as plain text,
// and a literal `*` (e.g. a*b) is dropped. Convert Markdown properly if answers need structure.

export function answerToHtml(text) {
  const clean = String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/^([ \t]*)\*[ \t]+/gm, '$1- ')
    .replace(/\*\*|__|\*/g, '')
    .trim();
  if (!clean) return '';
  return clean
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
}
