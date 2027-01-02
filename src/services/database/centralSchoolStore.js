import { auth } from '../../firebase/firebaseConfig.js';
import { MEMBER_STATUS, resolveClassKey } from '../../utils/constants.js';
import { normalizeSchoolProfile, pickProfileFields } from '../../utils/schoolProfile.js';
import { normalizeRoll, planPromotionRolls } from '../../utils/rollAssignment.js';
import {
  cleanForCloud,
  safeMultiPathUpdate,
  safeRead,
  safeRemove,
  safeSubscribe,
  safeUpdate,
  safeWrite,
} from './dbFallback.js';
import { normalizeAssignments } from './teacherAssignmentService.js';
import {
  activityTotalsByStudent,
  appliedScalePercent,
  normalizeActivities,
} from './activityService.js';
import {
  dbPaths,
  getSchoolBasePath,
  getSchoolIndexEntryPath,
  getSchoolLocatorPath,
  getUserPath,
  hydrateSchoolLocation,
  normalizeLocation,
  normalizeSessionYear,
  rememberSchoolLocation,
  resolveSchoolLocation,
  schoolIdOf,
  sectionSegment,
} from './dbPaths.js';

export const DEFAULT_ACTIVE_YEAR = '2026';

export const CLASS_ORDER = Object.freeze([
  'pre-primary',
  'class-1',
  'class-2',
  'class-3',
  'class-4',
  'class-5',
]);

export const DEMO_SCHOOL_LOCATION = Object.freeze({
  divisionId: 'dhaka',
  districtId: 'gazipur',
  upazilaId: 'gazipur-sadar',
  schoolId: 'demo-school-01',
});

const asRecord = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const isObjectRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isLiveMember = (member) => Boolean(member) && member.isDeleted !== true;

/* ------------------------------------------------------------------ *
 * School admin model (no school-level tiers)
 *
 * A school has exactly two kinds of member: school admin and ordinary
 * teacher. The first opener of a school is auto-admin (isFounder);
 * a school admin appoints further admins. School-admin-ness is the
 * legacy flag trio isFounder || isAdmin || canApprove — appointing an
 * admin sets isAdmin+canApprove, removing clears both. The old
 * school-level `adminLevel` tier field ('admin' | 'co-admin') is
 * REMOVED: it is ignored when present on a record and only ever
 * written as null (cleanup). "Co-admin" now exists only at website
 * level: Super Admin (platformAdmins/{uid} or role 'super_admin')
 * and Super Co-Admin (platformCoAdmins/{uid}); isPlatformAdmin is
 * the alias for super||co. Founder = uid in platformOwnerBadges.
 * ------------------------------------------------------------------ */

/** Approved, non-deleted school admin (isFounder || isAdmin || canApprove). */
export function isFullAdminTeacher(member) {
  return Boolean(member)
    && member.isDeleted !== true
    && member.status === MEMBER_STATUS.APPROVED
    && (member.isFounder === true
      || member.isAdmin === true
      || member.canApprove === true);
}

/** Alias with the current naming: school admin = full admin of the school. */
export const isSchoolAdminTeacher = isFullAdminTeacher;

/**
 * Platform-level actor (Admin Panel): Super Admin or Super Co-Admin.
 * Accepts any of the actor-snapshot flags AuthContext may carry —
 * isSuperAdmin / isSuperCoAdmin / isPlatformAdmin (super||co alias) /
 * role 'super_admin' / isOwnerViewing (owner inside a school).
 */
export function isPlatformOwnerActor(actor) {
  return actor?.isSuperAdmin === true
    || actor?.isSuperCoAdmin === true
    || actor?.isPlatformAdmin === true
    || actor?.isOwnerViewing === true
    || actor?.role === 'super_admin';
}

const phoneDigitsOf = (phone) => String(phone ?? '').replace(/\D/g, '');

/**
 * Best-effort Admin Panel summary maintenance (`adminSchools/{schoolId}`).
 * Writes ONLY the basic fields via a merge update, so teacher/student
 * counts already stored are preserved untouched (members cannot read the
 * summary back — owner-only read — so preservation is by construction).
 * Never throws and never decides the main write's verdict.
 */
async function syncAdminSchoolSummary(schoolId, basics = {}, { markStale = false } = {}) {
  if (!schoolId) return;
  try {
    const patch = cleanForCloud({
      schoolId,
      ...(basics.name !== undefined ? { name: basics.name ?? '' } : {}),
      ...(basics.divisionId !== undefined ? { divisionId: basics.divisionId ?? '' } : {}),
      ...(basics.districtId !== undefined ? { districtId: basics.districtId ?? '' } : {}),
      ...(basics.upazilaId !== undefined ? { upazilaId: basics.upazilaId ?? '' } : {}),
      ...(basics.emisCode !== undefined ? { emisCode: basics.emisCode ?? '' } : {}),
      ...(basics.headTeacher !== undefined ? { headTeacher: basics.headTeacher ?? '' } : {}),
      ...(basics.verified !== undefined ? { verified: Boolean(basics.verified) } : {}),
      ...(basics.verifiedAt !== undefined ? { verifiedAt: basics.verifiedAt } : {}),
      ...(basics.verifiedBy !== undefined ? { verifiedBy: basics.verifiedBy } : {}),
      ...(basics.createdAt ? { createdAt: basics.createdAt } : {}),
      ...(basics.academicYear ? { academicYear: basics.academicYear } : {}),
      ...(basics.isDeleted !== undefined ? { isDeleted: Boolean(basics.isDeleted) } : {}),
      ...(markStale ? { summaryStale: true, staleAt: new Date().toISOString() } : {}),
      // updatedAt এখানে বসে না — ওটা শুধু প্যানেল backfill-এর হিসাবের
      // সময়। basics লেখায় updatedAt এগিয়ে গেলে সংখ্যাহীন stub
      // সারসংক্ষেপ কখনো due হতো না (প্যানেলে ০/০ দেখাত)।
      basicsUpdatedAt: new Date().toISOString(),
    });
    await safeUpdate(`adminSchools/${schoolId}`, patch);
  } catch {
    /* summary maintenance must never break the main write */
  }
}

/**
 * Marks a school's Admin Panel summary stale after a teacher/student/
 * result change (counts or the result metric may have moved). Members
 * cannot read adminSchools to check existence (owner-only read), so
 * this writes unconditionally: if no summary exists yet it creates an
 * identified stub { schoolId, summaryStale, staleAt } for the panel to
 * recompute from. `updatedAt` is deliberately NOT touched — it is the
 * backfill's own computation stamp, and bumping it here would make a
 * count-less stub look fresh forever (panel showing ০/০).
 * Best-effort; never throws.
 */
export async function markAdminSchoolStale(schoolId) {
  if (!schoolId) return;
  try {
    await safeUpdate(`adminSchools/${schoolId}`, {
      schoolId,
      summaryStale: true,
      staleAt: new Date().toISOString(),
    });
  } catch {
    /* best-effort only */
  }
}

const slug = (value) => String(value ?? '').trim().toLowerCase()
  .replace(/[^\p{L}\p{N}\p{M}]+/gu, '_')
  .replace(/^_+|_+$/g, '')
  .slice(0, 48);

const nameHash = (value) => {
  let hash = 5381;
  const text = String(value ?? '').trim();
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(index)) >>> 0;
  }
  return hash.toString(36);
};

export function buildSchoolId(location, name) {
  const place = [location?.divisionId, location?.districtId, location?.upazilaId]
    .map(slug)
    .filter(Boolean);
  if (place.length < 3) return '';
  const nameSlug = slug(name) || `s${nameHash(name)}`;
  return [...place, nameSlug].join('_');
}

const buildIndexEntry = (school, now = new Date().toISOString()) => {
  const deleted = Boolean(school.isDeleted);
  return {
    id: school.id,
    name: school.name ?? '',
    emisCode: school.emisCode ?? '',
    divisionId: school.divisionId ?? '',
    districtId: school.districtId ?? '',
    upazilaId: school.upazilaId ?? '',
    ...(school.verified !== undefined ? { verified: Boolean(school.verified) } : {}),
    isDeleted: deleted,
    deletedAt: deleted ? (school.deletedAt ?? now) : null,
    updatedAt: now,
  };
};

const buildProfileEntry = (schoolId, location, school, now) => {
  const activeYear = normalizeSessionYear(
    school?.activeYear ?? school?.academicYear ?? school?.session,
    DEFAULT_ACTIVE_YEAR,
  ) || DEFAULT_ACTIVE_YEAR;
  const profile = normalizeSchoolProfile({
    ...location,
    ...pickProfileFields(school ?? {}),
    ...(school?.name !== undefined ? { name: school.name, schoolName: school.name } : {}),
    ...(school?.emisCode !== undefined ? { emisCode: school.emisCode } : {}),
    id: schoolId,
  });
  return cleanForCloud({
    ...profile,
    id: schoolId,
    divisionId: location.divisionId,
    districtId: location.districtId,
    upazilaId: location.upazilaId,
    academicYear: activeYear,
    activeYear,
    createdAt: now,
    createdBy: school?.createdBy ?? null,
    updatedAt: now,
  });
};

/**
 * Canonical storage key of a class id: app ids (`pre`, `c5`) and canonical keys
 * (`class-5`) resolve to the same node; `archive` is never remapped.
 */
const classKey = (classId) => {
  const key = String(classId ?? '').trim();
  if (!key || key === 'archive') return key;
  return resolveClassKey(key);
};

/** Markers that tell a leaf enrollment row from a `{sectionId: {…}}` folder. */
const ENROLLMENT_ROW_MARKERS = Object.freeze(['roll', 'status', 'studentMasterId', 'name', 'legacyId']);

const isEnrollmentRow = (value) => isObjectRecord(value)
  && ENROLLMENT_ROW_MARKERS.some((key) => value[key] !== undefined);

/**
 * Flattens one year's `students` node into `{[classId]: {[studentMasterId]: row}}`.
 *
 * Rows live in a শাখা folder (`{class-1: {ক: {id: row}}}`), but the older
 * `{class-1: {id: row}}` and fully flat `{id: row}` layouts stay readable, and the
 * section a row belongs to is carried on the record itself.
 */
const flattenEnrollmentNode = (studentsNode) => {
  const byClass = {};
  const write = (storageClassId, studentMasterId, record, sectionFolder) => {
    if (!CLASS_ORDER.includes(storageClassId)) return;
    byClass[storageClassId] = byClass[storageClassId] ?? {};
    byClass[storageClassId][studentMasterId] = {
      ...record,
      section: sectionSegment(record.section ?? sectionFolder),
    };
  };
  Object.entries(asRecord(studentsNode)).forEach(([rawClassId, entries]) => {
    const storageClassId = classKey(rawClassId);
    Object.entries(asRecord(entries)).forEach(([entryKey, entry]) => {
      if (!isObjectRecord(entry)) return;
      if (isEnrollmentRow(entry)) {
        write(storageClassId, entryKey, entry, '');
        return;
      }
      Object.entries(entry).forEach(([masterId, record]) => {
        if (isObjectRecord(record)) write(storageClassId, masterId, record, entryKey);
      });
    });
  });
  return byClass;
};

/**
 * Keys that belong to one year's enrollment row — they must never leak into the
 * permanent `studentMaster/{id}` identity, otherwise an old class/roll would win
 * over the current enrollment when the two are merged for display.
 */
const MASTER_LIFETIME_KEYS = Object.freeze([
  'id', 'studentMasterId', 'legacyId', 'localId',
  'classId', 'roll', 'section', 'status',
  'overallStatus', 'isDeleted', 'createdAt', 'updatedAt', 'deletedAt',
  // Year/roster bookkeeping belongs to the enrollment row only.
  'year', 'previousClassId', 'promotedFromClass', 'promotedFromYear', 'promotedAt',
  'isNewPromotion', 'retainedAt',
  'academicYear', 'archivedYear', 'archivedAt', 'archivedFromClass',
  'passedYear', 'passedAt', 'graduatedYear',
  'meritPosition', 'gpa', 'grade', 'grandTotal',
]);

/**
 * Permanent identity patch for one promoted/graduated pupil.
 *
 * The base is the pupil's EXISTING master record (so a name, father's name, date of
 * birth… is never lost just because the roster row only carries enrollment fields),
 * extended with whatever personal fields the roster row does carry. Every yearly key
 * is filtered out, so an old class/roll can never win when the master and the
 * year's enrollment are merged for display.
 */
const buildMasterUpdate = (existingMaster, record, { studentMasterId, now, extra = {} }) => {
  const base = asRecord(existingMaster);
  const personal = {};
  Object.entries(asRecord(record)).forEach(([key, value]) => {
    if (value === undefined || MASTER_LIFETIME_KEYS.includes(key)) return;
    personal[key] = value;
  });
  return cleanForCloud({
    ...base,
    ...personal,
    studentMasterId,
    legacyId: base.legacyId || personal.legacyId || studentMasterId,
    ...extra,
    updatedAt: now,
  });
};

const YEAR_BUCKET_TTL_MS = 5 * 60 * 1000;
/** `basePath@year` ➔ pending `syncYearBuckets()` — every write path shares it. */
const yearBucketCache = new Map();

async function syncYearBuckets(location, normalized, sessionYear) {
  const basePath = getSchoolBasePath(normalized);
  const yearPath = `${basePath}/sessions/${sessionYear}`;
  const now = new Date().toISOString();

  const [studentsNode, resultsNode, profileNode, metaNode] = await Promise.all([
    safeRead(`${yearPath}/students`, null),
    safeRead(`${yearPath}/results`, null),
    safeRead(`${basePath}/profile`, null),
    safeRead(`${yearPath}/meta`, null),
  ]);

  const writes = [];

  // Only stamp the year label when it is missing/changed, so this never turns into
  // a periodic write on a school that is merely typing marks.
  if (!isObjectRecord(metaNode) || normalizeSessionYear(metaNode.year) !== sessionYear) {
    writes.push(safeUpdate(`${yearPath}/meta`, { year: sessionYear, updatedAt: now }));
  }

  // A class bucket is only seeded when it is genuinely absent, so a real roster can
  // never be replaced by a placeholder. Empty objects are not persisted by the
  // Realtime Database, so this seeding is BEST EFFORT: it never decides `synced`.
  const bestEffort = [];
  const seedClassBuckets = (node, path) => {
    const parent = node === null || node === undefined ? {} : node;
    if (!isObjectRecord(parent)) return;
    const patch = {};
    CLASS_ORDER.forEach((classId) => {
      if (!isObjectRecord(parent[classId])) patch[classId] = {};
    });
    if (Object.keys(patch).length > 0) bestEffort.push(safeUpdate(path, patch));
  };
  seedClassBuckets(studentsNode, `${yearPath}/students`);
  seedClassBuckets(resultsNode, `${yearPath}/results`);

  // `profile` is the school's permanent identity: seed it once (and only when the
  // name is actually known), never overwrite an existing record.
  if (!isObjectRecord(profileNode) || Object.keys(profileNode).length === 0) {
    const seed = cleanForCloud(pickProfileFields(asRecord(location))) ?? {};
    const name = String(seed.name ?? seed.schoolName ?? '').trim();
    if (name) {
      writes.push(safeUpdate(
        `${basePath}/profile`,
        buildProfileEntry(normalized.schoolId, normalized, { ...seed, name, schoolName: name }, now),
      ));
    }
  }

  // `teachers/{uid}` is written by the member service; a school with no staff yet
  // simply has no node, and `subscribeSchoolTeachers` already treats that as `{}`.

  // Best-effort bucket seeding first (never awaited for the verdict), then the
  // writes that genuinely decide whether the year is ready.
  if (bestEffort.length > 0) Promise.all(bestEffort).catch(() => {});
  if (writes.length === 0) return { synced: true, year: sessionYear };
  const results = await Promise.all(writes);
  return { synced: results.every((entry) => entry?.synced !== false), year: sessionYear };
}

