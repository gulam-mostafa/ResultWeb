import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TERMS } from '../utils/constants.js';
import { DEFAULT_ACTIVE_YEAR, isCompleteSchoolRef } from '../context/AuthContext.jsx';
import {
  computeConsolidatedResult,
  computeTermResultForConfig,
  rankClassRows,
  subjectTermEntry,
  toMark,
} from '../utils/resultEngine.js';
import { RESULT_TERM_IDS, normalizeResultConfig, round2 } from '../utils/resultConfig.js';
import { toEnglishNumber } from '../utils/banglaNumberFormatter.js';
import {
  activityTotalsByStudent,
  appClassIdOf,
  appliedScalePercent,
  manualScalePercent,
  normalizeActivities,
  subscribeActivity,
} from '../services/database/activityService.js';
import {
  createEmptyMarks,
  normalizeSessionYear,
  saveMark,
  saveStudentTermMarks,
  saveTermMarksBulk,
  saveRemark as saveRemarkCloud,
} from '../services/database/index.js';

/**
 * Marks, remarks and result selectors.
 *
 * Every calculation is driven by the ACTIVE SCHOOL's own class configuration
 * (`resultConfigs`, persisted under `sessions/{year}/meta/resultConfig`), so subjects,
 * full marks, the গাঠনিক/সামষ্টিক split, the pass mark and the annual weights are
 * always that school's — never a global default belonging to another tenant.
 *
 * Every mutation is mirrored to the database with a granular write (one cell or one
 * term), so two teachers editing different students never clobber each other.
 */
