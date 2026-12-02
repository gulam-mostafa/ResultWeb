import { cleanForCloud, safeRemove, safeSubscribe, safeWrite } from './dbFallback.js';
import { dbPaths, normalizeSessionYear } from './dbPaths.js';

/**
 * বাড়ির কাজ (homework)।
 *
 * পথ: `sessions/{year}/homework/{classId}/{homeworkId}` — এক বছরের এক শ্রেণির
 * বাড়ির কাজ এক জায়গায় থাকে, তাই পরে শিক্ষার্থীর প্রোফাইল থেকে পড়া সহজ।
 *
 * রেকর্ড: `{ id, subjectId, title, body, dueDate, givenAt, givenBy: { uid, name } }`
 * - শুধু টেক্সট (শিরোনাম + বিবরণ) — কোনো ফাইল/ছবি নয়।
 * - শিক্ষার্থীর প্রোফাইলে দেখানো হবে পরে, ছাত্র-প্রোফাইলের কাজের সময়।
 */

/** বাড়ির কাজের তালিকা — নতুনটা আগে। */
export function normalizeHomework(input) {
  const rows = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return Object.entries(rows)
    .map(([id, row]) => ({
      id,
      subjectId: row?.subjectId || '',
      title: String(row?.title ?? '').trim(),
      body: String(row?.body ?? '').trim(),
      dueDate: row?.dueDate || '',
      givenAt: row?.givenAt || '',
      givenBy: row?.givenBy ?? null,
    }))
    .filter((row) => row.title)
    .sort((a, b) => String(b.givenAt || '').localeCompare(String(a.givenAt || '')));
}

export function subscribeClassHomework(schoolRef, year, classId, callback, onStatus) {
  if (!schoolRef || !year || !classId) {
    callback([]);
    return () => {};
  }
  return safeSubscribe(
    dbPaths.yearHomeworkClass(schoolRef, normalizeSessionYear(year), classId),
    (value) => callback(normalizeHomework(value)),
    [],
    onStatus,
  );
}

export async function saveHomework(schoolRef, year, classId, homework, actor = null) {
  if (!schoolRef || !year || !classId || !String(homework?.title ?? '').trim()) return { synced: false };
  const id = homework.id || `hw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const now = new Date().toISOString();
  const record = cleanForCloud({
    id,
    subjectId: homework.subjectId || '',
    title: String(homework.title).trim(),
    body: String(homework.body ?? '').trim(),
    dueDate: homework.dueDate || '',
    givenAt: homework.givenAt || now,
    updatedAt: now,
    givenBy: homework.givenBy ?? (actor ? { uid: actor.uid, name: actor.name || '' } : null),
  });
  const result = await safeWrite(dbPaths.yearHomeworkEntry(schoolRef, normalizeSessionYear(year), classId, id), record);
  return { ...result, id };
}

export async function deleteHomework(schoolRef, year, classId, homeworkId) {
  if (!schoolRef || !year || !classId || !homeworkId) return { synced: false };
  return safeRemove(dbPaths.yearHomeworkEntry(schoolRef, normalizeSessionYear(year), classId, homeworkId));
}
