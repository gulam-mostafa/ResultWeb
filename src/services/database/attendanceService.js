﻿import { cleanForCloud, safeRead, safeSubscribe, safeUpdate } from './dbFallback.js';
import { dbPaths, normalizeSessionYear } from './dbPaths.js';
import { readYearRoster, readStudentMasterIndex, toAppClassId, toDbClassId } from './studentService.js';
import { resolveClassKey } from '../../utils/constants.js';

/**
 * attendanceService — daily attendance inside the year partition.
 *
 * ```text
 * …/sessions/{year}/attendance/{yyyy-MM}/{date}/{classId}/{studentMasterId} = {
 *     studentMasterId, classId, status, markedAt, updatedAt, updatedBy,
 * }
 * ```
 *
 * Rows are keyed by the permanent `studentMasterId`, so a pupil's attendance follows
 * them across class changes and years. Legacy flat records
 * (`…/attendance/{date}/{studentId}`) and pre-month rows
 * (`…/attendance/{date}/{classId}/…`) stay readable through the same API.
 *
 * ---------------------------------------------------------------------------
 * DESIGN NOTE — exception-only attendance, filed by month
 * ---------------------------------------------------------------------------
 * A school day is a full roster by default; only ABSENT pupils get a row.
 * A pupil with NO row for a date is PRESENT — no `present` row is ever
 * written, so a 300-pupil school stores a handful of rows per day instead
 * of 300, and a fully-present day stores nothing at all. Toggling a pupil
 * back to present DELETES their row (a `null` in the multi-path update).
 *
 * Days live under a month folder so each month is its own register:
 *   `…/sessions/{year}/attendance/{yyyy-MM}/{date}/{classId}/{studentMasterId}`
 * A month's summary is then one read of `…/attendance/{yyyy-MM}`:
 * present-days = workingDays − count(absent) per pupil.
 *
 * Rows written before the month level (`…/attendance/{date}/…`) stay
 * readable — reads merge them underneath the month-level rows, and a
 * present-toggle deletes under both paths. `late` / `excused` rows from
 * the old UI are still read (shown as present); the UI no longer writes
 * them — only `present` (delete) and `absent` are written now.
 * ---------------------------------------------------------------------------
 */

const asRecord = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const nowISO = () => new Date().toISOString();

export const ATTENDANCE_STATUSES = Object.freeze(['present', 'absent', 'late', 'excused']);
const attKey = (date) => String(date ?? '').trim();
const currentCalendarYear = () => String(new Date().getFullYear());

/** Memoised active academic year per school. */
let activeYearMemo = new Map();

/** Active academic year of a school (`profile/{academicYear}`, else this year). */
export async function resolveAttendanceYear(schoolId, year = '') {
  const requested = normalizeSessionYear(year);
  if (requested) return requested;
  if (!schoolId) return currentCalendarYear();
  if (activeYearMemo.has(schoolId)) return activeYearMemo.get(schoolId);
  const profile = asRecord(await safeRead(dbPaths.profile(schoolId), {}));
  const resolved = normalizeSessionYear(profile.academicYear || profile.session, currentCalendarYear());
  activeYearMemo.set(schoolId, resolved);
  return resolved;
}

/** Clears the memoised active year (call it after the topbar switches years). */
export const forgetAttendanceYear = (schoolId) => {
  if (schoolId) activeYearMemo.delete(schoolId);
  else activeYearMemo = new Map();
};

/* ------------------------------------------------------------------ *
 * Normalisation
 * ------------------------------------------------------------------ */

const isRecord = (value) => isObject(value)
  && (value.status !== undefined || value.studentMasterId !== undefined || value.updatedAt !== undefined);

/**
 * Flattens a day's attendance node into `{ studentMasterId: { status, … } }`.
 * Understands the new `{classId: {studentMasterId: row}}` layout, the flat
 * `{studentId: row}` layout and bare `{studentId: 'present'}` strings.
 */
