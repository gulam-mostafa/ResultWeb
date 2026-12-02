import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CLASS_LEVELS, TERMS } from '../utils/constants.js';
import { toBanglaNumber } from '../utils/banglaNumberFormatter.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useSchoolData } from '../context/SchoolDataContext.jsx';
import { useToast } from '../components/ui/Toast.jsx';
import { Card, EmptyState, SectionTitle } from '../components/ui/Primitives.jsx';
import {
  SECTION_IDS,
  assignedClassIds,
  assignedSections,
  assignedSubjects,
  canTeacherEditSubject,
} from '../services/database/teacherAssignmentService.js';
import {
  deleteActivity,
  saveActivity,
  subscribeSubjectActivities,
  toActivityMark,
  todayDhaka,
} from '../services/database/activityService.js';
import { subscribeMembers } from '../services/database/memberService.js';

const SECTION_ORDER = { 'ক': 0, 'খ': 1, 'গ': 2 };

/** তারিখ বাংলায় (ঢাকা)। */
const formatDate = (value) => {
  if (!value) return '';
  try {
    return new Intl.DateTimeFormat('bn-BD', {
      timeZone: 'Asia/Dhaka', day: 'numeric', month: 'long', year: 'numeric',
    }).format(new Date(value));
  } catch {
    return String(value).slice(0, 10);
  }
};

/**
 * শিক্ষার্থীর অ্যাক্টিভিটি — প্রতি শ্রেণি ও বিষয়ে পারফরম্যান্স নম্বর।
 *
 * - টার্ম, শ্রেণি, শাখা, বিষয় বেছে নিলে ওই শ্রেণির শিক্ষার্থীরা আসে।
 * - সবার জন্য একসাথে (Mode A): উপরে একটা নম্বর দিলে সবার ঘরে বসে যায়;
 *   আলাদা করে কমানো-বাড়ানো যায়। যেকোনো সংখ্যা চলে (১, ২, -১, -২, ০.৫, -০.৫)।
 * - বেছে বেছে (Mode B): শিক্ষার্থীতে ক্লিক করলে সিলেক্ট হয় (উপরে দেখায়),
 *   একটা নম্বর দিলে সবার গাঠনিকে যোগ হয় (ডিফল্ট ১)।
 * - এই নম্বর মূল রেজাল্টের গাঠনিকের সাথে যোগ হয়; ঋণাত্মক হলে বিয়োগ হয়।
 * - প্রতিটা অ্যাক্টিভিটির নাম থাকে (যেমন বাড়ির কাজ, পড়া শেখা) — নামটা
 *   রেজাল্টে দেখায় না, শুধু এখানে (পরে দেখা ও মোছা যায়)।
 * - গাঠনিকের পূর্ণমান (৩০) ছাড়ালে পারসেন্টে কমে ৩০ হয় — অটো, আর উপরে
 *   লেখা থাকে কত পারসেন্ট কমছে; শিক্ষক চাইলে পারসেন্ট নিজে সেট করতে পারে
 *   (কমানো বা বাড়ানো — দুটোই)।
 */
