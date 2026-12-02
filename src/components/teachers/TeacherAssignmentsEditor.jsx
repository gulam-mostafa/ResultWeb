import { CLASS_LEVELS } from '../../utils/constants.js';
import { normalizeAssignments } from '../../services/database/teacherAssignmentService.js';

/**
 * শিক্ষকের শ্রেণি-বিষয় দায়িত্ব বেছে নেওয়ার এডিটর।
 *
 * প্রত্যেক শ্রেণির নিচে ওই শ্রেণির বিষয়গুলো (বিদ্যালয়ের নিজের রেজাল্ট
 * সেটিংস থেকে) — টিক দিলেই দায়িত্বে যোগ হয়, আবার টিক তুললেই বাদ যায়।
 * যেকোনো সময় বাড়ানো-কমানো যায়; সেভ বোতাম চাপলে মূল ডাটাবেসে যায়।
 */
export default function TeacherAssignmentsEditor({ assignments, onChange, getResultConfig, disabled = false }) {
  const current = normalizeAssignments(assignments);

  const toggle = (classId, subjectId) => {
    if (disabled) return;
    const list = current[classId] ?? [];
    const next = list.includes(subjectId) ? list.filter((item) => item !== subjectId) : [...list, subjectId];
    const out = { ...current };
    if (next.length) out[classId] = next;
    else delete out[classId];
    onChange(out);
  };

  return (
    <div className="space-y-3">
      {CLASS_LEVELS.map((level) => {
        const config = getResultConfig?.(level.id);
        const subjects = Array.isArray(config?.subjects) ? config.subjects : [];
        const chosen = current[level.id] ?? [];
        return (
          <div key={level.id} className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <p className="text-sm font-bold text-slate-800 dark:text-slate-100">
              {level.name}
              {chosen.length ? <span className="ml-2 text-xs font-semibold text-brand-700 dark:text-brand-300">({chosen.length}টি বিষয়)</span> : null}
            </p>
            {subjects.length === 0 ? (
              <p className="mt-1 text-xs text-slate-500">এই শ্রেণির বিষয় সেট করা নেই।</p>
            ) : (
              <div className="mt-2 flex flex-wrap gap-2">
                {subjects.map((subject) => {
                  const active = chosen.includes(subject.id);
                  return (
                    <button
                      key={subject.id}
                      type="button"
                      disabled={disabled}
                      aria-pressed={active}
                      onClick={() => toggle(level.id, subject.id)}
                      className={active
                        ? 'rounded-full border border-brand-600 bg-brand-600 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50'
                        : 'rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-brand-400 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 disabled:opacity-50'}
                    >
                      {subject.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
      <p className="text-xs leading-5 text-slate-500">
        শুধু নিজের বিষয়গুলো বেছে নিন — রেজাল্টে শুধু এই বিষয়গুলোতেই নম্বর লিখতে পারবেন। সেভ করার পর যেকোনো সময় আবার বদলানো যাবে।
      </p>
    </div>
  );
}