/**
 * Ensures the campus skeleton of one academic year:
 *
 * ```text
 * divisions/…/schools/{schoolId}/profile
 * divisions/…/schools/{schoolId}/studentMaster
 * divisions/…/schools/{schoolId}/teachers            ← written by the member service
 * divisions/…/schools/{schoolId}/sessions/{year}/students/{classId}
 * divisions/…/schools/{schoolId}/sessions/{year}/results/{classId}
 * divisions/…/schools/{schoolId}/sessions/{year}/passedArchive
 * divisions/…/schools/{schoolId}/sessions/{year}/meta
 * ```
 *
 * Idempotent and memoised (5 minutes per school+year) because every student/result
 * write funnels through it; a failed sync retries on the next call.
 */
export async function ensureSchoolYearBuckets(location, year = DEFAULT_ACTIVE_YEAR) {
  const normalized = normalizeLocation(location);
  if (!normalized) return { synced: false };
  const sessionYear = normalizeSessionYear(year, DEFAULT_ACTIVE_YEAR) || DEFAULT_ACTIVE_YEAR;
  // Remembering the location keeps every `dbPaths` helper on the hierarchical node.
  rememberSchoolLocation(normalized);

  const key = `${getSchoolBasePath(normalized)}@${sessionYear}`;
  const cached = yearBucketCache.get(key);
  if (cached && Date.now() - cached.at < YEAR_BUCKET_TTL_MS) return cached.pending;

  const pending = syncYearBuckets(location, normalized, sessionYear)
    .catch(() => ({ synced: false, year: sessionYear }))
    .then((result) => {
      if (result?.synced === false) yearBucketCache.delete(key);
      return result;
    });
  yearBucketCache.set(key, { at: Date.now(), pending });
  return pending;
}

/**
 * `ensureSchoolYearBuckets` for callers that only hold a bare `schoolId`
 * (the location is served from the cache, or hydrated from `schoolLocator/{id}`).
 */
export async function ensureSchoolYear(schoolId, year = DEFAULT_ACTIVE_YEAR) {
  const reference = schoolIdOf(schoolId);
  if (!reference) return { synced: false };
  const location = resolveSchoolLocation(reference) ?? await hydrateSchoolLocation(reference);
  if (!location) return { synced: false };
  return ensureSchoolYearBuckets(location, year);
}

/** Next / previous canonical class of one class key (`class-5` ➔ `''`). */
const nextClassOf = (classId) => {
  const index = CLASS_ORDER.indexOf(classKey(classId));
  return index < 0 || index === CLASS_ORDER.length - 1 ? '' : CLASS_ORDER[index + 1];
};
const previousClassOf = (classId) => {
  const index = CLASS_ORDER.indexOf(classKey(classId));
  return index <= 0 ? '' : CLASS_ORDER[index - 1];
};

/**
 * Orders one destination class for roll numbering.
 *
 * A destination bucket can hold pupils from several source classes (a retained
 * class-2 pupil next to a demoted class-3 pupil), so each entry's merit is read from
 * ITS OWN source class. The stored final-term merit position comes first, then the
 * source roll — a missing marking sheet therefore never blocks a promotion and never
 * reshuffles a roster for no reason.
 */
const orderByMeritAndRoll = (entries, resultsTree) => {
  const rankOf = (entry) => {
    const rank = Number(finalMeritOf(resultsTree, entry.sourceClassId, entry.studentMasterId).meritPosition);
    return Number.isFinite(rank) && rank > 0 ? rank : null;
  };
  return [...entries].sort((a, b) => {
    const aRank = rankOf(a);
    const bRank = rankOf(b);
    if (aRank && bRank && aRank !== bRank) return aRank - bRank;
    if (Boolean(aRank) !== Boolean(bRank)) return aRank ? -1 : 1;
    const rollDiff = (Number(a.record?.roll) || 0) - (Number(b.record?.roll) || 0);
    if (rollDiff !== 0) return rollDiff;
    return String(a.record?.name ?? '').localeCompare(String(b.record?.name ?? ''), 'bn');
  });
};

/**
 * Published final-term merit of one pupil in one class
 * (`{ meritPosition, gpa, grade, grandTotal }`, all `null` when unpublished).
 */
const finalMeritOf = (resultsTree, classId, studentMasterId) => {
  const classNode = asRecord(resultsTree?.[classKey(classId)]);
  const row = asRecord(asRecord(classNode.final ?? classNode.annual)[studentMasterId]);
  const rank = Number(row.meritPosition ?? row.rank);
  return {
    meritPosition: Number.isFinite(rank) && rank > 0 ? rank : null,
    gpa: row.gpa ?? null,
    grade: row.grade ?? '',
    grandTotal: row.grandTotal ?? row.total ?? null,
  };
};


/**
 * One term row's total marks. The stored `grandTotal` wins when it exists;
 * otherwise the total is summed from the row's own subject marks, so a row
 * written by an older save path (subjects only, no stored total) still ranks
 * by its real marks. Returns `{ total, hasMarks }`.
 */
const termTotalOf = (row) => {
  const record = asRecord(row);
  const stored = Number(record.grandTotal ?? record.total);
  if (Number.isFinite(stored)) return { total: stored, hasMarks: true };
  let sum = 0;
  let hasMarks = false;
  Object.values(asRecord(record.subjects)).forEach((mark) => {
    const total = Number(mark?.total);
    if (Number.isFinite(total)) { sum += total; hasMarks = true; return; }
    const f = Number(mark?.formative);
    const s = Number(mark?.summative);
    if (Number.isFinite(f) || Number.isFinite(s)) {
      sum += (Number.isFinite(f) ? f : 0) + (Number.isFinite(s) ? s : 0);
      hasMarks = true;
      return;
    }
    if (typeof mark === 'number' && Number.isFinite(mark)) { sum += mark; hasMarks = true; }
  });
  return { total: sum, hasMarks };
};

/** Term weights as percentages summing to 100 (default 15/15/70). */
const DEFAULT_TERM_WEIGHTS = { term1: 15, term2: 15, annual: 70 };
const weightsForClass = (configTree, classId) => {
  const raw = asRecord(asRecord(configTree)?.[classKey(classId)]?.weights);
  const pick = (key) => {
    const value = Number(raw[key]);
    return Number.isFinite(value) && value >= 0 ? value : DEFAULT_TERM_WEIGHTS[key];
  };
  const weights = { term1: pick('term1'), term2: pick('term2'), annual: pick('annual') };
  const sum = weights.term1 + weights.term2 + weights.annual;
  if (!(sum > 0)) return { ...DEFAULT_TERM_WEIGHTS };
  return {
    term1: (weights.term1 / sum) * 100,
    term2: (weights.term2 / sum) * 100,
    annual: (weights.annual / sum) * 100,
  };
};

/**
 * One pupil's ANNUAL merit for the COMBINED destination-class ranking:
 * the previous year's বার্ষিক ফলাফল total marks — the SAME weighted total
 * (`term1 × w1 + term2 × w2 + annual × wA`) the result sheet and the
 * promotion modal rank by. (The old code read only the raw annual-term
 * `grandTotal`, a different number with a different order — that is why the
 * new rolls looked jumbled next to the modal's merit list.)
 * The source class is the class the pupil sat in during the source year — for a
 * newly promoted pupil that is the class being promoted, for a pupil already in
 * the destination class it is the class they came from (`promotedFromClass`).
 * Returns `{ total }`, or `null` when the pupil has no marks in any term of
 * the source year (new admission, or a year with no marks entered) — such a
 * pupil keeps their current roll.
 */
/**
 * এক (টার্ম, শ্রেণি, বিষয়)-এর প্রযোজ্য অ্যাক্টিভিটি পারসেন্ট (ম্যানুয়াল না
 * থাকলে অটো — সর্বোচ্চ মোট পূর্ণমান ছাড়ালে সেই অনুপাতে)। `scaleCache` এক
 * প্রমোশনে একবারই হিসাব করে রাখে, যাতে প্রতি শিক্ষার্থীতে আবার না গুনতে হয়।
 */
const activityScaleFor = (resultsTree, activityTree, configTree, sourceClassId, termId, subjectId, formativeFull, scaleCache) => {
  const cacheKey = `${classKey(sourceClassId)}|${termId}|${subjectId}`;
  if (scaleCache.has(cacheKey)) return scaleCache.get(cacheKey);
  const config = asRecord(asRecord(configTree)?.[classKey(sourceClassId)]);
  // পারসেন্ট এখন মূল ঘরে সরাসরি প্রয়োগ হয় — সংরক্ষিত পুরনো স্কেল মেধাক্রমেও
  // আর ধরা হয় না (নইলে সংরক্ষিত নম্বরে দুবার স্কেল হতো)।
  const classNode = asRecord(resultsTree?.[classKey(sourceClassId)]);
  const termNode = asRecord(classNode[termId === 'annual' ? 'final' : termId]);
  const activities = normalizeActivities(
    asRecord(asRecord(asRecord(activityTree)?.[termId])?.[classKey(sourceClassId)]?.[subjectId]),
  );
  const totalsByStudent = activityTotalsByStudent(activities);
  const rawTotals = [];
  Object.entries(termNode).forEach(([studentMasterId, row]) => {
    const mark = asRecord(asRecord(asRecord(row).subjects)?.[subjectId]);
    const f = Number(mark?.formative);
    const summ = Number(mark?.summative);
    const plain = Number(mark?.total);
    if (!Number.isFinite(f) && !Number.isFinite(summ) && !Number.isFinite(plain)) return;
    rawTotals.push((Number.isFinite(f) ? f : 0) + (totalsByStudent[studentMasterId] || 0));
  });
  const percent = appliedScalePercent({
    formativeFull,
    rawTotals,
    manualPercent: null,
  });
  scaleCache.set(cacheKey, percent);
  return percent;
};

/**
 * এক টার্মের মোট নম্বর — অ্যাক্টিভিটি থাকলে কার্যকর গাঠনিক (মূল গাঠনিক +
 * অ্যাক্টিভিটি, পারসেন্টে স্কেল করে পূর্ণমানে আটকে) + সামষ্টিক দিয়ে আবার
 * গোনা হয়; অ্যাক্টিভিটি না থাকলে সংরক্ষিত grandTotal-ই থাকে (আগের আচরণ)।
 */
const effectiveTermTotalOf = (row, studentMasterId, termId, sourceClassId, resultsTree, activityTree, configTree, scaleCache) => {
  const record = asRecord(row);
  const actNode = asRecord(asRecord(asRecord(activityTree)?.[termId])?.[classKey(sourceClassId)]);
  if (!Object.keys(actNode).length) return termTotalOf(row);
  const config = asRecord(asRecord(configTree)?.[classKey(sourceClassId)]);
  const subjects = Array.isArray(config.subjects) ? config.subjects : [];
  const subjectMap = new Map(subjects.map((subject) => [subject?.id, subject]));
  const storedSubjects = asRecord(record.subjects);
  if (!Object.keys(storedSubjects).length) return termTotalOf(row);
  const totalsBySubject = {};
  Object.entries(actNode).forEach(([subjectId, raw]) => {
    totalsBySubject[subjectId] = activityTotalsByStudent(normalizeActivities(raw));
  });
  let sum = 0;
  let hasMarks = false;
  Object.entries(storedSubjects).forEach(([subjectId, mark]) => {
    const m = asRecord(mark);
    const total = Number(m?.total);
    const f = Number(m?.formative);
    const summ = Number(m?.summative);
    if (!Number.isFinite(total) && !Number.isFinite(f) && !Number.isFinite(summ)) {
      if (typeof mark === 'number' && Number.isFinite(mark)) { sum += mark; hasMarks = true; }
      return;
    }
    hasMarks = true;
    const subject = subjectMap.get(subjectId);
    if (!subject?.split) {
      sum += Number.isFinite(total) ? total : (Number.isFinite(f) ? f : 0) + (Number.isFinite(summ) ? summ : 0);
      return;
    }
    const formativeFull = Number(subject.formativeFull) || 0;
    const scale = activityScaleFor(resultsTree, activityTree, configTree, sourceClassId, termId, subjectId, formativeFull, scaleCache);
    const rawFormative = Number.isFinite(f) ? f : 0;
    const activityTotal = totalsBySubject[subjectId]?.[studentMasterId] ?? 0;
    const scaled = (rawFormative + activityTotal) * (scale / 100);
    // কোনো আটকানো নেই — নম্বর যত ইচ্ছা তত হতে পারে।
    const effective = scaled;
    sum += Math.round((effective + (Number.isFinite(summ) ? summ : 0)) * 100) / 100;
  });
  return { total: Math.round(sum * 100) / 100, hasMarks };
};

const combinedMeritOf = (resultsTree, sourceClassId, studentMasterId, configTree, activityTree = null, scaleCache = new Map()) => {
  if (!sourceClassId || !studentMasterId) return null;
  const classNode = asRecord(resultsTree?.[classKey(sourceClassId)]);
  const weights = weightsForClass(configTree, sourceClassId);
  const rowOf = (termNode) => asRecord(termNode)[studentMasterId];
  const t1 = effectiveTermTotalOf(rowOf(classNode.term1), studentMasterId, 'term1', sourceClassId, resultsTree, activityTree, configTree, scaleCache);
  const t2 = effectiveTermTotalOf(rowOf(classNode.term2), studentMasterId, 'term2', sourceClassId, resultsTree, activityTree, configTree, scaleCache);
  const ta = effectiveTermTotalOf(rowOf(classNode.final ?? classNode.annual), studentMasterId, 'annual', sourceClassId, resultsTree, activityTree, configTree, scaleCache);
  if (!t1.hasMarks && !t2.hasMarks && !ta.hasMarks) return null;
  const total = Math.round(
    ((t1.total * weights.term1 + t2.total * weights.term2 + ta.total * weights.annual) / 100) * 100,
  ) / 100;
  return { total };
};

// Pure (tree-in, number-out) — exported for the logic test; the promotion flow
// calls the same function with the live year node.
export { combinedMeritOf, effectiveTermTotalOf };

/**
 * Combined merit order — TOTAL MARKS of the previous year's annual result
 * only (no GPA, no per-class merit position, which cannot compare two
 * classes). Ties fall to the old roll, then name, so the order is stable.
 */
const byCombinedMerit = (a, b) => (
  (b.merit.total - a.merit.total)
  || (Number(a.record?.roll) || Number.MAX_SAFE_INTEGER) - (Number(b.record?.roll) || Number.MAX_SAFE_INTEGER)
  || String(a.record?.name ?? '').localeCompare(String(b.record?.name ?? ''), 'bn')
);

/**
 * Year-end promotion for one school (`sessions/{currentYear}` ➔ `sessions/{nextYear}`).
 *
 * Guarantees, matching `sessionService.promoteSession`:
 *  - `sessions/{currentYear}/students` and `/results` are **never** edited — a
 *    finished year stays complete history;
 *  - every pupil keeps the same permanent `studentMasterId`; the destination year
 *    receives `sessions/{nextYear}/students/{classId}/{studentMasterId}` with a roll
 *    ordered by the previous year's annual total marks (বার্ষিক ফলাফল);
 *  - Class-5 leavers are filed into `sessions/{nextYear}/passedArchive/{id}` and
 *    their `studentMaster/{id}` is stamped `overallStatus: 'graduated'`.
 *
 * @param {object} location complete school location (division/district/upazila/schoolId)
 * @param {string} currentYear source academic year
 * @param {string} [nextYear] destination academic year (defaults to source + 1)
 * @param {{decisions?: Array<{studentId?:string, studentMasterId?:string, action?:'promote'|'retain'|'demote'}>,
 *          students?: Array<object>, advanceProfileYear?: boolean}} [options]
 *        `decisions` carries explicit teacher choices; `students` supplies the
 *        already-merged source roster (defaults to reading the year node);
 *        `advanceProfileYear` (default `true`) moves `profile.activeYear` to the
 *        destination year — pass `false` for a partial promotion that must leave the
 *        school's active year alone.
 */
