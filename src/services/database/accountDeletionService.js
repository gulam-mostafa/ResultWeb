/**
 * নিজের অ্যাকাউন্ট সম্পূর্ণ মুছে ফেলা — ডাটাবেসের অংশ (Firebase Auth নয়)।
 *
 * ক্রমটি গুরুত্বপূর্ণ:
 * ১. একমাত্র অ্যাডমিনের পরীক্ষা — কোনো বিদ্যালয়ে একমাত্র অ্যাডমিন হলে
 *    দায়িত্ব হস্তান্তর ছাড়া ডিলিট করা যাবে না।
 * ২. দায়িত্ব হস্তান্তর (বর্তমান বিদ্যালয়েই, চাইলে) — শ্রেণি-বিষয় ও
 *    প্রয়োজনে অ্যাডমিনের দায়িত্ব নতুন শিক্ষকের কাছে যায়।
 * ৩. সংরক্ষণাগার — `deletedUsers/{uid}`-এ সব তথ্য জমা হয় (নাম, ইমেইল,
 *    মোবাইল, পদবি, প্রতিটি বিদ্যালয়ের সদস্য-রেকর্ড, users পয়েন্টার)।
 *    মূল জায়গা থেকে মোছার আগেই এটি লিখতে হয়।
 * ৪. মূল জায়গা থেকে মোছা — প্রতিটি বিদ্যালয়ের সদস্য-রেকর্ড + `users/{uid}`।
 *    শিক্ষার্থীদের নম্বর, উপস্থিতি, বাড়ির কাজ ছোঁয়া হয় না — সেগুলো
 *    বিদ্যালয়ের ডাটা, শিক্ষকের নয়।
 * ৫. Firebase Auth থেকে সাইন-ইন অ্যাকাউন্ট মোছা — এটি এখানে নয়,
 *    `firebaseAuthService.deleteFirebaseAccount()` দিয়ে AuthContext-এ হয়,
 *    ডাটাবেসের কাজ শেষ হওয়ার পরে (অ্যাকাউন্ট মুছে গেলে লেখার অনুমতি থাকে না)।
 *
 * পরে একই ইমেইল/ফোনে নতুন অ্যাকাউন্ট খোলা যায় — পুরনো ডাটার সঙ্গে কোনো
 * সম্পর্ক থাকে না; পুরনো ডাটা শুধু সংরক্ষণাগারে থাকে, অ্যাডমিন শুধু পড়তে পারে।
 */
import { cleanForCloud, safeRead, safeRemove, safeWrite } from './dbFallback.js';
import { dbPaths } from './dbPaths.js';
import {
  isSoleAdmin,
  listMemberSchools,
  readMember,
  removeTeacherRecord,
  transferAssignments,
} from './memberService.js';

export async function archiveAndRemoveAccount({ uid, replacementUid = null, currentSchoolId = null, transferAdmin = false } = {}) {
  if (!uid) return { ok: false, reason: 'missing' };
  const schools = await listMemberSchools(uid);
  const pointer = await safeRead(dbPaths.user(uid), null);
  const records = {};
  for (const school of schools) {
    const member = await readMember(school.schoolId, uid);
    if (member) records[school.schoolId] = member;
  }

  // একমাত্র অ্যাডমিনের বিদ্যালয় — বদলি ছাড়া ডিলিট করা যাবে না।
  for (const school of schools) {
    if (school.status !== 'approved') continue;
    const sole = await isSoleAdmin(school.schoolId, uid);
    const covered = school.schoolId === currentSchoolId && replacementUid && transferAdmin;
    if (sole && !covered) {
      return { ok: false, reason: 'sole-admin', schoolId: school.schoolId, schoolName: school.name || school.schoolId };
    }
  }

  // দায়িত্ব হস্তান্তর (বর্তমান বিদ্যালয়েই) — চাইলে।
  let transferred = null;
  if (replacementUid && currentSchoolId) {
    const result = await transferAssignments(currentSchoolId, uid, replacementUid, { uid }, { includeAdmin: Boolean(transferAdmin) });
    if (!result?.ok) return { ok: false, reason: 'transfer-failed', detail: result?.reason || '' };
    transferred = { schoolId: currentSchoolId, toUid: replacementUid, adminTransferred: Boolean(result.adminTransferred) };
  }

  // সংরক্ষণাগার — মূল জায়গা থেকে মোছার আগেই লিখতে হবে।
  const first = Object.values(records)[0] ?? {};
  const archive = cleanForCloud({
    uid,
    name: pointer?.name || first.name || '',
    email: pointer?.email || first.email || '',
    phone: first.phone || '',
    designation: first.designation || '',
    deletedAt: new Date().toISOString(),
    deletedBy: uid,
    reason: 'resigned',
    transferredTo: replacementUid || null,
    transferred,
    schools: records,
    user: pointer || null,
  });
  const archived = await safeWrite(dbPaths.deletedUser(uid), archive);
  if (archived?.synced === false) return { ok: false, reason: 'archive-failed' };

  // মূল জায়গা থেকে মুছে ফেলা — প্রতিটি বিদ্যালয়ের সদস্য-রেকর্ড + users পয়েন্টার।
  for (const school of schools) {
    await removeTeacherRecord(school.schoolId, uid, { uid });
  }
  await safeRemove(dbPaths.user(uid));
  return { ok: true, archived: true, schools: schools.map((school) => school.schoolId) };
}
