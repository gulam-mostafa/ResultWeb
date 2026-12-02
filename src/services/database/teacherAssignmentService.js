import { MEMBER_STATUS, ROLES } from '../../utils/constants.js';

/**
 * শিক্ষকের শ্রেণি-বিষয় দায়িত্ব (assignment)।
 *
 * সদস্য-রেকর্ডে (`.../schools/{schoolId}/teachers/{uid}`) এই আকারে থাকে:
 *   assignments: { [classId]: [subjectId, ...] }
 * যেমন: { 'class-5': ['bangla', 'math'], 'class-4': ['english'] }
 *
 * নিয়ম:
 * - সুপার অ্যাডমিন, প্রতিষ্ঠাতা অ্যাডমিন ও কো-অ্যাডমিন সব বিষয়ে লিখতে পারে
 *   (প্রধান শিক্ষকের এটা দরকার হয়)।
 * - সাধারণ অনুমোদিত শিক্ষক শুধু নিজের দায়িত্বের (class, subject)-এই
 *   রেজাল্ট লিখতে পারে; বাকি বিষয়ের ঘর তার কাছে লক থাকে।
 * - দায়িত্ব শিক্ষক নিজে সেভ করে রাখে; যেকোনো সময় বাড়ানো-কমানো যায়।
 *   অ্যাডমিনও অন্য শিক্ষকের দায়িত্ব বদলাতে পারে।
 */

/** assignments-কে পরিষ্কার `{ classId: [subjectId, ...] }` আকারে ফেরায়। */
export function normalizeAssignments(input) {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  Object.entries(input).forEach(([classId, subjects]) => {
    const key = String(classId ?? '').trim();
    if (!key) return;
    const list = (Array.isArray(subjects) ? subjects : [])
      .map((subject) => String(subject ?? '').trim())
      .filter(Boolean);
    if (list.length) out[key] = [...new Set(list)];
  });
  return out;
}

/** একজন শিক্ষকের কোনো শ্রেণিতে কোন কোন বিষয়ের দায়িত্ব আছে। */
export function assignedSubjects(assignments, classId) {
  if (!classId) return [];
  const normalized = normalizeAssignments(assignments);
  return normalized[String(classId).trim()] ?? [];
}

/** এই শিক্ষকের এই শ্রেণির এই বিষয়ে রেজাল্ট লেখার অধিকার আছে কি না। */
export function canTeacherEditSubject(user, classId, subjectId) {
  if (!user || !classId || !subjectId) return false;
  if (user?.role === ROLES.SUPER_ADMIN || user?.isSuperAdmin) return true;
  if (user?.isFounder || user?.isAdmin) return true;
  if (user?.status && user.status !== MEMBER_STATUS.APPROVED) return false;
  return assignedSubjects(user?.assignments, classId).includes(String(subjectId));
}

/** শিক্ষকের দায়িত্ব আছে এমন শ্রেণিগুলো (অ্যাডমিন হলে সব শ্রেণি ফাঁকা নয় — [] নয়, null)। */
export function assignedClassIds(user) {
  if (!user) return [];
  if (user?.role === ROLES.SUPER_ADMIN || user?.isSuperAdmin || user?.isFounder || user?.isAdmin) return null;
  return Object.keys(normalizeAssignments(user?.assignments));
}
