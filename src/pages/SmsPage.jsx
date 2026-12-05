/**
 * SmsPage — অভিভাবককে রেজাল্ট SMS পাঠানো।
 *
 * ট্যাব: পাঠান / ইতিহাস / টেমপ্লেট / সেটিংস।
 * - পাঠান: প্রান্তিক + শ্রেণি + শাখা বেছে, টেমপ্লেট লিখে, লাইভ প্রিভিউ + ভাগ
 *   (segment) + খরচ দেখে এখনই পাঠানো বা সময় ঠিক করে রাখা।
 * - ইতিহাস: কাকে কী পাঠানো হয়েছে, কোন প্রোভাইডার দিয়ে, কত খরচ।
 * - টেমপ্লেট: স্কুলের নিজের টেমপ্লেট (তৈরি/বদল/মোছা/ডিফল্ট)।
 * - সেটিংস: কেন্দ্রীয় বান্ডেল না নিজের নম্বর, প্রোভাইডারের ক্রম, Sender ID,
 *   নিজের চাবি, অটো-সেন্ড।
 *
 * পাঠানো হয় Cloud Function দিয়ে (চাবি ব্রাউজারে থাকে না) — প্রোভাইডার একটা
 * না চললে পরেরটা চেষ্টা করে (fallback)।
 * কার্ড/Blaze না থাকলে "সরাসরি পাঠান" — নিজের GreenWeb টোকেন দিয়ে ব্রাউজার
 * থেকে পাঠায় (GreenWeb ব্রাউজার থেকে ডাকতে দেয়, যাচাই করা 2026-12-05)।
 * ফোনের SMS বান্ডেল — কিউতে via:'phone' জব দেয়, ফোনের Termux ক্লায়েন্ট
 * নিজের নম্বর থেকে পাঠায় ("ফোনে পাঠানো হচ্ছে…" কার্ডে লাইভ অগ্রগতি দেখায়)।
 * কেন্দ্রীয় বান্ডেল — Cloud Function, Blaze/কার্ড না থাকায় এখনো বন্ধ
 * (handleSend-এ guard আছে — guard সরালেই চালু হবে)।
 */
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { MessageSquare, Send, Clock, History, LayoutTemplate, Settings2, ChevronUp, ChevronDown, Trash2, Plus, Eye } from 'lucide-react';
import { useSchoolData } from '../context/SchoolDataContext.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { CLASS_LEVELS, TERMS, getClassName } from '../utils/constants.js';
import { toBanglaNumber } from '../utils/banglaNumberFormatter.js';
import { Card, CardHeader, Badge, StatCard, EmptyState } from '../components/ui/Primitives.jsx';
import Spinner from '../components/ui/Spinner.jsx';
import { useToast } from '../components/ui/Toast.jsx';
import {
  normalizeSmsPhone,
  countSegments,
  parentPhonesOf,
  buildRecipients,
  callSendSms,
  sendDirectSms,
  directSendReady,
  normalizeSmsConfig,
  subscribeSmsConfig,
  saveSmsConfig,
  subscribeSmsTemplates,
  saveSmsTemplate,
  deleteSmsTemplate,
  subscribeSmsCentral,
  subscribeSmsHistory,
  subscribeSmsUsage,
  queueSmsJob,
  subscribeSmsQueue,
  cancelSmsJob,
  enqueuePhoneSmsJob,
  subscribePhoneStatus,
  subscribeSmsJob,
} from '../services/sms/smsService.js';
import { DEFAULT_TEMPLATES, TEMPLATE_PLACEHOLDERS, renderTemplate } from '../services/sms/smsTemplates.js';
import { safeRead, safeWrite } from '../services/database/dbFallback.js';
import { dbPaths } from '../services/database/dbPaths.js';

const TERM_OPTIONS = TERMS.map((term) => ({ id: term.id, name: term.name }));
const PROVIDER_LABELS = {
  greenweb: 'GreenWeb',
  smsgat: 'SMSGAT',
  qolek: 'Qolek',
  smsextreme: 'SMS Extreme',
};
const PROVIDER_VERIFIED = { greenweb: true, smsgat: true, qolek: false, smsextreme: false };
const DEFAULT_RATES = { greenweb: 0.30, smsgat: 0.40, qolek: 0.28, smsextreme: 0.30 };
const monthKey = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
const asRecord = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

function termNameOf(termId) {
  return TERM_OPTIONS.find((term) => term.id === termId)?.name ?? termId;
}

