import { cleanForCloud, safeRemove, safeSubscribe, safeWrite } from './dbFallback.js';
import { dbPaths, normalizeSessionYear } from './dbPaths.js';
import { CLASS_LEVELS, resolveClassKey } from '../../utils/constants.js';
import { toEnglishNumber } from '../../utils/banglaNumberFormatter.js';
import { round2 } from '../../utils/resultConfig.js';
import { canTeacherEditSubject } from './teacherAssignmentService.js';

/**
 * শিক্ষার্থীর অ্যাক্টিভিটি নম্বর (performance marks)।
 *
 * পথ: `sessions/{year}/activity/{termId}/{classKey}/{subjectId}/{activityId}`
 * - termId: `term1` | `term2` | `annual` (অ্যাপের টার্ম id — রেজাল্টের `final` নয়)
 * - classKey: ডাটাবেসের শ্রেণি-কি (`class-5`) — `resolveClassKey` দিয়ে বদলানো হয়
 * - subjectId: বিষয় (শুধু গাঠনিক বিভাজন আছে এমন বিষয়)
 *
 * রেকর্ড: `{ id, name, date, createdAt, createdBy: { uid, name }, marks: { [studentId]: number } }`
 * - `marks` — ওই অ্যাক্টিভিটিতে প্রত্যেক শিক্ষার্থীর নম্বর; যেকোনো সংখ্যা হতে পারে
 *   (১, ২, -১, -২, ০.৫, -০.৫); ০ বা ফাঁকা সংরক্ষিত হয় না (০ যোগ করলেও কিছু বদলায় না)।
 * - `date` — দেওয়ার তারিখ; সবসময় আজকের তারিখ (ঢাকা)।
 *
 * গণনা (মূল রেজাল্টের গাঠনিকে যোগ হয়):
 * - একজন শিক্ষার্থীর মোট অ্যাক্টিভিটি = ওই (শ্রেণি, বিষয়, টার্ম)-এর সব
 *   অ্যাক্টিভিটির নম্বরের যোগফল।
 * - কার্যকর গাঠনিক = min((মূল গাঠনিক + অ্যাক্টিভিটি মোট) × পারসেন্ট ÷ ১০০, গাঠনিক পূর্ণমান)।
 * - পারসেন্ট (শ্রেণি+বিষয়+টার্ম অনুযায়ী, একটাই সংখ্যা):
 *   - অটো: কারো মোট গাঠনিক পূর্ণমান ছাড়ালে `পূর্ণমান ÷ সর্বোচ্চ মোট × ১০০`,
 *     নইলে ১০০% (কিছুই বদলায় না)।
 *   - শিক্ষক নিজে সেট করলে সেটাই থাকে (কমানো বা বাড়ানো — দুটোই যায়);
 *     ম্যানুয়াল পারসেন্ট রেজাল্ট কনফিগে থাকে (`activityScale`)।
 * - অ্যাক্টিভিটি শুধু তখনই গণনায় আসে যখন ওই বিষয়ে আসল নম্বর (গাঠনিক/
 *   সামষ্টিক/মোট) লেখা আছে — নইলে শিক্ষার্থী "মূল্যায়ন হয়নি"-ই থাকে।
 */

/** ঢাকার আজকের তারিখ (`YYYY-MM-DD`)। */
export function todayDhaka() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/** ডাটাবেসের শ্রেণি-কি (`class-5`) ➔ অ্যাপের শ্রেণি-id (`c5`)। */
export function appClassIdOf(classKey) {
  const key = String(classKey ?? '').trim();
  const level = CLASS_LEVELS.find((item) => resolveClassKey(item.id) === key);
  return level?.id ?? key;
}

/** অ্যাক্টিভিটি নম্বর — বাংলা সংখ্যাও চলে, ঋণাত্মকও চলে; ফাঁকা/ভুল হলে null। */
export function toActivityMark(value) {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Number(toEnglishNumber(value));
  return Number.isFinite(numeric) ? round2(numeric) : null;
}

