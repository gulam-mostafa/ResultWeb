import { useState } from 'react';
import { QRCodeCanvas } from 'qrcode.react';
import { CLASS_LABEL_MAP } from '../../utils/constants.js';
import { formatOfficialBanglaDate, toBanglaNumber } from '../../utils/banglaNumberFormatter.js';
import { schoolDisplayName } from '../../utils/schoolProfile.js';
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
  return `এই মর্মে প্রত্যয়ন করা যাচ্ছে যে, <b>${esc(student.name)}</b>, পিতা: <b>${esc(student.fatherName || '—')}</b>, মাতা: <b>${esc(student.motherName || '—')}</b>, অত্র বিদ্যালয়ের <b>${esc(CLASS_LABEL_MAP[student.classId])}</b> শ্রেণির একজন নিয়মিত শিক্ষার্থী। বিদ্যালয়ে তার আচরণ ও চরিত্র সন্তোষজনক। আমার জানামতে সে রাষ্ট্র বা সমাজবিরোধী কোনো কর্মকাণ্ডে জড়িত নয়। তার উজ্জ্বল ভবিষ্যৎ কামনা করি।`;
}

export default function TestimonialA4({ student, schoolProfile, graphics = true, editing = false }) {
  if (!student) return null;
  const schoolName = schoolDisplayName(schoolProfile);
  const [bodyHtml, setBodyHtml] = useState(() => buildBodyHtml(student));
  const [dateText, setDateText] = useState(() => formatOfficialBanglaDate());
  return <DocumentA4Shell schoolProfile={schoolProfile} graphics={graphics} centerBody>
    <SchoolDocumentHeader schoolProfile={schoolProfile} />
    <h2 className="doc-title">প্রত্যয়ন পত্র</h2>
    <div className="doc-title-rule" aria-hidden="true"><i className="doc-title-rule__dot" /></div>
    <div className="doc-body">
      <EditableHtml html={bodyHtml} onChange={setBodyHtml} editing={editing} className="doc-para" />
    </div>
    <div className="mt-8 flex items-center justify-between">
      <span>তারিখ: <EditableText value={dateText} onChange={setDateText} editing={editing} /></span>
      <QRCodeCanvas className="doc-qr-canvas" value={`testimonial:${student.id}`} size={256} marginSize={4} />
    </div>
    <div className="rsheet__foot">
      <div />
      <div className="signature">
        <div className="signature__line">{schoolProfile?.headTeacher || ''}</div>
        <div className="signature__role">প্রধান শিক্ষক · {schoolName}</div>
      </div>
    </div>
    <p className="text-xs">শিক্ষার্থী আইডি: {student.id} · রোল: {toBanglaNumber(student.roll)}</p>
  </DocumentA4Shell>;
}
