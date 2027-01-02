/**
 * adminService — অ্যাডমিন প্যানেলের (প্ল্যাটফর্ম মালিক) ডেটা স্তর।
 *
 * প্যানেল পুরো সিস্টেম দেখে, কিন্তু প্রতিটা বিদ্যালয়ের ভারী গাছ
 * (divisions/…/schools/{id}) একসাথে পড়া যায় না — তাই হালকা
 * denormalized নোড:
 *   adminSchools/{schoolId}            বিদ্যালয়ের সারসংক্ষেপ
 *   adminSearch/users/{uid}            ব্যবহারকারী খোঁজার সূচি
 *   smsCentralUsage/{yyyy-MM}/{id}     কেন্দ্রীয় SMS ব্যবহার (smsService লেখে)
 *   dashboardNotices/{id}              মালিকের বার্তা (সব ড্যাশবোর্ডে)
 *   platformOwnerBadges/{uid} = true   'ফাউন্ডার' ব্যাজের প্রকাশ্য চিহ্ন
 *   platformRoleLabels/{uid}           নামের পাশের সবুজ রোল-লেবেল
 *                                      ('super_admin'|'super_co_admin')
 * মূল সত্য সবসময় বিদ্যালয়ের নিজের গাছেই থাকে; এগুলো শুধু অনুলিপি।
 * backfillAdminData() অনুলিপি হালনাগাদ করে — কখনো কিছু মোছে না।
 *
 * ভূমিকা: ওয়েবসাইট-পর্যায়ে সুপার অ্যাডমিন (platformAdmins/{uid} বা
 * role 'super_admin') ও সুপার কো-অ্যাডমিন (platformCoAdmins/{uid});
 * ফাউন্ডার = platformOwnerBadges-এ থাকা uid (শুধু ব্যাজ)। বিদ্যালয়ের
 * ভেতরে স্তর নেই — স্কুল অ্যাডমিন (isFounder || isAdmin || canApprove)
 * আর সাধারণ শিক্ষক; পুরনো adminLevel ফিল্ড উপেক্ষা করা হয়।
 */
import {
  cleanForCloud, safeMultiPathUpdate, safeRead, safeRemove, safeSubscribe,
  safeUpdate, safeWrite,
} from './dbFallback.js';
import {
  computeConsolidatedResult, computeTermResultForConfig,
} from '../../utils/resultEngine.js';
import { normalizeResultConfig } from '../../utils/resultConfig.js';
import {
  dbPaths, getSchoolBasePath, normalizeLocation, normalizeSessionYear,
  rememberSchoolLocation,
} from './dbPaths.js';
import * as memberService from './memberService.js';

export const PAGE_SIZE = 100;
const STALE_MS = 24 * 60 * 60 * 1000;
const BACKFILL_CONCURRENCY = 4;

const asRecord = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const asRows = (value) => (Array.isArray(value)
  ? value.filter((row) => row && typeof row === 'object')
  : Object.entries(asRecord(value)).map(([key, row]) => ({ ...(asRecord(row)), _key: key })));
const nowISO = () => new Date().toISOString();
const text = (value) => String(value ?? '').trim();

const BANGLA_DIGITS = { '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4', '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9' };
/** বাংলা সংখ্যা → ইংরেজি সংখ্যা (খোঁজার মিলের জন্য)। */
export const toEnglishDigits = (value) => String(value ?? '').replace(/[০-৯]/g, (d) => BANGLA_DIGITS[d] ?? d);
const digitsOnly = (value) => toEnglishDigits(value).replace(/\D/g, '');
const searchText = (value) => toEnglishDigits(value).toLowerCase();

/** শিক্ষক রেকর্ডটি স্কুল অ্যাডমিনের কি না (adminLevel উপেক্ষিত)। */
export function isSchoolAdminRecord(member) {
  const record = asRecord(member);
  return record.isFounder === true || record.isAdmin === true
    || record.canApprove === true;
}
/** অনুমোদিত, অমোছা স্কুল অ্যাডমিন রেকর্ড কি না (একমাত্র-অ্যাডমিন রক্ষায়)। */
export const isFullAdminRecord = (member) => isSchoolAdminRecord(member)
  && asRecord(member).status === 'approved' && asRecord(member).isDeleted !== true;

/* ------------------------------------------------------------------ *
 * Pure helpers (node দিয়ে সরাসরি পরীক্ষা করা যায়)
 * ------------------------------------------------------------------ */

const schoolName = (row) => text(row?.name || row?.schoolName);
const createdTime = (row) => Date.parse(row?.createdAt || row?.updatedAt || '') || 0;
const byNameBn = (a, b) => schoolName(a).localeCompare(schoolName(b), 'bn');

/**
 * বিদ্যালয় সাজানো। sort: 'newest' | 'oldest' | 'division' |
 * 'teacher' | 'student' | 'result' (resultMetric বেশি আগে, ফলাফলহীন শেষে)।
 */
export function sortSchools(rows, sort = 'newest') {
  const list = [...asRows(rows)];
  const num = (row, key) => Number(row?.[key]) || 0;
  switch (sort) {
    case 'oldest':
      return list.sort((a, b) => createdTime(a) - createdTime(b) || byNameBn(a, b));
    case 'division':
      return list.sort((a, b) => text(a.divisionName || a.divisionId).localeCompare(text(b.divisionName || b.divisionId), 'bn')
        || text(a.districtName || a.districtId).localeCompare(text(b.districtName || b.districtId), 'bn')
        || text(a.upazilaName || a.upazilaId).localeCompare(text(b.upazilaName || b.upazilaId), 'bn')
        || byNameBn(a, b));
    case 'teacher':
      return list.sort((a, b) => num(b, 'teacherCount') - num(a, 'teacherCount') || byNameBn(a, b));
    case 'student':
      return list.sort((a, b) => num(b, 'studentCount') - num(a, 'studentCount') || byNameBn(a, b));
    case 'result':
      return list.sort((a, b) => {
        const am = a.resultMetric === null || a.resultMetric === undefined ? null : Number(a.resultMetric);
        const bm = b.resultMetric === null || b.resultMetric === undefined ? null : Number(b.resultMetric);
        if (am === null && bm === null) return byNameBn(a, b);
        if (am === null) return 1;
        if (bm === null) return -1;
        return bm - am || byNameBn(a, b);
      });
    case 'newest':
    default:
      return list.sort((a, b) => createdTime(b) - createdTime(a) || byNameBn(a, b));
  }
}

/** নাম / EMIS / প্রধান শিক্ষক / এলাকা দিয়ে খোঁজা + বিভাগ-জেলা-উপজেলা ফিল্টার। */
export function filterSchools(rows, { query = '', divisionId = '', districtId = '', upazilaId = '' } = {}) {
  const q = searchText(query).trim();
  const qDigits = digitsOnly(query);
  return asRows(rows).filter((row) => {
    if (divisionId && row.divisionId !== divisionId) return false;
    if (districtId && row.districtId !== districtId) return false;
    if (upazilaId && row.upazilaId !== upazilaId) return false;
    if (!q) return true;
    const haystack = searchText([
      schoolName(row), row.headTeacher, row.divisionName, row.districtName, row.upazilaName,
    ].filter(Boolean).join(' '));
    if (haystack.includes(q)) return true;
    return Boolean(qDigits && digitsOnly(row.emisCode).includes(qDigits));
  });
}

/** ১০০/পৃষ্ঠা ভাগ করা। page ১ থেকে শুরু, সীমার বাইরে গেলে কাছের বৈধ পৃষ্ঠা। */
export function paginateSchools(rows, page = 1, pageSize = PAGE_SIZE) {
  const list = asRows(rows);
  const size = Math.max(1, Number(pageSize) || PAGE_SIZE);
  const pageCount = Math.max(1, Math.ceil(list.length / size));
  const current = Math.min(pageCount, Math.max(1, Number(page) || 1));
  return {
    rows: list.slice((current - 1) * size, current * size),
    page: current, pageCount, total: list.length, pageSize: size,
  };
}