export default function StudentActivityPage() {
  const { user } = useAuth();
  const toast = useToast();
  const {
    schoolId, schoolRef, viewYear, isReadOnly, isClassLocked,
    getStudentsOfClass, getResultConfig, getActivityScale, saveResultConfig,
  } = useSchoolData();

  const [member, setMember] = useState(null);
  const [termId, setTermId] = useState('term1');
  const [classId, setClassId] = useState('');
  const [sectionId, setSectionId] = useState('all');
  const [subjectId, setSubjectId] = useState('');
  const [activityName, setActivityName] = useState('');
  const [bulkValue, setBulkValue] = useState('');
  const [bulkRows, setBulkRows] = useState({});
  const [selectedIds, setSelectedIds] = useState([]);
  const [selectiveValue, setSelectiveValue] = useState('১');
  const [activities, setActivities] = useState([]);
  const [expandedId, setExpandedId] = useState('');
  const [percentInput, setPercentInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [savingPercent, setSavingPercent] = useState(false);
  const bulkTableRef = useRef(null);

  const isAdmin = Boolean(user?.isSuperAdmin || user?.isFounder || user?.isAdmin);
  const permissionUser = useMemo(
    () => ({ ...(user ?? {}), assignments: member?.assignments }),
    [user, member],
  );

  // নিজের সদস্য-রেকর্ড (দায়িত্ব এখানেই থাকে)।
  useEffect(() => {
    if (!schoolId || !user?.uid) return undefined;
    return subscribeMembers(schoolId, (rows) => {
      const row = (Array.isArray(rows) ? rows : []).find((item) => item?.id === user.uid || item?.uid === user.uid);
      setMember(row ?? null);
    });
  }, [schoolId, user?.uid]);

  const availableClasses = useMemo(() => {
    const mine = assignedClassIds(permissionUser);
    if (mine === null) return CLASS_LEVELS;
    return CLASS_LEVELS.filter((level) => mine.includes(level.id));
  }, [permissionUser]);

  useEffect(() => {
    if (availableClasses.length && !availableClasses.some((level) => level.id === classId)) {
      setClassId(availableClasses[0].id);
    }
    if (!availableClasses.length) setClassId('');
  }, [availableClasses, classId]);

  const mySections = useMemo(() => {
    if (!classId) return [];
    if (isAdmin) return [...SECTION_IDS];
    const mine = assignedSections(permissionUser?.assignments, classId);
    if (mine.includes('all')) return [...SECTION_IDS];
    return mine.filter((section) => SECTION_IDS.includes(section));
  }, [classId, isAdmin, permissionUser]);

  const config = useMemo(() => getResultConfig(classId), [getResultConfig, classId]);
  const splitSubjects = useMemo(
    () => (Array.isArray(config?.subjects) ? config.subjects.filter((subject) => subject?.split) : []),
    [config],
  );

  const availableSubjects = useMemo(() => {
    if (!classId) return [];
    if (isAdmin) return splitSubjects;
    const section = sectionId === 'all' ? null : sectionId;
    const mine = assignedSubjects(permissionUser?.assignments, classId, section);
    return splitSubjects.filter((subject) => mine.includes(subject.id));
  }, [classId, isAdmin, splitSubjects, permissionUser, sectionId]);

  useEffect(() => {
    if (availableSubjects.length && !availableSubjects.some((subject) => subject.id === subjectId)) {
      setSubjectId(availableSubjects[0].id);
    }
    if (!availableSubjects.length) setSubjectId('');
  }, [availableSubjects, subjectId]);

  const subject = useMemo(
    () => splitSubjects.find((item) => item.id === subjectId) ?? null,
    [splitSubjects, subjectId],
  );

  /** দেখানো শিক্ষার্থী — শাখা ফিল্টার + শুধু নিজের (শ্রেণি, শাখা, বিষয়)। */
  const students = useMemo(() => {
    if (!classId || !subjectId) return [];
    const shownSections = sectionId === 'all' ? mySections : [sectionId];
    return getStudentsOfClass(classId)
      .filter((student) => shownSections.includes(student?.section ?? ''))
      .filter((student) => canTeacherEditSubject(permissionUser, classId, subjectId, student?.section ?? null))
      .sort((a, b) => {
        const sectionA = SECTION_ORDER[a?.section] ?? 3;
        const sectionB = SECTION_ORDER[b?.section] ?? 3;
        if (sectionA !== sectionB) return sectionA - sectionB;
        return (Number(a?.roll) || 0) - (Number(b?.roll) || 0);
      });
  }, [classId, subjectId, sectionId, mySections, getStudentsOfClass, permissionUser]);

  // নির্বাচন বদলালে এন্ট্রির ঘরগুলো নতুন করে শুরু হয়।
  useEffect(() => {
    setBulkValue('');
    setBulkRows({});
    setSelectedIds([]);
  }, [termId, classId, sectionId, subjectId]);

  // এই (টার্ম, শ্রেণি, বিষয়)-এর অ্যাক্টিভিটিগুলো।
  useEffect(() => {
    if (!schoolRef || !viewYear || !termId || !classId || !subjectId) {
      setActivities([]);
      return undefined;
    }
    return subscribeSubjectActivities(schoolRef, viewYear, termId, classId, subjectId, setActivities);
  }, [schoolRef, viewYear, termId, classId, subjectId]);

  const scaleInfo = getActivityScale(classId, subjectId, termId);
  const locked = Boolean(isReadOnly || (classId && typeof isClassLocked === 'function' && isClassLocked(classId)));
  const canSave = Boolean(subjectId && students.length && !locked);

  const studentById = useMemo(() => {
    const map = new Map();
    getStudentsOfClass(classId).forEach((student) => map.set(student.id, student));
    return map;
  }, [getStudentsOfClass, classId]);

  /** এরো কি দিয়ে সবার ঘরে ঘোরা — উপরে/নিচে = আগের/পরের শিক্ষার্থী। */
  const moveBulk = useCallback((event) => {
    const { key } = event;
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Enter'].includes(key)) return;
    const inputs = [...(bulkTableRef.current?.querySelectorAll('input[data-bulk]') ?? [])];
    const index = inputs.indexOf(event.currentTarget);
    if (index < 0) return;
    const delta = key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 1;
    event.preventDefault();
    const target = inputs[Math.max(0, Math.min(inputs.length - 1, index + delta))];
    target?.focus?.();
    target?.select?.();
  }, []);

  const applyBulkValue = (value) => {
    setBulkValue(value);
    const next = {};
    students.forEach((student) => { next[student.id] = value; });
    setBulkRows(next);
  };

  const collectRows = () => {
    const marks = {};
    Object.entries(bulkRows).forEach(([studentId, value]) => {
      const clean = toActivityMark(value);
      if (clean !== null && clean !== 0) marks[studentId] = clean;
    });
    return marks;
  };

  const saveBulk = async () => {
    if (!canSave || saving) return;
    if (!activityName.trim()) {
      toast.error('অ্যাক্টিভিটির নাম লিখুন (যেমন: বাড়ির কাজ)।');
      return;
    }
    const marks = collectRows();
    if (!Object.keys(marks).length) {
      toast.error('কোনো শিক্ষার্থীর নম্বর দেওয়া হয়নি।');
      return;
    }
    const sectionIds = [...new Set(Object.keys(marks).map((id) => studentById.get(id)?.section).filter(Boolean))];
    setSaving(true);
    try {
      const result = await saveActivity(schoolRef, viewYear, {
        termId, classId, subjectId, sectionIds, name: activityName.trim(), marks, actor: permissionUser,
      });
      if (result?.synced === false) {
        toast.error(result?.reason === 'no-permission' ? 'এই (শ্রেণি, শাখা, বিষয়)-এ আপনার দায়িত্ব নেই।' : 'সংরক্ষণ হয়নি — আবার চেষ্টা করুন।');
        return;
      }
      toast.success('অ্যাক্টিভিটি সংরক্ষণ হয়েছে।');
      setBulkValue('');
      setBulkRows({});
      setActivityName('');
    } finally {
      setSaving(false);
    }
  };

  const saveSelective = async () => {
    if (!canSave || saving) return;
    if (!activityName.trim()) {
      toast.error('অ্যাক্টিভিটির নাম লিখুন (যেমন: পড়া শেখা)।');
      return;
    }
    if (!selectedIds.length) {
      toast.error('কোনো শিক্ষার্থী সিলেক্ট করা হয়নি।');
      return;
    }
    const value = toActivityMark(selectiveValue);
    if (value === null || value === 0) {
      toast.error('সঠিক নম্বর দিন।');
      return;
    }
    const marks = {};
    selectedIds.forEach((id) => { marks[id] = value; });
    const sectionIds = [...new Set(selectedIds.map((id) => studentById.get(id)?.section).filter(Boolean))];
    setSaving(true);
    try {
      const result = await saveActivity(schoolRef, viewYear, {
        termId, classId, subjectId, sectionIds, name: activityName.trim(), marks, actor: permissionUser,
      });
      if (result?.synced === false) {
        toast.error(result?.reason === 'no-permission' ? 'এই (শ্রেণি, শাখা, বিষয়)-এ আপনার দায়িত্ব নেই।' : 'সংরক্ষণ হয়নি — আবার চেষ্টা করুন।');
        return;
      }
      toast.success('অ্যাক্টিভিটি সংরক্ষণ হয়েছে।');
      setSelectedIds([]);
      setActivityName('');
    } finally {
      setSaving(false);
    }
  };

  const removeActivity = async (activity) => {
    if (!activity?.id || saving) return;
    if (!window.confirm(`"${activity.name}" অ্যাক্টিভিটিটি মুছে ফেলবেন? এর নম্বরগুলো মূল রেজাল্ট থেকে সরে যাবে।`)) return;
    const sectionIds = [...new Set(Object.keys(activity.marks ?? {}).map((id) => studentById.get(id)?.section).filter(Boolean))];
    setSaving(true);
    try {
      const result = await deleteActivity(schoolRef, viewYear, {
        termId, classId, subjectId, sectionIds, activityId: activity.id, actor: permissionUser,
      });
      if (result?.synced === false) {
        toast.error('মোছা যায়নি — আবার চেষ্টা করুন।');
        return;
      }
      toast.success('অ্যাক্টিভিটি মোছা হয়েছে।');
    } finally {
      setSaving(false);
    }
  };

  const savePercent = async () => {
    if (!classId || !subjectId || !termId || locked || savingPercent) return;
    const percent = toActivityMark(percentInput);
    if (percent === null || percent <= 0 || percent > 200) {
      toast.error('১ থেকে ২০০-এর মধ্যে পারসেন্ট দিন।');
      return;
    }
    setSavingPercent(true);
    try {
      const base = getResultConfig(classId);
      const next = {
        ...base,
        activityScale: {
          ...(base?.activityScale ?? {}),
          [subjectId]: { ...(base?.activityScale?.[subjectId] ?? {}), [termId]: percent },
        },
      };
      const result = await saveResultConfig(classId, next);
      if (result?.synced === false) {
        toast.error('পারসেন্ট সংরক্ষণ হয়নি — আবার চেষ্টা করুন।');
        return;
      }
      toast.success('পারসেন্ট সংরক্ষণ হয়েছে।');
      setPercentInput('');
    } finally {
      setSavingPercent(false);
    }
  };

  const clearPercent = async () => {
    if (!classId || !subjectId || !termId || locked || savingPercent) return;
    setSavingPercent(true);
    try {
      const base = getResultConfig(classId);
      const scale = { ...(base?.activityScale ?? {}) };
      if (scale[subjectId]) {
        const perTerm = { ...scale[subjectId] };
        delete perTerm[termId];
        if (Object.keys(perTerm).length) scale[subjectId] = perTerm;
        else delete scale[subjectId];
      }
      const result = await saveResultConfig(classId, { ...base, activityScale: scale });
      if (result?.synced === false) {
        toast.error('অটো করা যায়নি — আবার চেষ্টা করুন।');
        return;
      }
      toast.success('পারসেন্ট অটো করা হয়েছে।');
    } finally {
      setSavingPercent(false);
    }
  };

  const toggleSelect = (studentId) => {
    setSelectedIds((prev) => (prev.includes(studentId)
      ? prev.filter((id) => id !== studentId)
      : [...prev, studentId]));
  };

  const inputClass = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800';
  const selectClass = 'rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm dark:border-slate-600 dark:bg-slate-800';

  return (
    <div className="space-y-4">
      <SectionTitle
        title="শিক্ষার্থীর অ্যাক্টিভিটি"
        subtitle="প্রতি শ্রেণি ও বিষয়ে পারফরম্যান্স নম্বর — মূল রেজাল্টের গাঠনিকের সাথে যোগ হয়।"
      />

      <Card>
        <div className="flex flex-wrap gap-3">
          <label className="flex flex-col gap-1 text-xs font-bold text-slate-500">
            টার্ম
            <select className={selectClass} value={termId} onChange={(event) => setTermId(event.target.value)}>
              {TERMS.map((term) => (
                <option key={term.id} value={term.id}>{term.name}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-bold text-slate-500">
            শ্রেণি
            <select className={selectClass} value={classId} onChange={(event) => setClassId(event.target.value)}>
              {availableClasses.map((level) => (
                <option key={level.id} value={level.id}>{level.name}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-bold text-slate-500">
            শাখা
            <select className={selectClass} value={sectionId} onChange={(event) => setSectionId(event.target.value)}>
              <option value="all">সব শাখা</option>
              {mySections.map((section) => (
                <option key={section} value={section}>শাখা {section}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-bold text-slate-500">
            বিষয়
            <select className={selectClass} value={subjectId} onChange={(event) => setSubjectId(event.target.value)}>
              {availableSubjects.map((item) => (
                <option key={item.id} value={item.id}>{item.name}</option>
              ))}
            </select>
          </label>
        </div>
        {availableClasses.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">আপনার কোনো শ্রেণির দায়িত্ব নেই — প্রোফাইল থেকে দায়িত্ব সেট করুন।</p>
        ) : null}
        {availableClasses.length > 0 && availableSubjects.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">এই শ্রেণি/শাখায় আপনার কোনো বিষয়ের দায়িত্ব নেই।</p>
        ) : null}
        {subject && subject.split === false ? (
          <p className="mt-3 text-sm text-slate-500">এই বিষয়ে গাঠনিক নেই — অ্যাক্টিভিটি শুধু গাঠনিক আছে এমন বিষয়ে দেওয়া যায়।</p>
        ) : null}
        {locked && classId ? (
          <p className="mt-3 rounded-lg bg-slate-100 px-3 py-2 text-sm font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
            এই শ্রেণির কার্যক্রম সম্পূর্ণ — অ্যাক্টিভিটি দেওয়া যাবে না।
          </p>
        ) : null}
      </Card>

      {subject && canSave ? (
        <Card>
          <p className="text-sm font-bold text-slate-800 dark:text-slate-100">
            গাঠনিক পূর্ণমান {toBanglaNumber(subject.formativeFull ?? 30)}
            {scaleInfo ? (
              <>
                {' '}• সর্বোচ্চ মোট {toBanglaNumber(scaleInfo.maxRaw)}
                {' '}• পারসেন্ট {toBanglaNumber(scaleInfo.percent)}%
                {' '}({scaleInfo.mode === 'manual' ? 'শিক্ষকের সেট করা' : 'অটো'})
                {scaleInfo.percent < 100 ? ` — ${toBanglaNumber(100 - scaleInfo.percent)}% কমানো হয়েছে` : null}
                {scaleInfo.percent > 100 ? ` — ${toBanglaNumber(scaleInfo.percent - 100)}% বাড়ানো হয়েছে` : null}
              </>
            ) : (
              <> • এখনো কোনো অ্যাক্টিভিটি নেই — পারসেন্ট ১০০%</>
            )}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input
              type="text"
              inputMode="decimal"
              className={`${inputClass} w-28`}
              placeholder="পারসেন্ট"
              aria-label="পারসেন্ট সেট করুন"
              value={percentInput}
              disabled={locked}
              onChange={(event) => setPercentInput(event.target.value)}
            />
            <button
              type="button"
              disabled={locked || savingPercent}
              onClick={savePercent}
              className="rounded-lg bg-brand-700 px-3 py-2 text-sm font-bold text-white disabled:opacity-50"
            >
              পারসেন্ট সেট করুন
            </button>
            {scaleInfo?.mode === 'manual' ? (
              <button
                type="button"
                disabled={locked || savingPercent}
                onClick={clearPercent}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:border-brand-400 dark:border-slate-600 dark:text-slate-200"
              >
                অটো করুন
              </button>
            ) : null}
            <span className="text-xs text-slate-500">
              শ্রেণির নম্বর খুব কম হলে পারসেন্ট বাড়িয়েও দেওয়া যায় (১–২০০)।
            </span>
          </div>
        </Card>
      ) : null}

      {subject && canSave ? (
        <Card>
          <label className="flex flex-col gap-1 text-xs font-bold text-slate-500">
            অ্যাক্টিভিটির নাম
            <input
              type="text"
              className={inputClass}
              placeholder="যেমন: বাড়ির কাজ, পড়া শেখা"
              value={activityName}
              onChange={(event) => setActivityName(event.target.value)}
            />
          </label>
          <p className="mt-1 text-xs text-slate-500">
            আজকের তারিখ: {formatDate(todayDhaka())} — নামটা রেজাল্টে দেখায় না, শুধু এখানে থাকে।
          </p>

          <h3 className="mt-5 text-sm font-bold text-slate-800 dark:text-slate-100">সবার জন্য একসাথে</h3>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              type="text"
              inputMode="decimal"
              className={`${inputClass} w-32`}
              placeholder="নম্বর (১, -১, ০.৫)"
              aria-label="সবার জন্য নম্বর"
              value={bulkValue}
              onChange={(event) => applyBulkValue(event.target.value)}
            />
            <span className="text-xs text-slate-500">উপরের নম্বর সবার ঘরে বসবে; পরে আলাদা করে কমানো-বাড়ানো যাবে।</span>
          </div>
          <div className="mt-3 overflow-x-auto" ref={bulkTableRef}>
            <table className="w-full min-w-[420px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-700">
                  <th className="px-2 py-2 font-bold">রোল</th>
                  <th className="px-2 py-2 font-bold">শিক্ষার্থী</th>
                  <th className="px-2 py-2 font-bold">নম্বর</th>
                </tr>
              </thead>
              <tbody>
                {students.map((student) => (
                  <tr key={student.id} className="border-b border-slate-100 dark:border-slate-800">
                    <td className="px-2 py-2 font-bold">{toBanglaNumber(student.roll ?? '')}</td>
                    <td className="px-2 py-2">
                      {student.name}
                      {student.section ? <span className="ml-1 text-xs text-slate-400">({student.section})</span> : null}
                    </td>
                    <td className="px-2 py-2">
                      <input
                        type="text"
                        inputMode="decimal"
                        data-bulk="true"
                        aria-label={`${student.name}-এর অ্যাক্টিভিটি নম্বর`}
                        className="w-24 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-center text-sm dark:border-slate-600 dark:bg-slate-800"
                        value={bulkRows[student.id] ?? ''}
                        onChange={(event) => setBulkRows((prev) => ({ ...prev, [student.id]: event.target.value }))}
                        onKeyDown={moveBulk}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={saveBulk}
            className="mt-3 rounded-lg bg-brand-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
          >
            {saving ? 'সংরক্ষণ হচ্ছে…' : 'সংরক্ষণ করুন'}
          </button>

          <h3 className="mt-6 text-sm font-bold text-slate-800 dark:text-slate-100">বেছে বেছে</h3>
          <p className="mt-1 text-xs text-slate-500">
            যেসব শিক্ষার্থীকে ক্লিক করবেন, তারাই সিলেক্ট হবে (উপরে দেখাবে) — যেমন যারা বাড়ির কাজ করেছে, বা যারা ক্লাসে পড়া শিখেছে।
          </p>
          {selectedIds.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-2">
              {selectedIds.map((id) => {
                const student = studentById.get(id);
                if (!student) return null;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => toggleSelect(id)}
                    className="rounded-full border border-brand-600 bg-brand-50 px-3 py-1 text-xs font-bold text-brand-700 dark:bg-brand-950/40 dark:text-brand-300"
                    aria-label={`${student.name} বাদ দিন`}
                  >
                    {student.name} ({student.section ?? ''} • {toBanglaNumber(student.roll ?? '')}) ×
                  </button>
                );
              })}
            </div>
          ) : null}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input
              type="text"
              inputMode="decimal"
              className={`${inputClass} w-28`}
              aria-label="সিলেক্ট করা শিক্ষার্থীদের নম্বর"
              value={selectiveValue}
              onChange={(event) => setSelectiveValue(event.target.value)}
            />
            <button
              type="button"
              disabled={saving || !selectedIds.length}
              onClick={saveSelective}
              className="rounded-lg bg-brand-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
            >
              {saving ? 'সংরক্ষণ হচ্ছে…' : `সিলেক্ট করা ${toBanglaNumber(selectedIds.length)} জনের জন্য সংরক্ষণ করুন`}
            </button>
          </div>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {students.map((student) => {
              const active = selectedIds.includes(student.id);
              return (
                <button
                  key={student.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleSelect(student.id)}
                  className={active
                    ? 'rounded-xl border border-brand-600 bg-brand-50 px-3 py-2 text-left text-sm font-bold text-brand-800 dark:bg-brand-950/40 dark:text-brand-200'
                    : 'rounded-xl border border-slate-200 px-3 py-2 text-left text-sm font-semibold text-slate-700 hover:border-brand-400 dark:border-slate-700 dark:text-slate-200'}
                >
                  {student.name}
                  <span className="ml-2 text-xs font-semibold text-slate-400">
                    রোল {toBanglaNumber(student.roll ?? '')}{student.section ? ` • শাখা ${student.section}` : ''}
                  </span>
                </button>
              );
            })}
          </div>
        </Card>
      ) : null}

      <Card>
        <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">
          দেওয়া অ্যাক্টিভিটি
          {subject ? ` — ${subject.name}` : ''}
        </h3>
        {activities.length === 0 ? (
          <EmptyState
            title="এখনো কোনো অ্যাক্টিভিটি দেওয়া হয়নি"
            description="উপরে নাম ও নম্বর দিয়ে সংরক্ষণ করলে এখানে দেখাবে।"
          />
        ) : (
          <ul className="mt-3 space-y-2">
            {activities.map((activity) => {
              const count = Object.keys(activity.marks ?? {}).length;
              const expanded = expandedId === activity.id;
              return (
                <li key={activity.id} className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-bold">{activity.name}</p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {formatDate(activity.date)}
                        {activity.createdBy?.name ? ` • দিয়েছেন: ${activity.createdBy.name}` : ''}
                        {` • ${toBanglaNumber(count)} জন শিক্ষার্থী`}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-2">
                      <button
                        type="button"
                        onClick={() => setExpandedId(expanded ? '' : activity.id)}
                        className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:border-brand-400 dark:border-slate-600 dark:text-slate-200"
                      >
                        {expanded ? 'লুকান' : 'দেখুন'}
                      </button>
                      <button
                        type="button"
                        disabled={locked || saving}
                        onClick={() => removeActivity(activity)}
                        className="rounded-lg border border-rose-300 px-2.5 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-800 dark:hover:bg-rose-950/40"
                      >
                        মুছুন
                      </button>
                    </div>
                  </div>
                  {expanded ? (
                    <div className="mt-3 overflow-x-auto">
                      <table className="w-full min-w-[320px] border-collapse text-sm">
                        <thead>
                          <tr className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-700">
                            <th className="px-2 py-1.5 font-bold">রোল</th>
                            <th className="px-2 py-1.5 font-bold">শিক্ষার্থী</th>
                            <th className="px-2 py-1.5 font-bold">নম্বর</th>
                          </tr>
                        </thead>
                        <tbody>
                          {Object.entries(activity.marks ?? {}).map(([studentId, value]) => {
                            const student = studentById.get(studentId);
                            return (
                              <tr key={studentId} className="border-b border-slate-100 dark:border-slate-800">
                                <td className="px-2 py-1.5 font-bold">{toBanglaNumber(student?.roll ?? '')}</td>
                                <td className="px-2 py-1.5">
                                  {student?.name ?? studentId}
                                  {student?.section ? <span className="ml-1 text-xs text-slate-400">({student.section})</span> : null}
                                </td>
                                <td className="px-2 py-1.5 font-bold">
                                  {Number(value) > 0 ? '+' : ''}{toBanglaNumber(value)}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
