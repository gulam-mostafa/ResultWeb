import { useMemo, useState } from 'react';
import { TERMS } from '../../utils/constants.js';
import { configEntryFields, round2 } from '../../utils/resultConfig.js';
import { toBanglaNumber, toEnglishNumber } from '../../utils/banglaNumberFormatter.js';
import { toMark } from '../../utils/resultEngine.js';

const SECTION_ORDER = { 'ক': 0, 'খ': 1, 'গ': 2 };

/**
 * এক বিষয়ের রেজাল্ট এন্ট্রি — শিক্ষকের প্রোফাইল থেকে।
 *
 * শ্রেণির সব শিক্ষার্থী (শাখা → রোল ক্রমে) × গাঠনিক/সামষ্টিক ঘর। নম্বর
 * লিখে অন্য ঘরে গেলেই `setMark` দিয়ে মূল রেজাল্টেই সংরক্ষণ হয় — এখানে
 * দেওয়া নম্বর মেইন রেজাল্টের সাথে যোগ হয়ে যায়, আলাদা কোথাও থাকে না।
 * বাংলা বা ইংরেজি — যেকোনো সংখ্যা লেখা যায়, দেখায় বাংলায়।
 */
export default function TeacherSubjectMarksForm({
  subjectId, termId, onTermIdChange, students, marks, setMark, config, disabled = false,
}) {
  const [drafts, setDrafts] = useState({});

  const fields = useMemo(
    () => configEntryFields(config).filter((field) => field.subjectId === subjectId),
    [config, subjectId],
  );
  const subject = useMemo(
    () => (Array.isArray(config?.subjects) ? config.subjects.find((item) => item.id === subjectId) : null) ?? null,
    [config, subjectId],
  );

  const sorted = useMemo(() => [...(Array.isArray(students) ? students : [])].sort((a, b) => {
    const sectionA = SECTION_ORDER[a?.section] ?? 3;
    const sectionB = SECTION_ORDER[b?.section] ?? 3;
    if (sectionA !== sectionB) return sectionA - sectionB;
    return (Number(a?.roll) || 0) - (Number(b?.roll) || 0);
  }), [students]);

  const displayValue = (studentId, fieldKey) => {
    const key = `${studentId}:${fieldKey}`;
    if (Object.prototype.hasOwnProperty.call(drafts, key)) return drafts[key];
    const value = marks?.[studentId]?.[fieldKey]?.[termId];
    return value === null || value === undefined ? '' : toBanglaNumber(value);
  };

  const commit = (studentId, fieldKey, raw) => {
    const key = `${studentId}:${fieldKey}`;
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    const current = marks?.[studentId]?.[fieldKey]?.[termId];
    const next = raw === '' || raw === null || raw === undefined ? null : Number(toEnglishNumber(raw));
    if (next === current || (next === null && (current === null || current === undefined))) return;
    if (next !== null && (!Number.isFinite(next) || next < 0)) return;
    setMark(studentId, fieldKey, termId, raw);
  };

  const totalOf = (studentId) => {
    const stored = marks?.[studentId]?.[subjectId]?.[termId];
    if (stored !== null && stored !== undefined) return toBanglaNumber(stored);
    const formative = toMark(marks?.[studentId]?.[`${subjectId}:formative`]?.[termId]);
    const summative = toMark(marks?.[studentId]?.[`${subjectId}:summative`]?.[termId]);
    if (formative === null && summative === null) return '—';
    return toBanglaNumber(round2((formative ?? 0) + (summative ?? 0)));
  };

  if (!subject) {
    return <p className="py-4 text-center text-sm text-slate-500">বিষয়টি পাওয়া যায়নি।</p>;
  }
  if (!fields.length) {
    return <p className="py-4 text-center text-sm text-slate-500">এই বিষয়ে এন্ট্রির ঘর নেই।</p>;
  }
  if (!sorted.length) {
    return <p className="py-4 text-center text-sm text-slate-500">এই শ্রেণিতে শিক্ষার্থী নেই।</p>;
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        {TERMS.map((term) => (
          <button
            key={term.id}
            type="button"
            onClick={() => onTermIdChange?.(term.id)}
            className={term.id === termId
              ? 'rounded-full bg-brand-700 px-3 py-1.5 text-xs font-bold text-white'
              : 'rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-brand-400 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200'}
          >
            {term.name}
          </button>
        ))}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-700">
              <th className="px-2 py-2 font-bold">রোল</th>
              <th className="px-2 py-2 font-bold">শিক্ষার্থী</th>
              {fields.map((field) => (
                <th key={field.key} className="px-2 py-2 font-bold">
                  {field.component === 'formative' ? 'গাঠনিক' : field.component === 'summative' ? 'সামষ্টিক' : field.shortLabel}
                  <span className="ml-1 font-semibold text-slate-400">({toBanglaNumber(field.max)})</span>
                </th>
              ))}
              <th className="px-2 py-2 font-bold">মোট</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((student) => (
              <tr key={student.id} className="border-b border-slate-100 dark:border-slate-800">
                <td className="px-2 py-2 font-bold">{toBanglaNumber(student.roll ?? '')}</td>
                <td className="px-2 py-2">
                  {student.name}
                  {student.section ? <span className="ml-1 text-xs text-slate-400">({student.section})</span> : null}
                </td>
                {fields.map((field) => {
                  const key = `${student.id}:${field.key}`;
                  return (
                    <td key={field.key} className="px-2 py-2">
                      <input
                        type="text"
                        inputMode="decimal"
                        disabled={disabled}
                        aria-label={`${student.name}, ${subject.name} ${field.component === 'formative' ? 'গাঠনিক' : field.component === 'summative' ? 'সামষ্টিক' : ''}`}
                        className="w-20 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-center text-sm disabled:bg-slate-100 disabled:text-slate-400 dark:border-slate-600 dark:bg-slate-800 dark:disabled:bg-slate-800"
                        value={displayValue(student.id, field.key)}
                        onChange={(event) => setDrafts((prev) => ({ ...prev, [key]: event.target.value }))}
                        onBlur={(event) => commit(student.id, field.key, event.target.value)}
                      />
                    </td>
                  );
                })}
                <td className="px-2 py-2 font-bold">{totalOf(student.id)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-slate-500">
        নম্বর লিখে অন্য ঘরে গেলেই সংরক্ষণ হবে — এখানে দেওয়া নম্বর মূল রেজাল্টেই যাবে।
      </p>
    </div>
  );
}