/** নাম / ইমেইল / ফোন (বাংলা সংখ্যাসহ) / বিদ্যালয়ের নাম দিয়ে ব্যবহারকারী খোঁজা। */
export function searchUsers(users, query = '') {
  const list = asRows(users).map((row) => ({ ...row, uid: row.uid || row._key || '' }));
  const q = searchText(query).trim();
  const sorted = list.sort((a, b) => text(a.name).localeCompare(text(b.name), 'bn'));
  if (!q) return sorted;
  const qDigits = digitsOnly(query);
  return sorted.filter((user) => {
    const schoolNames = Object.values(asRecord(user.schools)).map((s) => asRecord(s).name).join(' ');
    if (searchText([user.name, user.email, schoolNames].filter(Boolean).join(' ')).includes(q)) return true;
    return Boolean(qDigits && (digitsOnly(user.phone).includes(qDigits)
      || digitsOnly(user.phoneDigits).includes(qDigits)));
  });
}

const resultRowOf = (row) => {
  const record = asRecord(row);
  return asRecord(record.result && typeof record.result === 'object' ? record.result : record);
};

/** সংরক্ষিত শ্রেণি-কী ('class-5') → অ্যাপের শ্রেণি-আইডি ('c5')। */
const APP_CLASS_ID = {
  'pre-primary': 'pre', 'class-1': 'c1', 'class-2': 'c2',
  'class-3': 'c3', 'class-4': 'c4', 'class-5': 'c5',
};
const appClassIdOf = (classId) => APP_CLASS_ID[classId] ?? classId;

/** সংখ্যা বা null — বাংলা সংখ্যার লেখাও ধরা হয়। */
const markNumber = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Number(toEnglishDigits(value));
  return Number.isFinite(numeric) ? numeric : null;
};

/**
 * এক বিষয়ের সংরক্ষিত নম্বর → resultEngine-এর flat আকারে বসানো
 * (`{subjectId:{term:total}, 'subjectId:formative':{term:f}, …}`)।
 * নিয়ম resultService.normalizeSubjectMark-এরই: স্পষ্ট total-ই কর্তৃপক্ষ;
 * পুরনো aggregate আকারে (formative === summative, total নেই) নম্বরটা
 * একবারই — দুই উপাদানে বসালে দ্বিগুণ হয়ে যেত।
 */
const putSubjectMark = (marks, subjectId, entry, termId) => {
  const record = asRecord(entry);
  const formative = markNumber(record.formative ?? record.formativeMark);
  const summative = markNumber(record.summative ?? record.summativeMark);
  let total = markNumber(record.total);
  const bare = typeof entry === 'number' || typeof entry === 'string'
    ? markNumber(entry)
    : markNumber(record.mark ?? record.value);
  if (total === null && bare !== null && formative === null && summative === null) total = bare;
  const legacyAggregate = total === null && formative !== null && summative !== null
    && formative === summative;
  if (legacyAggregate) total = formative;
  if (total === null && (formative !== null || summative !== null)) {
    total = (formative ?? 0) + (summative ?? 0);
  }
  if (total === null && formative === null && summative === null) return false;
  marks[subjectId] = { ...(marks[subjectId] ?? {}), [termId]: total };
  if (!legacyAggregate && (formative !== null || summative !== null)) {
    marks[`${subjectId}:formative`] = {
      ...(marks[`${subjectId}:formative`] ?? {}), [termId]: formative,
    };
    marks[`${subjectId}:summative`] = {
      ...(marks[`${subjectId}:summative`] ?? {}), [termId]: summative,
    };
  }
  return true;
};

/** এক টার্মের সংরক্ষিত রো → flat marks-এ মেশানো; নম্বর থাকলে true। */
const putTermRow = (marks, row, termId) => {
  const record = resultRowOf(row);
  const subjects = Object.keys(asRecord(record.subjects)).length
    ? asRecord(record.subjects)
    : asRecord(record.marks);
  let hasMark = false;
  Object.entries(subjects).forEach(([subjectId, entry]) => {
    if (putSubjectMark(marks, subjectId, entry, termId)) hasMark = true;
  });
  return hasMark;
};

/**
 * এক শ্রেণির কার্যকর config: সংরক্ষিত resultConfig (canonical বা অ্যাপ
 * কীতে) normalize করে, আর সংরক্ষিত নম্বরে থাকা কিন্তু config-এ না থাকা
 * বিষয় (যেমন নিজের যোগ করা বিষয়, config হারালে) যোগ করে — নইলে ওই
 * বিষয়ের নম্বর GPA থেকে বাদ পড়ত।
 */
const configForClass = (configTree, classId, storedSubjectIds) => {
  const tree = asRecord(configTree);
  const raw = tree[classId] ?? tree[appClassIdOf(classId)] ?? null;
  const config = normalizeResultConfig(raw, appClassIdOf(classId));
  const known = new Set(config.subjects.map((subject) => subject.id));
  const extras = [...storedSubjectIds]
    .filter((subjectId) => subjectId && !known.has(subjectId))
    .map((subjectId) => ({
      id: subjectId, name: subjectId, split: true,
      formativeFull: 30, summativeFull: 70, fullMarks: 100,
    }));
  return extras.length ? { ...config, subjects: [...config.subjects, ...extras] } : config;
};

/**
 * ফলাফলের মাপকাঠি: সর্বশেষ বার্ষিক ফলাফলের গড় GPA।
 * resultsTree আকার: sessions/{year}/results = {classId:{term:{studentId:row}}}
 * অথবা বছরসহ {year:{classId:{term:{…}}}} (সর্বশেষ বছর নেওয়া হয়)।
 * resultConfigTree: sessions/{year}/meta/resultConfig ({classId:config})।
 *
 * প্রতি শিক্ষার্থীর GPA:
 *  ১. বার্ষিক রো-তে সংরক্ষিত gpa থাকলে সেটাই (আগের আচরণ);
 *  ২. নইলে বিষয়ভিত্তিক নম্বর থেকে হিসাব — Excel import শুধু subjects
 *     লেখে, gpa/grade লেখে না, তাই এটাই আসল পথ। ১ম/২য় প্রান্তিকের
 *     নম্বরও থাকলে ওজনযুক্ত বার্ষিক ফলাফল (consolidated), শুধু
 *     বার্ষিক টার্ম থাকলে ওই টার্মেরই GPA।
 * GPA একটাও না মিললে পাসের হার (grade থেকে) — metric ০–৫ মাপে,
 * label-এ আসল শতাংশ। ফলাফলই না থাকলে {metric:null,label:''}।
 */