/** একটি অ্যাক্টিভিটি রেকর্ড পরিষ্কার করে (নাম + তারিখ + নম্বরের ম্যাপ)। */
export function normalizeActivity(input, id = '') {
  if (!input || typeof input !== 'object') return null;
  const marks = {};
  Object.entries(input?.marks ?? {}).forEach(([studentId, value]) => {
    const clean = toActivityMark(value);
    if (clean !== null && clean !== 0 && String(studentId ?? '').trim()) marks[String(studentId).trim()] = clean;
  });
  return {
    id: String(input?.id ?? id ?? '').trim(),
    name: String(input?.name ?? '').trim(),
    date: String(input?.date ?? '').trim(),
    createdAt: input?.createdAt || '',
    createdBy: input?.createdBy ?? null,
    marks,
  };
}

/** এক বিষয়ের অ্যাক্টিভিটি তালিকা — নতুনটা আগে। */
export function normalizeActivities(input) {
  const rows = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return Object.entries(rows)
    .map(([id, row]) => normalizeActivity(row, id))
    .filter((row) => row && row.name)
    .sort((a, b) => String(b.createdAt || b.date || '').localeCompare(String(a.createdAt || a.date || '')));
}

/** একজন শিক্ষার্থীর মোট অ্যাক্টিভিটি (এক বিষয় + এক টার্মের সব অ্যাক্টিভিটি মিলিয়ে)। */
export function activityTotalFor(activities, studentId) {
  if (!studentId) return 0;
  return (Array.isArray(activities) ? activities : []).reduce(
    (sum, activity) => sum + (Number(activity?.marks?.[studentId]) || 0),
    0,
  );
}

/** এক (শ্রেণি, বিষয়, টার্ম)-এর সব শিক্ষার্থীর মোট অ্যাক্টিভিটি — `{ [studentId]: total }`। */
export function activityTotalsByStudent(activities) {
  const out = {};
  (Array.isArray(activities) ? activities : []).forEach((activity) => {
    Object.entries(activity?.marks ?? {}).forEach(([studentId, value]) => {
      out[studentId] = round2((out[studentId] || 0) + (Number(value) || 0));
    });
  });
  return out;
}

/**
 * অটো পারসেন্ট: সর্বোচ্চ মোট গাঠনিক পূর্ণমান ছাড়ালে সেই অনুপাতে কমে,
 * নইলে ১০০%। `rawTotals` — নম্বর আছে এমন শিক্ষার্থীদের (মূল গাঠনিক +
 * অ্যাক্টিভিটি মোট)-এর তালিকা।
 */
export function autoScalePercent(formativeFull, rawTotals) {
  const full = Number(formativeFull) || 0;
  const list = (Array.isArray(rawTotals) ? rawTotals : []).map(Number).filter(Number.isFinite);
  if (!(full > 0) || !list.length) return 100;
  const max = Math.max(...list);
  if (!(max > full)) return 100;
  return round2((full / max) * 100);
}

/** প্রযোজ্য পারসেন্ট — শিক্ষকের সেট করা মান থাকলে সেটাই, নইলে অটো। */
export function appliedScalePercent({ formativeFull, rawTotals, manualPercent }) {
  const manual = Number(manualPercent);
  if (Number.isFinite(manual) && manual > 0) return round2(manual);
  return autoScalePercent(formativeFull, rawTotals);
}

/**
 * কার্যকর গাঠনিক — মূল গাঠনিক + অ্যাক্টিভিটি, পারসেন্টে স্কেল করে,
 * পূর্ণমানে আটকে। `rawFormative` null হলে null (অ্যাক্টিভিটি একা গণনায় আসে না)।
 */
export function effectiveFormative({ rawFormative, activityTotal, scalePercent, formativeFull }) {
  if (rawFormative === null || rawFormative === undefined) return null;
  const full = Number(formativeFull) || 0;
  const scale = Number(scalePercent);
  const scaled = ((Number(rawFormative) || 0) + (Number(activityTotal) || 0))
    * (Number.isFinite(scale) && scale > 0 ? scale : 100) / 100;
  const capped = full > 0 ? Math.min(scaled, full) : scaled;
  return round2(capped);
}

/** রেজাল্ট কনফিগ থেকে ম্যানুয়াল পারসেন্ট (`activityScale`) পড়া। */
export function manualScalePercent(config, subjectId, termId) {
  const value = config?.activityScale?.[subjectId]?.[termId];
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
}

