import { MEMBER_STATUS, ROLES } from '../../utils/constants.js';
import { isFullAdminMember } from '../../utils/adminTier.js';

/**
 * শিক্ষকের শ্রেণি-শাখা-বিষয় দায়িত্ব (assignment)।
 *
 * সদস্য-রেকর্ডে (`.../schools/{schoolId}/teachers/{uid}`) এই আকারে থাকে:
 *   assignments: { [classId]: { [sectionId]: [subjectId, ...] } }
 * যেমন: { 'class-5': { 'ক': ['bangla', 'math'], 'খ': ['bangla'] } }
 * - একই বিষয় আলাদা শাখায় আলাদা দায়িত্ব (৫ম-ক-র বাংলা আর ৫ম-খ-র বাংলা
 *   দুটো আলাদা এন্ট্রি)।
 * - `'all'` শাখা মানে ওই শ্রেণির সব শাখা (এক ক্লিকে সব শাখা বাছা)।
 *
 * পুরনো আকার (`{ [classId]: [subjectId, ...] }`) পড়লে সেটা `'all'`-এ
 * বদলে নেওয়া হয় — আগের সেভ করা দায়িত্ব হারায় না।
 *
 * নিয়ম:
 * - ওয়েবসাইটের সুপার অ্যাডমিন / সুপার কো-অ্যাডমিন (মালিক হিসেবে অন্য
 *   বিদ্যালয়ে ঢুকলেও) এবং বিদ্যালয়ের অ্যাডমিন (প্রতিষ্ঠাতাসহ) সব
 *   শ্রেণি/শাখা/বিষয়ে লিখতে পারে (প্রধান শিক্ষকের এটা দরকার হয়)।
 *   বিদ্যালয়ের ভেতরে আলাদা কো-অ্যাডমিন স্তর নেই।
 * - সাধারণ অনুমোদিত শিক্ষক শুধু নিজের দায়িত্বের (class, section, subject)-এই
 *   রেজাল্ট লিখতে পারে; বাকি বিষয়/শাখার ঘর তার কাছে লক থাকে।
 * - দায়িত্ব শিক্ষক নিজে সেভ করে রাখে; যেকোনো সময় বাড়ানো-কমানো যায়।
 */

/** বিদ্যালয়ের শাখাগুলো (ক/খ/গ)। */
export const SECTION_IDS = Object.freeze(['ক', 'খ', 'গ']);

/** "সব শাখা"-র কি — এই শাখায় থাকা বিষয় সব শাখায় প্রযোজ্য। */
export const ALL_SECTIONS = 'all';

/** assignments-কে পরিষ্কার `{ classId: { sectionId: [subjectId, ...] } }` আকারে ফেরায়। */
export function normalizeAssignments(input) {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  Object.entries(input).forEach(([classId, value]) => {
    const key = String(classId ?? '').trim();
    if (!key) return;
    // পুরনো আকার: `{ classId: [subjectId, ...] }` ➔ `{ classId: { all: [...] } }`
    if (Array.isArray(value)) {
      const list = value.map((subject) => String(subject ?? '').trim()).filter(Boolean);
      if (list.length) out[key] = { [ALL_SECTIONS]: [...new Set(list)] };
      return;
    }
    if (!value || typeof value !== 'object') return;
    const sections = {};
    Object.entries(value).forEach(([sectionId, subjects]) => {
      const sectionKey = String(sectionId ?? '').trim();
      if (!sectionKey) return;
      const list = (Array.isArray(subjects) ? subjects : [])
        .map((subject) => String(subject ?? '').trim())
        .filter(Boolean);
      if (list.length) sections[sectionKey] = [...new Set(list)];
    });
    if (Object.keys(sections).length) out[key] = sections;
  });
  return out;
}

/** একজন শিক্ষকের কোনো শ্রেণিতে কোন কোন বিষয়ের দায়িত্ব আছে। */
export function assignedSubjects(assignments, classId, sectionId = null) {
  if (!classId) return [];
  const normalized = normalizeAssignments(assignments);
  const entry = normalized[String(classId).trim()] ?? {};
  if (sectionId) {
    const section = String(sectionId).trim();
    return [...new Set([...(entry[section] ?? []), ...(entry[ALL_SECTIONS] ?? [])])];
  }
  return [...new Set(Object.values(entry).flat())];
}

/** একজন শিক্ষকের কোনো শ্রেণিতে কোন কোন শাখার দায়িত্ব আছে (`['all']` = সব শাখা)। */
export function assignedSections(assignments, classId) {
  if (!classId) return [];
  const normalized = normalizeAssignments(assignments);
  return Object.keys(normalized[String(classId).trim()] ?? {});
}

/** এই শিক্ষকের এই (শ্রেণি, শাখা, বিষয়ে) দায়িত্ব আছে কি না। */
export function hasAssignment(assignments, classId, sectionId, subjectId) {
  if (!classId || !subjectId) return false;
  return assignedSubjects(assignments, classId, sectionId).includes(String(subjectId));
}

/** ওয়েবসাইট-পর্যায়ের ভূমিকা: সুপার অ্যাডমিন / সুপার কো-অ্যাডমিন (মালিক-দর্শনসহ)। */
const isPlatformLevelUser = (user) => user?.role === ROLES.SUPER_ADMIN
  || user?.isSuperAdmin === true
  || user?.isSuperCoAdmin === true
  || user?.isPlatformAdmin === true
  || user?.isOwnerViewing === true;

/** এই শিক্ষকের এই শ্রেণির এই বিষয়ে রেজাল্ট লেখার অধিকার আছে কি না। */
export function canTeacherEditSubject(user, classId, subjectId, sectionId = null) {
  if (!user || !classId || !subjectId) return false;
  if (isPlatformLevelUser(user)) return true;
  if (user?.isFounder || user?.isAdmin) return true;
  if (user?.status && user.status !== MEMBER_STATUS.APPROVED) return false;
  // বিদ্যালয়ের অ্যাডমিন (canApprove-সহ) — সব শ্রেণি/শাখা/বিষয়ে লিখতে পারেন।
  if (isFullAdminMember(user)) return true;
  return assignedSubjects(user?.assignments, classId, sectionId).includes(String(subjectId));
}

/** শিক্ষকের দায়িত্ব আছে এমন শ্রেণিগুলো (অ্যাডমিন হলে সব শ্রেণি ফাঁকা নয় — [] নয়, null)। */
export function assignedClassIds(user) {
  if (!user) return [];
  if (isPlatformLevelUser(user) || user?.isFounder || user?.isAdmin) return null;
  if (user?.status && user.status !== MEMBER_STATUS.APPROVED) return [];
  if (isFullAdminMember(user)) return null;
  return Object.keys(normalizeAssignments(user?.assignments));
}