export function computeResultMetric(resultsTree, resultConfigTree = null) {
  let tree = asRecord(resultsTree);
  const yearKeys = Object.keys(tree).filter((key) => /^\d{4}$/.test(key)).sort();
  if (yearKeys.length) {
    // সর্বশেষ বছর থেকে পেছনে — যেই বছরে বার্ষিক ফল আছে সেটাই।
    for (let i = yearKeys.length - 1; i >= 0; i -= 1) {
      const metric = computeResultMetric(tree[yearKeys[i]], resultConfigTree);
      if (metric.metric !== null) return metric;
    }
    return { metric: null, label: '' };
  }
  const gpas = [];
  const graded = [];
  Object.entries(tree).forEach(([classId, classNode]) => {
    const terms = asRecord(classNode);
    const annualNode = { ...asRecord(terms.annual), ...asRecord(terms.final) };
    const studentIds = new Set([
      ...Object.keys(asRecord(terms.term1)),
      ...Object.keys(asRecord(terms.term2)),
      ...Object.keys(annualNode),
    ]);
    if (!studentIds.size) return;
    const storedSubjectIds = new Set();
    [terms.term1, terms.term2, annualNode].forEach((termNode) => {
      Object.values(asRecord(termNode)).forEach((row) => {
        const record = resultRowOf(row);
        Object.keys(asRecord(record.subjects)).forEach((id) => storedSubjectIds.add(id));
        Object.keys(asRecord(record.marks)).forEach((id) => storedSubjectIds.add(id));
      });
    });
    const config = configForClass(resultConfigTree, classId, storedSubjectIds);
    studentIds.forEach((studentId) => {
      const annualRow = resultRowOf(annualNode[studentId]);
      const storedGpa = markNumber(annualRow.gpa);
      if (storedGpa !== null) { gpas.push(storedGpa); return; }
      const marks = {};
      const hasTerm1 = putTermRow(marks, asRecord(terms.term1)[studentId], 'term1');
      const hasTerm2 = putTermRow(marks, asRecord(terms.term2)[studentId], 'term2');
      const hasAnnual = putTermRow(marks, annualNode[studentId], 'annual');
      if (hasAnnual) {
        const result = (hasTerm1 || hasTerm2)
          ? computeConsolidatedResult(marks, config)
          : computeTermResultForConfig(marks, config, 'annual');
        if (result.hasAnyMark && result.gpa !== null && Number.isFinite(result.gpa)) {
          gpas.push(result.gpa);
          return;
        }
      }
      if (text(annualRow.grade)) graded.push(annualRow);
    });
  });
  if (gpas.length) {
    const metric = Math.round((gpas.reduce((sum, gpa) => sum + gpa, 0) / gpas.length) * 100) / 100;
    return { metric, label: `গড় GPA ${metric.toFixed(2)}` };
  }
  if (graded.length) {
    const passed = graded.filter((row) => text(row.grade).toUpperCase() !== 'F').length;
    const rate = Math.round((passed / graded.length) * 100);
    return { metric: Math.round((rate / 100) * 5 * 100) / 100, label: `পাসের হার ${rate}%` };
  }
  return { metric: null, label: '' };
}

/**
 * সারসংক্ষেপ আবার হিসাব করা দরকার কি না। শুধু বয়স নয় — stale চিহ্ন
 * বা সংখ্যা (শিক্ষক/শিক্ষার্থী) অনুপস্থিত থাকলেও due: নইলে সংখ্যাহীন
 * stub সারসংক্ষেপ (fresh updatedAt) চিরকাল ০/০ দেখাত।
 * `updatedAt` শুধু backfill-ই বসায়; stale/basics লেখা তা ছোঁয় না।
 */
export function isSummaryDue(summary, force = false, now = Date.now()) {
  if (force) return true;
  const prev = asRecord(summary);
  if (prev.summaryStale === true) return true;
  if (prev.studentCount === undefined || prev.studentCount === null) return true;
  if (prev.teacherCount === undefined || prev.teacherCount === null) return true;
  const updated = Date.parse(prev.updatedAt || '') || 0;
  return !updated || now - updated > STALE_MS;
}

/**
 * বিদ্যালয়ের প্যানেল-সারসংক্ষেপ stale চিহ্নিত করা (শিক্ষক/শিক্ষার্থী/
 * ফলাফল বদলালে)। `updatedAt` ছোঁয়া হয় না — ওটা শুধু backfill-এর
 * হিসাবের সময়; নইলে stub সারসংক্ষেপ কখনো due হতো না।
 * Best-effort; কখনো throw করে না।
 */
export async function markAdminSchoolStale(schoolId) {
  const id = text(schoolId);
  if (!id) return { ok: false };
  try {
    const result = await safeUpdate(dbPaths.adminSchool(id), {
      schoolId: id,
      summaryStale: true,
      staleAt: nowISO(),
    });
    return { ok: result?.synced !== false };
  } catch {
    return { ok: false };
  }
}