export async function promoteStudentsToNextYear(location, currentYear, nextYear, options = {}) {
  const normalized = normalizeLocation(location);
  if (!normalized) return { synced: false, promotedCount: 0, archivedCount: 0 };
  const fromYear = normalizeSessionYear(currentYear, DEFAULT_ACTIVE_YEAR) || DEFAULT_ACTIVE_YEAR;
  const toYear = normalizeSessionYear(nextYear) || String(Number(fromYear) + 1);
  if (!toYear || toYear === fromYear) {
    return { synced: false, promotedCount: 0, archivedCount: 0, reason: 'invalid-target-year' };
  }
  // Remembering the location guarantees the paths below are the hierarchical nodes,
  // and registration is what keeps `dbPaths.yearStudent(…)` off the legacy tree.
  rememberSchoolLocation(normalized);
  const basePath = getSchoolBasePath(normalized);
  const fromYearPath = `${basePath}/sessions/${fromYear}`;
  const toYearPath = `${basePath}/sessions/${toYear}`;
  const now = new Date().toISOString();

  await ensureSchoolYearBuckets(normalized, fromYear);
  await ensureSchoolYearBuckets(normalized, toYear);

  const [studentsNode, resultsTree, masterMap, resultConfigTree, activityTree] = await Promise.all([
    safeRead(`${fromYearPath}/students`, {}),
    safeRead(`${fromYearPath}/results`, {}),
    safeRead(`${basePath}/studentMaster`, {}),
    // আগের সালের বার্ষিক ওজন (১৫/১৫/৭০ বা শিক্ষকের নিজের সেটিং) — মেধার
    // মোট নম্বরটা রেজাল্ট শিটের বার্ষিক ফলাফলের মতোই ওজনযুক্ত হয়।
    safeRead(`${fromYearPath}/meta/resultConfig`, {}),
    // অ্যাক্টিভিটি নম্বর — মেধাক্রম মোডালের মতোই কার্যকর গাঠনিক দিয়ে গোনা হয়।
    safeRead(`${fromYearPath}/activity`, {}),
  ]);
  const activityScaleCache = new Map();

  // দেরিতে প্রমোশন: গন্তব্য সালে আগেই শিক্ষার্থী থাকতে পারে (নতুন ভর্তি, বা আগের
  // প্রমোশন)। গন্তব্যের রোস্টার এখানে পড়া হয়; নতুন রোলের হিসাব নিচে, রোল
  // বণ্টনের ঠিক আগে করা হয় — যাতে এই প্রমোশনে যাওয়া শিক্ষার্থীরা নিজেরাই
  // হিসাব থেকে বাদ যায় (একই শ্রেণি আবার প্রমোশন করলে রোল বদলাবে না)।
  const targetStudentsNode = await safeRead(`${toYearPath}/students`, {});
  const targetEnrollment = flattenEnrollmentNode(targetStudentsNode);

  // Older rosters may still be keyed by the app ids (`pre`, `c5`) and older rows may
  // sit directly under the class node instead of a শাখা folder: both layouts are
  // normalised so one class/section can never be promoted twice.
  const enrollmentByClass = flattenEnrollmentNode(studentsNode);

  // A caller that has already merged the roster (master + enrolment rows, legacy
  // spellings included) passes it in; it then becomes the authoritative list.
  const suppliedRoster = (options?.students ?? [])
    .filter((student) => isObjectRecord(student) && student.classId && student.classId !== 'archive');
  if (suppliedRoster.length > 0) {
    Object.keys(enrollmentByClass).forEach((classId) => delete enrollmentByClass[classId]);
    suppliedRoster.forEach((student) => {
      const studentMasterId = String(student.studentMasterId || student.id || '').trim();
      const storageClassId = classKey(student.classId);
      if (!studentMasterId || !CLASS_ORDER.includes(storageClassId)) return;
      enrollmentByClass[storageClassId] = enrollmentByClass[storageClassId] ?? {};
      enrollmentByClass[storageClassId][studentMasterId] = student;
    });
  }

  const decisionMap = new Map(
    (options?.decisions ?? [])
      .map((item) => [String(item?.studentMasterId || item?.studentId || '').trim(), item?.action || 'promote'])
      .filter(([id]) => Boolean(id)),
  );
  /**
   * The teacher's শাখা choice travels with the decision (the promotion modal lets
   * the teacher move a pupil to another শাখা of the destination class). It used to
   * be dropped here — every pupil silently kept their old শাখা — even though the
   * modal promises the new শাখা is saved. A blank/omitted section still falls back
   * to the pupil's own শাখা.
   */
  const decisionSectionMap = new Map(
    (options?.decisions ?? [])
      .map((item) => [String(item?.studentMasterId || item?.studentId || '').trim(), String(item?.section ?? '').trim()])
      .filter(([id, section]) => Boolean(id) && Boolean(section)),
  );
  const decisionSectionFor = (studentMasterId, record) => (
    decisionSectionMap.get(studentMasterId)
    || decisionSectionMap.get(String(record?.legacyId ?? ''))
    || ''
  );
  /**
   * When the caller supplies decisions, ONLY the pupils it decided are moved.
   *
   * A pupil with no explicit teacher decision is skipped entirely — never auto-promoted
   * and never auto-retained — because the pass decision must come from the consolidated
   * annual result the teacher reviewed. An undecided pupil simply keeps their current
   * year's enrollment untouched.
   */
  const decidedOnly = options?.decisions !== undefined && options?.decisions !== null;
  const decisionFor = (studentMasterId, record) => (
    decisionMap.get(studentMasterId)
    || decisionMap.get(String(record?.legacyId ?? ''))
    || ''
  );

  /** Every pupil of the source year, resolved to its destination class. */
  const moves = [];
  CLASS_ORDER.forEach((sourceClassId) => {
    Object.entries(asRecord(enrollmentByClass[sourceClassId])).forEach(([studentMasterId, record]) => {
      const decided = decisionFor(studentMasterId, record);
      // With explicit decisions, an undecided pupil is left where they are.
      if (decidedOnly && !decided) return;
      const action = decided || 'promote';
      const targetClassId = action === 'retain'
        ? sourceClassId
        : (action === 'demote'
          ? (previousClassOf(sourceClassId) || sourceClassId)
          : (nextClassOf(sourceClassId) || 'archive'));
      moves.push({
        studentMasterId,
        record,
        sourceClassId,
        targetClassId,
        section: decisionSectionFor(studentMasterId, record),
      });
    });
  });

  const promotions = moves.filter((move) => move.targetClassId && move.targetClassId !== 'archive');
  const graduates = moves.filter((move) => !move.targetClassId || move.targetClassId === 'archive');
  const nextYearClassUpdates = {};
  const archiveUpdates = {};
  const masterUpdates = {};

  // গন্তব্য শ্রেণির রোল মেধাক্রমে নতুন করে সাজে — নতুন ব্যাচ + ওই শ্রেণিতে আগে
  // থেকে থাকা শিক্ষার্থী (যেমন আগের প্রমোশনে একই শ্রেণিতে থেকে যাওয়া শিক্ষার্থী)
  // সবাই একসঙ্গে মেধা অনুযায়ী রোল পায়। আগে থাকা শিক্ষার্থী আগে এসেছে বলে
  // সামনের রোল ধরে বসে থাকে না — মেধায় যে এগিয়ে, রোল তারই আগে।
  // মেধা তথ্য নেই এমন শিক্ষার্থী (যেমন নতুন ভর্তি) তাদের বর্তমান রোলেই থাকে,
  // তাদের রোল নম্বর ফাঁকা রেখে বাকিদের রোল দেওয়া হয়।
  const batchIds = new Set(promotions.map((move) => move.studentMasterId));
  const existingByClassSection = new Map();
  Object.entries(asRecord(targetEnrollment)).forEach(([classId, byStudent]) => {
    Object.entries(asRecord(byStudent)).forEach(([studentMasterId, row]) => {
      if (batchIds.has(studentMasterId)) return;
      const key = `${classId}/${sectionSegment(row?.section)}`;
      existingByClassSection.set(key, [...(existingByClassSection.get(key) ?? []), { studentMasterId, record: row }]);
    });
  });
  // গন্তব্য শ্রেণিতে আগে থেকে থাকা শিক্ষার্থীদের রোল বদলে থাকলে শুধু সেই রোলটাই
  // আপডেট হয় (পুরো রো নয়) — একই atomic লেখায়, প্রমোশনের সঙ্গে।
  const existingRollUpdates = {};

  // Rolls are re-numbered ১..n per destination class AND শাখা, ordered by the
  // combined merit of everyone in that class+section. A pupil stays in their
  // own section folder (the default `ক` when they never had one).
  CLASS_ORDER.forEach((targetClassId) => {
    const inClass = promotions.filter((move) => move.targetClassId === targetClassId);
    if (inClass.length === 0) return;
    const bySection = new Map();
    inClass.forEach((move) => {
      // The teacher's chosen শাখা wins; otherwise the pupil keeps their own শাখা.
      const section = sectionSegment(move.section || move.record?.section);
      bySection.set(section, [...(bySection.get(section) ?? []), move]);
    });
    bySection.forEach((bucket, section) => {
      const existing = existingByClassSection.get(`${targetClassId}/${section}`) ?? [];
      // মেধা তথ্য আছে এমন আগের শিক্ষার্থীরা নতুন ব্যাচের সঙ্গে একসঙ্গে সাজে।
      const rankedExisting = [];
      const fixedRolls = new Set();
      existing.forEach((entry) => {
        const fromClass = entry.record?.promotedFromClass || entry.record?.previousClassId || '';
        const merit = String(entry.record?.promotedFromYear ?? '') === String(fromYear)
          ? combinedMeritOf(resultsTree, fromClass, entry.studentMasterId, resultConfigTree, activityTree, activityScaleCache)
          : null;
        if (merit) rankedExisting.push({ ...entry, sourceClassId: fromClass, merit });
        else fixedRolls.add(Number(entry.record?.roll) || 0);
      });
      const rankedBatch = bucket.map((entry) => ({
        ...entry,
        merit: combinedMeritOf(resultsTree, entry.sourceClassId, entry.studentMasterId, resultConfigTree, activityTree, activityScaleCache),
      }));
      const ranked = [...rankedExisting, ...rankedBatch].sort((a, b) => {
        if (a.merit && b.merit) return byCombinedMerit(a, b);
        if (Boolean(a.merit) !== Boolean(b.merit)) return a.merit ? -1 : 1;
        const rollDiff = (Number(a.record?.roll) || 0) - (Number(b.record?.roll) || 0);
        if (rollDiff !== 0) return rollDiff;
        return String(a.record?.name ?? '').localeCompare(String(b.record?.name ?? ''), 'bn');
      });
      // রোল ১ থেকে শুরু; মেধা তথ্য নেই এমন শিক্ষার্থীর রোল নম্বর ফাঁকা রাখা হয়।
      const usedRolls = new Set([...fixedRolls].filter((roll) => roll > 0));
      let nextRoll = 1;
      const newRollOf = new Map();
      ranked.forEach((entry) => {
        while (usedRolls.has(nextRoll)) nextRoll += 1;
        newRollOf.set(entry.studentMasterId, nextRoll);
        usedRolls.add(nextRoll);
        nextRoll += 1;
      });
      rankedBatch.forEach((entry) => {
        nextYearClassUpdates[`${targetClassId}/${section}/${entry.studentMasterId}`] = cleanForCloud({
          ...entry.record,
          studentMasterId: entry.studentMasterId,
          legacyId: entry.record?.legacyId ?? entry.record?.id ?? entry.studentMasterId,
          classId: targetClassId,
          roll: newRollOf.get(entry.studentMasterId),
          section,
          status: 'active',
          year: toYear,
          previousClassId: entry.sourceClassId,
          promotedFromClass: entry.sourceClassId,
          promotedFromYear: fromYear,
          academicYear: toYear,
          // The NEW year starts clean: last year's GPA / grade / merit / total belong to
          // the frozen history and must never label a fresh best-empty roster row.
          meritPosition: null,
          gpa: null,
          grade: '',
          grandTotal: null,
          promotedAt: now,
          updatedAt: now,
        });
      });
      rankedExisting.forEach((entry) => {
        const newRoll = newRollOf.get(entry.studentMasterId);
        const oldRoll = Number(entry.record?.roll) || 0;
        if (newRoll && newRoll !== oldRoll) {
          existingRollUpdates[`${targetClassId}/${section}/${entry.studentMasterId}`] = newRoll;
        }
      });
    });
  });

  // Class-5 leavers: the NEXT year's `passedArchive`, never a rewrite of the roster.
  // `passedYear` stays the source year (the year they passed — the backfill and the
  // undo safety check filter on it); `archivedYear` is the archive node it lives in.
  graduates.forEach((entry) => {
    const merit = finalMeritOf(resultsTree, entry.sourceClassId, entry.studentMasterId);
    archiveUpdates[entry.studentMasterId] = cleanForCloud({
      ...entry.record,
      studentMasterId: entry.studentMasterId,
      legacyId: entry.record?.legacyId ?? entry.record?.id ?? entry.studentMasterId,
      classId: entry.sourceClassId,
      status: 'passed',
      passedYear: fromYear,
      archivedYear: toYear,
      archivedFromClass: entry.sourceClassId,
      meritPosition: merit.meritPosition,
      gpa: merit.gpa,
      grade: merit.grade,
      grandTotal: merit.grandTotal,
      passedAt: now,
      updatedAt: now,
    });
  });

  // Permanent identity: only the personal fields plus the new current class, so an
  // old roll/class can never win when master and enrollment are merged for display.
  promotions.forEach((entry) => {
    masterUpdates[entry.studentMasterId] = buildMasterUpdate(masterMap?.[entry.studentMasterId], entry.record, {
      studentMasterId: entry.studentMasterId,
      now,
      extra: { currentClassId: entry.targetClassId, academicYear: toYear, overallStatus: 'active' },
    });
  });
  graduates.forEach((entry) => {
    masterUpdates[entry.studentMasterId] = buildMasterUpdate(masterMap?.[entry.studentMasterId], entry.record, {
      studentMasterId: entry.studentMasterId,
      now,
      extra: {
        currentClassId: 'archived',
        overallStatus: 'graduated',
        graduatedYear: fromYear,
        archivedYear: toYear,
      },
    });
  });

  // PRIMARY writes = the actual pupil movement (next year's roster + the leavers'
  // archive). SECONDARY writes = permanent identity + the profile's active year.
  // Only the primary verdict decides `synced`, so a blocked/failed identity or
  // profile write can NEVER report the promotion itself as failed.
  //
  // Both primary targets live under `sessions/`, so they travel as ONE atomic
  // multi-path update: a pupil can never be enrolled in the next year while still
  // missing from the leaver archive (or vice versa).
  const primaryPatch = {};
  if (Object.keys(nextYearClassUpdates).length > 0) {
    Object.entries(nextYearClassUpdates).forEach(([key, value]) => {
      primaryPatch[`${toYear}/students/${key}`] = value;
    });
  }
  // আগে থেকে থাকা শিক্ষার্থীদের বদলে যাওয়া রোল — শুধু রোল ফিল্ডটাই লেখা হয়।
  if (Object.keys(existingRollUpdates).length > 0) {
    Object.entries(existingRollUpdates).forEach(([key, newRoll]) => {
      primaryPatch[`${toYear}/students/${key}/roll`] = newRoll;
    });
  }
  if (Object.keys(archiveUpdates).length > 0) {
    Object.entries(archiveUpdates).forEach(([key, value]) => {
      primaryPatch[`${toYear}/passedArchive/${key}`] = value;
      // আগের প্রমোশনে একই শিক্ষার্থীর আগের সালের আর্কাইভে এন্ট্রি থাকলে (যেমন
      // সাল আবার সক্রিয় করে আবার প্রমোশন করলে) সেটা মুছে যায় — নইলে দুই সালে
      // দুটো আর্কাইভ জমে যেত।
      primaryPatch[`${fromYear}/passedArchive/${key}`] = null;
    });
  }
  const primaryResults = Object.keys(primaryPatch).length
    ? [await safeUpdate(`${basePath}/sessions`, primaryPatch)]
    : [];
  const primarySynced = primaryResults.every((entry) => entry?.synced !== false);

  const secondaryWrites = [];
  if (Object.keys(masterUpdates).length > 0) {
    secondaryWrites.push({ path: `${basePath}/studentMaster`, patch: masterUpdates });
  }
  // The annual rollover also moves the school's active year. A partial/decided
  // promotion from the roster screen leaves that to the year switcher, so
  // `profile.activeYear` (and therefore the whole UI) never jumps by surprise.
  if (options?.advanceProfileYear !== false) {
    secondaryWrites.push({
      path: `${basePath}/profile`,
      patch: { academicYear: toYear, activeYear: toYear, updatedAt: now },
    });
  }

  const secondaryResults = await Promise.all(secondaryWrites.map(async ({ path, patch: value }) => {
    const first = await safeUpdate(path, value).catch(() => ({ synced: false }));
    if (first?.synced !== false) return first;
    return safeUpdate(path, value).catch(() => ({ synced: false }));
  }));

  // উত্তরণে শিক্ষার্থী সংখ্যা/বছর বদলেছে — প্যানেল সারসংক্ষেপ stale।
  if (primarySynced) await markAdminSchoolStale(normalized.schoolId);

  return {
    synced: primarySynced,
    partial: !secondaryResults.every((entry) => entry?.synced !== false),
    fromYear,
    toYear,
    promotedCount: promotions.length,
    archivedCount: graduates.length,
    retainedCount: moves.filter((move) => move.targetClassId === move.sourceClassId).length,
  };
}

