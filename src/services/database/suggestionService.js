import { cleanForCloud, safeRead, safeRemove, safeSubscribe, safeUpdate, safeWrite } from './dbFallback.js';
import { dbPaths, getSchoolIndexEntryPath, getSchoolLocatorPath } from './dbPaths.js';
import { SUBJECTS } from '../../utils/constants.js';

/**
 * suggestionService — ৫ম শ্রেণির সাজেশন, শুধু টেক্সট (কোনো PDF নয়)।
 *
 * ```text
 * suggestions/global/class-5/{subjectId}/{suggestionId} = {
 *     title, body, createdAt, updatedAt, createdBy: { uid, name },
 * }
 * suggestions/schools/{schoolId}/class-5/{subjectId}/{suggestionId} = { …same… }
 * ```
 *
 * দুটো স্তর (scope) আছে:
 * - `global` — অ্যাডমিন (সুপার অ্যাডমিন / ফাউন্ডার) আপডেট দেয়, সব স্কুলে যায়।
 *   পাবলিক পেজ (`/suggestions`) লগইন ছাড়াই এটাই দেখায়।
 * - `school` — নিজের বিদ্যালয়ের সাজেশন; পাবলিক পেজে `?school={schoolId}`
 *   দিলে গ্লোবালের নিচে "এই বিদ্যালয়ের সাজেশন" হিসেবে দেখায়।
 *
 * সাজেশন শুধু টেক্সট বলে একেকটা রেকর্ড মাত্র কয়েক KB — সাইজের চিন্তা নেই,
 * মোবাইলে সাথে সাথে খোলে, আর ডাটাবেসের নিয়মে (database.rules.json) পুরো
 * `suggestions` গাছ সবার পড়ার জন্য খোলা, লেখা শুধু লগইন করা শিক্ষকের।
 */

export const SUGGESTION_CLASS_ID = 'class-5';

/** ৫ম শ্রেণির ৬ বিষয় — "সমন্বিত" এখানে নেই (পরীক্ষার ৬ বিষয়ই সাজেশনে থাকে)। */
export const SUGGESTION_SUBJECT_IDS = Object.freeze([
  'bangla',
  'english',
  'math',
  'science',
  'bgs',
  'religion',
]);

/** ওই ৬ বিষয়ের নাম/রং — রেজাল্টের SUBJECTS থেকেই আসে, তাই নাম কখনো আলাদা হয় না। */
export const SUGGESTION_SUBJECTS = SUGGESTION_SUBJECT_IDS
  .map((id) => SUBJECTS.find((subject) => subject.id === id))
  .filter(Boolean);

const asRecord = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const nowISO = () => new Date().toISOString();
const cleanText = (value) => String(value ?? '').trim();

