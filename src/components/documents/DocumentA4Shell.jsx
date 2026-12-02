import { schoolLogoText } from '../../utils/schoolProfile.js';

/**
 * Documents-page A4 shell — 1in margins, certificate frame, editable-friendly.
 *
 * Geometry: the sheet itself is the 1in content box (159.2 × 246.2mm — see
 * `.print-sheet--doc` in styles/print.css), so the PDF slot (marginMm 25.4) and
 * the browser-print box both land exactly 1 inch from the paper edge. The
 * decorative frame lives INSIDE that box, so it never eats into the margin.
 *
 * Graphics (default on): a double frame (deep blue + gold), gold corner
 * ornaments, and a faint watermark circle with the school's logo letters.
 * Everything is plain CSS/DOM — no images, no inline SVG — so html2canvas
 * captures it into the PDF exactly as it looks on screen.
 *
 * Graphics off: a single thin slate frame only — still composed, still
 * certificate-like, just quiet.
 *
 * The children sit in `.doc-sheet__content` (flex column, fills the sheet);
 * the signature/QR footer (`.rsheet__foot`) inside it is pushed to the very
 * bottom with `margin-top: auto`, exactly like the old sheets. `centerBody`
 * vertically centres the `.doc-body` block, so short certificates fill the
 * page instead of leaving a blank middle.
 */
export default function DocumentA4Shell({ schoolProfile, graphics = true, centerBody = false, contentClassName = '', children }) {
  const logoText = schoolLogoText(schoolProfile);
  return <article className="print-sheet print-sheet--full print-sheet--doc rounded-lg shadow-lg">
    {graphics ? (
      <div className="doc-frame" aria-hidden="true">
        <div className="doc-frame__inner" />
        <span className="doc-corner doc-corner--tl"><i className="doc-corner__dot" /></span>
        <span className="doc-corner doc-corner--tr"><i className="doc-corner__dot" /></span>
        <span className="doc-corner doc-corner--br"><i className="doc-corner__dot" /></span>
        <span className="doc-corner doc-corner--bl"><i className="doc-corner__dot" /></span>
        <span className="doc-watermark">{logoText}</span>
      </div>
    ) : (
      <div className="doc-frame doc-frame--plain" aria-hidden="true" />
    )}
    <div className={`doc-sheet__content${centerBody ? ' doc-sheet__content--center' : ''}${contentClassName ? ` ${contentClassName}` : ''}`}>
      {children}
    </div>
  </article>;
}