/** এক বছরের সব অ্যাক্টিভিটি (কাঁচা গাছ) সাবস্ক্রাইব করা। */
export function subscribeActivity(schoolRef, year, callback, onStatus) {
  if (!schoolRef || !year) {
    callback(null);
    return () => {};
  }
  return safeSubscribe(
    dbPaths.yearActivity(schoolRef, normalizeSessionYear(year)),
    (value) => callback(value && typeof value === 'object' ? value : null),
    null,
    onStatus,
  );
}

/** এক (টার্ম, শ্রেণি, বিষয়)-এর অ্যাক্টিভিটি তালিকা সাবস্ক্রাইব করা। */
export function subscribeSubjectActivities(schoolRef, year, termId, classId, subjectId, callback, onStatus) {
  if (!schoolRef || !year || !termId || !classId || !subjectId) {
    callback([]);
    return () => {};
  }
  return safeSubscribe(
    dbPaths.yearActivitySubject(schoolRef, normalizeSessionYear(year), termId, resolveClassKey(classId), subjectId),
    (value) => callback(normalizeActivities(value)),
    [],
    onStatus,
  );
}

/**
 * নতুন অ্যাক্টিভিটি সংরক্ষণ — একটাই রেকর্ডে নাম + তারিখ + সব শিক্ষার্থীর নম্বর।
 * `sectionId` — শিক্ষক যে শাখায় কাজ করছেন (null = সব শাখা); `sectionIds` —
 * নম্বর যেসব শাখার শিক্ষার্থীর, সেগুলোর তালিকা (থাকলে প্রত্যেকটায় দায়িত্ব
 * লাগবে)। নিজের দায়িত্বের বাইরের (শ্রেণি, শাখা, বিষয়)-এ লেখা যাবে না।
 */
export async function saveActivity(schoolRef, year, { termId, classId, subjectId, sectionId = null, sectionIds = null, name, marks, actor = null }) {
  if (!schoolRef || !year || !termId || !classId || !subjectId) return { synced: false };
  if (!String(name ?? '').trim()) return { synced: false, reason: 'name-required' };
  const sections = Array.isArray(sectionIds) && sectionIds.length ? sectionIds : [sectionId];
  if (!sections.every((section) => canTeacherEditSubject(actor, classId, subjectId, section))) {
    return { synced: false, reason: 'no-permission' };
  }
  const cleanMarks = {};
  Object.entries(marks ?? {}).forEach(([studentId, value]) => {
    const clean = toActivityMark(value);
    if (clean !== null && clean !== 0 && String(studentId ?? '').trim()) cleanMarks[String(studentId).trim()] = clean;
  });
  if (!Object.keys(cleanMarks).length) return { synced: false, reason: 'empty' };
  const id = `act-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const now = new Date().toISOString();
  const record = cleanForCloud({
    id,
    name: String(name).trim(),
    date: todayDhaka(),
    createdAt: now,
    createdBy: actor ? { uid: actor.uid, name: actor.name || '' } : null,
    marks: cleanMarks,
  });
  const result = await safeWrite(
    dbPaths.yearActivityEntry(schoolRef, normalizeSessionYear(year), termId, resolveClassKey(classId), subjectId, id),
    record,
  );
  return { ...result, id };
}

/** একটি অ্যাক্টিভিটি মুছে ফেলা (নম্বরগুলোও সাথে সাথে মূল রেজাল্ট থেকে সরে যায়)। */
export async function deleteActivity(schoolRef, year, { termId, classId, subjectId, sectionId = null, sectionIds = null, activityId, actor = null }) {
  if (!schoolRef || !year || !termId || !classId || !subjectId || !activityId) return { synced: false };
  const sections = Array.isArray(sectionIds) && sectionIds.length ? sectionIds : [sectionId];
  if (!sections.every((section) => canTeacherEditSubject(actor, classId, subjectId, section))) {
    return { synced: false, reason: 'no-permission' };
  }
  return safeRemove(
    dbPaths.yearActivityEntry(schoolRef, normalizeSessionYear(year), termId, resolveClassKey(classId), subjectId, activityId),
  );
}

export default {
  todayDhaka,
  toActivityMark,
  normalizeActivity,
  normalizeActivities,
  activityTotalFor,
  activityTotalsByStudent,
  autoScalePercent,
  appliedScalePercent,
  effectiveFormative,
  manualScalePercent,
  subscribeActivity,
  subscribeSubjectActivities,
  saveActivity,
  deleteActivity,
};
