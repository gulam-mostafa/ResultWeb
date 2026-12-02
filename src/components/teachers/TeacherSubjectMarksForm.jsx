import { useCallback, useMemo, useRef, useState } from 'react';
import { TERMS } from '../../utils/constants.js';
import { configEntryFields, round2 } from '../../utils/resultConfig.js';
import { toBanglaNumber, toEnglishNumber } from '../../utils/banglaNumberFormatter.js';
import { subjectTermEntry, toMark } from '../../utils/resultEngine.js';
import { proofTone } from '../../utils/markProofing.js';

const SECTION_ORDER = { 'ক': 0, 'খ': 1, 'গ': 2 };

/**
 * এক বিষয়ের রেজাল্ট এন্ট্রি — শিক্ষকের প্রোফাইল থেকে।
 *
 * শ্রেণির সব শিক্ষার্থী (শাখা → রোল ক্রমে) × গাঠনিক/সামষ্টিক ঘর। নম্বর
 * লিখে অন্য ঘরে গেলেই `setMark` দিয়ে মূল রেজাল্টেই সংরক্ষণ হয় — এখানে
 * দেওয়া নম্বর মেইন রেজাল্টের সাথে যোগ হয়ে যায়, আলাদা কোথাও থাকে না।
 * বাংলা বা ইংরেজি — যেকোনো সংখ্যা লেখা যায়, দেখায় বাংলায়।
 *
 * - এরো কি (↑/↓/←/→/Enter) দিয়ে এক ঘর থেকে অন্য ঘরে যাওয়া যায় —
 *   উপরে/নিচে = আগের/পরের শিক্ষার্থী, ডানে/বামে = আগের/পরের ঘর।
 * - প্রুফিং মেইন গ্রিডের মতোই (বেশি নম্বরে লাল, ৩৩%-এর নিচে হলুদ/লাল,
 *   গোল্ডেনে সবুজ) — অ্যাক্টিভিটি নম্বর ধরে মোট গোনা হয়।
 * - শুধু নিজের (শ্রেণি, শাখা, বিষয়)-এর ঘর খোলা থাকে; অন্য শাখার
 *   শিক্ষার্থীর ঘর লক থাকে।
 */
