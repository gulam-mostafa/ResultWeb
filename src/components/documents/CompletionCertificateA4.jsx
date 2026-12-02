import { useState } from 'react';
import { QRCodeCanvas } from 'qrcode.react';
import { formatOfficialBanglaDate } from '../../utils/banglaNumberFormatter.js';
import { academicYearOf, schoolDisplayName } from '../../utils/schoolProfile.js';
import SchoolDocumentHeader from './SchoolDocumentHeader.jsx';
import DocumentA4Shell from './DocumentA4Shell.jsx';
import EditableText, { EditableHtml } from './EditableText.jsx';

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** The certificate wording, unchanged — only the names are filled in. */
function buildBodyHtml(student) {
  return `এই মর্মে সনদ প্রদান করা যাচ্ছে যে <b>${esc(student.name)}</b>, পিতা <b>${esc(student.fatherName || '—')}</b> ও মাতা <b>${esc(student.motherName || '—')}</b>, এই বিদ্যালয় থেকে প্রাথমিক শিক্ষা সফলভাবে সমাপ্ত করেছে। তার সর্বাঙ্গীণ সাফল্য ও উজ্জ্বল ভবিষ্যৎ কামনা করি।`;
}

export default function CompletionCertificateA4({ student, schoolProfile, graphics = true, editing = false }) {
  if (!student) return null;
  const schoolName = schoolDisplayName(schoolProfile);
  const [bodyHtml, setBodyHtml] = useState(() => buildBodyHtml(student));
  const [dateText, setDateText] = useState(() => formatOfficialBanglaDate());
  return <DocumentA4Shell schoolProfile={schoolProfile} graphics={graphics} centerBody contentClassName="text-center">
    <SchoolDocumentHeader schoolProfile={schoolProfile} />
    <h2 className="mt-8 text-2xl font-bold text-brand-800">প্রাথমিক শিক্ষা সমাপ্তি সনদ</h2>
    <div className="doc-title-rule" aria-hidden="true"><i className="doc-title-rule__dot" /></div>
    <p className="mt-2">সমাপনী শিক্ষাবর্ষ {academicYearOf(schoolProfile)}</p>
    <div className="doc-body">
      <EditableHtml html={bodyHtml} onChange={setBodyHtml} editing={editing} className="doc-para doc-para--center" />
    </div>
    <p className="mt-6">প্রদানের তারিখ: <EditableText value={dateText} onChange={setDateText} editing={editing} /></p>
    <div className="rsheet__foot">
      <div className="signature"><div className="signature__line">শ্রেণি শিক্ষক</div></div>
      <QRCodeCanvas className="doc-qr-canvas" value={`completion:${schoolProfile?.id || ''}:${student.id}`} size={256} marginSize={4} />
      <div className="signature">
        <div className="signature__line">{schoolProfile?.headTeacher || ''}</div>
        <div className="signature__role">প্রধান শিক্ষক</div>
      </div>
    </div>
  </DocumentA4Shell>;
}