export default function SmsPage() {
  const toast = useToast();
  const { user } = useAuth() || {};
  const schoolData = useSchoolData() || {};
  const {
    studentsByClass = {},
    getSectionsOfClass = () => [],
    getTermResult = () => null,
    getStudentResult = () => null,
    getClassRows = () => [],
    schoolProfile = {},
    schoolId = '',
    viewYear = '',
  } = schoolData;
  const [searchParams] = useSearchParams();

  const [tab, setTab] = useState('compose');
  const [termId, setTermId] = useState(() => {
    const value = searchParams.get('term') || '';
    return TERM_OPTIONS.some((term) => term.id === value) ? value : 'term1';
  });
  const [classId, setClassId] = useState(() => {
    const value = searchParams.get('class') || '';
    return CLASS_LEVELS.some((level) => level.id === value) ? value : 'c5';
  });
  const [sectionId, setSectionId] = useState(() => searchParams.get('section') || '');
  const [scope, setScope] = useState('all');
  const [selectedIds, setSelectedIds] = useState([]);
  const [customNumbers, setCustomNumbers] = useState('');
  const [bothParents, setBothParents] = useState(false);
  const [templateId, setTemplateId] = useState('');
  const [templateBody, setTemplateBody] = useState('');
  const [templateName, setTemplateName] = useState('');
  const [scheduleAt, setScheduleAt] = useState('');
  const [sending, setSending] = useState(false);
  // পাঠানোর উপায় config.sendPath-এ সংরক্ষিত (compose selector + Settings একই
  // ফিল্ড লেখে) — এখানে কোনো আলাদা local state নেই।
  const [phoneJobId, setPhoneJobId] = useState('');
  const [phoneJob, setPhoneJob] = useState(null);
  const [phoneStatus, setPhoneStatus] = useState({ lastSeen: '', phone: '' });
  const [sendProgress, setSendProgress] = useState(null);
  const [scheduling, setScheduling] = useState(false);
  const [confirmSummary, setConfirmSummary] = useState(null);
  const [lastSummary, setLastSummary] = useState(null);

  // RTDB state
  const [config, setConfig] = useState(() => normalizeSmsConfig(null));
  const [templates, setTemplates] = useState([]);
  const [history, setHistory] = useState([]);
  const [central, setCentral] = useState({ balance: 0, senderId: '', masking: false, rates: {}, updatedAt: '' });
  const [usage, setUsage] = useState({ sent: 0, failed: 0, segments: 0, cost: 0 });
  const [queue, setQueue] = useState([]);

  // Settings form state
  const [settings, setSettings] = useState(() => normalizeSmsConfig(null));
  const [savingSettings, setSavingSettings] = useState(false);
  const [topUpAmount, setTopUpAmount] = useState('');

  // Template editor state
  const [editingTemplate, setEditingTemplate] = useState(null);
  const [tplName, setTplName] = useState('');
  const [tplBody, setTplBody] = useState('');
  const [savingTemplate, setSavingTemplate] = useState(false);

  useEffect(() => {
    if (!schoolId) return undefined;
    const off1 = subscribeSmsConfig(schoolId, (next) => { setConfig(next); setSettings(next); });
    const off2 = subscribeSmsTemplates(schoolId, setTemplates);
    const off3 = subscribeSmsHistory(schoolId, setHistory);
    const off4 = subscribeSmsQueue(schoolId, setQueue);
    const off5 = subscribeSmsUsage(schoolId, monthKey(), setUsage);
    const off6 = subscribeSmsCentral(setCentral);
    return () => { off1(); off2(); off3(); off4(); off5(); off6(); };
  }, [schoolId]);

  // ফোনে পাঠানোর লাইভ অগ্রগতি — জবের results-এ ok === true গোনা হয়।
  const phoneJobResults = Array.isArray(phoneJob?.results)
    ? phoneJob.results
    : Object.values(asRecord(phoneJob?.results));
  const phoneSentCount = phoneJobResults.filter((item) => asRecord(item).ok === true).length;
  const phoneTotalCount = phoneJob?.recipients?.length ?? 0;
  const phoneJobTerminal = phoneJob && ['sent', 'partial', 'failed'].includes(phoneJob.status);
  const phoneJobStatusLabel = {
    scheduled: 'অপেক্ষায়', sending: 'পাঠানো হচ্ছে', sent: 'পাঠানো হয়েছে',
    partial: 'আংশিক পাঠানো হয়েছে', failed: 'ব্যর্থ হয়েছে', cancelled: 'বাতিল',
  }[phoneJob?.status] || phoneJob?.status || 'অপেক্ষায়';
  const phoneLastSeenMs = (() => {
    const value = phoneStatus?.lastSeen;
    if (typeof value === 'number') return value;
    const parsed = Date.parse(String(value ?? ''));
    return Number.isFinite(parsed) ? parsed : NaN;
  })();
  const phoneOnline = Number.isFinite(phoneLastSeenMs) && (Date.now() - phoneLastSeenMs) < 2 * 60 * 1000;

  // ফোনের জব + ফোনের অবস্থা — জব শেষ (sent/partial/failed) হলে বা কম্পোজ
  // ট্যাব ছাড়লে সাবস্ক্রিপশন বন্ধ হয় (শেষ মান state-এ থেকে যায়)।
  useEffect(() => {
    if (!schoolId || !phoneJobId || tab !== 'compose' || phoneJobTerminal) return undefined;
    const offJob = subscribeSmsJob(schoolId, phoneJobId, setPhoneJob);
    const offPhone = subscribePhoneStatus(schoolId, setPhoneStatus);
    return () => { offJob(); offPhone(); };
  }, [schoolId, phoneJobId, tab, phoneJobTerminal]);

  // ডিফল্ট টেমপ্লেট বসানো (কনফিগ/টেমপ্লেট এলে)।
  useEffect(() => {
    const chosen = templates.find((item) => item.id === (templateId || config.defaultTemplateId))
      || templates.find((item) => item.isDefault)
      || templates[0];
    if (chosen && chosen.id !== templateId) {
      setTemplateId(chosen.id);
      setTemplateBody(chosen.body);
      setTemplateName(chosen.name);
    } else if (!chosen && templateBody === '') {
      const fallback = DEFAULT_TEMPLATES[0];
      setTemplateBody(fallback.body);
      setTemplateName(fallback.name);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templates, config.defaultTemplateId]);

  const sections = useMemo(() => getSectionsOfClass(classId) ?? [], [getSectionsOfClass, classId]);
  const classStudents = useMemo(() => {
    const list = studentsByClass?.[classId] ?? [];
    if (!sectionId) return list;
    return list.filter((student) => (String(student?.section ?? '').trim() || 'ক') === sectionId);
  }, [studentsByClass, classId, sectionId]);

  const resultOf = useMemo(() => {
    const cache = new Map();
    return (studentId) => {
      if (cache.has(studentId)) return cache.get(studentId);
      const result = termId === 'annual' ? getStudentResult(studentId) : getTermResult(studentId, termId);
      cache.set(studentId, result);
      return result;
    };
  }, [termId, getStudentResult, getTermResult]);

  const meritMap = useMemo(() => {
    const rows = getClassRows(classId, termId === 'annual' ? 'consolidated' : termId) ?? [];
    const map = new Map();
    rows.forEach((row) => {
      if (row?.result?.hasAnyMark) map.set(row.studentId, row.position ?? null);
    });
    return map;
  }, [getClassRows, classId, termId]);

  const schoolName = schoolProfile?.name || '';
  const className = getClassName(classId);
  const termName = termNameOf(termId);

  const scopedStudents = useMemo(() => {
    if (scope === 'selected') {
      const wanted = new Set(selectedIds);
      return classStudents.filter((student) => wanted.has(student?.id));
    }
    return classStudents;
  }, [scope, selectedIds, classStudents]);

  const built = useMemo(() => {
    if (scope === 'custom') {
      const numbers = String(customNumbers).split(/[\s,;]+/).map((part) => normalizeSmsPhone(part)).filter(Boolean);
      const unique = [...new Set(numbers)];
      const message = renderTemplate(templateBody, {
        studentName: '', className, roll: '', total: '', gpa: '', grade: '', merit: '', termName, schoolName,
      });
      return {
        recipients: unique.map((to) => ({ to, studentId: '', studentName: '', message })),
        skipped: [],
      };
    }
    return buildRecipients({
      students: scopedStudents,
      templateBody,
      className,
      termName,
      schoolName,
      getResult: (studentId) => resultOf(studentId),
      getMerit: (studentId) => meritMap.get(studentId) ?? null,
      termId,
      bothParents,
    });
  }, [scope, customNumbers, templateBody, className, termName, schoolName, scopedStudents, resultOf, meritMap, termId, bothParents]);

  const preview = built.recipients[0]?.message ?? '';
  const previewSegments = countSegments(preview);
  const firstProvider = config.providerOrder[0] || 'greenweb';
  const directReady = directSendReady(config);
  // কার্যকর পথ = সংরক্ষিত sendPath; 'direct' সংরক্ষিত থাকলেও টোকেন না থাকলে
  // ফোনে পড়ে (বাল্ক বোতাম তখন দেখায় না — নিচে "টোকেন দিন" হিন্ট আসে)।
  // কিছু না থাকলে normalizeSmsConfig 'direct' দেয় (কেন্দ্রীয় কখনো ডিফল্ট নয়)।
  const effectiveMethod = config.sendPath === 'direct' && !directReady ? 'phone' : config.sendPath;
  const isDirect = effectiveMethod === 'direct';
  const isPhone = effectiveMethod === 'phone';
  const isCentral = effectiveMethod === 'function';
  const baseRate = config.mode === 'own'
    ? config.rates?.[firstProvider]?.nonMasking
    : central.rates?.[firstProvider]?.nonMasking;
  const rate = Number(((isDirect && directReady) ? DEFAULT_RATES.greenweb : (isPhone ? 0 : baseRate)) ?? DEFAULT_RATES[firstProvider] ?? 0.30);
  const totalSegments = built.recipients.reduce((sum, item) => sum + countSegments(item.message).segments, 0);
  const totalCost = Math.round(totalSegments * rate * 100) / 100;
  // কেন্দ্রীয় ব্যালেন্স শুধু Cloud Function পথে লাগে — সরাসরি/ফোনে নয়।
  const balanceOk = effectiveMethod !== 'function' || config.mode !== 'central' || central.balance >= totalSegments;

  const toggleSelected = (studentId) => {
    setSelectedIds((current) => (current.includes(studentId)
      ? current.filter((id) => id !== studentId)
      : [...current, studentId]));
  };

  // পাঠানোর উপায় বদল — mode + sendPath একসঙ্গে সংরক্ষণ হয়, যাতে Settings-এর
  // "পাঠানোর ভাব"-এর সঙ্গে কখনো না মেলে (একটাই সত্য)।
  const pickSendPath = async (option) => {
    const patch = option === 'central'
      ? { mode: 'central', sendPath: 'function' }
      : option === 'bulk'
        ? { mode: 'own', sendPath: 'direct' }
        : { mode: 'own', sendPath: 'phone' };
    const result = await saveSmsConfig(schoolId, patch);
    if (!result?.synced) toast.error('পাঠানোর উপায় সংরক্ষণ হয়নি — আবার চেষ্টা করুন।');
  };

  const handleSend = async () => {
    if (built.recipients.length === 0) { toast.error('পাঠানোর মতো প্রাপক নেই — নম্বর বা নম্বর (মার্কস) দেখুন।'); return; }
    if (effectiveMethod === 'function') {
      // GUARD: কেন্দ্রীয় বান্ডেল এখনো বন্ধ — Blaze/কার্ড প্রস্তুত হলে এই guard
      // সরালেই confirmSend-এর function শাখা (callSendSms) চালু হবে।
      toast.error('কেন্দ্রীয় বান্ডেল এখনো চালু হয়নি — কার্ড/Blaze লাগবে। কার্ড হলে চালু হবে।');
      return;
    }
    // (guard সরলে এটা আবার কাজ করবে — কেন্দ্রীয় ব্যালেন্স কম থাকলে আটকাবে।)
    if (effectiveMethod === 'function' && config.mode === 'central' && central.balance < totalSegments) {
      toast.error(`কেন্দ্রীয় বান্ডেলে ${toBanglaNumber(central.balance)} SMS আছে, দরকার ${toBanglaNumber(totalSegments)} — ব্যালেন্স বাড়ান।`);
      return;
    }
    setConfirmSummary({
      count: built.recipients.length,
      segments: totalSegments,
      cost: totalCost,
      skipped: built.skipped.length,
      method: effectiveMethod,
    });
  };

  const confirmSend = async () => {
    if (!confirmSummary) return;
    setSending(true);
    setSendProgress(null);
    try {
      const method = confirmSummary.method === 'direct' && !directReady
        ? 'phone'
        : (confirmSummary.method || effectiveMethod);
      if (method === 'phone') {
        // ফোনের কিউতে দেওয়া — এখনই (sendAt = now), ফোন তুলে নিয়ে পাঠাবে।
        setPhoneJob(null);
        const queued = await enqueuePhoneSmsJob(schoolId, {
          recipients: built.recipients,
          termId,
          classId,
          sectionId: sectionId || '',
          mode: config.mode,
          sendAt: new Date().toISOString(),
          createdBy: { uid: user?.uid || '', name: user?.name || '' },
        });
        if (!queued?.synced) throw new Error('ফোনের কিউতে দেওয়া যায়নি — আবার চেষ্টা করুন।');
        setPhoneJobId(queued.id);
        setConfirmSummary(null);
        toast.success('ফোনে পাঠানো হচ্ছে — ফোন চালু রাখুন।');
        return;
      }
      let summary;
      if (method === 'direct' && directReady) {
        summary = await sendDirectSms({
          schoolId,
          recipients: built.recipients,
          termId,
          classId,
          token: config.ownCredentials?.greenweb?.token || '',
          sentByName: user?.name || '',
          onProgress: (done, total) => setSendProgress({ done, total }),
        });
      } else {
        summary = await callSendSms({
          schoolId,
          recipients: built.recipients,
          termId,
          classId,
          mode: config.mode,
          sentByName: user?.name || '',
        });
      }
      setLastSummary(summary);
      setConfirmSummary(null);
      if (summary.failed === 0) toast.success(`${toBanglaNumber(summary.sent)} জনে SMS পাঠানো হয়েছে।`);
      else toast.error(`${toBanglaNumber(summary.sent)} জনে গেছে, ${toBanglaNumber(summary.failed)} জনে যায়নি।`);
    } catch (error) {
      toast.error(error?.message || 'SMS পাঠানো যায়নি।');
    } finally {
      setSending(false);
      setSendProgress(null);
    }
  };

  const handleSchedule = async () => {
    if (built.recipients.length === 0) { toast.error('পাঠানোর মতো প্রাপক নেই।'); return; }
    if (effectiveMethod === 'function') { toast.error('কেন্দ্রীয় বান্ডেল এখনো চালু হয়নি — কার্ড/Blaze লাগবে। কার্ড হলে চালু হবে।'); return; }
    if (isDirect && directReady) { toast.error('সময় ঠিক করে পাঠাতে Cloud Function লাগবে — এখনই পাঠান, বা ফোনের বান্ডেল বেছে নিন।'); return; }
    if (!scheduleAt) { toast.error('পাঠানোর সময় দিন।'); return; }
    const sendAt = new Date(scheduleAt);
    if (Number.isNaN(sendAt.getTime()) || sendAt.getTime() <= Date.now()) {
      toast.error('ভবিষ্যতের সময় দিন।');
      return;
    }
    setScheduling(true);
    try {
      const job = {
        recipients: built.recipients,
        termId,
        classId,
        sectionId: sectionId || '',
        mode: config.mode,
        sendAt: sendAt.toISOString(),
        createdBy: { uid: user?.uid || '', name: user?.name || '' },
      };
      // ফোন মোডে via:'phone' জব — সময় এলে ফোন তুলে নিয়ে পাঠাবে।
      const result = isPhone ? await enqueuePhoneSmsJob(schoolId, job) : await queueSmsJob(schoolId, job);
      if (result?.synced) {
        toast.success(isPhone
          ? `সময় ঠিক করা হয়েছে — ফোন থেকে ${toBanglaNumber(built.recipients.length)} জনে পাঠানো হবে।`
          : `সময় ঠিক করা হয়েছে — ${toBanglaNumber(built.recipients.length)} জনে পাঠানো হবে।`);
        setScheduleAt('');
      } else toast.error('সময় ঠিক করা যায়নি।');
    } catch {
      toast.error('সময় ঠিক করা যায়নি।');
    } finally {
      setScheduling(false);
    }
  };

  const handleSaveSettings = async () => {
    setSavingSettings(true);
    try {
      const result = await saveSmsConfig(schoolId, settings);
      if (result?.synced) toast.success('SMS সেটিংস সংরক্ষণ হয়েছে।');
      else toast.error('সংরক্ষণ হয়নি।');
    } catch {
      toast.error('সংরক্ষণ হয়নি।');
    } finally {
      setSavingSettings(false);
    }
  };

  const moveProvider = (index, direction) => {
    const order = [...settings.providerOrder];
    const next = index + direction;
    if (next < 0 || next >= order.length) return;
    [order[index], order[next]] = [order[next], order[index]];
    setSettings((current) => ({ ...current, providerOrder: order }));
  };

  const handleTopUp = async () => {
    const amount = Math.floor(Number(topUpAmount) || 0);
    if (amount <= 0) { toast.error('কত SMS যোগ করবেন লিখুন।'); return; }
    try {
      const node = await safeRead(dbPaths.smsCentral(), null);
      const current = Number(asRecord(node).balance) || 0;
      const result = await safeWrite(dbPaths.smsCentral(), { ...asRecord(node), balance: current + amount, updatedAt: new Date().toISOString() });
      if (result?.synced) { toast.success(`${toBanglaNumber(amount)} SMS যোগ হয়েছে।`); setTopUpAmount(''); }
      else toast.error('যোগ হয়নি।');
    } catch {
      toast.error('যোগ হয়নি।');
    }
  };

  const startEditTemplate = (template) => {
    setEditingTemplate(template?.id || 'new');
    setTplName(template?.name ?? '');
    setTplBody(template?.body ?? '');
  };

  const handleSaveTemplate = async () => {
    setSavingTemplate(true);
    try {
      const result = await saveSmsTemplate(schoolId, {
        id: editingTemplate === 'new' ? '' : editingTemplate,
        name: tplName,
        body: tplBody,
        isDefault: templates.length === 0,
      });
      if (result?.synced) { toast.success('টেমপ্লেট সংরক্ষণ হয়েছে।'); setEditingTemplate(null); }
      else toast.error('সংরক্ষণ হয়নি।');
    } catch {
      toast.error('সংরক্ষণ হয়নি।');
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleSetDefault = async (templateIdValue) => {
    const result = await saveSmsConfig(schoolId, { defaultTemplateId: templateIdValue });
    if (result?.synced) toast.success('ডিফল্ট টেমপ্লেট ঠিক করা হয়েছে।');
    else toast.error('হয়নি।');
  };

  const isSuperAdmin = user?.role === 'super_admin';

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="এসএমএস — অভিভাবককে রেজাল্ট পাঠান" subtitle={`${schoolName || 'বিদ্যালয়'} · ${viewYear || ''} শিক্ষাবর্ষ`} icon={MessageSquare} />
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <StatCard label="কেন্দ্রীয় বান্ডেল (বাকি)" value={`${toBanglaNumber(central.balance)} SMS`} hint={config.mode === 'central' ? 'এই বান্ডেল থেকেই কাটবে' : 'এখন নিজের নম্বর মোডে'} icon={MessageSquare} />
          <StatCard label="এই মাসে পাঠানো" value={toBanglaNumber(usage.sent)} hint={`খরচ ৳${toBanglaNumber(usage.cost)} · ${toBanglaNumber(usage.failed)}টি ব্যর্থ`} icon={Send} />
          <StatCard label="সময় ঠিক করা আছে" value={toBanglaNumber(queue.filter((job) => job?.status === 'scheduled').length)} hint="কিউতে অপেক্ষমাণ" icon={Clock} />
        </div>
      </Card>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="SMS ট্যাব">
        {[
          { id: 'compose', label: 'পাঠান', icon: Send },
          { id: 'history', label: 'ইতিহাস', icon: History },
          { id: 'templates', label: 'টেমপ্লেট', icon: LayoutTemplate },
          { id: 'settings', label: 'সেটিংস', icon: Settings2 },
        ].map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} onClick={() => setTab(item.id)}
            className={`flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-bold transition ${tab === item.id ? 'border-brand-700 bg-brand-700 text-white shadow-sm' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'}`}>
            <item.icon size={15} /> {item.label}
          </button>
        ))}
      </div>

      {tab === 'compose' && (
        <Card>
          <div className="grid gap-3 sm:grid-cols-4">
            <label><span className="label-base">প্রান্তিক</span>
              <select className="input-base" value={termId} onChange={(e) => setTermId(e.target.value)}>
                {TERM_OPTIONS.map((term) => <option key={term.id} value={term.id}>{term.name}</option>)}
              </select>
            </label>
            <label><span className="label-base">শ্রেণি</span>
              <select className="input-base" value={classId} onChange={(e) => setClassId(e.target.value)}>
                {CLASS_LEVELS.map((level) => <option key={level.id} value={level.id}>{level.name}</option>)}
              </select>
            </label>
            <label><span className="label-base">শাখা</span>
              <select className="input-base" value={sectionId} onChange={(e) => setSectionId(e.target.value)}>
                <option value="">সব শাখা</option>
                {sections.map((section) => <option key={section} value={section}>{section}</option>)}
              </select>
            </label>
            <label><span className="label-base">প্রাপক</span>
              <select className="input-base" value={scope} onChange={(e) => setScope(e.target.value)}>
                <option value="all">সবাই</option>
                <option value="selected">বেছে বেছে</option>
                <option value="custom">নম্বর লিখে</option>
              </select>
            </label>
          </div>

          <label className="mt-4 flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
            <input type="checkbox" checked={bothParents} onChange={(e) => setBothParents(e.target.checked)} className="h-4 w-4 accent-brand-700" />
            বাবা ও মা দুজনকে পাঠান (না টিকলে শুধু প্রথম নম্বরে যাবে)
          </label>

          {scope === 'selected' && (
            <div className="mt-4 max-h-64 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700">
              {classStudents.length === 0 ? <p className="p-4 text-sm text-slate-500">এই শ্রেণিতে শিক্ষার্থী নেই।</p> : classStudents.map((student) => {
                const phones = parentPhonesOf(student, false);
                return (
                  <label key={student.id} className="flex cursor-pointer items-center gap-3 border-b border-slate-100 px-4 py-2.5 text-sm last:border-0 dark:border-slate-800">
                    <input type="checkbox" checked={selectedIds.includes(student.id)} onChange={() => toggleSelected(student.id)} className="h-4 w-4 accent-brand-700" />
                    <span className="font-bold">{student.name}</span>
                    <span className="text-slate-500">রোল {toBanglaNumber(student.roll ?? '—')}</span>
                    <span className="ml-auto text-slate-500">{phones[0]?.to || 'নম্বর নেই'}</span>
                  </label>
                );
              })}
            </div>
          )}

          {scope === 'custom' && (
            <label className="mt-4 block"><span className="label-base">মোবাইল নম্বর (কমা বা নতুন লাইনে আলাদা করুন)</span>
              <textarea className="input-base min-h-20" value={customNumbers} onChange={(e) => setCustomNumbers(e.target.value)} placeholder="01712345678, 01812345678" />
            </label>
          )}

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <div>
              <label><span className="label-base">টেমপ্লেট</span>
                <select className="input-base" value={templateId} onChange={(e) => {
                  const found = templates.find((item) => item.id === e.target.value)
                    || DEFAULT_TEMPLATES.find((item) => item.id === e.target.value);
                  setTemplateId(e.target.value);
                  if (found) { setTemplateBody(found.body); setTemplateName(found.name); }
                }}>
                  {templates.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                  {templates.length === 0 && DEFAULT_TEMPLATES.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
              <label className="mt-3 block"><span className="label-base">মেসেজ (এই পাঠানোর জন্য বদলাতে পারেন — টেমপ্লেটে সংরক্ষণ হবে না)</span>
                <textarea className="input-base min-h-28" value={templateBody} onChange={(e) => setTemplateBody(e.target.value)} />
              </label>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {TEMPLATE_PLACEHOLDERS.map((item) => (
                  <button key={item.key} type="button" title={item.example}
                    onClick={() => setTemplateBody((current) => `${current}{${item.key}}`)}
                    className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-bold text-slate-600 hover:bg-brand-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                    {`{${item.key}}`}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <p className="label-base">লাইভ প্রিভিউ (প্রথম প্রাপক)</p>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm leading-7 whitespace-pre-wrap dark:border-slate-700 dark:bg-slate-800">
                {preview || 'প্রাপক নেই — মেসেজ দেখা যাবে না।'}
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 text-center text-sm">
                <div className="rounded-lg bg-slate-50 p-2 dark:bg-slate-800"><p className="text-xs text-slate-500">প্রাপক</p><p className="font-extrabold">{toBanglaNumber(built.recipients.length)} জন</p></div>
                <div className="rounded-lg bg-slate-50 p-2 dark:bg-slate-800"><p className="text-xs text-slate-500">SMS ভাগ</p><p className="font-extrabold">{toBanglaNumber(previewSegments.segments)} ভাগ ({previewSegments.encoding === 'unicode' ? 'বাংলা' : 'ইংরেজি'})</p></div>
                <div className="rounded-lg bg-slate-50 p-2 dark:bg-slate-800"><p className="text-xs text-slate-500">আনুমানিক খরচ</p><p className="font-extrabold">{isPhone ? 'ফোনের বান্ডেল থেকে কাটবে' : `৳${toBanglaNumber(totalCost)}`}</p>{isCentral && <p className="text-[11px] font-bold text-amber-700 dark:text-amber-300">কার্ড হলে চালু হবে — Blaze লাগবে</p>}</div>
              </div>
              {built.skipped.length > 0 && (
                <p className="mt-2 text-xs font-semibold text-amber-700 dark:text-amber-300">
                  {toBanglaNumber(built.skipped.length)} জন বাদ যাবে ({toBanglaNumber(built.skipped.filter((item) => item.reason === 'no-phone').length)} জনের নম্বর নেই, {toBanglaNumber(built.skipped.filter((item) => item.reason === 'no-marks').length)} জনের নম্বর (মার্কস) নেই)।
                </p>
              )}
              {!balanceOk && (
                <p className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
                  কেন্দ্রীয় বান্ডেলে {toBanglaNumber(central.balance)} SMS আছে, দরকার {toBanglaNumber(totalSegments)} — ব্যালেন্স বাড়ান।
                </p>
              )}
              <p className="mt-2 text-xs text-slate-500">
                মোড: {config.mode === 'central' ? 'কেন্দ্রীয় বান্ডেল' : 'নিজের নম্বর'}
                {isDirect && directReady
                  ? ' · বাল্ক SMS — GreenWeb দিয়ে ব্রাউজার থেকে পাঠাবে (Cloud Function লাগবে না)'
                  : isPhone
                    ? ' · ফোনের SMS বান্ডেল দিয়ে পাঠাবে — ফোনে Termux চালু রাখতে হবে'
                    : ' · কেন্দ্রীয় বান্ডেল দিয়ে পাঠাবে (এখনো চালু হয়নি — কার্ড/Blaze লাগবে)'}
              </p>
              <div className="mt-3">
                <p className="label-base">পাঠানোর উপায়</p>
                <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="পাঠানোর উপায়">
                  <button type="button" role="radio" aria-checked={effectiveMethod === 'function'} onClick={() => pickSendPath('central')}
                    className={`rounded-xl border px-3 py-2 text-left text-xs ${effectiveMethod === 'function' ? 'border-brand-700 bg-brand-700 text-white' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'}`}>
                    <span className="block font-extrabold">কেন্দ্রীয় বান্ডেল</span>
                    <span className="block opacity-80">কার্ড হলে চালু হবে — Blaze লাগবে</span>
                  </button>
                  {directReady && (
                    <button type="button" role="radio" aria-checked={effectiveMethod === 'direct'} onClick={() => pickSendPath('bulk')}
                      className={`rounded-xl border px-3 py-2 text-left text-xs ${effectiveMethod === 'direct' ? 'border-brand-700 bg-brand-700 text-white' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'}`}>
                      <span className="block font-extrabold">নিজের স্কুল — বাল্ক SMS</span>
                      <span className="block opacity-80">কার্ড/Blaze ছাড়া, GreenWeb টোকেন দিয়ে</span>
                    </button>
                  )}
                  <button type="button" role="radio" aria-checked={effectiveMethod === 'phone'} onClick={() => pickSendPath('phone')}
                    className={`rounded-xl border px-3 py-2 text-left text-xs ${effectiveMethod === 'phone' ? 'border-brand-700 bg-brand-700 text-white' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'}`}>
                    <span className="block font-extrabold">নিজের স্কুল — মোবাইল বান্ডেল</span>
                    <span className="block opacity-80">ফোনে Termux চালু রাখতে হবে, ফোনের নিজের নম্বর থেকে যাবে</span>
                  </button>
                </div>
                {effectiveMethod === 'function' && (
                  <p className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs font-bold text-amber-700 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
                    কেন্দ্রীয় বান্ডেল এখনো চালু হয়নি — কার্ড/Blaze লাগবে। কার্ড হলে চালু হবে।
                  </p>
                )}
                {config.sendPath === 'direct' && !directReady && (
                  <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">বাল্ক SMS-এর জন্য সেটিংসে নিজের GreenWeb টোকেন দিন — এখন ফোনের বান্ডেল দিয়ে পাঠানো হবে।</p>
                )}
                {config.sendPath !== 'direct' && !directReady && config.mode === 'own' && (
                  <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">বাল্ক SMS পাঠাতে সেটিংসে নিজের GreenWeb টোকেন দিন।</p>
                )}
                {effectiveMethod === 'phone' && (
                  <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">
                    ফোনের স্ক্রিপ্ট এখনো নামাননি?{' '}
                    <a href="/phone_gateway.py" download="phone_gateway.py" className="font-bold text-brand-700 underline dark:text-brand-300">
                      phone_gateway.py ডাউনলোড করুন
                    </a>
                    {' '}— ফোনে Termux-এ চালাতে হবে (সেটআপের ধাপ স্ক্রিপ্ট ফাইলের ভেতরে লেখা আছে)।
                  </p>
                )}
              </div>
            </div>
          </div>

          {confirmSummary ? (
            <div className="mt-4 rounded-xl border border-brand-300 bg-brand-50 p-4 dark:border-brand-700 dark:bg-brand-900/30">
              <p className="text-sm font-extrabold">
                {confirmSummary.method === 'phone'
                  ? `নিশ্চিত করুন — ${toBanglaNumber(confirmSummary.count)} জনে ফোনে পাঠানো হবে (ফোনের বান্ডেল থেকে কাটবে)।`
                  : `নিশ্চিত করুন — ${toBanglaNumber(confirmSummary.count)} জনে ${toBanglaNumber(confirmSummary.segments)} SMS যাবে, খরচ আনুমানিক ৳${toBanglaNumber(confirmSummary.cost)}।`}
              </p>
              <div className="mt-3 flex gap-2">
                <button type="button" disabled={sending} onClick={confirmSend} className="btn-primary">{sending ? 'পাঠানো হচ্ছে…' : 'হ্যাঁ, পাঠান'}</button>
                <button type="button" disabled={sending} onClick={() => setConfirmSummary(null)} className="btn-secondary">বাতিল করুন</button>
              </div>
              {sending && sendProgress && (
                <p className="mt-2 text-xs font-bold">পাঠানো হচ্ছে… {toBanglaNumber(sendProgress.done)} / {toBanglaNumber(sendProgress.total)}</p>
              )}
            </div>
          ) : (
            <div className="mt-4 flex flex-wrap items-end gap-3">
              <button type="button" disabled={sending || built.recipients.length === 0} onClick={handleSend} className="btn-primary">
                <Send size={15} /> {sending ? 'পাঠানো হচ্ছে…' : 'এখনই পাঠান'}
              </button>
              <label><span className="label-base">সময় ঠিক করে পাঠান</span>
                <input type="datetime-local" className="input-base" value={scheduleAt} onChange={(e) => setScheduleAt(e.target.value)} />
              </label>
              <button type="button" disabled={scheduling || built.recipients.length === 0} onClick={handleSchedule} className="btn-secondary">
                <Clock size={15} /> {scheduling ? 'রাখা হচ্ছে…' : 'সময় ঠিক করে রাখুন'}
              </button>
              {config.autoSendOnPublish && (
                <Badge tone="brand">অটো-সেন্ড চালু আছে — ফলাফল পেজ থেকে এক ক্লিকে পাঠানো যাবে</Badge>
              )}
            </div>
          )}

          {lastSummary && (
            <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm dark:border-emerald-800 dark:bg-emerald-950/30">
              <p className="font-extrabold">শেষ পাঠানো: {toBanglaNumber(lastSummary.sent)} জন পেয়েছে, {toBanglaNumber(lastSummary.failed)} জন ব্যর্থ, খরচ ৳{toBanglaNumber(lastSummary.totalCost)}।</p>
            </div>
          )}

          {phoneJobId && (
            <div className="mt-4 rounded-xl border border-brand-300 bg-brand-50 p-4 dark:border-brand-700 dark:bg-brand-900/30">
              <p className="text-sm font-extrabold">
                {phoneJobTerminal ? 'ফোনে পাঠানো শেষ' : 'ফোনে পাঠানো হচ্ছে…'} — {toBanglaNumber(phoneSentCount)} / {toBanglaNumber(phoneTotalCount)} জন
              </p>
              <p className="mt-1 text-xs font-semibold text-slate-600 dark:text-slate-300">
                অবস্থা: {phoneJobStatusLabel}
                {phoneJob?.sentAt ? ` · ${new Date(phoneJob.sentAt).toLocaleString('bn-BD')}` : ''}
              </p>
              <p className={`mt-1 text-xs font-bold ${phoneOnline ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300'}`}>
                {phoneOnline
                  ? `ফোন চালু আছে — শেষ দেখা ${new Date(phoneLastSeenMs).toLocaleString('bn-BD')}`
                  : 'ফোন বন্ধ/অফলাইন — Termux চালু করুন'}
              </p>
            </div>
          )}

          {queue.filter((job) => job?.status === 'scheduled').length > 0 && (
            <div className="mt-4">
              <p className="label-base">সময় ঠিক করা আছে</p>
              {queue.filter((job) => job?.status === 'scheduled').map((job) => (
                <div key={job.id} className="mt-2 flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 px-4 py-2.5 text-sm dark:border-slate-700">
                  <span className="font-bold">{toBanglaNumber(job.recipients?.length ?? 0)} জনে</span>
                  <span className="text-slate-500">{new Date(job.sendAt).toLocaleString('bn-BD')}</span>
                  <span className="text-slate-500">{termNameOf(job.termId)} · {getClassName(job.classId)}</span>
                  <button type="button" onClick={async () => { const r = await cancelSmsJob(schoolId, job.id); if (r?.synced) toast.success('বাতিল করা হয়েছে।'); }} className="ml-auto text-rose-600 font-bold">বাতিল</button>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {tab === 'history' && (
        <Card>
          <CardHeader title="পাঠানো SMS-এর ইতিহাস" subtitle="নতুন আগে — সর্বোচ্চ ২০০টা" />
          {history.length === 0 ? (
            <EmptyState icon={History} title="এখনো কোনো SMS পাঠানো হয়নি" message="পাঠান ট্যাব থেকে প্রথম SMS পাঠান।" />
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="table-base min-w-[760px]">
                <thead><tr><th>সময়</th><th>শিক্ষার্থী</th><th>নম্বর</th><th>প্রান্তিক</th><th>প্রোভাইডার</th><th>অবস্থা</th><th>খরচ</th></tr></thead>
                <tbody>
                  {history.map((row) => (
                    <tr key={row.id}>
                      <td>{row.sentAt ? new Date(row.sentAt).toLocaleString('bn-BD') : '—'}</td>
                      <td className="font-bold">{row.studentName || '—'}</td>
                      <td>{row.to}</td>
                      <td>{termNameOf(row.termId)}</td>
                      <td>{PROVIDER_LABELS[row.provider] || row.provider || '—'}</td>
                      <td>{row.status === 'sent' ? <Badge tone="green">পাঠানো হয়েছে</Badge> : <Badge tone="red">ব্যর্থ{row.error ? ` — ${row.error}` : ''}</Badge>}</td>
                      <td>৳{toBanglaNumber(row.cost)} ({toBanglaNumber(row.segments)} ভাগ)</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {tab === 'templates' && (
        <Card>
          <CardHeader title="SMS টেমপ্লেট" subtitle="স্কুলের নিজের টেমপ্লেট — {নাম} জায়গায় আসল মান বসে" action={
            <button type="button" className="btn-primary" onClick={() => startEditTemplate(null)}><Plus size={15} /> নতুন টেমপ্লেট</button>
          } />
          {editingTemplate && (
            <div className="mt-4 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
              <label className="block"><span className="label-base">টেমপ্লেটের নাম</span>
                <input className="input-base" value={tplName} onChange={(e) => setTplName(e.target.value)} placeholder="যেমন: ছোট বার্তা" />
              </label>
              <label className="mt-3 block"><span className="label-base">মেসেজ</span>
                <textarea className="input-base min-h-28" value={tplBody} onChange={(e) => setTplBody(e.target.value)} />
              </label>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {TEMPLATE_PLACEHOLDERS.map((item) => (
                  <button key={item.key} type="button" title={item.example}
                    onClick={() => setTplBody((current) => `${current}{${item.key}}`)}
                    className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-bold text-slate-600 hover:bg-brand-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                    {`{${item.key}}`}
                  </button>
                ))}
              </div>
              <div className="mt-3 flex gap-2">
                <button type="button" disabled={savingTemplate} onClick={handleSaveTemplate} className="btn-primary">{savingTemplate ? 'সংরক্ষণ হচ্ছে…' : 'সংরক্ষণ করুন'}</button>
                <button type="button" disabled={savingTemplate} onClick={() => setEditingTemplate(null)} className="btn-secondary">বাতিল</button>
              </div>
            </div>
          )}
          <div className="mt-4 space-y-3">
            {templates.length === 0 && DEFAULT_TEMPLATES.map((item) => (
              <div key={item.id} className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                <div className="flex items-center gap-2"><p className="font-extrabold">{item.name}</p><Badge tone="slate">ডিফল্ট</Badge></div>
                <p className="mt-2 text-sm leading-7 whitespace-pre-wrap text-slate-600 dark:text-slate-300">{item.body}</p>
                <button type="button" className="btn-secondary mt-3" onClick={() => startEditTemplate({ id: '', name: item.name, body: item.body })}>এই টেমপ্লেট দিয়ে নতুন তৈরি করুন</button>
              </div>
            ))}
            {templates.map((item) => (
              <div key={item.id} className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-extrabold">{item.name}</p>
                  {item.id === config.defaultTemplateId && <Badge tone="brand">ডিফল্ট</Badge>}
                  <div className="ml-auto flex gap-2">
                    {item.id !== config.defaultTemplateId && <button type="button" className="btn-secondary" onClick={() => handleSetDefault(item.id)}>ডিফল্ট করুন</button>}
                    <button type="button" className="btn-secondary" onClick={() => startEditTemplate(item)}>বদলান</button>
                    <button type="button" className="btn-secondary text-rose-600" onClick={async () => { const r = await deleteSmsTemplate(schoolId, item.id); if (r?.synced) toast.success('মোছা হয়েছে।'); }}><Trash2 size={14} /> মোছা</button>
                  </div>
                </div>
                <p className="mt-2 text-sm leading-7 whitespace-pre-wrap text-slate-600 dark:text-slate-300">{item.body}</p>
              </div>
            ))}
          </div>
        </Card>
      )}

      {tab === 'settings' && (
        <Card>
          <CardHeader title="SMS সেটিংস" subtitle="কোন ভাবে পাঠাবে, কোন প্রোভাইডার আগে চেষ্টা করবে" />
          <div className="mt-4 space-y-5">
            <div>
              <p className="label-base">পাঠানোর ভাব</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => setSettings((c) => ({ ...c, mode: 'central', sendPath: 'function' }))}
                  className={`rounded-xl border px-4 py-2.5 text-sm font-bold ${settings.mode === 'central' ? 'border-brand-700 bg-brand-700 text-white' : 'border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'}`}>
                  কেন্দ্রীয় বান্ডেল (এক জায়গা থেকে কাটবে)
                </button>
                <button type="button" onClick={() => setSettings((c) => ({ ...c, mode: 'own', sendPath: (c.sendPath === 'direct' || c.sendPath === 'phone') ? c.sendPath : 'direct' }))}
                  className={`rounded-xl border px-4 py-2.5 text-sm font-bold ${settings.mode === 'own' ? 'border-brand-700 bg-brand-700 text-white' : 'border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'}`}>
                  নিজের নম্বর / নিজের অ্যাকাউন্ট
                </button>
              </div>
              {settings.mode === 'central' && (
                <p className="mt-2 text-xs text-slate-500">কেন্দ্রীয় বান্ডেলের ব্যালেন্স: {toBanglaNumber(central.balance)} SMS বাকি। চাবি সার্ভারে থাকে — ব্রাউজারে নয়।</p>
              )}
              {settings.mode === 'own' && (
                <p className="mt-2 text-xs text-slate-500">বর্তমানে: {settings.sendPath === 'phone' ? 'মোবাইল বান্ডেল' : 'বাল্ক SMS'}</p>
              )}
            </div>

            <div>
              <p className="label-base">প্রোভাইডারের ক্রম (উপরে যেটা, আগে সেটা চেষ্টা করবে — না চললে পরেরটা)</p>
              {settings.providerOrder.map((providerId, index) => (
                <div key={providerId} className="mt-2 flex items-center gap-3 rounded-xl border border-slate-200 px-4 py-2.5 dark:border-slate-700">
                  <span className="font-extrabold">{PROVIDER_LABELS[providerId] || providerId}</span>
                  {!PROVIDER_VERIFIED[providerId] && <Badge tone="amber">যাচাই হয়নি</Badge>}
                  <span className="text-xs text-slate-500">৳{toBanglaNumber(DEFAULT_RATES[providerId] ?? 0.30)}/SMS থেকে</span>
                  <span className="ml-auto flex gap-1">
                    <button type="button" aria-label="উপরে" disabled={index === 0} onClick={() => moveProvider(index, -1)} className="rounded-lg border border-slate-200 p-1.5 disabled:opacity-40 dark:border-slate-700"><ChevronUp size={15} /></button>
                    <button type="button" aria-label="নিচে" disabled={index === settings.providerOrder.length - 1} onClick={() => moveProvider(index, 1)} className="rounded-lg border border-slate-200 p-1.5 disabled:opacity-40 dark:border-slate-700"><ChevronDown size={15} /></button>
                  </span>
                </div>
              ))}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label><span className="label-base">Sender ID (মাস্কিং — স্কুলের নাম, সর্বোচ্চ ১১ অক্ষর)</span>
                <input className="input-base" value={settings.senderId} onChange={(e) => setSettings((c) => ({ ...c, senderId: e.target.value }))} placeholder="যেমন: ALIMPARA" maxLength={11} />
              </label>
              <label className="flex items-end gap-2 pb-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
                <input type="checkbox" checked={settings.masking} onChange={(e) => setSettings((c) => ({ ...c, masking: e.target.checked }))} className="h-4 w-4 accent-brand-700" />
                মাস্কিং (নামের Sender ID) ব্যবহার করুন — খরচ বেশি, BTRC অনুমোদন লাগে
              </label>
            </div>

            {settings.mode === 'own' && (
              <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                <p className="font-extrabold">নিজের প্রোভাইডার অ্যাকাউন্ট (শুধু এই স্কুলের অ্যাডমিন দেখতে পারে)</p>
                <p className="mt-1 text-xs text-slate-500">চাবি ডাটাবেজে সংরক্ষণ হয়। Cloud Function দিয়ে পাঠালে চাবি ব্রাউজারে আসে না; "সরাসরি পাঠান" চালু থাকলে GreenWeb টোকেন ব্রাউজার থেকে পাঠায় (কার্ড/Blaze ছাড়াই চলে)।</p>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <label><span className="label-base">SMSGAT API Key</span>
                    <input type="password" className="input-base" value={settings.ownCredentials?.smsgat?.apiKey || ''} onChange={(e) => setSettings((c) => ({ ...c, ownCredentials: { ...c.ownCredentials, smsgat: { ...c.ownCredentials?.smsgat, apiKey: e.target.value } } }))} placeholder="SMSGAT কী" />
                  </label>
                  <label><span className="label-base">GreenWeb Token</span>
                    <input type="password" className="input-base" value={settings.ownCredentials?.greenweb?.token || ''} onChange={(e) => setSettings((c) => ({ ...c, ownCredentials: { ...c.ownCredentials, greenweb: { ...c.ownCredentials?.greenweb, token: e.target.value } } }))} placeholder="GreenWeb টোকেন" />
                  </label>
                  <label><span className="label-base">Qolek API Key</span>
                    <input type="password" className="input-base" value={settings.ownCredentials?.qolek?.apiKey || ''} onChange={(e) => setSettings((c) => ({ ...c, ownCredentials: { ...c.ownCredentials, qolek: { ...c.ownCredentials?.qolek, apiKey: e.target.value } } }))} placeholder="Qolek কী" />
                  </label>
                  <label><span className="label-base">Qolek API URL (পোর্টাল থেকে নিন)</span>
                    <input className="input-base" value={settings.ownCredentials?.qolek?.apiUrl || ''} onChange={(e) => setSettings((c) => ({ ...c, ownCredentials: { ...c.ownCredentials, qolek: { ...c.ownCredentials?.qolek, apiUrl: e.target.value } } }))} placeholder="https://…" />
                  </label>
                  <label><span className="label-base">SMS Extreme API Key</span>
                    <input type="password" className="input-base" value={settings.ownCredentials?.smsextreme?.apiKey || ''} onChange={(e) => setSettings((c) => ({ ...c, ownCredentials: { ...c.ownCredentials, smsextreme: { ...c.ownCredentials?.smsextreme, apiKey: e.target.value } } }))} placeholder="SMS Extreme কী" />
                  </label>
                  <label><span className="label-base">SMS Extreme API URL (পোর্টাল থেকে নিন)</span>
                    <input className="input-base" value={settings.ownCredentials?.smsextreme?.apiUrl || ''} onChange={(e) => setSettings((c) => ({ ...c, ownCredentials: { ...c.ownCredentials, smsextreme: { ...c.ownCredentials?.smsextreme, apiUrl: e.target.value } } }))} placeholder="https://…" />
                  </label>
                </div>
                <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">Qolek ও SMS Extreme-এর API ঠিকানা প্রকাশ্যে পাওয়া যায়নি — পোর্টাল থেকে API ডক দেখে URL বসান। URL না থাকলে ওই প্রোভাইডার চেষ্টা করা হবে না, পরেরটা চলবে।</p>
              </div>
            )}

            <label className="flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
              <input type="checkbox" checked={settings.autoSendOnPublish} onChange={(e) => setSettings((c) => ({ ...c, autoSendOnPublish: e.target.checked }))} className="h-4 w-4 accent-brand-700" />
              অটো-সেন্ড চালু — ফলাফল পেজ থেকে এক ক্লিকে এই প্রান্তিকের রেজাল্ট SMS পাঠানো যাবে
            </label>

            {isSuperAdmin && (
              <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                <p className="font-extrabold">কেন্দ্রীয় বান্ডেলে SMS যোগ করুন (সুপার অ্যাডমিন)</p>
                <p className="mt-1 text-xs text-slate-500">বর্তমান ব্যালেন্স: {toBanglaNumber(central.balance)} SMS। গেটওয়ে থেকে কিনে এখানে যোগ করুন।</p>
                <div className="mt-3 flex gap-2">
                  <input type="number" min="1" className="input-base w-40" value={topUpAmount} onChange={(e) => setTopUpAmount(e.target.value)} placeholder="কত SMS" />
                  <button type="button" className="btn-primary" onClick={handleTopUp}>যোগ করুন</button>
                </div>
              </div>
            )}

            <button type="button" disabled={savingSettings} onClick={handleSaveSettings} className="btn-primary">
              {savingSettings ? 'সংরক্ষণ হচ্ছে…' : 'সেটিংস সংরক্ষণ করুন'}
            </button>
          </div>
        </Card>
      )}
    </div>
  );
}