export default function TeacherSubjectMarksForm({
  subjectId, termId, onTermIdChange, students, marks, setMark, config, disabled = false,
  /** `(studentId, subjectId, termId) => entry | null` — অ্যাক্টিভিটিসহ (useResults থেকে)। */
  getSubjectEntry = null,
  /** `(subjectId, sectionId) => boolean` — এই শিক্ষক কোন শাখায় লিখতে পারে। */
  canEditSubject = null,
}) {
  const [drafts, setDrafts] = useState({});
  const tableRef = useRef(null);

  const fields = useMemo(
    () => configEntryFields(config).filter((field) => field.subjectId === subjectId),
    [config, subjectId],
  );
  const subject = useMemo(
    () => (Array.isArray(config?.subjects) ? config.subjects.find((item) => item.id === subjectId) : null) ?? null,
    [config, subjectId],
  );
  const passMark = Number(config?.passMark) || 33;
  const goldenMark = Number(config?.goldenMark) || 80;

  const sorted = useMemo(() => [...(Array.isArray(students) ? students : [])].sort((a, b) => {
    const sectionA = SECTION_ORDER[a?.section] ?? 3;
    const sectionB = SECTION_ORDER[b?.section] ?? 3;
    if (sectionA !== sectionB) return sectionA - sectionB;
    return (Number(a?.roll) || 0) - (Number(b?.roll) || 0);
  }), [students]);

  /** এক শিক্ষার্থীর ওই বিষয়ের এন্ট্রি (অ্যাক্টিভিটিসহ, থাকলে)। */
  const entryOf = useCallback((studentId) => {
    if (typeof getSubjectEntry === 'function') {
      const entry = getSubjectEntry(studentId, subjectId, termId);
      if (entry) return entry;
    }
    if (!subject) return null;
    return subjectTermEntry(subject, marks?.[studentId] ?? {}, termId, passMark);
  }, [getSubjectEntry, subjectId, termId, subject, marks, passMark]);

  /** এরো কি দিয়ে ঘর বদল — মেইন গ্রিডের `move`-এর মতোই। */
  const move = useCallback((event) => {
    const { key } = event;
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Enter', 'Tab'].includes(key)) return;
    const inputs = [...(tableRef.current?.querySelectorAll('input[data-form]') ?? [])];
    const index = inputs.indexOf(event.currentTarget);
    if (index < 0) return;
    const width = Math.max(1, fields.length);
    let delta = 0;
    if (key === 'ArrowDown') delta = width;
    else if (key === 'ArrowUp') delta = -width;
    else if (key === 'ArrowRight') delta = 1;
    else if (key === 'ArrowLeft') delta = -1;
    else if (key === 'Enter') delta = event.shiftKey ? -width : width;
    else if (key === 'Tab') delta = event.shiftKey ? -1 : 1;
    event.preventDefault();
    const target = inputs[Math.max(0, Math.min(inputs.length - 1, index + delta))];
    target?.focus?.();
    target?.select?.();
  }, [fields.length]);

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
    const entry = entryOf(studentId);
    if (!entry?.hasAnyMark) return '—';
    return toBanglaNumber(round2(entry.total ?? 0));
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
      <div className="overflow-x-auto" ref={tableRef}>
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
            {sorted.map((student) => {
              const entry = entryOf(student.id);
              const activityTotal = Number(entry?.activityTotal) || 0;
              return (
                <tr key={student.id} className="border-b border-slate-100 dark:border-slate-800">
                  <td className="px-2 py-2 font-bold">{toBanglaNumber(student.roll ?? '')}</td>
                  <td className="px-2 py-2">
                    {student.name}
                    {student.section ? <span className="ml-1 text-xs text-slate-400">({student.section})</span> : null}
                  </td>
                  {fields.map((field) => {
                    const key = `${student.id}:${field.key}`;
                    const value = displayValue(student.id, field.key);
                    const blank = value === '' || value === null || value === undefined;
                    const numeric = blank ? null : Number(toEnglishNumber(value));
                    const invalid = numeric !== null
                      && (!Number.isFinite(numeric) || numeric < 0 || numeric > field.max);
                    const cellDisabled = disabled
                      || (typeof canEditSubject === 'function' && !canEditSubject(field.subjectId, student?.section ?? null));
                    const tone = cellDisabled ? '' : proofTone({
                      entry, numeric, fieldMax: field.max, passMark, goldenMark, invalid,
                    });
                    return (
                      <td key={field.key} className="px-2 py-2">
                        <input
                          type="text"
                          inputMode="decimal"
                          data-form="true"
                          disabled={cellDisabled}
                          aria-label={`${student.name}, ${subject.name} ${field.component === 'formative' ? 'গাঠনিক' : field.component === 'summative' ? 'সামষ্টিক' : ''}`}
                          className={`w-20 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-center text-sm disabled:bg-slate-100 disabled:text-slate-400 dark:border-slate-600 dark:bg-slate-800 dark:disabled:bg-slate-800 ${tone} ${invalid ? 'mark-cell-invalid' : ''}`}
                          value={value}
                          onChange={(event) => setDrafts((prev) => ({ ...prev, [key]: event.target.value }))}
                          onBlur={(event) => commit(student.id, field.key, event.target.value)}
                          onKeyDown={move}
                        />
                      </td>
                    );
                  })}
                  <td className="px-2 py-2 font-bold">
                    {totalOf(student.id)}
                    {activityTotal !== 0 ? (
                      <span className="ml-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                        ({activityTotal > 0 ? '+' : ''}{toBanglaNumber(activityTotal)})
                      </span>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-slate-500">
        নম্বর লিখে অন্য ঘরে গেলেই সংরক্ষণ হবে — এখানে দেওয়া নম্বর মূল রেজাল্টেই যাবে। এরো কি (↑ ↓ ← →) দিয়ে ঘর বদলানো যায়।
      </p>
    </div>
  );
}
