import { useState } from 'react';
import { QRCodeCanvas } from 'qrcode.react';
import { CLASS_LABEL_MAP } from '../../utils/constants.js';
import { formatOfficialBanglaDate, toBanglaNumber } from '../../utils/banglaNumberFormatter.js';
import { schoolDisplayName } from '../../utils/schoolProfile.js';
import SchoolDocumentHeader from './SchoolDocumentHeader.jsx';
import DocumentA4Shell from './DocumentA4Shell.jsx';
import EditableText, { EditableHtml } from './EditableText.jsx';

/** The certificate wording, unchanged. */
const BODY_HTML = 'তার আবেদনক্রমে তাকে বিদ্যালয় থেকে ছাড়পত্র প্রদান করা হলো। বিদ্যালয়ের পাওনা পরিশোধিত এবং তার আচরণ সন্তোষজনক। তার পরবর্তী শিক্ষাজীবনের সর্বাঙ্গীণ সাফল্য কামনা করি।';

export default function TransferCertificateA4({ student, schoolProfile, graphics = true, editing = false }) {
  if (!student) return null;
  const schoolName = schoolDisplayName(schoolProfile);
  const [fields, setFields] = useState(() => ({
    name: student.name,
    father: student.fatherName || '—',
    mother: student.motherName || '—',
    className: CLASS_LABEL_MAP[student.classId],
    roll: toBanglaNumber(student.roll),
    admission: student.admissionDate || '—',
    tcDate: formatOfficialBanglaDate(),
  }));
  const [bodyHtml, setBodyHtml] = useState(() => BODY_HTML);
  const setField = (key) => (value) => setFields((previous) => ({ ...previous, [key]: value }));
  const rows = [
    ['শিক্ষার্থীর নাম', 'name'],
    ['পিতার নাম', 'father'],
    ['মাতার নাম', 'mother'],
    ['শ্রেণি', 'className'],
    ['রোল', 'roll'],
    ['ভর্তির তারিখ', 'admission'],
    ['ছাড়পত্র প্রদানের তারিখ', 'tcDate'],
  ];
  return <DocumentA4Shell schoolProfile={schoolProfile} graphics={graphics} centerBody>
    <SchoolDocumentHeader schoolProfile={schoolProfile} />
    <h2 className="doc-title">ছাড়পত্র (Transfer Certificate)</h2>
    <div className="doc-title-rule" aria-hidden="true"><i className="doc-title-rule__dot" /></div>
    <table className="doc-table mt-6"><tbody>{rows.map(([label, key]) => <tr key={label}><th>{label}</th><td><EditableText value={fields[key]} onChange={setField(key)} editing={editing} /></td></tr>)}</tbody></table>
    <div className="doc-body">
      <EditableHtml html={bodyHtml} onChange={setBodyHtml} editing={editing} className="doc-para" />
    </div>
    <div className="rsheet__foot">
      <QRCodeCanvas className="doc-qr-canvas" value={`tc:${schoolProfile?.id || ''}:${student.id}`} size={256} marginSize={4} />
      <div className="signature">
        <div className="signature__line">{schoolProfile?.headTeacher || ''}</div>
        <div className="signature__role">প্রধান শিক্ষক</div>
      </div>
    </div>
  </DocumentA4Shell>;
}