export function normalizeAttendanceDay(value) {
  const out = {};
  const write = (studentMasterId, row, classId = '') => {
    if (!studentMasterId) return;
    if (typeof row === 'string') {
      out[studentMasterId] = { studentMasterId, status: row, ...(classId ? { classId: toAppClassId(classId) } : {}) };
      return;
    }
    if (!isObject(row)) return;
    const merged = { ...row, studentMasterId: row.studentMasterId || studentMasterId };
    if (classId) merged.classId = toAppClassId(row.classId || classId);
    // Rows are stored under the master id but the UI looks pupils up by roster id.
    out[row.legacyId || studentMasterId] = merged;
  };

  Object.entries(asRecord(value)).forEach(([key, child]) => {
    if (!isObject(child)) {
      write(key, child);
      return;
    }
    if (isRecord(child)) {
      write(key, child);
      return;
    }
    // Nested: `{classId: {studentMasterId: row}}`
    Object.entries(child).forEach(([nestedKey, nested]) => {
      if (!isObject(nested)) {
        write(nestedKey, nested, key);
        return;
      }
      if (isRecord(nested)) {
        write(nestedKey, nested, key);
        return;
      }
      Object.entries(nested).forEach(([studentMasterId, row]) => {
        write(studentMasterId, isObject(row) ? row : { status: row }, key);
      });
    });
  });

  return out;
}

/** Keeps only the rows that belong to the requested class. */
const filterByClass = (records, classId) => {
  if (!classId) return records;
  const wanted = toAppClassId(classId);
  return Object.fromEntries(
    Object.entries(records).filter(([, row]) => !row?.classId || toAppClassId(row.classId) === wanted),
  );
};
/* ------------------------------------------------------------------ *
 * Reads
 * ------------------------------------------------------------------ */

/** One-shot read of a day's attendance for a year (optionally one class). */
export async function readAttendanceDay(schoolId, date, year = '', classId = '') {
  const day = attKey(date);
  if (!schoolId || !day) return {};
  const yearKey = await resolveAttendanceYear(schoolId, year);
  // Month-level rows win over pre-month rows, which win over legacy flat rows.
  const [partition, oldPartition, legacy] = await Promise.all([
    safeRead(dbPaths.yearAttendanceDay(schoolId, yearKey, day), {}),
    safeRead(dbPaths.yearAttendanceDayLegacy(schoolId, yearKey, day), {}),
    safeRead(dbPaths.attendanceDay(schoolId, day), {}),
  ]);
  return filterByClass(
    { ...normalizeAttendanceDay(legacy), ...normalizeAttendanceDay(oldPartition), ...normalizeAttendanceDay(partition) },
    classId,
  );
}

/**
 * Subscribe to one school's attendance for one date.
 * Emits the flat `{ studentMasterId: row }` map the attendance hook consumes; the
 * optional `year`/`classId` narrow the year partition (legacy rows are merged in).
 */
export function subscribeAttendanceDay(schoolId, date, callback, onStatus, year = '', classId = '') {
  const day = attKey(date);
  if (!schoolId || !day || typeof callback !== 'function') {
    callback?.({});
    return () => {};
  }

  let legacy = {};
  let oldPartition = {};
  let partition = {};
  const emit = () => callback(filterByClass(
    { ...normalizeAttendanceDay(legacy), ...normalizeAttendanceDay(oldPartition), ...normalizeAttendanceDay(partition) },
    classId,
  ));

  const unsubs = [safeSubscribe(dbPaths.attendanceDay(schoolId, day), (value) => {
    legacy = asRecord(value);
    emit();
  }, {}, onStatus)];

  const bindYear = (yearKey) => {
    const normalized = normalizeSessionYear(yearKey);
    if (!normalized) return;
    unsubs.push(safeSubscribe(dbPaths.yearAttendanceDayLegacy(schoolId, normalized, day), (value) => {
      oldPartition = asRecord(value);
      emit();
    }, {}, onStatus));
    unsubs.push(safeSubscribe(dbPaths.yearAttendanceDay(schoolId, normalized, day), (value) => {
      partition = asRecord(value);
      emit();
    }, {}, onStatus));
  };

  const requested = normalizeSessionYear(year);
  if (requested) bindYear(requested);
  else resolveAttendanceYear(schoolId).then(bindYear).catch(() => {});

  return () => unsubs.forEach((unsub) => unsub?.());
}