export function useResults({
  dataset,
  datasetRef,
  updateDataset,
  schoolId,
  schoolRef = null,
  activeYear = '',
  canWriteTenant,
  runCloudSave,
  getStudentsOfClass,
  resultConfigs = {},
  /** `(classId) => boolean` — a class frozen by a completed year-end promotion. */
  isClassLocked = null,
  /** `(classId, subjectId) => boolean` — a teacher edits only their own subjects (admin: all). */
  canEditSubject = null,
}) {
  // Marks/remarks are stored in `…/schools/{schoolId}/sessions/{year}/results/…`,
  // so both the tenant reference and the academic year are always explicit.
  // An incomplete reference disables cloud writes rather than falling back to the
  // legacy `schoolData/{schoolId}/results` node.
  const tenantRef = schoolRef ?? null;
  const canWriteCloud = Boolean(tenantRef && isCompleteSchoolRef(tenantRef));
  const year = normalizeSessionYear(activeYear, DEFAULT_ACTIVE_YEAR);

  /**
   * শিক্ষার্থীর অ্যাক্টিভিটি নম্বর (এক বছরের পুরো গাছ — `sessions/{year}/activity`)।
   * গ্রিড, মোডাল, প্রমোশন-মেধা — সব গণনাই এই ডেটা দিয়ে হয়; অ্যাক্টিভিটি না
   * থাকলে পুরনো হিসাবই থাকে (ইঞ্জিনে activity না পাঠালে কিছু বদলায় না)।
   */
  const [activityTree, setActivityTree] = useState(null);
  useEffect(() => {
    if (!tenantRef || !year) {
      setActivityTree(null);
      return undefined;
    }
    return subscribeActivity(tenantRef, year, setActivityTree);
  }, [tenantRef, year]);

  /**
   * অ্যাক্টিভিটি লুকআপ — `{ [classId]: { [subjectId]: { [termId]: {
   *   totalsByStudent, scalePercent, manualPercent, maxRaw, formativeFull } } } }`।
   * পারসেন্ট (class, subject, term)-এ একটাই: শিক্ষকের সেট করা মান থাকলে সেটাই,
   * নইলে অটো (সর্বোচ্চ মোট পূর্ণমান ছাড়ালে সেই অনুপাতে)।
   */
  const activityLookup = useMemo(() => {
    const lookup = {};
    if (!activityTree || typeof activityTree !== 'object') return lookup;
    const students = Array.isArray(dataset?.students) ? dataset.students : [];
    const marks = dataset?.marks ?? {};
    RESULT_TERM_IDS.forEach((termId) => {
      const termNode = activityTree?.[termId] ?? {};
      Object.entries(termNode).forEach(([classKey, subjects]) => {
        const classId = appClassIdOf(classKey);
        const config = normalizeResultConfig(resultConfigs?.[classId] ?? null, classId || 'c3');
        Object.entries(subjects ?? {}).forEach(([subjectId, raw]) => {
          const subject = config.subjects.find((item) => item.id === subjectId);
          if (!subject?.split) return;
          const activities = normalizeActivities(raw);
          if (!activities.length) return;
          const totalsByStudent = activityTotalsByStudent(activities);
          const classStudents = students.filter((student) => student?.classId === classId);
          const rawTotals = classStudents
            .map((student) => {
              const formative = toMark(marks?.[student.id]?.[`${subjectId}:formative`]?.[termId]);
              const summative = toMark(marks?.[student.id]?.[`${subjectId}:summative`]?.[termId]);
              const plain = toMark(marks?.[student.id]?.[subjectId]?.[termId]);
              if (formative === null && summative === null && plain === null) return null;
              return (formative ?? 0) + (totalsByStudent[student.id] ?? 0);
            })
            .filter((value) => value !== null);
          const manualPercent = manualScalePercent(config, subjectId, termId);
          const scalePercent = appliedScalePercent({
            formativeFull: subject.formativeFull,
            rawTotals,
            manualPercent,
          });
          const maxRaw = rawTotals.length ? Math.max(...rawTotals) : 0;
          lookup[classId] = lookup[classId] ?? {};
          lookup[classId][subjectId] = lookup[classId][subjectId] ?? {};
          lookup[classId][subjectId][termId] = {
            totalsByStudent, scalePercent, manualPercent, maxRaw,
            formativeFull: subject.formativeFull,
          };
        });
      });
    });
    return lookup;
  }, [activityTree, dataset?.marks, dataset?.students, resultConfigs]);

  /** এক শিক্ষার্থীর অ্যাক্টিভিটি-ম্যাপ (ইঞ্জিনের `activityBySubjectTerm` আকারে)। */
  const activityForStudent = useCallback((studentId, classId) => {
    const bySubject = activityLookup?.[classId] ?? {};
    const out = {};
    Object.entries(bySubject).forEach(([subjectId, terms]) => {
      out[subjectId] = {};
      Object.entries(terms).forEach(([termId, info]) => {
        out[subjectId][termId] = {
          total: info?.totalsByStudent?.[studentId] ?? 0,
          scalePercent: info?.scalePercent ?? 100,
        };
      });
    });
    return out;
  }, [activityLookup]);

  /** এক (শিক্ষার্থী, বিষয়, টার্ম)-এর অ্যাক্টিভিটি — গ্রিড/ফর্মের প্রুফিংয়ের জন্য। */
  const getActivityEntry = useCallback((studentId, classId, subjectId, termId) => {
    const info = activityLookup?.[classId]?.[subjectId]?.[termId];
    if (!info) return null;
    return {
      total: info.totalsByStudent?.[studentId] ?? 0,
      scalePercent: info.scalePercent ?? 100,
    };
  }, [activityLookup]);

  /** এক (শ্রেণি, বিষয়, টার্ম)-এর প্রযোজ্য পারসেন্ট + অটো/ম্যানুয়াল তথ্য। */
  const getActivityScale = useCallback((classId, subjectId, termId) => {
    const info = activityLookup?.[classId]?.[subjectId]?.[termId];
    if (!info) return null;
    return {
      percent: info.scalePercent ?? 100,
      manualPercent: info.manualPercent ?? null,
      mode: info.manualPercent !== null && info.manualPercent !== undefined ? 'manual' : 'auto',
      maxRaw: info.maxRaw ?? 0,
      formativeFull: info.formativeFull ?? 0,
    };
  }, [activityLookup]);
  /**
   * A frozen class takes no marks or remarks — the grid disables its inputs too;
   * this is the defence-in-depth that makes a stray call a no-op instead of a
   * silent write into frozen history. (The archive pseudo-class is never locked
   * by promotion; its own rules apply.)
   */
  const classLocked = useCallback((classId) => {
    if (!classId || classId === 'archive') return false;
    return typeof isClassLocked === 'function' ? isClassLocked(classId) === true : false;
  }, [isClassLocked]);

  /**
   * এই (class, section, subject)-এ নম্বর লেখা যাবে কি না — না দিলে (null) সব
   * বিষয়ে লেখা যায়। `sectionId` না দিলে যেকোনো শাখার দায়িত্বই চলে (আগের আচরণ)।
   */
  const subjectAllowed = useCallback((classId, subjectId, sectionId = null) => {
    if (typeof canEditSubject !== 'function') return true;
    if (!subjectId) return false;
    return canEditSubject(classId, subjectId, sectionId) === true;
  }, [canEditSubject]);

  /** The active school's configuration of one class (factory defaults when unset). */
  const getResultConfig = useCallback(
    (classId) => normalizeResultConfig(resultConfigs?.[classId] ?? null, classId || 'c3'),
    [resultConfigs],
  );

  /** Class id a pupil's result is calculated with (archive keeps the last class). */
  const classIdForStudent = useCallback(
    (studentId) => {
      const student = dataset.students.find((item) => item.id === studentId);
      return student?.classId && student.classId !== 'archive'
        ? student.classId
        : (student?.previousClassId || 'c3');
    },
    [dataset.students],
  );

  /** Class configuration of a pupil. */
  const configForStudent = useCallback(
    (studentId) => getResultConfig(classIdForStudent(studentId)),
    [classIdForStudent, getResultConfig],
  );

  /**
   * Annual CONSOLIDATED result (বার্ষিক ফলাফল) of one pupil — the weighted ৩ প্রান্তিক
   * figure the promotion flow and every printable document use.
   */
  const getStudentResult = useCallback(
    (studentId) => computeConsolidatedResult(
      dataset.marks?.[studentId] ?? {},
      configForStudent(studentId),
      activityForStudent(studentId, classIdForStudent(studentId)),
    ),
    [dataset.marks, configForStudent, activityForStudent, classIdForStudent],
  );

  /** Term-scoped result (১ম/২য় প্রান্তিক/বার্ষিক মূল্যায়ন) with the class config. */
  const getTermResult = useCallback(
    (studentId, termId) => {
      const classId = classIdForStudent(studentId);
      const bySubject = activityForStudent(studentId, classId);
      const termMap = {};
      Object.entries(bySubject).forEach(([subjectId, terms]) => {
        if (terms?.[termId]) termMap[subjectId] = terms[termId];
      });
      return computeTermResultForConfig(
        dataset.marks?.[studentId] ?? {},
        configForStudent(studentId),
        termId,
        termMap,
      );
    },
    [dataset.marks, configForStudent, activityForStudent, classIdForStudent],
  );

  const getRemark = useCallback(
    (studentId, termId = '') => {
      // Remarks are scoped to (academicYear, classId, termId, studentId). The annual
      // remark wins when no term is asked for, so a marksheet keeps its current text.
      const term = termId || 'annual';
      const scoped = dataset.termRemarks?.[studentId]?.[term];
      if (typeof scoped === 'string' && scoped.trim()) return scoped;
      if (term === 'annual' || !termId) return dataset.remarks?.[studentId] ?? '';
      return '';
    },
    [dataset.remarks, dataset.termRemarks],
  );

  /** Result of one pupil for one tab (`term1` | `term2` | `annual` | `consolidated`). */
  const getTabResult = useCallback(
    (studentId, tabId) => (
      tabId === 'consolidated'
        ? getStudentResult(studentId)
        : getTermResult(studentId, tabId)
    ),
    [getStudentResult, getTermResult],
  );

  /**
   * Merit-ranked rows of ONE class for one evaluation tab.
   * `newRoll` is generated only for the consolidated বার্ষিক ফলাফল — that is the
   * figure class promotion and roll regeneration are based on.
   */
  const getClassRows = useCallback(
    (classId, tabId = 'consolidated') => {
      const config = getResultConfig(classId);
      const students = getStudentsOfClass(classId);
      const rows = students.map((student) => {
        const studentMarks = dataset.marks?.[student.id] ?? {};
        const bySubject = activityForStudent(student.id, classId);
        const result = tabId === 'consolidated'
          ? computeConsolidatedResult(studentMarks, config, bySubject)
          : computeTermResultForConfig(
            studentMarks, config, tabId,
            Object.fromEntries(Object.entries(bySubject).map(([subjectId, terms]) => [
              subjectId, terms?.[tabId] ?? null,
            ]).filter(([, value]) => value !== null)),
          );
        return { student, studentId: student.id, result };
      });
      return rankClassRows(rows, { assignNewRoll: tabId === 'consolidated' });
    },
    [dataset.marks, getResultConfig, getStudentsOfClass, activityForStudent],
  );

  /** Class-level analytics: every pupil's consolidated result + merit ranking. */
  const getClassAnalytics = useCallback(
    (classId) => {
      const students = getStudentsOfClass(classId);
      const ranked = getClassRows(classId, 'consolidated').map((row) => ({
        student: row.student,
        studentId: row.studentId,
        name: row.student?.name ?? '',
        roll: row.student?.roll ?? 0,
        position: row.position,
        newRoll: row.newRoll,
        totalMarks: row.result.totalMarks,
        gpa: row.result.gpa,
        grade: row.result.grade,
        isPass: row.result.isPass,
        hasAnyMark: row.result.hasAnyMark,
        isGolden: row.result.isGolden,
        result: row.result,
      }));
      const appeared = ranked.filter((row) => row.hasAnyMark);
      const passed = appeared.filter((row) => row.isPass);
      return {
        classId,
        config: getResultConfig(classId),
        students,
        rows: ranked,
        appearedCount: appeared.length,
        passedCount: passed.length,
        failedCount: appeared.length - passed.length,
        passRate: appeared.length ? round2((passed.length / appeared.length) * 100) : 0,
        averageGpa: appeared.length
          ? round2(appeared.reduce((sum, row) => sum + (row.gpa ?? 0), 0) / appeared.length)
          : 0,
      };
    },
    [getClassRows, getResultConfig, getStudentsOfClass],
  );

  /**
   * Published merit position + consolidated result of every pupil in one class,
   * keyed by app student id. The promotion modal reads this ONCE per class (not per
   * pupil), so ranking a 300-pupil class stays linear.
   *
   * `dataset.marks` / `dataset.students` / `resultConfigs` are replaced immutably, so
   * reference equality is a sufficient cache key (no stale ranking).
   */
  const rankCache = useRef({ marks: null, students: null, configs: null, byClass: new Map() });
  const getClassRankMap = useCallback(
    (classId) => {
      const cache = rankCache.current;
      if (cache.marks !== dataset.marks || cache.students !== dataset.students || cache.configs !== resultConfigs || cache.activity !== activityTree) {
        rankCache.current = {
          marks: dataset.marks, students: dataset.students, configs: resultConfigs, activity: activityTree, byClass: new Map(),
        };
      }
      const store = rankCache.current.byClass;
      if (store.has(classId)) return store.get(classId);
      const byStudentId = new Map(getClassRows(classId, 'consolidated').map((row) => [row.studentId, row]));
      store.set(classId, byStudentId);
      return byStudentId;
    },
    [dataset.marks, dataset.students, resultConfigs, activityTree, getClassRows],
  );

  const getStudentClassRank = useCallback(
    (studentId) => {
      const student = dataset.students.find((item) => item.id === studentId);
      if (!student) return { position: 0, total: 0, classSize: 0, hasAnyMark: false, result: {} };
      const byStudentId = getClassRankMap(student.classId);
      const row = byStudentId.get(studentId);
      return {
        position: row?.position ?? 0,
        total: row?.result?.totalMarks ?? 0,
        classSize: byStudentId.size,
        hasAnyMark: row?.result?.hasAnyMark === true,
        result: row?.result ?? {},
      };
    },
    [dataset.students, getClassRankMap],
  );

  /**
   * Store one entered field of one pupil.
   *
   * `fieldKey` is either a bare subject id (a single-score subject — the legacy shape)
   * or `subjectId:formative` / `subjectId:summative` for a split subject. The subject
   * TOTAL row (`marks[sid][subjectId][term]`) is kept in step as the sum of the two
   * components, so every existing reader (marksheets, promotion, exports) keeps
   * working unchanged.
   */
  const setMark = useCallback(
    (studentId, fieldKey, termId, rawValue) => {
      const key = String(fieldKey ?? '');
      if (!key) return;
      const [subjectId, component = 'total'] = key.split(':');
      if (!subjectId) return;
      if (!TERMS.some((term) => term.id === termId)) return;

      // "৫০" -> 50 before Number(): otherwise a Bangla-typed mark is NaN
      // and the cell silently saves as empty.
      const value = rawValue === '' || rawValue === null || rawValue === undefined
        ? null
        : Math.max(0, Math.round(Number(toEnglishNumber(rawValue)) * 100) / 100);

      const student = datasetRef.current.students.find((item) => item.id === studentId);
      const classId = student?.classId && student.classId !== 'archive'
        ? student.classId
        : (student?.previousClassId || '');
      // A frozen class takes no marks — the grid disables the inputs too, so a
      // keystroke here can only come from a stale render or a paste flow.
      if (classLocked(classId)) return;
      // নিজের বিষয় ছাড়া অন্য বিষয়ের নম্বর — গ্রিডের ঘর লক থাকে, তাই এখানে
      // পৌঁছানো মানেই পুরনো রেন্ডার বা বাইপাস চেষ্টা; লেখা হবে না।
      // (শাখাও মেলে — অন্য শাখার একই বিষয়ে লেখা যাবে না।)
      if (!subjectAllowed(classId, subjectId, student?.section ?? null)) return;
      const config = normalizeResultConfig(resultConfigs?.[classId] ?? null, classId || 'c3');
      const subject = config.subjects.find((item) => item.id === subjectId) ?? null;
      const isComponent = component === 'formative' || component === 'summative';

      // One granular write per cell: concurrent teachers never clobber each other.
      if (canWriteCloud && canWriteTenant && student && student.classId !== 'archive') {
        runCloudSave(() => saveMark(
          tenantRef, termId, student.classId, studentId, subjectId, value, year,
          isComponent ? component : 'total',
        ));
      }

      updateDataset((prev) => {
        const existing = prev.marks[studentId] ?? createEmptyMarks();
        const nextSubject = { ...(existing[subjectId] ?? {}) };
        if (isComponent) {
          const fieldKeyName = `${subjectId}:${component}`;
          const fieldRow = { ...(existing[fieldKeyName] ?? {}) };
          fieldRow[termId] = value;
          const otherComponent = component === 'formative' ? 'summative' : 'formative';
          const otherRow = existing[`${subjectId}:${otherComponent}`] ?? {};
          const formative = component === 'formative' ? value : toMark(otherRow[termId]);
          const summative = component === 'summative' ? value : toMark(otherRow[termId]);
          // Both components blank ⇒ the subject is simply not entered for this term.
          nextSubject[termId] = formative === null && summative === null
            ? null
            : round2((formative ?? 0) + (summative ?? 0));
          return {
            ...prev,
            marks: {
              ...prev.marks,
              [studentId]: { ...existing, [subjectId]: nextSubject, [fieldKeyName]: fieldRow },
            },
          };
        }

        nextSubject[termId] = Number.isFinite(value) ? value : null;
        const nextMarks = { ...existing, [subjectId]: nextSubject };
        if (subject?.split) {
          // A single-score edit of a split subject clears the stale components, so the
          // entry can never be counted twice.
          [`${subjectId}:formative`, `${subjectId}:summative`].forEach((fieldKeyName) => {
            if (nextMarks[fieldKeyName]) {
              nextMarks[fieldKeyName] = { ...nextMarks[fieldKeyName], [termId]: null };
            }
          });
        }
        return { ...prev, marks: { ...prev.marks, [studentId]: nextMarks } };
      });
    },
    [updateDataset, canWriteCloud, tenantRef, year, canWriteTenant, runCloudSave, resultConfigs, classLocked],
  );


  /**
   * Bulk write used by paste / upload flows.
   * `marksObject` is `{ [fieldKey]: { [termId]: number } }` — subject totals AND
   * component fields, so a whole term can be restored exactly as it was exported.
   */
  const setStudentMarks = useCallback(
    (studentId, marksObject) => {
      const next = { ...createEmptyMarks(), ...(marksObject ?? {}) };
      const student = datasetRef.current.students.find((item) => item.id === studentId);
      if (classLocked(student?.classId)) return;
      if (canWriteCloud && canWriteTenant && student && student.classId !== 'archive') {
        TERMS.forEach((term) => {
          const perSubject = {};
          Object.entries(next).forEach(([key, terms]) => {
            const [subjectId, component = 'total'] = String(key).split(':');
            if (!subjectAllowed(student.classId, subjectId, student?.section ?? null)) return;
            const raw = terms?.[term.id];
            if (raw === undefined || raw === null || raw === '') return;
            perSubject[subjectId] = perSubject[subjectId] ?? {};
            perSubject[subjectId][component] = raw;
          });
          // A component pair collapses into the documented `{formative, summative}` row;
          // a bare total stays a total.
          const termSubjects = Object.entries(perSubject).reduce((acc, [subjectId, parts]) => {
            if (parts.formative !== undefined || parts.summative !== undefined) {
              acc[subjectId] = { formative: parts.formative ?? null, summative: parts.summative ?? null };
            } else if (parts.total !== undefined) {
              acc[subjectId] = parts.total;
            }
            return acc;
          }, {});
          if (Object.keys(termSubjects).length === 0) return;
          runCloudSave(() => saveStudentTermMarks(tenantRef, term.id, student.classId, studentId, termSubjects, year));
        });
      }
      updateDataset((prev) => {
        // অন্য বিষয়ের পুরনো নম্বর অপরিবর্তিত থাকে — শুধু অনুমোদিত বিষয় বদলায়।
        const previous = prev.marks[studentId] ?? createEmptyMarks();
        const merged = { ...next };
        Object.keys(previous).forEach((key) => {
          const [subjectId] = String(key).split(':');
          if (!subjectAllowed(student?.classId, subjectId, student?.section ?? null)) merged[key] = previous[key];
        });
        return { ...prev, marks: { ...prev.marks, [studentId]: merged } };
      });
    },
    [updateDataset, canWriteCloud, tenantRef, year, canWriteTenant, runCloudSave, classLocked, subjectAllowed],
  );

  /** Saves each field of a bulk payload through the single-cell writer. */
  const applyTermMarks = useCallback(
    (entries = {}) => {
      Object.entries(entries ?? {}).forEach(([studentId, fields]) => {
        Object.entries(fields ?? {}).forEach(([fieldKey, value]) => {
          if (value && typeof value === 'object' && value.termId) {
            setMark(studentId, fieldKey, value.termId, value.mark);
          }
        });
      });
    },
    [setMark],
  );

  /**
   * Excel import save — ONE multi-path database write for the whole class/term instead
   * of hundreds of single-cell writes, plus one local state pass.
   *
   * @param {object} entries `{ [studentId]: { [fieldKey]: {component, value} } }`
   * @param {{classId:string, termId:string, config:object}} meta
   */
  const applyImportedMarks = useCallback(
    async (entries = {}, meta = {}) => {
      const fieldEntries = entries ?? {};
      const studentIds = Object.keys(fieldEntries);
      if (!studentIds.length || !meta.classId || !meta.termId) return { synced: false };
      // A frozen class takes no uploaded marks — the whole file for that class is
      // refused before any local or cloud write happens.
      if (classLocked(meta.classId)) return { synced: false, reason: 'class-locked' };
      // এক্সেল আপলোডেও নিজের বিষয় ছাড়া কিছু লেখা যাবে না — অনুমোদিত
      // বিষয়গুলোই শুধু থাকে; বাকিগুলো ফাইল থেকে বাদ যায়।
      let dropped = 0;
      const allowedEntries = {};
      const sectionByStudent = new Map(
        (datasetRef.current?.students ?? []).map((student) => [student?.id, student?.section ?? null]),
      );
      studentIds.forEach((studentId) => {
        const kept = {};
        const sectionId = sectionByStudent.get(studentId) ?? null;
        Object.entries(fieldEntries[studentId] ?? {}).forEach(([fieldKey, payload]) => {
          const [subjectId] = String(fieldKey).split(':');
          if (subjectAllowed(meta.classId, subjectId, sectionId)) kept[fieldKey] = payload;
          else dropped += 1;
        });
        if (Object.keys(kept).length) allowedEntries[studentId] = kept;
      });
      if (!Object.keys(allowedEntries).length) return { synced: false, reason: 'no-permission' };
      const allowedIds = Object.keys(allowedEntries);
      const config = normalizeResultConfig(
        meta.config ?? resultConfigs?.[meta.classId] ?? null,
        meta.classId,
      );

      // Local state first, so the grid recalculates immediately.
      updateDataset((prev) => {
        const nextMarks = { ...prev.marks };
        allowedIds.forEach((studentId) => {
          const existing = { ...(nextMarks[studentId] ?? createEmptyMarks()) };
          Object.entries(allowedEntries[studentId] ?? {}).forEach(([fieldKey, payload]) => {
            const value = payload && typeof payload === 'object' ? payload.value : payload;
            // Excel bulk-apply path: same guard, so a Bangla cell value can
            // never reach the local state as NaN.
            const clean = value === '' || value === null || value === undefined ? null : Number(toEnglishNumber(value));
            existing[fieldKey] = { ...(existing[fieldKey] ?? {}), [meta.termId]: clean };
          });
          config.subjects.forEach((subject) => {
            if (!subject.split) return;
            const formative = existing[`${subject.id}:formative`]?.[meta.termId] ?? null;
            const summative = existing[`${subject.id}:summative`]?.[meta.termId] ?? null;
            existing[subject.id] = {
              ...(existing[subject.id] ?? {}),
              [meta.termId]: formative === null && summative === null
                ? null
                : round2((formative ?? 0) + (summative ?? 0)),
            };
          });
          nextMarks[studentId] = existing;
        });
        return { ...prev, marks: nextMarks };
      });

      if (!canWriteCloud || !canWriteTenant) return { synced: false, dropped };
      return runCloudSave(
        () => saveTermMarksBulk(tenantRef, year, meta.classId, meta.termId, allowedEntries, config),
        { timeoutMs: 15000 },
      );
    },
    [updateDataset, canWriteCloud, canWriteTenant, tenantRef, year, runCloudSave, resultConfigs, classLocked, subjectAllowed],
  );

  /**
   * Saves the teacher's remark for one pupil/term.
   * It is stored under `sessions/{year}/results/{classId}/{term}/{studentMasterId}/remark`,
   * so the text stays tied to that (year, class, term) snapshot — editing the ১ম প্রান্তিক
   * remark never overwrites the বার্ষিক one.
   */
  const setRemark = useCallback(
    (studentId, remark, termId = 'annual') => {
      const text = String(remark ?? '');
      const term = TERMS.some((item) => item.id === termId) ? termId : 'annual';
      const student = datasetRef.current.students.find((item) => item.id === studentId);
      if (classLocked(student?.classId)) return;
      if (canWriteCloud && canWriteTenant && student && student.classId !== 'archive') {
        runCloudSave(() => saveRemarkCloud(tenantRef, term, student.classId, studentId, text, year));
      }
      updateDataset(
        (prev) => ({
          ...prev,
          // The annual remark doubles as the roster-wide remark every list shows.
          remarks: term === 'annual' ? { ...prev.remarks, [studentId]: text } : prev.remarks,
          termRemarks: {
            ...(prev.termRemarks ?? {}),
            [studentId]: { ...((prev.termRemarks ?? {})[studentId] ?? {}), [term]: text },
          },
        }),
        { action: 'remark.save', detail: 'শিক্ষকের মন্তব্য সংরক্ষণ হয়েছে', actor: 'school_admin' },
      );
    },
    [updateDataset, canWriteCloud, tenantRef, year, canWriteTenant, runCloudSave, classLocked],
  );

  /**
   * Effective subject entry of one pupil/term (the grid uses it for highlighting).
   * Returns `null` when the class configuration has no such subject.
   */
  const getSubjectEntry = useCallback(
    (studentId, subjectId, termId) => {
      const config = configForStudent(studentId);
      const subject = config.subjects.find((item) => item.id === subjectId);
      if (!subject) return null;
      return subjectTermEntry(
        subject, dataset.marks?.[studentId] ?? {}, termId, config.passMark,
        getActivityEntry(studentId, classIdForStudent(studentId), subjectId, termId),
      );
    },
    [configForStudent, dataset.marks, getActivityEntry, classIdForStudent],
  );

  return {
    getResultConfig,
    getStudentResult,
    getTermResult,
    getTabResult,
    getRemark,
    getClassRows,
    getClassAnalytics,
    getStudentClassRank,
    getClassRankMap,
    getSubjectEntry,
    getActivityEntry,
    getActivityScale,
    activityTree,
    setMark,
    setStudentMarks,
    applyTermMarks,
    applyImportedMarks,
    setRemark,
  };
}

export default useResults;

