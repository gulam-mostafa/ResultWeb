/**
 * Click-to-edit text for the Documents page.
 *
 * - Editing off: plain text, nothing editable, exactly like before.
 * - Editing on: the text becomes contentEditable — click it and type. The edit
 *   is saved to the parent on BLUR (not on every keystroke), so React never
 *   re-renders mid-typing and wipes the caret. Press Enter (single-line) or
 *   Escape to finish.
 *
 * Edits live only in the preview state: the PDF/print captures whatever is on
 * screen, but the database is never touched. Switching student or document
 * remounts the sheet (key in DocumentsPage), so edits always start fresh.
 */

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export default function EditableText({ value, onChange, editing = false, className = '', multiline = false, placeholder = '—' }) {
  const text = value == null || value === '' ? '' : String(value);
  if (!editing) return <span className={className}>{text || placeholder}</span>;
  return <span
    className={`doc-editable ${className}`}
    contentEditable
    suppressContentEditableWarning
    spellCheck={false}
    role="textbox"
    aria-label="এডিট করুন"
    onBlur={(event) => {
      const next = event.currentTarget.textContent.replace(/ /g, ' ').trim();
      if (next !== text.trim()) onChange?.(next);
    }}
    onKeyDown={(event) => {
      if (!multiline && event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
      if (event.key === 'Escape') event.currentTarget.blur();
    }}
    dangerouslySetInnerHTML={{ __html: escapeHtml(text) || escapeHtml(placeholder) }}
  />;
}

/**
 * Same idea for a whole paragraph that carries <b>…</b> markup (the
 * certificate body text). The HTML is kept as state in the parent; blur
 * saves innerHTML, so bold names survive an edit.
 */
export function EditableHtml({ html, onChange, editing = false, className = '' }) {
  if (!editing) return <p className={className} dangerouslySetInnerHTML={{ __html: html }} />;
  return <p
    className={`doc-editable ${className}`}
    contentEditable
    suppressContentEditableWarning
    spellCheck={false}
    role="textbox"
    aria-label="এডিট করুন"
    onBlur={(event) => {
      const next = event.currentTarget.innerHTML.trim();
      if (next !== String(html).trim()) onChange?.(next);
    }}
    onKeyDown={(event) => {
      if (event.key === 'Escape') event.currentTarget.blur();
    }}
    dangerouslySetInnerHTML={{ __html: html }}
  />;
}