/** One pupil's attendance rows across a whole academic year. */
export async function readStudentYearAttendance(schoolId, year, studentMasterId) {
  if (!schoolId || !studentMasterId) return [];
  const yearKey = await resolveAttendanceYear(schoolId, year);
  const root = asRecord(await safeRead(dbPaths.yearAttendance(schoolId, yearKey), {}));
  // The day map is keyed by roster id (legacyId), so a lookup by master id
  // alone misses every row the UI wrote — find the pupil by the row's own
  // studentMasterId instead. (This was already broken before the month level;
  // the function had no UI caller, so nobody had noticed.)
  const findRecord = (dayNode) => {
    const dayMap = normalizeAttendanceDay(dayNode);
    return dayMap[studentMasterId]
      || Object.values(dayMap).find((row) => row.studentMasterId === studentMasterId);
  };
  const rows = [];
  Object.entries(root).forEach(([key, node]) => {
    if (/^\d{4}-\d{2}$/.test(key)) {
      // Month folder: {date: dayNode}.
      Object.entries(asRecord(node)).forEach(([date, dayNode]) => {
        const record = findRecord(dayNode);
        if (record) rows.push({ date, ...record });
      });
      return;
    }
    // Pre-month layout: the key IS the date (YYYY-MM-DD).
    const record = findRecord(node);
    if (record) rows.push({ date: key, ...record });
  });
  return rows.sort((a, b) => String(b.date).localeCompare(String(a.date)));
}
/**
 * One-shot read of a whole month's register: `{ date: { studentMasterId: row } }`.
 * A month with everyone present simply has no (or only absent) day nodes.
 * Pre-month rows for that month are merged in underneath the month-level ones.
 */
export async function readAttendanceMonth(schoolId, year, month, classId = '') {
  if (!schoolId || !month) return {};
  const yearKey = await resolveAttendanceYear(schoolId, year);
  const monthKey = String(month).trim().slice(0, 7);
  const [monthNode, yearNode] = await Promise.all([
    safeRead(dbPaths.yearAttendanceMonth(schoolId, yearKey, monthKey), {}),
    safeRead(dbPaths.yearAttendance(schoolId, yearKey), {}),
  ]);
  const out = {};
  Object.entries(asRecord(yearNode)).forEach(([key, node]) => {
    if (!key.startsWith(`${monthKey}-`)) return; // old-layout date inside this month
    const dayMap = filterByClass(normalizeAttendanceDay(node), classId);
    if (Object.keys(dayMap).length) out[key] = dayMap;
  });
  Object.entries(asRecord(monthNode)).forEach(([date, dayNode]) => {
    const merged = { ...(out[date] || {}), ...filterByClass(normalizeAttendanceDay(dayNode), classId) };
    if (Object.keys(merged).length) out[date] = merged;
  });
  return out;
}

/* ------------------------------------------------------------------ *
 * Writes
 * ------------------------------------------------------------------ */

/**
 * Persist a day's status changes as one non-destructive multi-path update.
 *
 * `statuses` may be:
 *  - `{ [studentMasterId]: 'present' }` — the attendance hook's draft map, or
 *  - `{ [studentMasterId]: { status, classId } }` — richer callers.
 *
 * Rows land in `sessions/{year}/attendance/{yyyy-MM}/{date}/{classId}/{studentMasterId}`;
 * the year is the explicit argument, else the school's active academic year.
 * A `present` status deletes the pupil's row (present is the default — it is
 * never stored); every other status writes one row.
 */
