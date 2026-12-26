import { CLASS_LEVELS } from '../../utils/constants.js';
import {
  ALL_SECTIONS,
  SECTION_IDS,
  assignedSubjects,
  normalizeAssignments,
} from '../../services/database/teacherAssignmentService.js';

/**
 * শিক্ষকের শ্রেণি-শাখা-বিষয় দায়িত্ব বেছে নেওয়ার এডিটর।
 *
 * প্রত্যেক শ্রেণির নিচে শাখা ধরে (ক/খ/গ) ওই শাখার বিষয়গুলো (বিদ্যালয়ের
 * নিজের রেজাল্ট সেটিংস থেকে) — টিক দিলেই দায়িত্বে যোগ হয়, আবার টিক তুললেই
 * বাদ যায়। একই বিষয় আলাদা শাখায় আলাদা করে বাছা যায় (৫ম-ক-র বাংলা আর
 * ৫ম-খ-র বাংলা দুটো আলাদা দায়িত্ব)। "সব শাখা" সারিতে টিক দিলে ওই বিষয়
 * তিন শাখাতেই বসে যায়। যেকোনো সময় বাড়ানো-কমানো যায়; সেভ বোতাম চাপলে
 * মূল ডাটাবেসে যায়।
 *
 * পুরনো `{ classId: [subjectId] }` আকারের দায়িত্ব "সব শাখা" হিসেবে দেখায়;
 * এখানে কিছু বদলালেই সেটা শাখা ধরে আলাদা হয়ে যায়।
 */
export default function TeacherAssignmentsEditor({ assignments, onChange, getResultConfig, disabled = false }) {
  const current = normalizeAssignments(assignments);

  /** `'all'` (সব শাখা) থাকলে সেটা তিন শাখায় আলাদা করে লিখে নেওয়া — এরপর সব টগল শাখা ধরে চলে। */
  const expandAll = (state, classId) => {
    const entry = state[classId];
    if (!entry || !entry[ALL_SECTIONS]?.length) return state;
    const next = { ...state };
    const expanded = { ...entry };
    const allSubjects = expanded[ALL_SECTIONS];
    delete expanded[ALL_SECTIONS];
    SECTION_IDS.forEach((sectionId) => {
      expanded[sectionId] = [...new Set([...(expanded[sectionId] ?? []), ...allSubjects])];
    });
    next[classId] = expanded;
    return next;
  };

  const emit = (next) => {
    const out = {};
    Object.entries(next).forEach(([classId, entry]) => {
      const sections = {};
      Object.entries(entry ?? {}).forEach(([sectionId, subjects]) => {
        if (Array.isArray(subjects) && subjects.length) sections[sectionId] = [...new Set(subjects)];
      });
      if (Object.keys(sections).length) out[classId] = sections;
    });
    onChange(out);
  };

  const toggle = (classId, sectionId, subjectId) => {
    if (disabled) return;
    const expanded = expandAll(current, classId);
    const entry = expanded[classId] ?? {};
    const list = entry[sectionId] ?? [];
    const nextList = list.includes(subjectId)
      ? list.filter((item) => item !== subjectId)
      : [...list, subjectId];
    const next = { ...expanded };
    const nextEntry = { ...entry };
    if (nextList.length) nextEntry[sectionId] = nextList;
    else delete nextEntry[sectionId];
    if (Object.keys(nextEntry).length) next[classId] = nextEntry;
    else delete next[classId];
    emit(next);
  };

  const toggleAllSections = (classId, subjectId) => {
    if (disabled) return;
    const expanded = expandAll(current, classId);
    const entry = expanded[classId] ?? {};
    const inAll = SECTION_IDS.every((sectionId) => (entry[sectionId] ?? []).includes(subjectId));
    const next = { ...expanded };
    const nextEntry = { ...entry };
    SECTION_IDS.forEach((sectionId) => {
      const list = nextEntry[sectionId] ?? [];
      if (inAll) {
        const rest = list.filter((item) => item !== subjectId);
        if (rest.length) nextEntry[sectionId] = rest;
        else delete nextEntry[sectionId];
      } else if (!list.includes(subjectId)) {
        nextEntry[sectionId] = [...list, subjectId];
      }
    });
    if (Object.keys(nextEntry).length) next[classId] = nextEntry;
    else delete next[classId];
    emit(next);
  };

  const chipClass = (active) => (active
    ? 'rounded-full border border-brand-600 bg-brand-600 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50'
    : 'rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-brand-400 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 disabled:opacity-50');

  return (
    <div className="space-y-3">
      {CLASS_LEVELS.map((level) => {
        const config = getResultConfig?.(level.id);
        const subjects = Array.isArray(config?.subjects) ? config.subjects : [];
        const chosen = assignedSubjects(current, level.id);
        const inAllSections = (subjectId) => SECTION_IDS.every(
          (sectionId) => assignedSubjects(current, level.id, sectionId).includes(subjectId),
        );
        return (
          <div key={level.id} className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <p className="text-sm font-bold text-slate-800 dark:text-slate-100">
              {level.name}
              {chosen.length ? <span className="ml-2 text-xs font-semibold text-brand-700 dark:text-brand-300">({chosen.length}টি বিষয়)</span> : null}
            </p>
            {subjects.length === 0 ? (
              <p className="mt-1 text-xs text-slate-500">এই শ্রেণির বিষয় সেট করা নেই।</p>
            ) : (
              <div className="mt-2 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="w-16 shrink-0 text-xs font-bold text-slate-500">সব শাখা</span>
                  {subjects.map((subject) => (
                    <button
                      key={subject.id}
                      type="button"
                      disabled={disabled}
                      aria-pressed={inAllSections(subject.id)}
                      onClick={() => toggleAllSections(level.id, subject.id)}
                      className={chipClass(inAllSections(subject.id))}
                    >
                      {subject.name}
                    </button>
                  ))}
                </div>
                {SECTION_IDS.map((sectionId) => (
                  <div key={sectionId} className="flex flex-wrap items-center gap-2">
                    <span className="w-16 shrink-0 text-xs font-bold text-slate-500">শাখা {sectionId}</span>
                    {subjects.map((subject) => {
                      const active = assignedSubjects(current, level.id, sectionId).includes(subject.id);
                      return (
                        <button
                          key={subject.id}
                          type="button"
                          disabled={disabled}
                          aria-pressed={active}
                          onClick={() => toggle(level.id, sectionId, subject.id)}
                          className={chipClass(active)}
                        >
                          {subject.name}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
      <p className="text-xs leading-5 text-slate-500">
        শুধু নিজের বিষয়গুলো বেছে নিন — রেজাল্টে শুধু এই (শ্রেণি, শাখা, বিষয়)-এই নম্বর লিখতে পারবেন। একই বিষয় আলাদা শাখায় আলাদা করে বাছা যায়। সেভ করার পর যেকোনো সময় আবার বদলানো যাবে।
      </p>
    </div>
  );
}