/** `promoteStudentsToNextYear` for callers that only hold a bare `schoolId`. */
export async function promoteSchoolSession(schoolId, currentYear, nextYear, options = {}) {
  const reference = schoolIdOf(schoolId);
  const empty = { synced: false, promotedCount: 0, archivedCount: 0 };
  if (!reference) return empty;
  const location = resolveSchoolLocation(reference) ?? await hydrateSchoolLocation(reference);
  if (!location) return { ...empty, reason: 'missing-location' };
  return promoteStudentsToNextYear(location, currentYear, nextYear, options);
}

/* ------------------------------------------------------------------ *
 * In-year class promotion (merit rank + শাখা distribution)
 * ------------------------------------------------------------------ */

/** Every শাখা a class registry holds, `ক` first, then Bangla alphabetical. */
const orderSections = (sections = []) => {
  const unique = [...new Set(
    (Array.isArray(sections) ? sections : [])
      .map((section) => sectionSegment(section))
      .filter(Boolean),
  )];
  const others = unique
    .filter((section) => section !== 'ক')
    .sort((a, b) => a.localeCompare(b, 'bn'));
  return ['ক', ...others];
};

/**
 * Annual promotion **inside the active year**:
 * `sessions/{year}/students/{classId}/{sectionId}/{id}` ➔
 * `sessions/{year}/students/{nextClassId}/{sectionId}/{id}` (same year node),
 * Class-5 leavers ➔ `sessions/{year}/passedArchive/{id}`.
 *
 * Guarantees required by the roster screen:
 *  - the ranked order is merit first (`results/final/{id}/meritPosition`), then the
 *    current roll, so the list the teacher sees is exactly the order written;
 *  - the source class/শাখা row is cleared, the pupil appears in exactly one class;
 *  - the target শাখা may be ANY label (`ক`, `খ`, `গ`, …) — a school with an arbitrary
 *    number of sections is supported;
 *  - the destination শাখা folders are recorded in `sessions/{year}/meta/sections` so
 *    an empty-but-declared শাখা survives a page refresh for every teacher;
 *  - `studentMaster/{id}` keeps only the permanent identity + the new current class.
 *
 * @param {object} location complete school location
 * @param {string} year academic year being promoted inside
 * @param {{fromClassId:string,
 *   decisions?:Array<{studentId?:string, studentMasterId?:string,
 *     action?:'promote'|'retain', section?:string}>,
 *   students?:Array<object>, targetSections?:Array<string>,
 *   promotedAt?:string}} options
 *   `promotedAt` is the batch timestamp the caller stamped on its local rows; a
 *   caller that omits it gets one minted here.
 */
export async function promoteClassInYear(location, year, options = {}) {
  const normalized = normalizeLocation(location);
  const fromClassId = classKey(options?.fromClassId);
  const empty = { synced: false, promotedCount: 0, retainedCount: 0, archivedCount: 0, sections: {} };
  if (!normalized || !CLASS_ORDER.includes(fromClassId)) return { ...empty, reason: 'invalid-class' };

  const yearKey = normalizeSessionYear(year, DEFAULT_ACTIVE_YEAR) || DEFAULT_ACTIVE_YEAR;
  rememberSchoolLocation(normalized);
  const basePath = getSchoolBasePath(normalized);
  const yearPath = `${basePath}/sessions/${yearKey}`;
  // The caller's batch timestamp wins, so the rows stored here and the rows the
  // roster already shows carry the SAME `promotedAt` (badge + filter stay in sync).
  const now = String(options?.promotedAt ?? '').trim() || new Date().toISOString();

  await ensureSchoolYearBuckets(normalized, yearKey);

  const [studentsNode, resultsTree, masterMap, sectionRegistry] = await Promise.all([
    safeRead(`${yearPath}/students`, {}),
    safeRead(`${yearPath}/results`, {}),
    safeRead(`${basePath}/studentMaster`, {}),
    safeRead(`${yearPath}/meta/sections`, {}),
  ]);

  return applyClassPromotion({
    normalized, fromClassId, yearKey, basePath, yearPath, now,
    studentsNode, resultsTree, masterMap, sectionRegistry,
    options,
  });
}

/**
 * Core of `promoteClassInYear`: everything is already read, so the whole move is
 * written with one multi-path `update()` per node (students / registry /
 * studentMaster / year meta) and a refresh replays exactly the same reshuffle.
 */
async function applyClassPromotion({
  fromClassId, yearKey, basePath, yearPath, now,
  studentsNode, resultsTree, masterMap, sectionRegistry, options = {},
}) {
  const empty = { synced: false, promotedCount: 0, retainedCount: 0, archivedCount: 0, sections: {} };
  const nextClassId = nextClassOf(fromClassId) || 'archive';

  // Source roster: the supplied merged roster wins (it already carries master +
  // enrollment + the শাখা the teacher saw); otherwise the stored class node is read.
  const supplied = (options?.students ?? [])
    .filter((student) => isObjectRecord(student) && student.classId && student.classId !== 'archive');
  const sourceEntries = supplied.length > 0
    ? supplied
      .map((student) => ({
        sourceClassId: fromClassId,
        studentMasterId: String(student.studentMasterId || student.id || '').trim(),
        record: student,
      }))
      .filter((entry) => Boolean(entry.studentMasterId))
    : Object.entries(asRecord(flattenEnrollmentNode(studentsNode)[fromClassId]))
      .map(([studentMasterId, record]) => ({ sourceClassId: fromClassId, studentMasterId, record }));

  if (sourceEntries.length === 0) {
    return { ...empty, synced: true, year: yearKey, fromClassId, nextClassId };
  }

  // `{id: {action, section}}` — a missing entry means the default (উত্তীর্ণ, own শাখা).
  const decisionMap = new Map(
    (options?.decisions ?? [])
      .map((item) => [
        String(item?.studentMasterId || item?.studentId || '').trim(),
        {
          action: item?.action === 'retain' ? 'retain' : 'promote',
          section: item?.section === undefined || item?.section === null ? '' : item.section,
        },
      ])
      .filter(([id]) => Boolean(id)),
  );
  const decisionOf = (entry) => decisionMap.get(entry.studentMasterId)
    ?? decisionMap.get(String(entry.record?.legacyId ?? ''))
    ?? { action: 'promote', section: '' };

  // Merit order (১ম at the top) — exactly the order the promotion modal shows.
  const ranked = orderByMeritAndRoll(sourceEntries, resultsTree);

  const knownSections = new Set(orderSections([
    ...Object.keys(asRecord(sectionRegistry?.[fromClassId])),
    ...(Array.isArray(options?.targetSections) ? options.targetSections : []),
    ...sourceEntries.map((entry) => sectionSegment(entry.record?.section)),
  ]));

  /* ------------------------------------------------------------------ *
   * Roll plan of the whole batch — the single source of truth.
   *
   * `planPromotionRolls` hands clean `১..n` numbers (in merit order) to the pupils
   * promoted INTO a class from a lower one, and pushes everybody already sitting in
   * that class (including the `এই ক্লাসেই থাকুক` pupils) AFTER them, so a class that
   * receives lower-class students never ends up with two pupils sharing a roll. A
   * bucket that receives nobody keeps its residents' numbers and simply appends the
   * batch's own pupils at the very end.
   *
   * The stored roster (`studentsNode`, every class) is used as the resident source, so
   * a demoted/kept pupil is numbered against the pupils who really are in the class.
   * ------------------------------------------------------------------ */
  const storedByClass = flattenEnrollmentNode(studentsNode);
  const storedRoster = Object.entries(storedByClass).flatMap(([classId, entries]) => (
    Object.entries(asRecord(entries)).map(([studentMasterId, record]) => ({
      ...record,
      id: studentMasterId,
      classId: classKey(classId),
      section: sectionSegment(record?.section),
    }))
  ));
  const batchDecisions = ranked.map((entry) => {
    const decision = decisionOf(entry);
    const sourceSection = sectionSegment(entry.record?.section);
    return {
      id: entry.studentMasterId,
      action: decision.action === 'retain' ? 'retain' : 'promote',
      targetClassId: decision.action === 'retain' ? fromClassId : nextClassId,
      section: sectionSegment(decision.section === '' ? sourceSection : decision.section),
    };
  });
  const rollPlan = planPromotionRolls({
    entries: batchDecisions,
    roster: storedRoster,
    movingIds: sourceEntries.map((entry) => entry.studentMasterId),
    // A resident's merit is published in THEIR OWN class, not in the source class.
    meritOf: (student) => finalMeritOf(resultsTree, student.classId, student.id).meritPosition,
  });

  return writeClassPromotion({
    fromClassId, nextClassId, yearKey, basePath, yearPath, now,
    ranked, knownSections, decisionOf, resultsTree, masterMap, rollPlan, storedRoster,
  });
}