/** `sug-<সময়>-<এলোমেলো>` — RTDB কী হিসেবে নিরাপদ (`. # $ [ ]` নেই)। */
const newSuggestionId = () =>
  `sug-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const entryPath = (scope, schoolId, classId, subjectId, suggestionId) => {
  const base = scope === 'school'
    ? dbPaths.suggestionsSchoolSubject(schoolId, classId, subjectId)
    : dbPaths.suggestionsGlobalSubject(classId, subjectId);
  return suggestionId ? `${base}/${String(suggestionId).trim()}` : base;
};

/**
 * এক বিষয়ের নোড ➔ নতুন আগে সাজানো তালিকা
 * `[{ id, title, body, createdAt, updatedAt, createdBy }]`
 */
export function normalizeSuggestions(node) {
  return Object.entries(asRecord(node))
    .map(([id, row]) => {
      const record = asRecord(row);
      return {
        id,
        title: cleanText(record.title),
        body: cleanText(record.body),
        createdAt: cleanText(record.createdAt),
        updatedAt: cleanText(record.updatedAt),
        createdBy: asRecord(record.createdBy),
      };
    })
    .filter((item) => item.title !== '' || item.body !== '')
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

/** গ্লোবাল সাজেশন লাইভ সাবস্ক্রিপশন — `{ subjectId: [suggestion, …] }` দেয়। */
export function subscribeGlobalSuggestions(classId, callback) {
  return safeSubscribe(
    dbPaths.suggestionsGlobalClass(classId),
    (node) => {
      const record = asRecord(node);
      callback(Object.fromEntries(
        Object.entries(record).map(([subjectId, items]) => [subjectId, normalizeSuggestions(items)]),
      ));
    },
    {},
  );
}

/** এক বিদ্যালয়ের সাজেশন লাইভ সাবস্ক্রিপশন — গ্লোবালের মতোই `{ subjectId: […] }`। */
export function subscribeSchoolSuggestions(schoolId, classId, callback) {
  if (!String(schoolId ?? '').trim()) {
    callback({});
    return () => {};
  }
  return safeSubscribe(
    dbPaths.suggestionsSchoolClass(schoolId, classId),
    (node) => {
      const record = asRecord(node);
      callback(Object.fromEntries(
        Object.entries(record).map(([subjectId, items]) => [subjectId, normalizeSuggestions(items)]),
      ));
    },
    {},
  );
}

/**
 * সাজেশন যোগ / এডিট — `id` না দিলে নতুন, দিলে ওইটাই আপডেট হয়
 * (তৈরির তারিখ ও লেখক অপরিবর্তিত থাকে)।
 * @returns `Promise<{ synced, id }>`
 */
export async function saveSuggestion({ scope, schoolId, classId, subjectId, id, title, body, actor }) {
  const cleanTitle = cleanText(title).slice(0, 120);
  const cleanBody = cleanText(body).slice(0, 5000);
  if (!cleanTitle || !cleanBody) return { synced: false, id: id || '' };
  if (!SUGGESTION_SUBJECT_IDS.includes(subjectId)) return { synced: false, id: id || '' };
  if (scope === 'school' && !String(schoolId ?? '').trim()) return { synced: false, id: id || '' };

  const suggestionId = String(id ?? '').trim() || newSuggestionId();
  const path = entryPath(scope, schoolId, classId, subjectId, suggestionId);
  const by = {
    uid: cleanText(actor?.uid),
    name: cleanText(actor?.name),
  };
  if (String(id ?? '').trim()) {
    const result = await safeUpdate(path, { title: cleanTitle, body: cleanBody, updatedAt: nowISO() });
    return { synced: result?.synced === true, id: suggestionId };
  }
  const row = cleanForCloud({
    title: cleanTitle,
    body: cleanBody,
    createdAt: nowISO(),
    updatedAt: nowISO(),
    createdBy: by,
  });
  const result = await safeWrite(path, row);
  return { synced: result?.synced === true, id: suggestionId };
}

/** একটা সাজেশন মোছা — `Promise<{ synced }>`। */
export async function deleteSuggestion({ scope, schoolId, classId, subjectId, id }) {
  if (!String(id ?? '').trim()) return { synced: false };
  const result = await safeRemove(entryPath(scope, schoolId, classId, subjectId, id));
  return { synced: result?.synced === true };
}

/**
 * পাবলিক লুকআপ: `schoolId` ➔ বিদ্যালয়ের নাম। `schoolLocator` (পাবলিক) থেকে
 * ঠিকানা নিয়ে `schoolIndex` (পাবলিক) থেকে নাম পড়ে; না পেলে `''`।
 */
export async function resolvePublicSchoolName(schoolId) {
  const id = String(schoolId ?? '').trim();
  if (!id) return '';
  try {
    const pointer = asRecord(await safeRead(getSchoolLocatorPath(id), null));
    if (!pointer?.divisionId || !pointer?.districtId || !pointer?.upazilaId) return '';
    const entry = asRecord(await safeRead(
      getSchoolIndexEntryPath(pointer.divisionId, pointer.districtId, pointer.upazilaId, id),
      null,
    ));
    return cleanText(entry.name);
  } catch {
    return '';
  }
}