export async function saveAttendanceDay(schoolId, date, statuses, actor = null, year = '', classId = '') {
  const day = attKey(date);
  if (!schoolId || !day) return Promise.resolve({ synced: false });

  const yearKey = await resolveAttendanceYear(schoolId, year);
  const entries = Object.entries(asRecord(statuses))
    .map(([studentId, value]) => {
      const row = typeof value === 'string' ? { status: value } : asRecord(value);
      const status = row.status;
      if (!studentId || !ATTENDANCE_STATUSES.includes(status)) return null;
      return {
        appId: studentId,
        status,
        classId: row.classId || classId || '',
      };
    })
    .filter(Boolean);

  if (entries.length === 0) return { synced: true };

  // Rows are stored under the permanent master id; the UI addresses pupils by
  // their roster id, so resolve both the id and (when needed) the class.
  const { byId } = await readStudentMasterIndex(schoolId);
  if (entries.some((entry) => !entry.classId)) {
    const roster = await readYearRoster(schoolId, yearKey);
    const classById = new Map(roster.students.map((student) => [student.id, student.classId]));
    entries.forEach((entry) => {
      if (!entry.classId) entry.classId = classById.get(entry.appId) || 'unassigned';
    });
  }

  const base = dbPaths.yearAttendanceDay(schoolId, yearKey, day);
  const markedAt = nowISO();
  // 'present' is the default — it deletes the pupil's row instead of writing
  // one, so a fully-present day stores nothing at all.
  const patch = {};
  const presentIds = [];
  entries.forEach((entry) => {
    const studentMasterId = byId.get(entry.appId) || entry.appId;
    const rowClassId = toDbClassId(entry.classId);
    if (entry.status === 'present') {
      patch[`${rowClassId}/${studentMasterId}`] = null;
      presentIds.push({ studentMasterId, rowClassId });
      return;
    }
    patch[`${rowClassId}/${studentMasterId}`] = cleanForCloud({
      studentMasterId,
      legacyId: entry.appId,
      classId: rowClassId,
      status: entry.status,
      markedAt,
      updatedAt: markedAt,
      ...(actor?.uid ? { updatedBy: actor.uid } : {}),
    });
  });

  let result = { synced: true };
  if (Object.keys(patch).length) result = await safeUpdate(base, patch);
  // A pupil toggled back to present may still have a row under the OLD
  // (pre-month) day path — delete it there too, or the old row would show up again.
  if (presentIds.length) {
    const oldPatch = {};
    presentIds.forEach(({ studentMasterId, rowClassId }) => {
      oldPatch[`${rowClassId}/${studentMasterId}`] = null;
    });
    const oldResult = await safeUpdate(dbPaths.yearAttendanceDayLegacy(schoolId, yearKey, day), oldPatch);
    result = { synced: Boolean(result.synced && oldResult.synced) };
  }
  return result;
}

/**
 * Bulk write for one class/day (`{ [studentMasterId]: status }`).
 * Used by import/seed flows that already know the class.
 */
export function saveClassAttendance(schoolId, year, date, classId, statuses, actor = null) {
  if (!classId) return Promise.resolve({ synced: false });
  return saveAttendanceDay(schoolId, date, statuses, actor, year, classId);
}

/** Removes one day's rows for a class (explicit correction only). */
export async function clearAttendanceDay(schoolId, year, date, classId) {
  const day = attKey(date);
  const rowClassId = resolveClassKey(classId);
  if (!schoolId || !day || !rowClassId) return { synced: false };
  const yearKey = await resolveAttendanceYear(schoolId, year);
  const monthResult = await safeUpdate(dbPaths.yearAttendanceDay(schoolId, yearKey, day), { [rowClassId]: null });
  const oldResult = await safeUpdate(dbPaths.yearAttendanceDayLegacy(schoolId, yearKey, day), { [rowClassId]: null });
  return { synced: Boolean(monthResult.synced && oldResult.synced) };
}

export default {
  ATTENDANCE_STATUSES,
  resolveAttendanceYear,
  forgetAttendanceYear,
  normalizeAttendanceDay,
  readAttendanceDay,
  subscribeAttendanceDay,
  readStudentYearAttendance,
  saveAttendanceDay,
  saveClassAttendance,
  clearAttendanceDay,
  readAttendanceMonth,
};