/** Writes one class's promotion: destination rows, registry, masters, year meta. */
async function writeClassPromotion({
  fromClassId, nextClassId, yearKey, basePath, yearPath, now,
  ranked, knownSections, decisionOf, resultsTree, masterMap,
  rollPlan = new Map(), storedRoster = [],
}) {
  const patch = {};
  const archivePatch = {};
  const masterUpdates = {};
  let promotedCount = 0;
  let retainedCount = 0;
  let archivedCount = 0;
  /** `{ [studentMasterId]: roll }` — the authoritative rolls of this batch. */
  const assignment = {};
  // Fallback numbering for a pupil the plan did not cover (never expected, but a
  // promotion must always write a valid roll).
  const fallbackRolls = new Map();
  const fallbackRoll = (targetClassId, section) => {
    const key = `${targetClassId}/${section}`;
    fallbackRolls.set(key, (fallbackRolls.get(key) ?? 0) + 1);
    return fallbackRolls.get(key);
  };
  const highestPlanned = [...rollPlan.values()].reduce((max, roll) => Math.max(max, Number(roll) || 0), 0);
  const batchRollOf = (entry, targetClassId, section) => {
    const planned = normalizeRoll(rollPlan.get(String(entry.studentMasterId)));
    if (planned) return planned;
    return highestPlanned + fallbackRoll(targetClassId, section);
  };

  ranked.forEach((entry) => {
    const decision = decisionOf(entry);
    const sourceSection = sectionSegment(entry.record?.section);
    const merit = finalMeritOf(resultsTree, entry.sourceClassId ?? fromClassId, entry.studentMasterId);
    const legacyId = entry.record?.legacyId ?? entry.record?.id ?? entry.studentMasterId;
    const graduated = decision.action !== 'retain' && nextClassId === 'archive';
    // A blank choice keeps the pupil's own শাখা; any other label is accepted as-is.
    const section = sectionSegment(decision.section === '' ? sourceSection : decision.section);
    // The destination folder a pupil lands in (its own class when retained).
    const targetClassId = decision.action === 'retain' ? fromClassId : nextClassId;
    knownSections.add(section);

    // Rolls come from the batch plan: clean ১, ২, ৩… in merit order inside each
    // destination class AND শাখা, with every already-present pupil placed after them.
    const roll = graduated ? normalizeRoll(entry.record?.roll) : batchRollOf(entry, targetClassId, section);
    if (!graduated) assignment[entry.studentMasterId] = roll;

    // The source row always goes away: a pupil is never listed twice.
    patch[`${fromClassId}/${sourceSection}/${entry.studentMasterId}`] = null;

    if (decision.action === 'retain') {
      // `এই ক্লাসেই থাকুক` — same class, possibly a different শাখা. Any promotion
      // marker from an earlier run is cleared, so a repeating pupil is never listed
      // as "নতুন উত্তীর্ণ" in the class they already sat in.
      retainedCount += 1;
      patch[`${fromClassId}/${section}/${entry.studentMasterId}`] = cleanForCloud({
        ...entry.record,
        studentMasterId: entry.studentMasterId,
        legacyId,
        classId: fromClassId,
        section,
        roll,
        status: 'active',
        year: yearKey,
        previousClassId: null,
        promotedFromClass: null,
        promotedFromYear: null,
        promotedAt: null,
        isNewPromotion: false,
        meritPosition: merit.meritPosition,
        gpa: merit.gpa,
        grade: merit.grade,
        retainedAt: now,
        updatedAt: now,
      });
    } else if (graduated) {
      // Class-5 leavers: this year's year-wise `passedArchive`. The pupil is filed
      // both directly under the archive and inside `passedArchive/years/{year}`, so
      // "who passed in which year" is readable without walking every year node.
      archivedCount += 1;
      const archivedRecord = cleanForCloud({
        ...entry.record,
        studentMasterId: entry.studentMasterId,
        legacyId,
        classId: fromClassId,
        section: sourceSection,
        status: 'passed',
        year: yearKey,
        passedYear: yearKey,
        archivedYear: yearKey,
        archivedFromClass: fromClassId,
        promotedFromClass: fromClassId,
        promotedFromYear: yearKey,
        promotedAt: now,
        isNewPromotion: true,
        meritPosition: merit.meritPosition,
        gpa: merit.gpa,
        grade: merit.grade,
        grandTotal: merit.grandTotal,
        passedAt: now,
        updatedAt: now,
      });
      archivePatch[entry.studentMasterId] = archivedRecord;
      // Year-wise flows: `passedArchive/years/{year}/{id}` (canonical folder) and
      // `passedArchive/{year}/{id}` (year-keyed alias). Both are readable by
      // `studentService.buildYearRoster`, so "who passed in which year" is always
      // answerable without walking every year node.
      archivePatch[`years/${yearKey}/${entry.studentMasterId}`] = archivedRecord;
      archivePatch[`${yearKey}/${entry.studentMasterId}`] = archivedRecord;
    } else {
      // `উত্তীর্ণ`: the next class, inside the SAME year partition.
      //
      // The NEW class row must NOT inherit the previous class's published result
      // stamps (`meritPosition` / `gpa` / `grade` / `grandTotal`): that figure belongs
      // to the class the pupil just left. Until the new class has its own marks, the
      // UI therefore shows `০০` / `ফলাফল নেই` — nothing is deleted, the old year/class
      // result row stays exactly where it is.
      promotedCount += 1;
      patch[`${nextClassId}/${section}/${entry.studentMasterId}`] = cleanForCloud({
        ...entry.record,
        studentMasterId: entry.studentMasterId,
        legacyId,
        classId: nextClassId,
        section,
        roll,
        status: 'active',
        year: yearKey,
        previousClassId: fromClassId,
        promotedFromClass: fromClassId,
        promotedFromYear: yearKey,
        academicYear: yearKey,
        isNewPromotion: true,
        meritPosition: null,
        gpa: null,
        grade: '',
        grandTotal: null,
        promotedAt: now,
        updatedAt: now,
      });
    }

    // Permanent identity: personal fields only, plus the new current class.
    masterUpdates[entry.studentMasterId] = buildMasterUpdate(
      masterMap?.[entry.studentMasterId],
      entry.record,
      {
        studentMasterId: entry.studentMasterId,
        now,
        extra: graduated
          ? {
            currentClassId: 'archived',
            overallStatus: 'graduated',
            graduatedYear: yearKey,
            archivedYear: yearKey,
          }
          : { currentClassId: targetClassId, academicYear: yearKey },
      },
    );
  });

  /* ------------------------------------------------------------------ *
   * Displaced residents.
   *
   * When pupils are promoted INTO a class, the pupils already sitting there are
   * pushed AFTER them (see `planPromotionRolls`), and a resident whose stored roll is
   * a duplicate or a legacy suffix notation (`১-১`) is repaired. Their destination row
   * must therefore be rewritten with the new roll — otherwise two pupils would keep
   * the same number in the same class + শাখা after a refresh.
   * ------------------------------------------------------------------ */
  const batchIds = new Set(ranked.map((entry) => String(entry.studentMasterId)));
  /** `{ [studentMasterId]: roll }` — every row this batch renumbered. */
  const rolls = { ...assignment };
  (Array.isArray(storedRoster) ? storedRoster : []).forEach((student) => {
    const id = String(student?.id ?? '').trim();
    if (!id || batchIds.has(id)) return;
    const planned = Number(rollPlan.get(id));
    if (!Number.isFinite(planned) || planned < 1) return;
    const storedRoll = normalizeRoll(student.roll);
    if (planned === storedRoll) return;
    const storageClassId = classKey(student.classId);
    const section = sectionSegment(student.section);
    patch[`${storageClassId}/${section}/${id}`] = cleanForCloud({
      ...student,
      id: undefined,
      studentMasterId: String(student.studentMasterId ?? id),
      legacyId: student.legacyId ?? student.id ?? id,
      classId: storageClassId,
      section,
      roll: planned,
      year: yearKey,
      updatedAt: now,
    });
    rolls[id] = planned;
  });

  /** `{ 'class-4/ক': <highest roll used> }` — the auditable summary of the batch. */
  const sections = {};
  Object.entries(assignment).forEach(([studentMasterId, roll]) => {
    const entry = ranked.find((row) => String(row.studentMasterId) === studentMasterId);
    if (!entry) return;
    const decision = decisionOf(entry);
    const targetClassId = decision.action === 'retain' ? fromClassId : nextClassId;
    if (!targetClassId || targetClassId === 'archive') return;
    const section = sectionSegment(decision.section === '' ? entry.record?.section : decision.section);
    const key = `${targetClassId}/${section}`;
    sections[key] = Math.max(sections[key] ?? 0, Number(roll) || 0);
  });

  /* ------------------------------------------------------------------ *
   * PRIMARY vs SECONDARY writes.
   *
   * The promotion itself is the pair of roster writes:
   *   - `sessions/{year}/students`  (promoted + retained pupils)
   *   - `sessions/{year}/passedArchive` (Class-5 leavers)
   * If those succeed the movement really happened, so the save MUST NOT be
   * reported as failed just because one of the non-critical side writes below
   * (permanent identity, শাখা registry, year audit log) hit a permission rule or
   * a transient network hiccup.
   *
   * Secondary writes are still attempted (and retried once), but only the PRIMARY
   * verdict decides `synced`.
   * ------------------------------------------------------------------ */
  /* ------------------------------------------------------------------ *
   * PRIMARY writes — ONE atomic multi-path update.
   *
   * The promotion itself is the pair of roster writes
   * (`sessions/{year}/students` + `sessions/{year}/passedArchive`). They are sent as
   * a SINGLE root-relative `update()` on `sessions/{year}`, so a promoted pupil can
   * never be listed in the next class while still sitting in the old one (or vanish
   * from both if the connection drops mid-write).
   *
   * If that write succeeds the movement really happened, so the save MUST NOT be
   * reported as failed just because one of the non-critical side writes below
   * (permanent identity, শাখা registry, year audit log) hit a permission rule or a
   * transient network hiccup.
   * ------------------------------------------------------------------ */
  const primaryPatch = {};
  Object.entries(patch).forEach(([key, value]) => { primaryPatch[`students/${key}`] = value; });
  Object.entries(archivePatch).forEach(([key, value]) => { primaryPatch[`passedArchive/${key}`] = value; });

  const primaryResults = Object.keys(primaryPatch).length
    ? [await safeUpdate(yearPath, primaryPatch)]
    : [];
  const primarySynced = primaryResults.every((entry) => entry?.synced !== false);

  /** `[{ path, patch }]` — non-critical side writes, ranked after the roster. */
  const secondaryWrites = [];

  // Declared শাখা registry (so an empty-but-created শাখা survives a refresh).
  const registryPatch = {};
  knownSections.forEach((section) => {
    registryPatch[`${fromClassId}/${section}`] = true;
    if (nextClassId !== 'archive') registryPatch[`${nextClassId}/${section}`] = true;
  });
  if (Object.keys(registryPatch).length > 0) {
    secondaryWrites.push({ path: `${yearPath}/meta/sections`, patch: registryPatch });
  }

  if (Object.keys(masterUpdates).length > 0) {
    secondaryWrites.push({ path: `${basePath}/studentMaster`, patch: masterUpdates });
  }

  // The year keeps its own auditable log, readable by every teacher after a refresh.
  secondaryWrites.push({
    path: `${yearPath}/meta`,
    patch: cleanForCloud({
      year: yearKey,
      lastPromotionAt: now,
      lastPromotion: {
        fromClassId,
        nextClassId,
        promoted: promotedCount,
        retained: retainedCount,
        archived: archivedCount,
        sections,
        at: now,
      },
      updatedAt: now,
    }),
  });

  // Secondary writes never flip the save verdict. A single retry keeps a transient
  // hiccup from leaving the permanent identity / registry / audit log stale.
  const secondaryResults = await Promise.all(secondaryWrites.map(async ({ path, patch: value }) => {
    const first = await safeUpdate(path, value).catch(() => ({ synced: false }));
    if (first?.synced !== false) return first;
    return safeUpdate(path, value).catch(() => ({ synced: false }));
  }));

  // উত্তরণে শিক্ষার্থী সংখ্যা বদলাতে পারে — প্যানেল সারসংক্ষেপ stale।
  if (primarySynced) await markAdminSchoolStale(normalized.schoolId);

  return {
    // The promotion is saved when the ROSTER write succeeded. Secondary/audit
    // writes never mark it as failed (that was the false "সেভ ব্যর্থ হয়েছে").
    synced: primarySynced,
    partial: !secondaryResults.every((entry) => entry?.synced !== false),
    year: yearKey,
    fromClassId,
    nextClassId,
    promotedCount,
    retainedCount,
    archivedCount,
    sections,
    // Authoritative `{ studentMasterId: roll }` of this batch, so the roster hook can
    // mirror exactly what was written instead of re-deriving it.
    assignment: rolls,
  };
}

/** `promoteClassInYear` for callers that only hold a bare `schoolId`. */
export async function promoteClassSession(schoolId, year, options = {}) {
  const reference = schoolIdOf(schoolId);
  if (!reference) return { synced: false, promotedCount: 0, reason: 'missing-school' };
  const location = resolveSchoolLocation(reference) ?? await hydrateSchoolLocation(reference);
  if (!location) return { synced: false, promotedCount: 0, reason: 'missing-location' };
  return promoteClassInYear(location, year, options);
}
export function subscribeSchoolsByLocation(location, callback, onStatus) {
  const { divisionId, districtId, upazilaId } = location ?? {};
  if (!divisionId || !districtId || !upazilaId) {
    callback([]);
    return () => {};
  }
  const path = dbPaths.schoolIndex(divisionId, districtId, upazilaId);
  return safeSubscribe(
    path,
    (value) => {
      const remote = asRecord(value);
      const visible = Object.values(remote)
        .filter((school) => school && school.id && !school.isDeleted)
        .sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''), 'bn'));
      callback(visible);
    },
    {},
    onStatus,
  );
}

export function subscribeAllIndexedSchools(callback, onStatus) {
  return safeSubscribe(dbPaths.schoolIndexAll(), (value) => callback(asRecord(value)), {}, onStatus);
}

export async function readSchoolRecord(location, schoolId) {
  if (!schoolId) return null;
  const { divisionId, districtId, upazilaId } = location ?? {};
  const cached = rememberSchoolLocation({ schoolId, divisionId, districtId, upazilaId });
  const indexValue = divisionId && districtId && upazilaId
    ? await safeRead(getSchoolIndexEntryPath(divisionId, districtId, upazilaId, schoolId), null)
    : null;

  let record = indexValue;
  if (cached) {
    const profilePath = `${getSchoolBasePath(cached)}/profile`;
    const profile = await safeRead(profilePath, null);
    if (profile && typeof profile === 'object') record = { ...(indexValue ?? {}), ...profile };
  }
  if (!record) {
    const pointer = await safeRead(getSchoolLocatorPath(schoolId), null);
    if (pointer && !pointer.isDeleted) {
      const resolved = rememberSchoolLocation({ ...pointer, schoolId });
      if (resolved) {
        const profile = await safeRead(`${getSchoolBasePath(resolved)}/profile`, null);
        record = profile || pointer;
      }
    }
  }
  if (!record) return null;
  return { ...record, id: schoolId, isDeleted: Boolean(record.isDeleted) };
}

export async function registerSchoolInHierarchy(location, school) {
  const now = new Date().toISOString();
  const id = String(school?.id ?? '').trim() || buildSchoolId(location, school?.name);
  if (!id) return { synced: false, school: null };
  const normalized = normalizeLocation({
    divisionId: location?.divisionId,
    districtId: location?.districtId,
    upazilaId: location?.upazilaId,
    schoolId: id,
  });
  if (!normalized) return { synced: false, school: null };

  const indexPath = getSchoolIndexEntryPath(
    normalized.divisionId,
    normalized.districtId,
    normalized.upazilaId,
    id,
  );
  const basePath = getSchoolBasePath(normalized);
  const existing = await safeRead(indexPath, null);
  rememberSchoolLocation(normalized);

  const merged = { ...(location ?? {}), ...(school ?? {}), id };
  const activeYear = normalizeSessionYear(
    merged?.activeYear ?? merged?.academicYear ?? merged?.session,
    DEFAULT_ACTIVE_YEAR,
  ) || DEFAULT_ACTIVE_YEAR;
  const writes = [];

  writes.push(await safeUpdate(indexPath, buildIndexEntry({
    ...merged,
    id,
    ...normalized,
    isDeleted: false,
  }, now)));

  const currentProfile = await safeRead(`${basePath}/profile`, null);
  const profilePatch = currentProfile && typeof currentProfile === 'object' && Object.keys(currentProfile).length > 0
    ? null
    : buildProfileEntry(id, normalized, merged, now);
  if (profilePatch) writes.push(await safeUpdate(`${basePath}/profile`, profilePatch));

  writes.push(await ensureSchoolYearBuckets(normalized, activeYear));

  const founder = school?.founder && typeof school.founder === 'object' ? school.founder : null;
  const uid = String(founder?.uid ?? '').trim();
  let founderGranted = false;
  if (uid) {
    // Brand-new school: the creator becomes founder/admin. Security rules only
    // allow a self-approved founder record while the school has NO teacher
    // records yet, so a name collision with an existing school is refused by
    // the database itself and the caller falls through to a pending join.
    const ownRecord = await safeRead(`${basePath}/teachers/${uid}`, null);
    if (ownRecord && typeof ownRecord === 'object' && ownRecord.isDeleted !== true) {
      founderGranted = ownRecord.isFounder === true && ownRecord.status === MEMBER_STATUS.APPROVED;
    } else {
      const founderName = String(founder.name ?? school?.createdBy ?? '').trim() || 'প্রতিষ্ঠাতা অ্যাডমিন';
      const teacher = cleanForCloud({
        uid,
        name: founderName,
        designation: String(founder.designation ?? 'সহকারী শিক্ষক').trim() || 'সহকারী শিক্ষক',
        email: founder.email ?? '',
        phone: founder.phone ?? '',
        role: 'school_admin',
        schoolId: id,
        divisionId: normalized.divisionId,
        districtId: normalized.districtId,
        upazilaId: normalized.upazilaId,
        status: MEMBER_STATUS.APPROVED,
        isFounder: true,
        isAdmin: true,
        canApprove: true,
        adminLevel: null,
        isDeleted: false,
        approvedAt: now,
        approvedBy: uid,
        approvedByName: founderName,
        joinedAt: now,
        createdAt: now,
        updatedAt: now,
      });
      const founderWrite = await safeUpdate(`${basePath}/teachers/${uid}`, teacher);
      writes.push(founderWrite);
      founderGranted = founderWrite?.synced !== false;
      if (founderGranted) {
        await syncApprovedMemberIndex(id, uid, true);
      }
      writes.push(await safeUpdate(getUserPath(uid), {
        uid,
        name: teacher.name,
        email: teacher.email ?? '',
        role: 'school_admin',
        schoolId: id,
        divisionId: normalized.divisionId,
        districtId: normalized.districtId,
        upazilaId: normalized.upazilaId,
        status: MEMBER_STATUS.APPROVED,
        isDeleted: false,
        updatedAt: now,
      }));
    }
  }

  writes.push(await safeUpdate(getSchoolLocatorPath(id), {
    schoolId: id,
    divisionId: normalized.divisionId,
    districtId: normalized.districtId,
    upazilaId: normalized.upazilaId,
    isDeleted: false,
    updatedAt: now,
  }));
  rememberSchoolLocation(normalized);

  const synced = writes.every((entry) => entry?.synced !== false);
  // Admin Panel summary basics (best-effort; counts preserved by merge).
  // Runs after the founder + locator writes so membership rules can pass;
  // a non-member caller is simply refused by rules and nothing breaks.
  await syncAdminSchoolSummary(id, {
    name: merged.name ?? merged.schoolName ?? existing?.name ?? '',
    divisionId: normalized.divisionId,
    districtId: normalized.districtId,
    upazilaId: normalized.upazilaId,
    emisCode: merged.emisCode ?? existing?.emisCode ?? '',
    headTeacher: merged.headTeacher ?? '',
    verified: Boolean(existing?.verified),
    createdAt: currentProfile?.createdAt ?? now,
    academicYear: activeYear,
    isDeleted: false,
  }, { markStale: true });
  return {
    synced,
    school: {
      ...merged,
      id,
      ...normalized,
      isAvailable: true,
      verified: Boolean(existing?.verified),
      createdAt: currentProfile?.createdAt ?? now,
      createdBy: school?.createdBy ?? null,
    },
    created: true,
    founder: founderGranted,
  };
}

/**
 * Marks a school verified/unverified in BOTH places that display it — the
 * public directory entry and the school profile — in one atomic write, so
 * the Schools list and the sidebar badge can never disagree. Security rules
 * reserve `verified*` fields to the platform owner; there is no admin UI for
 * this yet (owner calls it from the future Admin Panel).
 */
export async function setSchoolVerified(location, schoolId, verified, actorUid = '') {
  const normalized = normalizeLocation({
    divisionId: location?.divisionId,
    districtId: location?.districtId,
    upazilaId: location?.upazilaId,
    schoolId,
  });
  if (!normalized) return { synced: false };
  const now = new Date().toISOString();
  const patch = {
    verified: Boolean(verified),
    verifiedAt: now,
    verifiedBy: String(actorUid || ''),
  };
  const indexPath = getSchoolIndexEntryPath(
    normalized.divisionId,
    normalized.districtId,
    normalized.upazilaId,
    schoolId,
  );
  const profilePath = `${getSchoolBasePath(normalized)}/profile`;
  const result = await safeMultiPathUpdate(Object.fromEntries([
    ...Object.entries(patch).map(([key, value]) => [`${indexPath}/${key}`, value]),
    ...Object.entries(patch).map(([key, value]) => [`${profilePath}/${key}`, value]),
  ]));
  if (result?.synced !== false) {
    await syncAdminSchoolSummary(schoolId, {
      divisionId: normalized.divisionId,
      districtId: normalized.districtId,
      upazilaId: normalized.upazilaId,
      verified: patch.verified,
      verifiedAt: patch.verifiedAt,
      verifiedBy: patch.verifiedBy,
    });
  }
  return result;
}