/** ড্যাশবোর্ড বার্তা পরিষ্কার করা (id না থাকলে নতুন id)। */
export function normalizeNotice(input, actor = null, existing = null) {
  const record = asRecord(input);
  const prev = asRecord(existing);
  const now = nowISO();
  return cleanForCloud({
    id: text(record.id || prev.id) || `notice-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    title: text(record.title ?? prev.title),
    body: text(record.body ?? prev.body),
    link: text(record.link ?? prev.link),
    active: record.active !== undefined ? record.active === true : prev.active !== false,
    createdAt: prev.createdAt || record.createdAt || now,
    updatedAt: now,
    createdBy: prev.createdBy || record.createdBy || actor?.uid || '',
  });
}

/** সক্রিয় বার্তা আগে, তারপর নতুন আগে। */
export function sortNotices(notices) {
  return asRows(notices)
    .map((row) => ({ ...row, id: row.id || row._key || '' }))
    .sort((a, b) => Number(b.active === true) - Number(a.active === true)
      || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

/**
 * adminSearch বিদ্যালয়-এন্ট্রি পরিষ্কার করা: {name,status,isAdmin,isFounder}
 * (+ বাড়তি ফিল্ড যেমন আছে)। পুরনো adminLevel ফেলে দেওয়া হয়; isAdmin
 * না থাকলে পুরনো adminLevel 'admin' / isFounder থেকে ধরা হয়।
 */
const sanitizeSearchSchoolEntry = (entry) => {
  const record = { ...asRecord(entry) };
  const legacyAdmin = record.adminLevel === 'admin';
  delete record.adminLevel;
  record.isAdmin = record.isAdmin === true || record.isFounder === true
    || (record.isAdmin === undefined && legacyAdmin);
  record.isFounder = record.isFounder === true;
  return record;
};

/**
 * adminSearch/users/{uid} এন্ট্রি বানানো/মেশানো। schools:
 * {schoolId:{name,status,isAdmin,isFounder}} — আগের এন্ট্রির বিদ্যালয়
 * হারায় না, নতুন তথ্য উপরে বসে।
 */
export function buildAdminSearchEntry(input, existing = null) {
  const record = asRecord(input);
  const prev = asRecord(existing);
  const schools = {};
  Object.entries(asRecord(prev.schools)).forEach(([schoolId, entry]) => {
    schools[schoolId] = sanitizeSearchSchoolEntry(entry);
  });
  Object.entries(asRecord(record.schools)).forEach(([schoolId, entry]) => {
    schools[schoolId] = sanitizeSearchSchoolEntry({
      ...asRecord(schools[schoolId]), ...asRecord(entry),
    });
  });
  const phone = text(record.phone || prev.phone);
  return cleanForCloud({
    uid: text(record.uid || prev.uid),
    name: text(record.name || prev.name),
    email: text(record.email || prev.email),
    phone,
    phoneDigits: digitsOnly(phone),
    role: text(record.role || prev.role),
    schools,
    updatedAt: nowISO(),
  });
}

/** schoolIndex গাছ ({div:{dist:{upa:{schoolId:row}}}}) → সমতল সারি। */
export function flattenSchoolIndex(tree) {
  const rows = [];
  Object.entries(asRecord(tree)).forEach(([divisionId, districts]) => {
    Object.entries(asRecord(districts)).forEach(([districtId, upazilas]) => {
      Object.entries(asRecord(upazilas)).forEach(([upazilaId, schools]) => {
        Object.entries(asRecord(schools)).forEach(([schoolId, row]) => {
          const record = asRecord(row);
          if (!Object.keys(record).length || record.isDeleted) return;
          rows.push({
            ...record,
            schoolId: record.schoolId || record.id || schoolId,
            divisionId: record.divisionId || divisionId,
            districtId: record.districtId || districtId,
            upazilaId: record.upazilaId || upazilaId,
          });
        });
      });
    });
  });
  return rows;
}

/**
 * সূচির সারি + adminSchools সারসংক্ষেপ মেশানো — সারসংক্ষেপ জেতে,
 * সূচি ফাঁকা জায়গা (নাম/এলাকা/verified) পূরণ করে। মোছা বিদ্যালয় বাদ।
 */
export function mergeSchoolRows(indexRows, summaries) {
  const summaryById = new Map(asRows(summaries).map((row) => [row.schoolId || row.id || row._key, row]));
  const indexList = Array.isArray(indexRows) ? indexRows : flattenSchoolIndex(indexRows);
  const seen = new Set();
  const merged = [];
  indexList.forEach((row) => {
    const schoolId = row.schoolId || row.id;
    if (!schoolId || row.isDeleted) return;
    seen.add(schoolId);
    const summary = summaryById.get(schoolId) ?? {};
    merged.push(cleanForCloud({
      ...row, ...summary, schoolId,
      name: summary.name || row.name || '',
      divisionId: summary.divisionId || row.divisionId || '',
      districtId: summary.districtId || row.districtId || '',
      upazilaId: summary.upazilaId || row.upazilaId || '',
      verified: summary.verified !== undefined ? summary.verified : row.verified,
    }));
  });
  summaryById.forEach((summary, schoolId) => {
    if (!schoolId || seen.has(schoolId) || summary.isDeleted) return;
    merged.push(cleanForCloud({ ...summary, schoolId }));
  });
  return merged;
}

/** সারসংক্ষেপ ট্যাবের মোট হিসাব। usage = smsCentralUsage মাসের সারি/নোড। */
export function overviewTotals(schools, users, usage) {
  const schoolRows = asRows(schools);
  const usageRows = asRows(usage);
  const sum = (rows, key) => rows.reduce((total, row) => total + (Number(row?.[key]) || 0), 0);
  return {
    schoolCount: schoolRows.length,
    verifiedCount: schoolRows.filter((row) => row.verified).length,
    userCount: asRows(users).length,
    studentCount: sum(schoolRows, 'studentCount'),
    teacherCount: sum(schoolRows, 'teacherCount'),
    smsSent: sum(usageRows, 'sent'),
    smsFailed: sum(usageRows, 'failed'),
    smsSegments: sum(usageRows, 'segments'),
    smsCost: Math.round(sum(usageRows, 'cost') * 100) / 100,
  };
}

/* ------------------------------------------------------------------ *
 * Subscriptions
 * ------------------------------------------------------------------ */

/** সব বিদ্যালয় (সূচি + সারসংক্ষেপ মেশানো) লাইভ। */
export function subscribeAdminSchools(callback, onStatus) {
  let indexTree = {};
  let summaries = {};
  const emit = () => callback(mergeSchoolRows(flattenSchoolIndex(indexTree), summaries));
  const offIndex = safeSubscribe(dbPaths.schoolIndexAll(), (value) => { indexTree = asRecord(value); emit(); }, {}, onStatus);
  const offSummaries = safeSubscribe(dbPaths.adminSchools(), (value) => { summaries = asRecord(value); emit(); }, {}, onStatus);
  return () => { offIndex?.(); offSummaries?.(); };
}

/** adminSearch/users লাইভ — নাম অনুযায়ী সাজানো সারি। */
export function subscribeAdminUsers(callback, onStatus) {
  return safeSubscribe(dbPaths.adminSearchUsers(), (value) => callback(searchUsers(value, '')), {}, onStatus);
}

/** ড্যাশবোর্ড বার্তা লাইভ (activeOnly হলে শুধু সক্রিয়গুলো)। */
export function subscribeDashboardNotices(callback, { activeOnly = false } = {}, onStatus) {
  return safeSubscribe(dbPaths.dashboardNotices(), (value) => {
    const rows = sortNotices(value);
    callback(activeOnly ? rows.filter((row) => row.active === true) : rows);
  }, {}, onStatus);
}

export async function saveDashboardNotice(notice, actor = null) {
  const existing = notice?.id ? await safeRead(dbPaths.dashboardNotice(notice.id), null) : null;
  const row = normalizeNotice(notice, actor, existing);
  if (!row.title && !row.body) return { ok: false, reason: 'empty' };
  const result = await safeWrite(dbPaths.dashboardNotice(row.id), row);
  return { ok: result?.synced !== false, id: row.id, notice: row };
}

export async function deleteDashboardNotice(id) {
  if (!text(id)) return { ok: false };
  const result = await safeRemove(dbPaths.dashboardNotice(id));
  return { ok: result?.synced !== false };
}

/** এক মাসের কেন্দ্রীয় SMS ব্যবহার, বিদ্যালয়ওয়ারি সারি। */
export function subscribeCentralUsageMonth(month, callback, onStatus) {
  const key = text(month) || nowISO().slice(0, 7);
  return safeSubscribe(dbPaths.smsCentralUsageMonth(key), (value) => {
    callback(asRows(value).map((row) => ({
      schoolId: row.schoolId || row._key || '',
      sent: Number(row.sent) || 0,
      failed: Number(row.failed) || 0,
      segments: Number(row.segments) || 0,
      cost: Number(row.cost) || 0,
      updatedAt: row.updatedAt || '',
    })).sort((a, b) => b.segments - a.segments));
  }, {}, onStatus);
}

/* ------------------------------------------------------------------ *
 * বিদ্যালয়ের গাছ পড়া (backfill + ব্যবহারকারী কাজ)
 * ------------------------------------------------------------------ */

const schoolBaseOf = (school) => {
  const location = normalizeLocation(school ?? {});
  if (location) { rememberSchoolLocation(location); return getSchoolBasePath(location); }
  return '';
};
const teachersPathOf = (school) => {
  const base = schoolBaseOf(school);
  return base ? `${base}/teachers` : dbPaths.teachers(school?.schoolId || school?.id || '');
};
const schoolIdOfRow = (school) => text(school?.schoolId || school?.id);

/** এক বিদ্যালয়ের সব শিক্ষক রেকর্ড (মোছাগুলোসহ, uid সহ)। */
export async function loadSchoolTeachers(school) {
  const node = await safeRead(teachersPathOf(school), {});
  return Object.entries(asRecord(node)).map(([uid, row]) => ({ ...asRecord(row), uid: asRecord(row).uid || uid }));
}

const countStudentsNode = (node) => {
  let count = 0;
  const walk = (value, depth) => {
    Object.values(asRecord(value)).forEach((entry) => {
      const record = asRecord(entry);
      if (!Object.keys(record).length) return;
      const isRow = ['roll', 'status', 'studentMasterId', 'name', 'legacyId']
        .some((key) => record[key] !== undefined);
      if (isRow) { if (record.isDeleted !== true) count += 1; return; }
      if (depth < 3) walk(record, depth + 1);
    });
  };
  walk(node, 0);
  return count;
};

/**
 * পড়া ব্যর্থ/অনুপস্থিত বোঝার চিহ্ন: safeRead ব্যর্থ হলে cache বা এই
 * fallback ফেরত দেয় — আসল নোড থাকলে কখনো এই আকার আসে না। profile
 * পড়া না গেলে সারসংক্ষেপ লেখা হয় না (পুরনো সারসংক্ষেপ ০ দিয়ে
 * মুছে যাওয়া আটকাতে); teachers/students অনুপস্থিত অথচ আগের
 * সারসংক্ষেপে সংখ্যা থাকলেও একই রক্ষা।
 */
const READ_MISSING = Object.freeze({ __adminReadMissing: true });
const readMissing = (value) => value === READ_MISSING
  || asRecord(value).__adminReadMissing === true;

async function summarizeSchool(row, prevSummary = null) {
  const schoolId = schoolIdOfRow(row);
  const base = schoolBaseOf(row);
  if (!base) return null;
  const prev = asRecord(prevSummary);
  const [profile, teachersNode] = await Promise.all([
    safeRead(`${base}/profile`, READ_MISSING),
    safeRead(`${base}/teachers`, READ_MISSING),
  ]);
  if (readMissing(profile) || !Object.keys(asRecord(profile)).length) return null;
  if (readMissing(teachersNode) && Number(prev.teacherCount) > 0) return null;
  const profileRecord = asRecord(profile);
  const academicYear = normalizeSessionYear(
    profileRecord.activeYear ?? profileRecord.academicYear ?? row.academicYear,
    String(new Date().getFullYear()),
  );
  const [studentsNode, resultsNode, resultConfigNode] = await Promise.all([
    safeRead(`${base}/sessions/${academicYear}/students`, READ_MISSING),
    safeRead(`${base}/sessions/${academicYear}/results`, {}),
    safeRead(`${base}/sessions/${academicYear}/meta/resultConfig`, {}),
  ]);
  if (readMissing(studentsNode) && Number(prev.studentCount) > 0) return null;
  let metric = computeResultMetric(resultsNode, resultConfigNode);
  if (metric.metric === null) {
    const prevYear = String(Number(academicYear) - 1);
    const [prevResults, prevConfig] = await Promise.all([
      safeRead(`${base}/sessions/${prevYear}/results`, {}),
      safeRead(`${base}/sessions/${prevYear}/meta/resultConfig`, {}),
    ]);
    metric = computeResultMetric(prevResults, prevConfig);
  }
  const teachers = Object.entries(asRecord(teachersNode))
    .map(([uid, record]) => ({ ...asRecord(record), uid: asRecord(record).uid || uid }));
  const summary = cleanForCloud({
    schoolId,
    name: profileRecord.name || profileRecord.schoolName || row.name || '',
    divisionId: row.divisionId || profileRecord.divisionId || '',
    districtId: row.districtId || profileRecord.districtId || '',
    upazilaId: row.upazilaId || profileRecord.upazilaId || '',
    divisionName: row.divisionName || profileRecord.divisionName || '',
    districtName: row.districtName || profileRecord.districtName || '',
    upazilaName: row.upazilaName || profileRecord.upazilaName || '',
    emisCode: profileRecord.emisCode || row.emisCode || '',
    headTeacher: profileRecord.headTeacher || row.headTeacher || '',
    teacherCount: teachers.filter((t) => t.status === 'approved' && t.isDeleted !== true).length,
    studentCount: readMissing(studentsNode) ? 0 : countStudentsNode(studentsNode),
    resultMetric: metric.metric,
    resultLabel: metric.label,
    createdAt: profileRecord.createdAt || row.createdAt || '',
    verified: profileRecord.verified !== undefined ? Boolean(profileRecord.verified) : Boolean(row.verified),
    academicYear,
    summaryStale: false,
    staleAt: null,
    updatedAt: nowISO(),
  });
  return { summary, teachers };
}

/**
 * adminSchools + adminSearch হালনাগাদ (ফাউন্ডার ব্যাজ ছোঁয়া হয় না)।
 * due সারসংক্ষেপই আবার পড়ে — stale চিহ্ন, সংখ্যা অনুপস্থিত, অথবা
 * ২৪ ঘণ্টার বেশি পুরনো (force হলে সব)। পড়া/লেখা ব্যর্থ হলে পুরনো
 * সারসংক্ষেপ অক্ষত থাকে, errors-এ গোনা হয়।
 * কখনো কিছু মোছে না। ফেরত: {schools, skipped, users, badges, errors}।
 */
export async function backfillAdminData({ indexRows = [], actor = null, force = false } = {}) {
  const rows = (Array.isArray(indexRows) ? indexRows : flattenSchoolIndex(indexRows))
    .filter((row) => schoolIdOfRow(row) && !row.isDeleted);
  const [existingSummaries, existingSearch, usersNode, ownerBadges] = await Promise.all([
    safeRead(dbPaths.adminSchools(), {}),
    safeRead(dbPaths.adminSearchUsers(), {}),
    safeRead(dbPaths.users(), {}),
    safeRead(dbPaths.platformOwnerBadges(), {}),
  ]);
  const summaries = asRecord(existingSummaries);
  const due = rows.filter((row) => isSummaryDue(summaries[schoolIdOfRow(row)], force));

  const counts = { schools: 0, skipped: rows.length - due.length, users: 0, badges: 0, errors: 0 };
  const searchByUid = new Map();
  const noteTeacher = (schoolRow, teacher) => {
    if (!teacher.uid || teacher.isDeleted === true) return;
    const prev = searchByUid.get(teacher.uid) ?? asRecord(existingSearch)[teacher.uid] ?? null;
    searchByUid.set(teacher.uid, buildAdminSearchEntry({
      uid: teacher.uid,
      name: teacher.name, email: teacher.email, phone: teacher.phone, role: teacher.role,
      schools: {
        [schoolIdOfRow(schoolRow)]: {
          name: schoolRow.name || teacher.schoolName || '',
          status: teacher.status || '',
          isAdmin: isSchoolAdminRecord(teacher),
          isFounder: teacher.isFounder === true,
        },
      },
    }, prev));
  };

  let cursor = 0;
  const worker = async () => {
    while (cursor < due.length) {
      const row = due[cursor];
      cursor += 1;
      try {
        const result = await summarizeSchool(row, summaries[schoolIdOfRow(row)]);
        if (!result) { counts.errors += 1; continue; }
        const wrote = await safeWrite(dbPaths.adminSchool(result.summary.schoolId), result.summary);
        if (wrote?.synced === false) { counts.errors += 1; continue; }
        result.teachers.forEach((teacher) => noteTeacher({ ...row, name: result.summary.name }, teacher));
        counts.schools += 1;
      } catch {
        counts.errors += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(BACKFILL_CONCURRENCY, due.length) }, worker));

  // users নোড (মালিক পড়তে পারেন) থেকে নাম/ইমেইল/ফোন/ভূমিকা মেশানো —
  // বিদ্যালয়হীন অ্যাকাউন্টও খোঁজে আসে, যাতে user-less বিদ্যালয়ে যোগ করা যায়।
  Object.entries(asRecord(usersNode)).forEach(([uid, pointer]) => {
    const record = asRecord(pointer);
    const prev = searchByUid.get(uid) ?? asRecord(existingSearch)[uid] ?? null;
    const schools = {};
    Object.entries(asRecord(record.schools)).forEach(([schoolId, entry]) => {
      const schoolEntry = asRecord(entry);
      if (schoolEntry.isDeleted) return;
      schools[schoolId] = {
        name: schoolEntry.name || '', status: schoolEntry.status || '',
        isAdmin: schoolEntry.isAdmin === true || schoolEntry.isFounder === true
          || schoolEntry.canApprove === true || schoolEntry.adminLevel === 'admin',
        isFounder: schoolEntry.isFounder === true,
      };
    });
    searchByUid.set(uid, buildAdminSearchEntry({
      uid, name: record.name, email: record.email, phone: record.phone,
      role: record.role, schools,
    }, prev));
  });

  await Promise.all([...searchByUid.values()].map(async (entry) => {
    if (!entry.uid) return;
    const result = await safeWrite(dbPaths.adminSearchUser(entry.uid), entry);
    if (result?.synced !== false) counts.users += 1;
  }));

  // ফাউন্ডার ব্যাজ এখানে বসানো হয় না — ব্যাজ শুধু ফাউন্ডারের (নিয়োগপ্রাপ্ত
  // সুপার অ্যাডমিন/সুপার কো-অ্যাডমিনের নয়); platformOwnerBadges-এ যার
  // uid আছে তিনিই ফাউন্ডার। শুধু বর্তমান সংখ্যাটা জানানো হয়।
  counts.badges = Object.values(asRecord(ownerBadges))
    .filter((value) => value === true).length;

  return counts;
}

/* ------------------------------------------------------------------ *
 * ব্যবহারকারী কাজ (মালিকের হাতে)
 * ------------------------------------------------------------------ */

async function patchAdminSearchSchool(uid, school, patch, profile = {}) {
  if (!uid) return;
  const existing = await safeRead(dbPaths.adminSearchUser(uid), null);
  const entry = buildAdminSearchEntry({
    uid, ...profile,
    schools: { [schoolIdOfRow(school)]: { name: school?.name || '', ...patch } },
  }, existing);
  await safeWrite(dbPaths.adminSearchUser(uid), entry);
}

const adminFlags = (makeAdmin) => ({
  adminLevel: null,
  isAdmin: makeAdmin === true,
  canApprove: makeAdmin === true,
});

/**
 * স্কুল অ্যাডমিন করা/তোলা: makeAdmin true = অ্যাডমিন, false = সাধারণ
 * শিক্ষক (বিদ্যালয়ের ভেতরে কো-অ্যাডমিন স্তর নেই)।
 * memberService.setTeacherSchoolAdmin থাকলে সেটাই (প্রতিষ্ঠাতা নামানোও
 * ওখানে), না থাকলে সরাসরি শিক্ষক রেকর্ডে প্যাচ। একমাত্র স্কুল
 * অ্যাডমিনকে তোলা দুই পথেই আটকানো হয় ({ok:false, reason:'sole-admin'})।
 * ফেরত: { ok, reason?, isAdmin? }।
 */
export async function setUserSchoolAdmin(school, uid, makeAdmin, actor = null) {
  const schoolId = schoolIdOfRow(school);
  if (!schoolId || !uid) return { ok: false, reason: 'missing' };
  const grant = makeAdmin === true;
  let founderAfter;
  if (typeof memberService.setTeacherSchoolAdmin === 'function') {
    const result = await memberService.setTeacherSchoolAdmin(schoolId, uid, grant, actor);
    if (result?.ok === false || result?.synced === false) {
      return { ok: false, reason: result?.reason || 'denied' };
    }
    if (result?.member) founderAfter = result.member.isFounder === true;
  } else {
    const teachers = await loadSchoolTeachers(school);
    const target = teachers.find((teacher) => teacher.uid === uid);
    if (!target || target.isDeleted === true) return { ok: false, reason: 'not-found' };
    if (target.isFounder && !grant) return { ok: false, reason: 'founder' };
    if (!grant && isFullAdminRecord(target)
      && teachers.filter(isFullAdminRecord).length <= 1) {
      return { ok: false, reason: 'sole-admin' };
    }
    const result = await safeUpdate(`${teachersPathOf(school)}/${uid}`, cleanForCloud({
      ...adminFlags(grant), updatedAt: nowISO(), updatedBy: actor?.uid || '',
    }));
    if (result?.synced === false) return { ok: false, reason: 'denied' };
    founderAfter = target.isFounder === true;
  }
  await patchAdminSearchSchool(uid, school, {
    isAdmin: grant,
    canApprove: grant,
    ...(founderAfter !== undefined ? { isFounder: founderAfter } : {}),
  });
  return { ok: true, isAdmin: grant };
}

/** ঝুলন্ত যোগদান অনুমোদন (মালিকের হাতে)। */
export async function approveUserJoin(school, uid, actor = null) {
  const schoolId = schoolIdOfRow(school);
  if (!schoolId || !uid) return { ok: false, reason: 'missing' };
  const approve = memberService.updateTeacherStatus || memberService.setMemberStatus;
  let synced = false;
  if (typeof approve === 'function') {
    const result = await approve(schoolId, uid, 'approved', actor);
    synced = result?.synced !== false && result?.ok !== false;
  }
  if (!synced) {
    // মালিক অন্য বিদ্যালয়ের সদস্য নন বলে সদস্য-পথ আটকাতে পারে —
    // প্ল্যাটফর্ম মালিক হিসেবে সরাসরি অনুমোদন (rules মালিককে অনুমতি দেয়)।
    const result = await safeUpdate(`${teachersPathOf(school)}/${uid}`, cleanForCloud({
      status: 'approved', approvedAt: nowISO(), approvedBy: actor?.uid || '',
      approvedByName: actor?.name || actor?.email || '', isDeleted: false, updatedAt: nowISO(),
    }));
    if (result?.synced === false) return { ok: false, reason: 'denied' };
  }
  await safeWrite(`approvedMemberIndex/${uid}/${schoolId}`, true);
  await patchAdminSearchSchool(uid, school, { status: 'approved' });
  await markAdminSchoolStale(schoolId);
  return { ok: true };
}

async function writeApprovedMembership(school, record, actor) {
  const schoolId = schoolIdOfRow(school);
  const location = normalizeLocation({ ...school, schoolId }) ?? {};
  const now = nowISO();
  const teacher = cleanForCloud({
    ...record,
    adminLevel: null,
    uid: record.uid, schoolId, ...location,
    schoolName: school?.name || record.schoolName || '',
    role: record.role || 'school_admin',
    status: 'approved', isDeleted: false,
    approvedAt: record.approvedAt || now, approvedBy: actor?.uid || '',
    approvedByName: actor?.name || actor?.email || '',
    createdAt: record.createdAt || now, joinedAt: record.joinedAt || now,
    updatedAt: now,
  });
  const wrote = await safeWrite(`${teachersPathOf(school)}/${record.uid}`, teacher);
  if (wrote?.synced === false) return { ok: false, reason: 'denied' };
  await safeWrite(`approvedMemberIndex/${record.uid}/${schoolId}`, true);
  // users পয়েন্টার — অ্যাকাউন্টের নিজের লগইনও এটা self-heal করে;
  // মালিকের লেখা rules-এ অনুমোদিত হলে সঙ্গে সঙ্গে ঠিক হয়ে যায়।
  await safeUpdate(dbPaths.user(record.uid), cleanForCloud({
    uid: record.uid, schoolId, ...location,
    name: teacher.name || '', email: teacher.email || '',
    role: teacher.role, status: 'approved', isDeleted: false, updatedAt: now,
  }));
  await safeUpdate(dbPaths.userSchool(record.uid, schoolId), cleanForCloud({
    schoolId, name: school?.name || '', status: 'approved', role: teacher.role,
    adminLevel: null, isFounder: teacher.isFounder === true,
    isAdmin: isSchoolAdminRecord(teacher), canApprove: teacher.canApprove === true,
    isDeleted: false, updatedAt: now,
  }));
  await patchAdminSearchSchool(record.uid, school, {
    status: 'approved',
    isAdmin: isSchoolAdminRecord(teacher),
    isFounder: teacher.isFounder === true,
  }, { name: teacher.name, email: teacher.email, phone: teacher.phone, role: teacher.role });
  await markAdminSchoolStale(schoolId);
  return { ok: true, teacher };
}

/**
 * নিবন্ধিত অ্যাকাউন্টকে বিদ্যালয়ে যোগ করা (user-less বিদ্যালয়ের জন্য)।
 * makeAdmin: true হলে স্কুল অ্যাডমিন হিসেবে যোগ হয় (আগে থেকে সদস্য
 * থাকলে অ্যাডমিন করা হয়; false হলে বিদ্যমান অ্যাডমিন তোলা হয় না)।
 * অ্যাকাউন্ট আগে থেকে থাকতেই হবে — এখানে নতুন অ্যাকাউন্ট তৈরি হয় না।
 */
export async function addUserToSchool(school, userEntry, makeAdmin = false, actor = null) {
  const schoolId = schoolIdOfRow(school);
  const uid = text(userEntry?.uid);
  if (!schoolId || !uid) return { ok: false, reason: 'missing' };
  const existing = asRecord(await safeRead(`${teachersPathOf(school)}/${uid}`, null));
  if (Object.keys(existing).length && existing.isDeleted !== true) {
    if (existing.status !== 'approved') {
      const approved = await approveUserJoin(school, uid, actor);
      if (!approved.ok) return approved;
    }
    if (makeAdmin === true) return setUserSchoolAdmin(school, uid, true, actor);
    return { ok: true, existing: true };
  }
  return writeApprovedMembership(school, {
    uid,
    name: userEntry?.name || '', email: userEntry?.email || '', phone: userEntry?.phone || '',
    role: userEntry?.role || 'school_admin',
    isFounder: false, ...adminFlags(makeAdmin === true), assignments: {},
  }, actor);
}

/**
 * ব্যবহারকারীকে অন্য বিদ্যালয়ে বদলি: লক্ষ্যে অনুমোদিত রেকর্ড (প্রোফাইল +
 * assignments অক্ষত), উৎসে soft-remove। একমাত্র পূর্ণ অ্যাডমিন হলে আটকায়।
 */
export async function transferUser({ fromSchool, toSchool, uid, makeAdmin = undefined, actor = null } = {}) {
  const fromId = schoolIdOfRow(fromSchool);
  const toId = schoolIdOfRow(toSchool);
  if (!fromId || !toId || !uid || fromId === toId) return { ok: false, reason: 'missing' };
  const teachers = await loadSchoolTeachers(fromSchool);
  const source = teachers.find((teacher) => teacher.uid === uid);
  if (!source || source.isDeleted === true) return { ok: false, reason: 'not-found' };
  if (isFullAdminRecord(source) && teachers.filter(isFullAdminRecord).length <= 1) {
    return { ok: false, reason: 'sole-admin' };
  }
  // makeAdmin না দিলে উৎস বিদ্যালয়ের অ্যাডমিন-অবস্থাই লক্ষ্যে থাকে।
  const grant = makeAdmin === undefined ? isSchoolAdminRecord(source) : makeAdmin === true;
  const added = await writeApprovedMembership(toSchool, {
    ...source,
    isFounder: false,
    ...adminFlags(grant),
    assignments: asRecord(source.assignments),
    createdAt: source.createdAt, joinedAt: nowISO(),
  }, actor);
  if (!added.ok) return added;
  const now = nowISO();
  await safeUpdate(`${teachersPathOf(fromSchool)}/${uid}`, cleanForCloud({
    status: 'rejected', isDeleted: true, isAdmin: false, canApprove: false,
    adminLevel: null, isFounder: false, deletedAt: now, deletedBy: actor?.uid || '',
    updatedAt: now,
  }));
  await safeRemove(`approvedMemberIndex/${uid}/${fromId}`);
  await safeUpdate(dbPaths.userSchool(uid, fromId), cleanForCloud({
    schoolId: fromId, name: fromSchool?.name || '', status: 'rejected',
    adminLevel: null, isFounder: false, isDeleted: true, updatedAt: now,
  }));
  await patchAdminSearchSchool(uid, fromSchool, {
    status: 'rejected', isAdmin: false, isFounder: false,
  });
  await markAdminSchoolStale(fromId);
  return { ok: true };
}

/* ------------------------------------------------------------------ *
 * ওয়েবসাইট-পর্যায়ের ভূমিকা (সুপার অ্যাডমিন / সুপার কো-অ্যাডমিন)
 *
 * সুপার অ্যাডমিন = platformAdmins/{uid} === true অথবা users role
 * 'super_admin'। সুপার কো-অ্যাডমিন = platformCoAdmins/{uid} === true
 * (সহ-মালিক, কিছুটা কম ক্ষমতা)। ফাউন্ডার = platformOwnerBadges-এ
 * থাকা uid (শুধু ব্যাজ; ফাউন্ডার নিজে সুপার অ্যাডমিন)।
 * নিয়োগ/তোলা শুধু সুপার অ্যাডমিনই করতে পারেন — সুপার কো-অ্যাডমিন
 * নয়। actor স্ন্যাপশটে isSuperAdmin === true অথবা role 'super_admin'
 * থাকতেই হবে (isPlatformAdmin alias সুপার/কো আলাদা করে না বলে
 * এখানে প্রমাণ হিসেবে ধরা হয় না)। Rules-ও একই শর্ত আটকায়।
 * ------------------------------------------------------------------ */

const trueUidsOf = (node) => Object.entries(asRecord(node))
  .filter(([, value]) => value === true).map(([uid]) => uid);

const actorIsSuperAdmin = (actor) => actor?.isSuperAdmin === true
  || actor?.role === 'super_admin';

/**
 * ওয়েবসাইট-ভূমিকার তালিকা।
 * ফেরত: { superAdminUids, superCoAdminUids, founderUids, roleLabels }।
 * (users role 'super_admin' থাকা অ্যাকাউন্ট superAdminUids-এ আসে না —
 * ওটা শুধু platformAdmins নোডের তালিকা; roleLabels নামের পাশের
 * সবুজ লেবেলের নোড।)
 */
export async function listPlatformRoles() {
  const [admins, coAdmins, badges, labels] = await Promise.all([
    safeRead('platformAdmins', {}),
    safeRead('platformCoAdmins', {}),
    safeRead(dbPaths.platformOwnerBadges(), {}),
    safeRead(dbPaths.platformRoleLabels(), {}),
  ]);
  return {
    superAdminUids: trueUidsOf(admins),
    superCoAdminUids: trueUidsOf(coAdmins),
    founderUids: trueUidsOf(badges),
    roleLabels: asRecord(labels),
  };
}

/**
 * লক্ষ্য অ্যাকাউন্ট সুপার অ্যাডমিন কি না — ফ্ল্যাগ, পুরনো users role
 * অথবা ফাউন্ডার ব্যাজ, যেকোনো একটা থাকলেই। লেবেলের সিদ্ধান্তে এই
 * তিনটেই ধরতে হয়, নইলে role/badge-সুপারের লেবেল ভুলে মুছে যেত।
 */
const targetIsSuperAdmin = async (targetUid, adminsNode = null) => {
  const [admins, badges, pointer] = await Promise.all([
    adminsNode ?? safeRead('platformAdmins', {}),
    safeRead(dbPaths.platformOwnerBadges(), {}),
    safeRead(dbPaths.user(targetUid), null),
  ]);
  return {
    byFlag: asRecord(admins)[targetUid] === true,
    byBadge: asRecord(badges)[targetUid] === true,
    byRole: asRecord(pointer).role === 'super_admin',
    admins,
  };
};

/**
 * সুপার অ্যাডমিন করা/তোলা — ফ্ল্যাগ ও সবুজ লেবেল এক atomic
 * multi-path লেখায়, যাতে নামের পাশের লেবেল কখনো ফ্ল্যাগের পেছনে
 * পড়ে না থাকে। শুধু সুপার অ্যাডমিন actor। রক্ষা:
 * - ফাউন্ডারের সুপার অ্যাডমিন তোলা যায় না ('founder-protected')।
 * - users role 'super_admin' থাকলে ফ্ল্যাগ তোলা যায় না
 *   ('role-super-admin') — তিনি role দিয়েই সুপার অ্যাডমিন থাকতেন,
 *   লেবেল মুছলে নামের পাশে ভুল দেখাত।
 * - শেষ সুপার অ্যাডমিন (platformAdmins নোডের গণনায়) তোলা যায় না
 *   ('last-super-admin') — নিজে একমাত্র হলে নিজেকে তোলাও এর আওতায়।
 * - সুপার অ্যাডমিন করলে সুপার কো-অ্যাডমিন ফ্ল্যাগ মুছে যায়
 *   (একজন একসঙ্গে দুটোই নয়), লেবেল হয় 'super_admin'।
 * - তোলার পর সুপার কো-অ্যাডমিন ফ্ল্যাগ থাকলে লেবেল
 *   'super_co_admin'-এ নামে, নইলে লেবেল মুছে যায়।
 * ফেরত: { ok, reason?, uid?, isSuperAdmin? }।
 */
export async function setSuperAdmin(uid, make, actor = null) {
  const targetUid = text(uid);
  if (!targetUid) return { ok: false, reason: 'missing' };
  if (!actorIsSuperAdmin(actor)) return { ok: false, reason: 'no-permission' };
  const grant = make === true;
  if (grant) {
    const wrote = await safeMultiPathUpdate({
      [dbPaths.platformAdmin(targetUid)]: true,
      [dbPaths.platformCoAdmin(targetUid)]: null,
      [dbPaths.platformRoleLabel(targetUid)]: 'super_admin',
    });
    if (wrote?.synced === false) return { ok: false, reason: 'denied' };
    return { ok: true, uid: targetUid, isSuperAdmin: true };
  }
  const [target, coAdmins] = await Promise.all([
    targetIsSuperAdmin(targetUid),
    safeRead('platformCoAdmins', {}),
  ]);
  if (target.byBadge) return { ok: false, reason: 'founder-protected' };
  if (target.byRole) return { ok: false, reason: 'role-super-admin' };
  const superAdminUids = trueUidsOf(target.admins);
  if (superAdminUids.includes(targetUid) && superAdminUids.length <= 1) {
    return { ok: false, reason: 'last-super-admin' };
  }
  const stillCoAdmin = asRecord(coAdmins)[targetUid] === true;
  const wrote = await safeMultiPathUpdate({
    [dbPaths.platformAdmin(targetUid)]: null,
    [dbPaths.platformRoleLabel(targetUid)]: stillCoAdmin ? 'super_co_admin' : null,
  });
  if (wrote?.synced === false) return { ok: false, reason: 'denied' };
  return { ok: true, uid: targetUid, isSuperAdmin: false };
}

/**
 * সুপার কো-অ্যাডমিন করা/তোলা — ফ্ল্যাগ ও সবুজ লেবেল এক atomic
 * multi-path লেখায়। শুধু সুপার অ্যাডমিন actor (সুপার কো-অ্যাডমিন
 * নিজে নিয়োগ দিতে পারেন না)। যিনি ইতিমধ্যে সুপার অ্যাডমিন (ফ্ল্যাগ,
 * users role অথবা ফাউন্ডার ব্যাজ), তাঁকে কো-অ্যাডমিন করা হয় না —
 * { ok:true, alreadySuperAdmin:true } ফেরত আসে এবং তাঁর লেবেল
 * 'super_admin' হিসেবে মেরামত হয় (নামাতে হলে আগে সুপার অ্যাডমিন
 * তুলতে হবে)। তোলার সময় তিনি সুপার অ্যাডমিন থাকলে লেবেল
 * 'super_admin'-ই থাকে, নইলে মুছে যায়।
 * ফেরত: { ok, reason?, uid?, isSuperCoAdmin?, alreadySuperAdmin? }।
 */
export async function setSuperCoAdmin(uid, make, actor = null) {
  const targetUid = text(uid);
  if (!targetUid) return { ok: false, reason: 'missing' };
  if (!actorIsSuperAdmin(actor)) return { ok: false, reason: 'no-permission' };
  const grant = make === true;
  const target = await targetIsSuperAdmin(targetUid);
  const isSuper = target.byFlag || target.byBadge || target.byRole;
  if (grant) {
    if (isSuper) {
      const wrote = await safeMultiPathUpdate({
        [dbPaths.platformRoleLabel(targetUid)]: 'super_admin',
      });
      if (wrote?.synced === false) return { ok: false, reason: 'denied' };
      return { ok: true, uid: targetUid, isSuperCoAdmin: false, alreadySuperAdmin: true };
    }
    const wrote = await safeMultiPathUpdate({
      [dbPaths.platformCoAdmin(targetUid)]: true,
      [dbPaths.platformRoleLabel(targetUid)]: 'super_co_admin',
    });
    if (wrote?.synced === false) return { ok: false, reason: 'denied' };
    return { ok: true, uid: targetUid, isSuperCoAdmin: true };
  }
  const wrote = await safeMultiPathUpdate({
    [dbPaths.platformCoAdmin(targetUid)]: null,
    [dbPaths.platformRoleLabel(targetUid)]: isSuper ? 'super_admin' : null,
  });
  if (wrote?.synced === false) return { ok: false, reason: 'denied' };
  return { ok: true, uid: targetUid, isSuperCoAdmin: false };
}

/**
 * সবুজ রোল-লেবেলের নোড ফ্ল্যাগের সঙ্গে মিলিয়ে দেওয়া (backfill) —
 * শুধু সুপার অ্যাডমিন actor; অ্যাডমিন প্যানেল খুললেই চলে, যাতে
 * লেবেল চালুর আগের নিয়োগপ্রাপ্তদের নামেও লেবেল বসে এবং পুরনো
 * ভুল লেবেল মুছে যায়। কাঙ্ক্ষিত লেবেল:
 *  - 'super_admin': platformAdmins ফ্ল্যাগ, ফাউন্ডার ব্যাজ, অথবা
 *    users role 'super_admin' — যেকোনো একটা থাকলেই;
 *  - 'super_co_admin': platformCoAdmins ফ্ল্যাগ (সুপার না হলে);
 *  - নইলে লেবেল নেই।
 * ফেরত: { ok, reason?, updated, superAdmins, superCoAdmins }।
 */
export async function syncPlatformRoleLabels(actor = null) {
  if (!actorIsSuperAdmin(actor)) return { ok: false, reason: 'no-permission' };
  const [admins, coAdmins, badges, usersNode, labels] = await Promise.all([
    safeRead('platformAdmins', {}),
    safeRead('platformCoAdmins', {}),
    safeRead(dbPaths.platformOwnerBadges(), {}),
    safeRead(dbPaths.users(), {}),
    safeRead(dbPaths.platformRoleLabels(), {}),
  ]);
  const desired = new Map();
  trueUidsOf(coAdmins).forEach((uid) => desired.set(uid, 'super_co_admin'));
  trueUidsOf(admins).forEach((uid) => desired.set(uid, 'super_admin'));
  trueUidsOf(badges).forEach((uid) => desired.set(uid, 'super_admin'));
  Object.entries(asRecord(usersNode)).forEach(([uid, pointer]) => {
    if (asRecord(pointer).role === 'super_admin') desired.set(uid, 'super_admin');
  });
  const current = asRecord(labels);
  const patch = {};
  new Set([...desired.keys(), ...Object.keys(current)]).forEach((uid) => {
    const want = desired.get(uid) ?? null;
    const have = current[uid] ?? null;
    if (want !== have) patch[dbPaths.platformRoleLabel(uid)] = want;
  });
  const counts = {
    superAdmins: [...desired.values()].filter((v) => v === 'super_admin').length,
    superCoAdmins: [...desired.values()].filter((v) => v === 'super_co_admin').length,
  };
  if (!Object.keys(patch).length) return { ok: true, updated: 0, ...counts };
  const wrote = await safeMultiPathUpdate(patch);
  if (wrote?.synced === false) return { ok: false, reason: 'denied', updated: 0, ...counts };
  return { ok: true, updated: Object.keys(patch).length, ...counts };
}

export default {
  PAGE_SIZE, sortSchools, filterSchools, paginateSchools, searchUsers,
  computeResultMetric, isSummaryDue, markAdminSchoolStale,
  normalizeNotice, sortNotices, buildAdminSearchEntry,
  flattenSchoolIndex, mergeSchoolRows, overviewTotals,
  subscribeAdminSchools, subscribeAdminUsers, subscribeDashboardNotices,
  saveDashboardNotice, deleteDashboardNotice, subscribeCentralUsageMonth,
  backfillAdminData, loadSchoolTeachers, setUserSchoolAdmin, approveUserJoin,
  addUserToSchool, transferUser,
  isSchoolAdminRecord, isFullAdminRecord,
  listPlatformRoles, setSuperAdmin, setSuperCoAdmin, syncPlatformRoleLabels,
};