export async function ensureDemoSchoolInHierarchy(extra = {}) {
  const location = normalizeLocation({ ...DEMO_SCHOOL_LOCATION, ...extra });
  if (!location) return { synced: false, school: null };
  rememberSchoolLocation(location);
  const name = String(extra.name ?? '').trim() || 'আদর্শ সরকারি প্রাথমিক বিদ্যালয় (ডেমো)';
  return registerSchoolInHierarchy({ ...location, ...extra }, {
    id: location.schoolId,
    name,
    emisCode: extra.emisCode ?? '133701',
    villageOrUnion: extra.villageOrUnion ?? '',
    activeYear: extra.activeYear ?? DEFAULT_ACTIVE_YEAR,
    createdBy: extra.createdBy ?? 'ডেমো সিড',
  });
}

export async function updateSchoolInHierarchy(location, schoolId, patch) {
  const normalized = normalizeLocation({
    divisionId: location?.divisionId,
    districtId: location?.districtId,
    upazilaId: location?.upazilaId,
    schoolId,
  });
  if (!normalized) return { synced: false };
  rememberSchoolLocation(normalized);
  const now = new Date().toISOString();
  const indexPath = getSchoolIndexEntryPath(
    normalized.divisionId,
    normalized.districtId,
    normalized.upazilaId,
    schoolId,
  );
  const existing = await safeRead(indexPath, {});
  const merged = { ...existing, ...patch, id: schoolId };
  const results = await Promise.all([
    safeUpdate(indexPath, buildIndexEntry({ ...merged, isDeleted: Boolean(existing?.isDeleted) }, now)),
    safeUpdate(`${getSchoolBasePath(normalized)}/profile`, cleanForCloud(pickProfileFields(merged)) ?? {}),
    safeUpdate(getSchoolLocatorPath(schoolId), { schoolId, ...normalized, updatedAt: now }),
  ]);
  const synced = results.every((entry) => entry?.synced !== false);
  if (synced) {
    await syncAdminSchoolSummary(schoolId, {
      name: merged.name ?? merged.schoolName ?? '',
      divisionId: normalized.divisionId,
      districtId: normalized.districtId,
      upazilaId: normalized.upazilaId,
      emisCode: merged.emisCode ?? '',
      headTeacher: merged.headTeacher ?? '',
      ...(merged.verified !== undefined ? { verified: Boolean(merged.verified) } : {}),
      ...(merged.createdAt ? { createdAt: merged.createdAt } : {}),
      academicYear: normalizeSessionYear(merged.activeYear ?? merged.academicYear, '') || undefined,
      isDeleted: Boolean(existing?.isDeleted),
    }, { markStale: true });
  }
  return { synced };
}

export async function syncSchoolRegistryWithProfile(schoolId, previous = {}, next = {}) {
  if (!schoolId) return { synced: true };
  const oldLocation = normalizeLocation({
    divisionId: previous.divisionId,
    districtId: previous.districtId,
    upazilaId: previous.upazilaId,
    schoolId,
  });
  const newLocation = normalizeLocation({
    divisionId: next.divisionId || previous.divisionId,
    districtId: next.districtId || previous.districtId,
    upazilaId: next.upazilaId || previous.upazilaId,
    schoolId,
  });
  if (!newLocation) return { synced: true };

  const now = new Date().toISOString();
  const name = next.name ?? next.schoolName ?? previous.name ?? previous.schoolName ?? '';
  const emisCode = next.emisCode ?? previous.emisCode ?? '';
  rememberSchoolLocation(newLocation);

  const newIndexPath = getSchoolIndexEntryPath(
    newLocation.divisionId,
    newLocation.districtId,
    newLocation.upazilaId,
    schoolId,
  );
  const current = await safeRead(newIndexPath, {});
  const tombstoned = current?.isDeleted === true;
  const results = await Promise.all([
    safeUpdate(newIndexPath, buildIndexEntry({
      id: schoolId,
      name,
      emisCode,
      ...newLocation,
      isDeleted: tombstoned,
      deletedAt: current?.deletedAt,
    }, now)),
    safeUpdate(getSchoolLocatorPath(schoolId), {
      schoolId,
      ...newLocation,
      isDeleted: tombstoned,
      updatedAt: now,
    }),
  ]);
  if (oldLocation) {
    const oldIndexPath = getSchoolIndexEntryPath(
      oldLocation.divisionId,
      oldLocation.districtId,
      oldLocation.upazilaId,
      schoolId,
    );
    if (oldIndexPath !== newIndexPath) results.push(await safeRemove(oldIndexPath));
  }
  const synced = results.every((entry) => entry?.synced !== false);
  if (synced) {
    // Profile-save path: keep the Admin Panel summary basics fresh too.
    await syncAdminSchoolSummary(schoolId, {
      name,
      divisionId: newLocation.divisionId,
      districtId: newLocation.districtId,
      upazilaId: newLocation.upazilaId,
      emisCode,
      headTeacher: next.headTeacher ?? previous.headTeacher ?? '',
      isDeleted: tombstoned,
    }, { markStale: true });
  }
  return { synced };
}

export async function softDeleteSchoolInHierarchy(location, schoolId) {
  const normalized = normalizeLocation({
    divisionId: location?.divisionId,
    districtId: location?.districtId,
    upazilaId: location?.upazilaId,
    schoolId,
  });
  if (!normalized) return { synced: false };
  rememberSchoolLocation(normalized);
  const now = new Date().toISOString();
  const tombstone = cleanForCloud({
    isDeleted: true,
    deletedAt: now,
    ...(location?.actorUid ? { deletedBy: location.actorUid } : {}),
    updatedAt: now,
  });
  const results = await Promise.all([
    safeUpdate(getSchoolIndexEntryPath(
      normalized.divisionId,
      normalized.districtId,
      normalized.upazilaId,
      schoolId,
    ), tombstone),
    safeUpdate(`${getSchoolBasePath(normalized)}/profile`, tombstone),
    safeUpdate(getSchoolLocatorPath(schoolId), {
      schoolId,
      ...normalized,
      isDeleted: true,
      deletedAt: now,
      updatedAt: now,
    }),
  ]);
  const synced = results.every((entry) => entry?.synced !== false);
  if (synced) {
    await syncAdminSchoolSummary(schoolId, {
      divisionId: normalized.divisionId,
      districtId: normalized.districtId,
      upazilaId: normalized.upazilaId,
      isDeleted: true,
    }, { markStale: true });
  }
  return { synced };
}

async function resolveSchoolTeachersPath(schoolId) {
  const location = await hydrateSchoolLocation(schoolId);
  if (location) {
    const base = getSchoolBasePath(location);
    if (base) return `${base}/teachers`;
  }
  return dbPaths.teachers(schoolId);
}

export function subscribeSchoolTeachers(schoolId, callback, onStatus) {
  if (!schoolId) {
    callback({});
    return () => {};
  }
  let primary = {};
  let legacy = {};
  let disposed = false;
  let upgraded = false;

  const emit = () => {
    if (disposed) return;
    callback({ ...asRecord(legacy), ...asRecord(primary) });
  };

  // Capture the initial path BEFORE hydration: while the location is
  // uncached this is the legacy `schoolData/{id}/teachers`, and hydration
  // fills the cache, so a fresh `dbPaths.teachers(schoolId)` afterwards
  // would already return the hierarchical path and the upgrade below
  // would never trigger.
  const initialPath = dbPaths.teachers(schoolId);
  let offPrimary = safeSubscribe(initialPath, (value) => {
    if (upgraded) return;
    primary = asRecord(value);
    emit();
  }, {}, onStatus);

  const attachPrimary = (path) => {
    upgraded = true;
    const off = safeSubscribe(path, (value) => {
      primary = asRecord(value);
      emit();
    }, {}, onStatus);
    if (disposed) off?.();
    else offPrimary = off;
  };

  const offLegacy = safeSubscribe(dbPaths.legacyMembers(schoolId), (value) => {
    legacy = asRecord(value);
    emit();
  }, {}, onStatus);

  hydrateSchoolLocation(schoolId)
    .then((location) => {
      if (disposed || !location) return;
      const hierarchical = `${getSchoolBasePath(location)}/teachers`;
      if (!hierarchical || hierarchical === initialPath) return;
      const previous = offPrimary;
      attachPrimary(hierarchical);
      previous?.();
    })
    .catch(() => {});

  return () => {
    disposed = true;
    offPrimary?.();
    offLegacy?.();
  };
}

export function subscribeActiveSchoolTeachers(schoolId, callback, onStatus) {
  return subscribeSchoolTeachers(schoolId, (members) => {
    callback(Object.fromEntries(
      Object.entries(members ?? {}).filter(([, member]) => isLiveMember(member)),
    ));
  }, onStatus);
}

/**
 * One teacher record, read as a LEAF (`teachers/{uid}`). Security rules let a
 * pending/non-member user read only their own record, never the whole list —
 * login, join and approval-waiting all depend on this leaf read.
 */
export async function readSchoolTeacher(schoolId, memberId) {
  if (!schoolId || !memberId) return null;
  const targetPath = await resolveSchoolTeachersPath(schoolId);
  const record = await safeRead(`${targetPath}/${memberId}`, null);
  if (record && typeof record === 'object') return record;
  const fallbackPath = dbPaths.teachers(schoolId);
  if (fallbackPath !== targetPath) {
    const fallback = await safeRead(`${fallbackPath}/${memberId}`, null);
    if (fallback && typeof fallback === 'object') return fallback;
  }
  const legacy = await safeRead(`${dbPaths.legacyMembers(schoolId)}/${memberId}`, null);
  return legacy && typeof legacy === 'object' ? legacy : null;
}

/**
 * Live subscription to ONE teacher record (own membership watch). Merges the
 * legacy member leaf underneath the hierarchical record.
 */
export function subscribeSchoolTeacher(schoolId, memberId, callback, onStatus) {
  if (!schoolId || !memberId) {
    callback(null);
    return () => {};
  }
  let primary = null;
  let legacy = null;
  let disposed = false;
  const emit = () => { if (!disposed) callback(primary ?? legacy ?? null); };
  // Capture the initial path BEFORE hydration (same race as
  // subscribeSchoolTeachers): while the location is uncached this is the
  // legacy `schoolData/{id}/teachers/{memberId}`, and hydration fills the
  // cache, so a fresh `dbPaths.teachers(schoolId)` afterwards would already
  // return the hierarchical path and the upgrade below would never trigger.
  const initialPath = `${dbPaths.teachers(schoolId)}/${memberId}`;
  let offPrimary = safeSubscribe(initialPath, (value) => {
    primary = value && typeof value === 'object' ? value : null;
    emit();
  }, null, onStatus);
  const offLegacy = safeSubscribe(`${dbPaths.legacyMembers(schoolId)}/${memberId}`, (value) => {
    legacy = value && typeof value === 'object' ? value : null;
    emit();
  }, null, onStatus);
  hydrateSchoolLocation(schoolId)
    .then((location) => {
      if (disposed || !location) return;
      const hierarchical = `${getSchoolBasePath(location)}/teachers/${memberId}`;
      if (!hierarchical || hierarchical === initialPath) return;
      const previous = offPrimary;
      offPrimary = safeSubscribe(hierarchical, (value) => {
        primary = value && typeof value === 'object' ? value : null;
        emit();
      }, null, onStatus);
      previous?.();
    })
    .catch(() => {});
  return () => {
    disposed = true;
    offPrimary?.();
    offLegacy?.();
  };
}

async function locateTeacherRecord(schoolId, memberId) {
  const targetPath = await resolveSchoolTeachersPath(schoolId);
  const record = await safeRead(`${targetPath}/${memberId}`, null);
  if (record && typeof record === 'object') {
    return { path: targetPath, record };
  }
  const fallbackPath = dbPaths.teachers(schoolId);
  if (fallbackPath !== targetPath) {
    const fallback = await safeRead(`${fallbackPath}/${memberId}`, null);
    if (fallback && typeof fallback === 'object') {
      return { path: fallbackPath, record: fallback };
    }
  }
  const legacy = await safeRead(`${dbPaths.legacyMembers(schoolId)}/${memberId}`, null);
  if (legacy && typeof legacy === 'object') {
    return { path: dbPaths.legacyMembers(schoolId), record: legacy };
  }
  return { path: targetPath, record: null };
}

async function writeTeacherRecord(schoolId, memberId, patch, known = null) {
  const located = known ?? await locateTeacherRecord(schoolId, memberId);
  const base = located.record ?? { uid: memberId, schoolId };
  const merged = cleanForCloud({
    ...base,
    ...patch,
    uid: memberId,
    schoolId,
    isDeleted: Boolean(patch?.isDeleted ?? base.isDeleted),
  });
  const result = await safeUpdate(located.path, { [memberId]: merged });
  return { result, member: merged };
}

export async function readUserPointer(uid) {
  if (!uid) return null;
  const pointer = await safeRead(dbPaths.user(uid), null);
  if (!pointer || typeof pointer !== 'object' || !pointer.schoolId) return null;
  rememberSchoolLocation(pointer);
  return pointer;
}

const currentAuthUid = () => {
  try {
    return auth?.currentUser?.uid ?? '';
  } catch {
    return '';
  }
};

/**
 * Maintains `approvedMemberIndex/{uid}/{schoolId}` — the index security rules
 * use to prove "approved teacher somewhere" for the global central-SMS node.
 * Rules verify the claim against the school's teachers record, so a forged
 * entry cannot be written. Called on approve/remove/leave/delete and as a
 * self-heal on login.
 */
export async function syncApprovedMemberIndex(schoolId, uid, approved) {
  if (!schoolId || !uid) return { synced: false };
  const path = `approvedMemberIndex/${uid}/${schoolId}`;
  return approved ? safeWrite(path, true) : safeRemove(path);
}

async function syncTeacherUserPointer(schoolId, member, location = null) {
  if (!member?.uid) return { synced: false };
  // The users/{uid} pointer is writable only by its owner (security rules).
  // An approver acting on someone else must not write it — a refused write
  // would poison the offline queue. The member's own login self-heals it.
  if (currentAuthUid() !== member.uid) return { synced: true, skipped: true };
  const resolved = location
    ?? rememberSchoolLocation({
      schoolId,
      divisionId: member.divisionId,
      districtId: member.districtId,
      upazilaId: member.upazilaId,
    })
    ?? await hydrateSchoolLocation(schoolId);
  const now = new Date().toISOString();
  const clean = cleanForCloud({
    uid: member.uid,
    schoolId,
    ...(resolved ?? {}),
    role: member.role ?? 'school_admin',
    name: member.name ?? '',
    email: member.email ?? '',
    phone: member.phone ?? '',
    status: member.status ?? MEMBER_STATUS.PENDING,
    isDeleted: Boolean(member.isDeleted),
    updatedAt: now,
  });
  const results = await Promise.all([
    safeUpdate(dbPaths.user(member.uid), clean),
    safeUpdate(dbPaths.userSchool(member.uid, schoolId), cleanForCloud({
      schoolId,
      name: member.schoolName ?? '',
      status: member.status ?? MEMBER_STATUS.PENDING,
      role: member.role ?? 'school_admin',
      adminLevel: null,
      isFounder: member.isFounder === true,
      isAdmin: member.isAdmin === true,
      canApprove: member.canApprove === true,
      isDeleted: Boolean(member.isDeleted),
      updatedAt: now,
    })),
  ]);
  // Admin Panel user-search entry (`adminSearch/users/{uid}`), self-written
  // only (rules: self or owner write, owner read — so no read-merge is
  // possible; a slash-key merge update preserves other schools' entries
  // and any fields this record does not carry). Best-effort: excluded from
  // the synced verdict so it can never break the pointer write.
  try {
    const digits = phoneDigitsOf(member.phone);
    await safeUpdate(`adminSearch/users/${member.uid}`, cleanForCloud({
      uid: member.uid,
      ...(member.name ? { name: member.name } : {}),
      ...(member.email ? { email: member.email } : {}),
      ...(member.phone ? { phone: member.phone } : {}),
      ...(digits ? { phoneDigits: digits } : {}),
      role: member.role ?? 'school_admin',
      [`schools/${schoolId}`]: cleanForCloud({
        schoolId,
        ...(member.schoolName ? { name: member.schoolName } : {}),
        status: member.status ?? MEMBER_STATUS.PENDING,
        isAdmin: member.isFounder === true || member.isAdmin === true
          || member.canApprove === true,
        isFounder: member.isFounder === true,
        canApprove: member.canApprove === true,
        isDeleted: Boolean(member.isDeleted),
        updatedAt: now,
      }),
      updatedAt: now,
    }));
  } catch {
    /* best-effort only */
  }
  return { synced: results.every((entry) => entry?.synced !== false) };
}

export async function registerSchoolTeacher(schoolId, member, { founder = false } = {}) {
  if (!schoolId || !member?.uid) return { synced: false, member: null };
  const location = rememberSchoolLocation({
    schoolId,
    divisionId: member.divisionId,
    districtId: member.districtId,
    upazilaId: member.upazilaId,
  }) ?? await hydrateSchoolLocation(schoolId);
  if (location) rememberSchoolLocation(location);

  const path = await resolveSchoolTeachersPath(schoolId);
  const now = new Date().toISOString();
  const candidate = cleanForCloud({
    ...member,
    uid: member.uid,
    schoolId,
    ...(location ?? {}),
    status: MEMBER_STATUS.PENDING,
    isFounder: false,
    isAdmin: false,
    canApprove: false,
    adminLevel: null,
    role: 'school_admin',
    isDeleted: false,
    createdAt: now,
    joinedAt: now,
  });

  // Leaf reads/writes only: security rules let a joiner touch just their own
  // teachers/{uid} record. Joining an existing school creates a PENDING
  // request; only that school's admin can approve it. Creating a brand-new
  // school (no teacher records yet) self-approves the founder — the rules
  // enforce both halves, so no client-side check can be bypassed.
  const existing = await safeRead(`${path}/${member.uid}`, null);
  if (existing && typeof existing === 'object' && existing.isDeleted !== true) {
    const pointer = await syncTeacherUserPointer(schoolId, existing, location);
    if (existing.status === MEMBER_STATUS.APPROVED) {
      await syncApprovedMemberIndex(schoolId, member.uid, true);
    }
    return { synced: pointer.synced !== false, member: existing, created: false };
  }

  const legacyRecord = await safeRead(`${dbPaths.legacyMembers(schoolId)}/${member.uid}`, null);
  if (legacyRecord && typeof legacyRecord === 'object' && legacyRecord.isDeleted !== true
    && path !== dbPaths.legacyMembers(schoolId)) {
    // Migrate the legacy member record verbatim (status/flags preserved;
    // rules compare them against the legacy copy), then drop the legacy leaf.
    const migrated = cleanForCloud({ ...legacyRecord, ...(location ?? {}), schoolId });
    const wrote = await safeUpdate(path, { [member.uid]: migrated });
    if (wrote?.synced !== false) {
      await safeRemove(`${dbPaths.legacyMembers(schoolId)}/${member.uid}`);
      const pointer = await syncTeacherUserPointer(schoolId, migrated, location);
      if (migrated.status === MEMBER_STATUS.APPROVED) {
        await syncApprovedMemberIndex(schoolId, member.uid, true);
      }
      return { synced: pointer.synced !== false, member: migrated, created: true };
    }
    // Migration refused (e.g. legacy-only school): keep using the legacy record..
    const pointer = await syncTeacherUserPointer(schoolId, legacyRecord, location);
    return { synced: pointer.synced !== false, member: legacyRecord, created: false };
  }

  if (founder === true) {
    const founderRecord = {
      ...candidate,
      status: MEMBER_STATUS.APPROVED,
      isFounder: true,
      isAdmin: true,
      canApprove: true,
      adminLevel: null,
      role: 'school_admin',
      approvedAt: now,
      approvedBy: member.uid,
      approvedByName: candidate.name || 'প্রতিষ্ঠাতা অ্যাডমিন',
    };
    const wrote = await safeUpdate(path, { [member.uid]: founderRecord });
    if (wrote?.synced !== false) {
      await syncApprovedMemberIndex(schoolId, member.uid, true);
      const pointer = await syncTeacherUserPointer(schoolId, founderRecord, location);
      return { synced: pointer.synced !== false, member: founderRecord, created: true };
    }
    // School already has teachers: fall through to a pending join request.
  }

  const result = await safeUpdate(path, { [member.uid]: candidate });
  const pointer = await syncTeacherUserPointer(schoolId, candidate, location);
  return { ...result, synced: result.synced || pointer.synced, member: candidate, created: true };
}

/**
 * May this actor approve/manage teachers of this school?
 * - Platform actor (Super Admin / Super Co-Admin, see
 *   isPlatformOwnerActor): always, in any school, member or not.
 * - Otherwise the actor's OWN teacher record decides: approved school
 *   admin (isFounder/isAdmin/canApprove). Ordinary approved teachers
 *   do not qualify.
 * - No record found (e.g. location not hydrated yet): fall back to the
 *   actor snapshot's flags.
 */
export async function canActorApprove(schoolId, actor) {
  if (!actor?.uid) return false;
  if (isPlatformOwnerActor(actor)) return true;
  if (actor.schoolId && actor.schoolId !== schoolId) return false;
  const member = await readSchoolTeacher(schoolId, actor.uid);
  if (member) return isFullAdminTeacher(member);
  return actor.isFounder === true || actor.isAdmin === true
    || actor.canApprove === true;
}

/** All teacher records of a school, hierarchical merged over legacy. */
async function readAllTeacherRecords(schoolId) {
  const path = await resolveSchoolTeachersPath(schoolId);
  const [primary, legacy] = await Promise.all([
    safeRead(path, {}),
    safeRead(dbPaths.legacyMembers(schoolId), {}),
  ]);
  return { ...asRecord(legacy), ...asRecord(primary) };
}

/** Full admins of the school other than `excludeUid` (sole-admin guard). */
async function otherFullAdmins(schoolId, excludeUid) {
  const teachers = await readAllTeacherRecords(schoolId);
  return Object.values(teachers).filter((row) => (
    row?.uid !== excludeUid && isFullAdminTeacher(row)
  ));
}

/**
 * Appoint/remove a school admin — the single school-level concept
 * (there is no school-level co-admin tier anymore).
 *
 * `makeAdmin`: true = school admin (isAdmin+canApprove set),
 * false = ordinary teacher (both cleared). The legacy `adminLevel`
 * field is null-cleaned on every write.
 * - Actor must be a platform actor (Super Admin / Super Co-Admin) or
 *   a school admin of THIS school; ordinary teachers are refused.
 * - Target must be an approved, non-deleted teacher.
 * - Founder target: only a platform actor may change them; removing
 *   admin from a founder also clears isFounder.
 * - Sole school admin: removal is blocked for EVERYONE, platform
 *   actors included — appoint another admin first
 *   (`reason: 'sole-admin'`).
 * - A legacy mirror record, when one exists, gets the same patch;
 *   approvedMemberIndex is re-synced; the Admin Panel summary is
 *   marked stale; the adminSearch entry is updated when the actor is
 *   a platform actor and an entry already exists (school admins
 *   cannot write another user's search entry — it self-heals on that
 *   user's next login).
 *
 * @returns {Promise<{ok:boolean, reason?:string, member?:object, isAdmin?:boolean}>}
 */
export async function setTeacherSchoolAdmin(schoolId, uid, makeAdmin, actor = null) {
  if (!schoolId || !uid) return { ok: false, reason: 'missing' };
  const grant = makeAdmin === true;
  const owner = isPlatformOwnerActor(actor);
  if (!owner && !await canActorApprove(schoolId, actor)) {
    return { ok: false, reason: 'no-permission' };
  }
  const located = await locateTeacherRecord(schoolId, uid);
  const target = located.record;
  if (!target) return { ok: false, reason: 'not-found' };
  if (target.isDeleted === true || target.status !== MEMBER_STATUS.APPROVED) {
    return { ok: false, reason: 'not-approved' };
  }
  if (target.isFounder === true && !owner) {
    return { ok: false, reason: 'founder-protected' };
  }
  if (!grant && isFullAdminTeacher(target)) {
    const others = await otherFullAdmins(schoolId, uid);
    if (others.length === 0) return { ok: false, reason: 'sole-admin' };
  }
  const now = new Date().toISOString();
  const patch = cleanForCloud({
    isAdmin: grant,
    canApprove: grant,
    adminLevel: null,
    // Platform actor removing admin from a founder clears the founder
    // flag; every other combination leaves isFounder exactly as it was.
    ...(target.isFounder === true && !grant
      ? { isFounder: false }
      : {}),
    updatedAt: now,
    ...(actor?.uid ? { updatedBy: actor.uid } : {}),
  });
  const { result, member: updated } = await writeTeacherRecord(schoolId, uid, patch, located);
  if (result?.synced === false) return { ok: false, reason: 'write-failed', member: updated };
  // Legacy mirror (or hierarchical counterpart) gets the identical patch.
  try {
    const mirrorPaths = [...new Set([
      await resolveSchoolTeachersPath(schoolId),
      dbPaths.teachers(schoolId),
      dbPaths.legacyMembers(schoolId),
    ])].filter((path) => path && path !== located.path);
    for (const path of mirrorPaths) {
      const mirror = await safeRead(`${path}/${uid}`, null);
      if (mirror && typeof mirror === 'object') {
        await safeUpdate(`${path}/${uid}`, patch);
      }
    }
  } catch {
    /* mirror sync is best-effort; the primary record already landed */
  }
  await syncApprovedMemberIndex(schoolId, uid, true);
  await syncTeacherUserPointer(schoolId, updated);
  if (owner) {
    try {
      const entry = await safeRead(`adminSearch/users/${uid}`, null);
      if (entry && typeof entry === 'object') {
        await safeUpdate(`adminSearch/users/${uid}`, cleanForCloud({
          [`schools/${schoolId}/isAdmin`]: grant,
          [`schools/${schoolId}/canApprove`]: grant,
          [`schools/${schoolId}/adminLevel`]: null,
          ...(target.isFounder === true && !grant
            ? { [`schools/${schoolId}/isFounder`]: false }
            : {}),
          updatedAt: now,
        }));
      }
    } catch {
      /* best-effort only */
    }
  }
  await markAdminSchoolStale(schoolId);
  return { ok: true, member: updated, isAdmin: grant };
}

export async function updateTeacherStatus(schoolId, memberId, status, actor = null) {
  if (!schoolId || !memberId || !Object.values(MEMBER_STATUS).includes(status)) return { synced: false };
  if (!await canActorApprove(schoolId, actor)) return { synced: false, reason: 'no-permission' };
  const located = await locateTeacherRecord(schoolId, memberId);
  const target = located.record;
  if (!target || target.isDeleted === true) return { synced: false };
  const owner = isPlatformOwnerActor(actor);
  // Founder target: only the platform owner may change their status.
  if (target.isFounder === true && !owner) return { synced: false, reason: 'founder-protected' };
  // Rejecting/pending-ing the sole full admin would orphan the school.
  if (status !== MEMBER_STATUS.APPROVED && isFullAdminTeacher(target)
    && (await otherFullAdmins(schoolId, memberId)).length === 0) {
    return { synced: false, reason: 'sole-admin' };
  }
  const now = new Date().toISOString();
  const patch = { status, updatedAt: now };
  if (status === MEMBER_STATUS.APPROVED) {
    // Approving never grants admin by itself — existing flags carry over
    // (an admin flag implies the approver flag).
    patch.canApprove = Boolean(target.canApprove) || Boolean(target.isAdmin);
    patch.adminLevel = null;
    patch.approvedAt = now;
    patch.approvedBy = actor?.uid || null;
    patch.approvedByName = actor?.name || actor?.email || actor?.uid || '';
  } else {
    patch.canApprove = false;
    patch.isAdmin = false;
    patch.adminLevel = null;
    // Owner rejecting a founder also clears the founder flag (demotion).
    if (target.isFounder === true) patch.isFounder = false;
  }
  if (actor?.uid) patch.updatedBy = actor.uid;
  const { result, member } = await writeTeacherRecord(schoolId, memberId, patch, located);
  await syncTeacherUserPointer(schoolId, member);
  await syncApprovedMemberIndex(schoolId, memberId, status === MEMBER_STATUS.APPROVED);
  await markAdminSchoolStale(schoolId);
  return result;
}

export async function updateTeacherApprover(schoolId, memberId, canApprove, actor = null) {
  if (!schoolId || !memberId || !await canActorApprove(schoolId, actor)) return { synced: false, reason: 'no-permission' };
  const located = await locateTeacherRecord(schoolId, memberId);
  const member = located.record;
  if (!member || member.isDeleted === true || member.status !== MEMBER_STATUS.APPROVED) return { synced: false };
  // Founder target: only the platform owner (founder stays full admin via
  // isFounder either way, so no sole-admin risk here).
  if (member.isFounder === true && !isPlatformOwnerActor(actor)) {
    return { synced: false, reason: 'founder-protected' };
  }
  const grant = Boolean(canApprove);
  const patch = { canApprove: grant, adminLevel: null, updatedAt: new Date().toISOString() };
  // Sole-admin guard: revoking the approver flag must not strip the
  // school's last school admin (canApprove is one of the admin flags).
  if (!grant && isFullAdminTeacher(member)
    && !isFullAdminTeacher({ ...member, ...patch })
    && (await otherFullAdmins(schoolId, memberId)).length === 0) {
    return { synced: false, reason: 'sole-admin' };
  }
  if (actor?.uid) patch.updatedBy = actor.uid;
  const { result, member: updated } = await writeTeacherRecord(schoolId, memberId, patch, located);
  await syncTeacherUserPointer(schoolId, updated);
  await markAdminSchoolStale(schoolId);
  return result;
}

export async function updateTeacherAdmin(schoolId, memberId, isAdmin, actor = null) {
  if (!schoolId || !memberId || !await canActorApprove(schoolId, actor)) return { synced: false, reason: 'no-permission' };
  const located = await locateTeacherRecord(schoolId, memberId);
  const member = located.record;
  if (!member || member.isDeleted === true || member.status !== MEMBER_STATUS.APPROVED) return { synced: false };
  if (member.isFounder === true && !isPlatformOwnerActor(actor)) {
    return { synced: false, reason: 'founder-protected' };
  }
  const admin = Boolean(isAdmin);
  const keepApprover = Boolean(member.canApprove && (actor?.isFounder || isPlatformOwnerActor(actor)));
  const patch = {
    isAdmin: admin,
    canApprove: admin ? true : keepApprover,
    adminLevel: null,
    updatedAt: new Date().toISOString(),
  };
  // Sole-admin guard: removing admin (with no approver flag kept) must
  // not strip the school's last school admin.
  if (!admin && isFullAdminTeacher(member)
    && !isFullAdminTeacher({ ...member, ...patch })
    && (await otherFullAdmins(schoolId, memberId)).length === 0) {
    return { synced: false, reason: 'sole-admin' };
  }
  if (actor?.uid) patch.updatedBy = actor.uid;
  const { result, member: updated } = await writeTeacherRecord(schoolId, memberId, patch, located);
  await syncTeacherUserPointer(schoolId, updated);
  await markAdminSchoolStale(schoolId);
  return result;
}

export async function softRemoveTeacher(schoolId, memberId, actor = null) {
  if (!schoolId || !memberId || !await canActorApprove(schoolId, actor)) return { synced: false, reason: 'no-permission' };
  const located = await locateTeacherRecord(schoolId, memberId);
  const member = located.record;
  if (!member) return { synced: false };
  // Founder target: only the platform owner may remove them, and even the
  // owner cannot remove the sole full admin (appoint another admin first).
  if (member.isFounder === true && !isPlatformOwnerActor(actor)) {
    return { synced: false, reason: 'founder-protected' };
  }
  if (isFullAdminTeacher(member)
    && (await otherFullAdmins(schoolId, memberId)).length === 0) {
    return { synced: false, reason: 'sole-admin' };
  }
  const now = new Date().toISOString();
  const patch = cleanForCloud({
    isDeleted: true,
    deletedAt: now,
    deletedBy: actor?.uid ?? null,
    status: MEMBER_STATUS.REJECTED,
    canApprove: false,
    isAdmin: false,
    adminLevel: null,
    ...(member.isFounder === true ? { isFounder: false } : {}),
    updatedAt: now,
  });
  const { result, member: updated } = await writeTeacherRecord(schoolId, memberId, patch, located);
  await syncTeacherUserPointer(schoolId, updated);
  await syncApprovedMemberIndex(schoolId, memberId, false);
  await markAdminSchoolStale(schoolId);
  return result;
}

export async function restoreSoftRemovedTeacher(schoolId, memberId, actor = null) {
  if (!schoolId || !memberId || !await canActorApprove(schoolId, actor)) return { synced: false, reason: 'no-permission' };
  const located = await locateTeacherRecord(schoolId, memberId);
  const member = located.record;
  if (!member || member.isDeleted !== true) return { synced: false };
  const now = new Date().toISOString();
  const patch = cleanForCloud({
    isDeleted: false,
    deletedAt: null,
    restoredAt: now,
    status: MEMBER_STATUS.PENDING,
    // Restored teachers re-apply as ordinary pending members:
    // no approver/admin flags survive a removal+restore cycle.
    adminLevel: null,
    isAdmin: false,
    canApprove: false,
    updatedAt: now,
    ...(actor?.uid ? { updatedBy: actor.uid } : {}),
  });
  const { result, member: updated } = await writeTeacherRecord(schoolId, memberId, patch, located);
  await syncTeacherUserPointer(schoolId, updated);
  await syncApprovedMemberIndex(schoolId, memberId, false);
  await markAdminSchoolStale(schoolId);
  return result;
}

/**
 * কোনো বিদ্যালয়ের একমাত্র অ্যাডমিন কি না — ওই বিদ্যালয়ে অনুমোদিত
 * প্রতিষ্ঠাতা/অ্যাডমিন আর কেউ না থাকলে true। বিদ্যালয় অ্যাডমিনশূন্য
 * হতে দেবে না — ছেড়ে যাওয়া ও অ্যাকাউন্ট ডিলিট, দুটোতেই এই পরীক্ষা লাগে।
 */
export async function isSoleAdmin(schoolId, memberId) {
  if (!schoolId || !memberId) return false;
  const teachers = await readAllTeacherRecords(schoolId);
  const target = Object.values(teachers).find((row) => row?.uid === memberId)
    ?? await readSchoolTeacher(schoolId, memberId);
  // Only a school admin can be the "sole admin" — an ordinary
  // teacher leaving a founderless school is not blocked by this guard.
  if (!isFullAdminTeacher(target)) return false;
  return (await otherFullAdmins(schoolId, memberId)).length === 0;
}

async function canSelfManage(schoolId, actor) {
  if (!schoolId || !actor?.uid) return null;
  const located = await locateTeacherRecord(schoolId, actor.uid);
  const member = located.record;
  if (!member || member.isDeleted === true) return null;
  if (!(member.status === MEMBER_STATUS.APPROVED || member.isFounder || member.isAdmin || member.canApprove)) return null;
  return { located, member };
}

/**
 * নিজের সদস্য-রেকর্ড সম্পূর্ণ মুছে ফেলা (হার্ড রিমুভ) — সদস্য নিজে, অথবা
 * অ্যাকাউন্ট ডিলিটের সময়। রেকর্ড + users/{uid}/schools/{schoolId} ইনডেক্স —
 * দুটোই মুছে যায়। শিক্ষার্থীদের নম্বর/বাড়ির কাজ ছোঁয়া হয় না।
 */
export async function removeTeacherRecord(schoolId, memberId, actor = null) {
  if (!schoolId || !memberId || actor?.uid !== memberId) return { synced: false, reason: 'no-permission' };
  const located = await locateTeacherRecord(schoolId, memberId);
  if (!located.record) return { synced: false, reason: 'not-found' };
  const removed = await safeRemove(`${located.path}/${memberId}`);
  await safeRemove(dbPaths.userSchool(memberId, schoolId));
  await syncApprovedMemberIndex(schoolId, memberId, false);
  await markAdminSchoolStale(schoolId);
  return removed;
}

/**
 * বদলির আবেদন প্রত্যাহার — শুধু আবেদনকারী নিজে, শুধু অপেক্ষমাণ (pending)
 * আবেদনের ক্ষেত্রে। অনুমোদিত সদস্যতা এতে মোছা যায় না।
 */
export async function withdrawApplication(schoolId, memberId, actor = null) {
  if (!schoolId || !memberId || actor?.uid !== memberId) return { ok: false, reason: 'no-permission' };
  const located = await locateTeacherRecord(schoolId, memberId);
  if (!located.record) return { ok: false, reason: 'not-found' };
  if (located.record.status !== MEMBER_STATUS.PENDING) return { ok: false, reason: 'not-pending' };
  const removed = await removeTeacherRecord(schoolId, memberId, actor);
  return { ok: Boolean(removed?.synced !== false), removed };
}

/**
 * এই বিদ্যালয় থেকে নিজে সরে যাওয়া (বদলির সময়) — সদস্য নিজে।
 * hard: false → সদস্যতা শেষ (soft-remove; অ্যাডমিন চাইলে ফিরিয়ে আনতে পারে)।
 * hard: true → রেকর্ড সম্পূর্ণ মুছে যায়।
 * একমাত্র অ্যাডমিন হলে সরে যাওয়া যায় না — বিদ্যালয় অ্যাডমিনশূন্য হবে না।
 */
export async function leaveSchool(schoolId, memberId, actor = null, { hard = false } = {}) {
  if (!schoolId || !memberId || actor?.uid !== memberId) return { ok: false, reason: 'no-permission' };
  const self = await canSelfManage(schoolId, actor);
  if (!self) return { ok: false, reason: 'not-member' };
  if (await isSoleAdmin(schoolId, memberId)) return { ok: false, reason: 'sole-admin' };
  if (hard) {
    const removed = await removeTeacherRecord(schoolId, memberId, actor);
    return { ok: Boolean(removed?.synced !== false), hard: true };
  }
  const now = new Date().toISOString();
  const patch = cleanForCloud({
    isDeleted: true,
    deletedAt: now,
    deletedBy: memberId,
    status: MEMBER_STATUS.REJECTED,
    canApprove: false,
    isAdmin: false,
    adminLevel: null,
    updatedAt: now,
  });
  const { result, member: updated } = await writeTeacherRecord(schoolId, memberId, patch, self.located);
  await syncTeacherUserPointer(schoolId, updated);
  await syncApprovedMemberIndex(schoolId, memberId, false);
  await markAdminSchoolStale(schoolId);
  return { ...result, ok: result?.synced !== false, hard: false };
}

/**
 * বদলির আবেদনে জমা দেওয়া "ছেড়ে যাওয়ার ইচ্ছা" আপডেট করা — শুধু আবেদনকারী
 * নিজে, শুধু অপেক্ষমাণ আবেদনে। (আগে আবেদন করে পরে মত বদলালে কাজে লাগে।)
 */
export async function updateMemberLeaveIntent(schoolId, memberId, { leaveFromSchoolId = null, leaveDeleteActivities = false } = {}, actor = null) {
  if (!schoolId || !memberId || actor?.uid !== memberId) return { synced: false, reason: 'no-permission' };
  const located = await locateTeacherRecord(schoolId, memberId);
  if (!located.record || located.record.status !== MEMBER_STATUS.PENDING) return { synced: false, reason: 'not-pending' };
  const patch = cleanForCloud({
    leaveFromSchoolId: leaveFromSchoolId || null,
    leaveDeleteActivities: Boolean(leaveDeleteActivities),
    updatedAt: new Date().toISOString(),
  });
  const { result } = await writeTeacherRecord(schoolId, memberId, patch, located);
  return result;
}

/**
 * নতুন বিদ্যালয়ে প্রথম প্রবেশের সময় আগের বিদ্যালয় থেকে সরে যাওয়া —
 * আবেদনে leaveFromSchoolId জমা থাকলে এটাই কার্যকর করে। একমাত্র অ্যাডমিন
 * হলে সরে যাওয়া হয় না (তিনি আগের বিদ্যালয়েও থেকে যান)।
 */
export async function executePendingLeave(schoolId, memberId) {
  if (!schoolId || !memberId) return { ok: false, reason: 'missing' };
  const located = await locateTeacherRecord(schoolId, memberId);
  const member = located.record;
  const leaveFrom = member?.leaveFromSchoolId || null;
  if (!member || member.status !== MEMBER_STATUS.APPROVED || !leaveFrom) return { ok: false, reason: 'no-leave' };
  const result = await leaveSchool(leaveFrom, memberId, { uid: memberId }, { hard: Boolean(member.leaveDeleteActivities) });
  // ইচ্ছাটি একবারই কার্যকর হবে — সফল হোক বা একমাত্র অ্যাডমিনের জন্য বাদ যাক,
  // ফিল্ড দুটি মুছে যায়।
  await writeTeacherRecord(schoolId, memberId, cleanForCloud({
    leaveFromSchoolId: null,
    leaveDeleteActivities: null,
    updatedAt: new Date().toISOString(),
  }), located);
  return { ok: Boolean(result?.ok), left: Boolean(result?.ok), reason: result?.reason || null };
}

/**
 * নিজের দায়িত্ব (শ্রেণি-বিষয়) অন্য শিক্ষকের কাছে হস্তান্তর — দায়িত্বের
 * মালিক নিজে, অথবা অনুমোদনকারী। নতুন শিক্ষকের দায়িত্বের সঙ্গে যুক্ত হয়
 * (বদলে যায় না)। অ্যাডমিনের দায়িত্ব হস্তান্তর করতে হলে হস্তান্তরকারীর
 * নিজেরই অ্যাডমিন/অনুমোদন ক্ষমতা থাকতে হবে।
 */
export async function transferAssignments(schoolId, fromUid, toUid, actor = null, { includeAdmin = false } = {}) {
  if (!schoolId || !fromUid || !toUid || fromUid === toUid) return { ok: false, reason: 'missing' };
  const isOwner = actor?.uid === fromUid;
  if (!isOwner && !await canActorApprove(schoolId, actor)) return { ok: false, reason: 'no-permission' };
  const fromLocated = await locateTeacherRecord(schoolId, fromUid);
  const from = fromLocated.record;
  if (!from || from.isDeleted === true) return { ok: false, reason: 'not-found' };
  const toLocated = await locateTeacherRecord(schoolId, toUid);
  const to = toLocated.record;
  if (!to || to.isDeleted === true || to.status !== MEMBER_STATUS.APPROVED) return { ok: false, reason: 'not-approved' };
  const fromAssignments = normalizeAssignments(from.assignments);
  const toAssignments = normalizeAssignments(to.assignments);
  const merged = normalizeAssignments({
    ...toAssignments,
    ...Object.fromEntries(Object.entries(fromAssignments).map(([classId, sections]) => [
      classId,
      Object.fromEntries(Object.entries(sections).map(([sectionId, subjects]) => [
        sectionId,
        [...new Set([...(toAssignments[classId]?.[sectionId] ?? []), ...subjects])],
      ])),
    ])),
  });
  const now = new Date().toISOString();
  const wrote = await safeUpdate(`${toLocated.path}/${toUid}`, cleanForCloud({
    assignments: merged,
    assignmentsUpdatedAt: now,
  }));
  if (wrote?.synced === false) return { ok: false, reason: 'write-failed' };
  let adminTransferred = false;
  if (includeAdmin && isFullAdminTeacher(from) && actor?.uid) {
    const adminResult = await updateTeacherAdmin(schoolId, toUid, true, actor);
    const approverResult = await updateTeacherApprover(schoolId, toUid, true, actor);
    adminTransferred = adminResult?.synced !== false && approverResult?.synced !== false;
  }
  return { ok: true, assignments: merged, adminTransferred };
}


/**
 * শিক্ষকের প্রোফাইল হালনাগাদ (নাম, মোবাইল, পদবি, যোগদানের তারিখ, যোগ্যতা, ঠিকানা)।
 *
 * নিজের প্রোফাইল নিজে এডিট করতে পারে; অন্য শিক্ষকের প্রোফাইল
 * অ্যাডমিনও বদলাতে পারে না।
 * শুধু পাঠানো ফিল্ডগুলোই বদলায় — বাকিগুলো আগের মতো থাকে।
 */
export async function updateTeacherProfile(schoolId, memberId, patch, actor = null) {
  if (!schoolId || !memberId || !patch || typeof patch !== 'object') return { synced: false };
  const located = await locateTeacherRecord(schoolId, memberId);
  const member = located.record;
  if (!member) return { synced: false };
  // প্রোফাইল এডিট শুধু নিজের — অন্যের প্রোফাইলে অ্যাডমিনও এডিট করতে পারবে না।
  if (actor?.uid !== memberId) return { synced: false };
  const now = new Date().toISOString();
  const fields = {};
  if (patch.name !== undefined) fields.name = String(patch.name ?? '').trim() || member.name;
  if (patch.phone !== undefined) fields.phone = String(patch.phone ?? '').trim();
  if (patch.designation !== undefined) fields.designation = String(patch.designation ?? '').trim() || member.designation;
  if (patch.joiningDate !== undefined) fields.joiningDate = String(patch.joiningDate ?? '').trim();
  if (patch.qualification !== undefined) fields.qualification = String(patch.qualification ?? '').trim();
  if (patch.address !== undefined) fields.address = String(patch.address ?? '').trim();
  const clean = cleanForCloud({
    ...fields,
    updatedAt: now,
    ...(actor?.uid ? { updatedBy: actor.uid } : {}),
  });
  const { result, member: updated } = await writeTeacherRecord(schoolId, memberId, clean, located);
  await syncTeacherUserPointer(schoolId, updated);
  return { ...result, member: updated };
}

/**
 * শিক্ষকের শ্রেণি-বিষয় দায়িত্ব সেভ করা।
 *
 * `assignments` = `{ [classId]: [subjectId, ...] }` — শিক্ষক নিজে সেভ করে;
 * যেকোনো সময় বাড়ানো-কমানো যায়। অনুমোদনকারীও অন্য শিক্ষকের দায়িত্ব
 * বদলাতে পারে। ফাঁকা শ্রেণি (কোনো বিষয় নেই) সংরক্ষিত হয় না।
 */
export async function updateTeacherAssignments(schoolId, memberId, assignments, actor = null) {
  if (!schoolId || !memberId) return { synced: false };
  const located = await locateTeacherRecord(schoolId, memberId);
  const member = located.record;
  if (!member) return { synced: false };
  // দায়িত্ব সেভ শুধু নিজের — অন্যের দায়িত্ব অ্যাডমিনও বদলাতে পারবে না।
  if (actor?.uid !== memberId) return { synced: false };
  const now = new Date().toISOString();
  const clean = cleanForCloud({
    assignments: normalizeAssignments(assignments),
    assignmentsUpdatedAt: now,
    updatedAt: now,
    ...(actor?.uid ? { updatedBy: actor.uid } : {}),
  });
  const { result, member: updated } = await writeTeacherRecord(schoolId, memberId, clean, located);
  await syncTeacherUserPointer(schoolId, updated);
  return { ...result, member: updated };
}