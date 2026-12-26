/**
 * SmsPage — অভিভাবককে রেজাল্ট SMS পাঠানো (শুধু কেন্দ্রীয় বাল্ক SMS)।
 *
 * সাধারণ ইউজার: পাঠান / ইতিহাস। প্ল্যাটফর্ম অ্যাডমিন (super_admin অথবা
 * platformAdmins তালিকায় থাকা মালিক): পাঠান / ইতিহাস / টেমপ্লেট /
 * সেটিংস। পাঠানোর উপায় বেছে নেওয়ার কোনো অপশন নেই — সব SMS
 * Cloudflare Worker দিয়ে BulkSMSBD থেকে যায় (এক প্যাকেজে সব স্কুল,
 * BulkSMSBD-এর চাবি শুধু Worker-এর Secret-এ, Blaze/কার্ড লাগে না)।
 * প্ল্যাটফর্ম অ্যাডমিন সেটিংসে Worker URL + Shared Key দিলেই চালু।
 * কেন্দ্রীয় পাঠানো এখনই হয়; সময় ঠিক করে পাঠানোর অপশন নেই।
 */
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { MessageSquare, Send, History, LayoutTemplate, Settings2, Trash2, Plus } from 'lucide-react';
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
  studentIdsOf,
  toggleSelectedStudentId,
  sendCentralSmsViaWorker,
  centralSendReady,
  canManageCentralSms,
  testCentralConnection,
  centralSetupSteps,
  normalizeSmsConfig,
  subscribeSmsConfig,
  saveSmsConfig,
  subscribeSmsTemplates,
  saveSmsTemplate,
  deleteSmsTemplate,
  subscribeSmsCentral,
  subscribeSmsHistory,
  subscribeSmsUsage,
} from '../services/sms/smsService.js';
import { DEFAULT_TEMPLATES, TEMPLATE_PLACEHOLDERS, renderTemplate } from '../services/sms/smsTemplates.js';
import { safeRead, safeUpdate } from '../services/database/dbFallback.js';
import { dbPaths } from '../services/database/dbPaths.js';

const TERM_OPTIONS = TERMS.map((term) => ({ id: term.id, name: term.name }));
const PROVIDER_LABELS = {
  central: 'কেন্দ্রীয় বান্ডেল',
  bulksmsbd: 'BulkSMSBD',
  greenweb: 'GreenWeb',
  smsgat: 'SMSGAT',
  qolek: 'Qolek',
  smsextreme: 'SMS Extreme',
};
const CENTRAL_DEFAULT_RATE = 0.35;
const monthKey = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
const asRecord = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

function termNameOf(termId) {
  return TERM_OPTIONS.find((term) => term.id === termId)?.name ?? termId;
}

export default function SmsPage() {
  const toast = useToast();
  const { user, isPlatformAdmin } = useAuth() || {};
  // কেন্দ্রীয় সেটআপ শুধু প্ল্যাটফর্ম মালিকের — super_admin অথবা
  // platformAdmins তালিকায় থাকা অ্যাকাউন্ট (স্কুলের প্রতিষ্ঠাতা হলেই নয়)।
  const canManageCentral = canManageCentralSms(user, isPlatformAdmin);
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
  const [sending, setSending] = useState(false);
  const [sendProgress, setSendProgress] = useState(null);
  const [confirmSummary, setConfirmSummary] = useState(null);
  const [lastSummary, setLastSummary] = useState(null);

  // RTDB state
  const [config, setConfig] = useState(() => normalizeSmsConfig(null));
  const [templates, setTemplates] = useState([]);
  const [history, setHistory] = useState([]);
  const [central, setCentral] = useState({ balance: 0, senderId: '', masking: false, rates: {}, workerUrl: '', sharedKey: '', updatedAt: '' });
  const [usage, setUsage] = useState({ sent: 0, failed: 0, segments: 0, cost: 0 });

  // কেন্দ্রীয় Worker সেটআপ (প্ল্যাটফর্ম অ্যাডমিন) — central এলে বসে (নিচের effect)।
  const [workerUrlInput, setWorkerUrlInput] = useState('');
  const [sharedKeyInput, setSharedKeyInput] = useState('');
  const [savingWorker, setSavingWorker] = useState(false);
  const [topUpAmount, setTopUpAmount] = useState('');
  // কেন্দ্রীয় সেটআপ সহজ করা — সংযোগ পরীক্ষা + নিজের নম্বরে টেস্ট SMS।
  const [connectionTest, setConnectionTest] = useState(null);
  const [testingConnection, setTestingConnection] = useState(false);
  const [testNumber, setTestNumber] = useState('');
  const [testSending, setTestSending] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [testSentOk, setTestSentOk] = useState(false);

  // Template editor state
  const [editingTemplate, setEditingTemplate] = useState(null);
  const [tplName, setTplName] = useState('');
  const [tplBody, setTplBody] = useState('');
  const [savingTemplate, setSavingTemplate] = useState(false);

  useEffect(() => {
    if (!schoolId) return undefined;
    const off1 = subscribeSmsConfig(schoolId, setConfig);
    const off2 = subscribeSmsTemplates(schoolId, setTemplates);
    const off3 = subscribeSmsHistory(schoolId, setHistory);
    const off4 = subscribeSmsUsage(schoolId, monthKey(), setUsage);
    const off5 = subscribeSmsCentral(setCentral);
    return () => { off1(); off2(); off3(); off4(); off5(); };
  }, [schoolId]);

  // Worker URL/Shared Key ইনপুটে বসানো — central লোড হলে (মান বদলালে আবার)।
  useEffect(() => {
    setWorkerUrlInput(central.workerUrl || '');
    setSharedKeyInput(central.sharedKey || '');
  }, [central.workerUrl, central.sharedKey]);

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
  const studentsFor = (nextClassId, nextSectionId) => {
    const list = studentsByClass?.[nextClassId] ?? [];
    if (!nextSectionId) return list;
    return list.filter((student) => (String(student?.section ?? '').trim() || 'ক') === nextSectionId);
  };
  const classStudents = useMemo(
    () => studentsFor(classId, sectionId),
    // studentsFor শুধু studentsByClass পড়ে — নির্ভরতা সেটাই।
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [studentsByClass, classId, sectionId],
  );

  // শ্রেণি/শাখা বদলালে "বেছে বেছে" তালিকার সবাই আবার নির্বাচিত হয় —
  // ইউজার চাইলে ম্যানুয়ালি বাদ দেবেন।
  const handleClassChange = (nextClassId) => {
    setClassId(nextClassId);
    if (scope === 'selected') setSelectedIds(studentIdsOf(studentsFor(nextClassId, sectionId)));
  };
  const handleSectionChange = (nextSectionId) => {
    setSectionId(nextSectionId);
    if (scope === 'selected') setSelectedIds(studentIdsOf(studentsFor(classId, nextSectionId)));
  };
  const handleScopeChange = (nextScope) => {
    setScope(nextScope);
    if (nextScope === 'selected') setSelectedIds(studentIdsOf(classStudents));
  };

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
  // পাঠানোর একটাই উপায় — কেন্দ্রীয় বাল্ক SMS (Worker → BulkSMSBD)।
  const centralReady = centralSendReady(central);
  const firstProvider = config.providerOrder[0] || 'greenweb';
  // কেন্দ্রীয় দর — BulkSMSBD-এর দর আগে, নইলে প্রথম প্রোভাইডারের, নইলে ০.৩৫।
  const centralRate = central.rates?.bulksmsbd?.nonMasking ?? central.rates?.[firstProvider]?.nonMasking ?? CENTRAL_DEFAULT_RATE;
  const rate = Number(centralRate);
  const totalSegments = built.recipients.reduce((sum, item) => sum + countSegments(item.message).segments, 0);
  const totalCost = Math.round(totalSegments * rate * 100) / 100;
  const balanceOk = central.balance >= totalSegments;
  const selectedCount = scope === 'selected' ? scopedStudents.length : classStudents.length;

  const toggleSelected = (studentId) => {
    setSelectedIds((current) => toggleSelectedStudentId(current, studentId));
  };

  const handleSend = async () => {
    if (!centralReady) {
      toast.error(canManageCentral
        ? 'কেন্দ্রীয় বান্ডেল সেটআপ হয়নি — সেটিংসে Worker URL ও Shared Key দিন।'
        : 'SMS এখনো চালু হয়নি — অ্যাডমিনের সাথে যোগাযোগ করুন।');
      return;
    }
    if (built.recipients.length === 0) { toast.error('পাঠানোর মতো প্রাপক নেই — নম্বর বা নম্বর (মার্কস) দেখুন।'); return; }
    // কেন্দ্রীয় ব্যালেন্স কম থাকলে আটকাবে।
    if (central.balance < totalSegments) {
      toast.error(canManageCentral
        ? `কেন্দ্রীয় বান্ডেলে ${toBanglaNumber(central.balance)} SMS আছে, দরকার ${toBanglaNumber(totalSegments)} — ব্যালেন্স বাড়ান।`
        : `SMS ব্যালেন্স কম আছে — দরকার ${toBanglaNumber(totalSegments)} SMS। অ্যাডমিনের সাথে যোগাযোগ করুন।`);
      return;
    }
    setConfirmSummary({
      count: built.recipients.length,
      segments: totalSegments,
      cost: totalCost,
      skipped: built.skipped.length,
    });
  };

  const confirmSend = async () => {
    if (!confirmSummary) return;
    setSending(true);
    setSendProgress(null);
    try {
      const summary = await sendCentralSmsViaWorker({
        schoolId,
        recipients: built.recipients,
        termId,
        classId,
        workerUrl: central.workerUrl,
        sharedKey: central.sharedKey,
        rate,
        sentByName: user?.name || '',
        onProgress: (done, total) => setSendProgress({ done, total }),
      });
      setLastSummary(summary);
      setConfirmSummary(null);
      if (summary.failed === 0) toast.success(`${toBanglaNumber(summary.sent)} জনে SMS পাঠানো হয়েছে।`);
      else toast.error(`${toBanglaNumber(summary.sent)} জনে গেছে, ${toBanglaNumber(summary.failed)} জনে যায়নি।`);
      if (summary.errorMessage) {
        toast.error(canManageCentral ? summary.errorMessage : 'কিছু SMS যায়নি — অ্যাডমিনের সাথে যোগাযোগ করুন।');
      }
    } catch (error) {
      toast.error(canManageCentral ? (error?.message || 'SMS পাঠানো যায়নি।') : 'SMS পাঠানো যায়নি — অ্যাডমিনের সাথে যোগাযোগ করুন।');
    } finally {
      setSending(false);
      setSendProgress(null);
    }
  };

  const handleTopUp = async () => {
    const amount = Math.floor(Number(topUpAmount) || 0);
    if (amount <= 0) { toast.error('কত SMS যোগ করবেন লিখুন।'); return; }
    try {
      const node = await safeRead(dbPaths.smsCentral(), null);
      const current = Number(asRecord(node).balance) || 0;
      // Leaf update only — a whole-node replace could clobber workerUrl/sharedKey
      // saved from another tab between the read above and this write.
      const result = await safeUpdate(dbPaths.smsCentral(), { balance: current + amount, updatedAt: new Date().toISOString() });
      if (result?.synced) { toast.success(`${toBanglaNumber(amount)} SMS যোগ হয়েছে।`); setTopUpAmount(''); }
      else toast.error('যোগ হয়নি।');
    } catch {
      toast.error('যোগ হয়নি।');
    }
  };

  // কেন্দ্রীয় Worker সেটআপ সংরক্ষণ (প্ল্যাটফর্ম অ্যাডমিন) — শুধু workerUrl/sharedKey
  // পাতা লেখা হয়, ব্যালেন্স/রেট ছোঁয়া হয় না।
  const handleSaveWorkerSetup = async () => {
    setSavingWorker(true);
    try {
      const result = await safeUpdate(dbPaths.smsCentral(), {
        workerUrl: workerUrlInput.trim(),
        sharedKey: sharedKeyInput.trim(),
        updatedAt: new Date().toISOString(),
      });
      if (result?.synced) toast.success('কেন্দ্রীয় বান্ডেলের Worker সেটআপ সংরক্ষণ হয়েছে।');
      else toast.error('সংরক্ষণ হয়নি।');
    } catch {
      toast.error('সংরক্ষণ হয়নি।');
    } finally {
      setSavingWorker(false);
    }
  };

  // সংযোগ পরীক্ষা — ঘরে যা লেখা আছে সেটাই পরীক্ষা হয় (সংরক্ষণের আগেও চলে)।
  const handleTestConnection = async () => {
    setTestingConnection(true);
    try {
      const result = await testCentralConnection(workerUrlInput, sharedKeyInput);
      setConnectionTest(result);
    } finally {
      setTestingConnection(false);
    }
  };

  // নিজের নম্বরে টেস্ট SMS — আসল SMS, কেন্দ্রীয় ব্যালেন্স থেকে কাটবে।
  const handleTestSend = async () => {
    const to = normalizeSmsPhone(testNumber);
    if (!to) { setTestResult({ ok: false, message: 'নম্বরটা ঠিক নয় — 01 দিয়ে শুরু ১১ সংখ্যার নম্বর দিন।' }); return; }
    if (!centralSendReady(central)) { setTestResult({ ok: false, message: 'আগে ধাপ ১–৩ শেষ করুন (Worker URL + Shared Key সংরক্ষণ করুন)।' }); return; }
    if (central.balance <= 0) { setTestResult({ ok: false, message: 'কেন্দ্রীয় ব্যালেন্স নেই — আগে ধাপ ৪-এ টপ-আপ করুন।' }); return; }
    setTestSending(true);
    try {
      const result = await sendCentralSmsViaWorker({
        schoolId,
        recipients: [{ to, studentId: '', studentName: 'টেস্ট SMS', message: 'টেস্ট SMS — কেন্দ্রীয় বান্ডেল ঠিকমতো কাজ করছে।' }],
        termId: '',
        classId: '',
        workerUrl: central.workerUrl,
        sharedKey: central.sharedKey,
        rate: centralRate,
        sentByName: user?.name || '',
      });
      if (result.sent === 1) {
        setTestSentOk(true);
        setTestResult({ ok: true, message: 'টেস্ট SMS পাঠানো হয়েছে ✓ ফোনে এসেছে কি না দেখুন।' });
      } else {
        setTestResult({ ok: false, message: `টেস্ট SMS যায়নি — ${result.errorMessage || result.results?.[0]?.error || 'আবার চেষ্টা করুন।'}` });
      }
    } catch (error) {
      setTestResult({ ok: false, message: `টেস্ট SMS যায়নি — ${error?.message || 'আবার চেষ্টা করুন।'}` });
    } finally {
      setTestSending(false);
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

  const visibleTabs = [
    { id: 'compose', label: 'পাঠান', icon: Send },
    { id: 'history', label: 'ইতিহাস', icon: History },
    ...(canManageCentral ? [
      { id: 'templates', label: 'টেমপ্লেট', icon: LayoutTemplate },
      { id: 'settings', label: 'সেটিংস', icon: Settings2 },
    ] : []),
  ];
  const activeTab = visibleTabs.some((item) => item.id === tab) ? tab : 'compose';

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="এসএমএস — অভিভাবককে রেজাল্ট পাঠান" subtitle={`${schoolName || 'বিদ্যালয়'} · ${viewYear || ''} শিক্ষাবর্ষ`} icon={MessageSquare} />
        <div className={`mt-4 grid gap-3 ${canManageCentral ? 'sm:grid-cols-2' : 'sm:grid-cols-1'}`}>
          {canManageCentral && (
            <StatCard label="কেন্দ্রীয় বান্ডেল (বাকি)" value={`${toBanglaNumber(central.balance)} SMS`} hint="এই বান্ডেল থেকেই কাটবে" icon={MessageSquare} />
          )}
          <StatCard label="এই মাসে পাঠানো" value={toBanglaNumber(usage.sent)} hint={`খরচ ৳${toBanglaNumber(usage.cost)} · ${toBanglaNumber(usage.failed)}টি ব্যর্থ`} icon={Send} />
        </div>
      </Card>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="SMS ট্যাব">
        {visibleTabs.map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={activeTab === item.id} onClick={() => setTab(item.id)}
            className={`flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-bold transition ${activeTab === item.id ? 'border-brand-700 bg-brand-700 text-white shadow-sm' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'}`}>
            <item.icon size={15} /> {item.label}
          </button>
        ))}
      </div>

      {activeTab === 'compose' && (
        <Card>
          <div className="grid gap-3 sm:grid-cols-4">
            <label><span className="label-base">প্রান্তিক</span>
              <select className="input-base" value={termId} onChange={(e) => setTermId(e.target.value)}>
                {TERM_OPTIONS.map((term) => <option key={term.id} value={term.id}>{term.name}</option>)}
              </select>
            </label>
            <label><span className="label-base">শ্রেণি</span>
              <select className="input-base" value={classId} onChange={(e) => handleClassChange(e.target.value)}>
                {CLASS_LEVELS.map((level) => <option key={level.id} value={level.id}>{level.name}</option>)}
              </select>
            </label>
            <label><span className="label-base">শাখা</span>
              <select className="input-base" value={sectionId} onChange={(e) => handleSectionChange(e.target.value)}>
                <option value="">সব শাখা</option>
                {sections.map((section) => <option key={section} value={section}>{section}</option>)}
              </select>
            </label>
            <label><span className="label-base">প্রাপক</span>
              <select className="input-base" value={scope} onChange={(e) => handleScopeChange(e.target.value)}>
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
            <div className="mt-4">
              <div className="flex flex-wrap items-center gap-3">
                <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                  মোট {toBanglaNumber(classStudents.length)} জনের মধ্যে {toBanglaNumber(selectedCount)} জন নির্বাচিত
                </p>
                <span className="ml-auto flex gap-3 text-xs font-bold">
                  <button type="button" onClick={() => setSelectedIds(studentIdsOf(classStudents))} className="text-brand-700 underline dark:text-brand-300">
                    সবাইকে নির্বাচন করুন
                  </button>
                  <button type="button" onClick={() => setSelectedIds([])} className="text-rose-600 underline dark:text-rose-300">
                    সব বাদ দিন
                  </button>
                </span>
              </div>
              <div className="mt-2 max-h-64 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700">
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
                <div className="rounded-lg bg-slate-50 p-2 dark:bg-slate-800"><p className="text-xs text-slate-500">আনুমানিক খরচ</p><p className="font-extrabold">{`৳${toBanglaNumber(totalCost)}`}</p></div>
              </div>
              {built.skipped.length > 0 && (
                <p className="mt-2 text-xs font-semibold text-amber-700 dark:text-amber-300">
                  {toBanglaNumber(built.skipped.length)} জন বাদ যাবে ({toBanglaNumber(built.skipped.filter((item) => item.reason === 'no-phone').length)} জনের নম্বর নেই, {toBanglaNumber(built.skipped.filter((item) => item.reason === 'no-marks').length)} জনের নম্বর (মার্কস) নেই)।
                </p>
              )}
              {!balanceOk && centralReady && (
                <p className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
                  {canManageCentral
                    ? `কেন্দ্রীয় বান্ডেলে ${toBanglaNumber(central.balance)} SMS আছে, দরকার ${toBanglaNumber(totalSegments)} — ব্যালেন্স বাড়ান।`
                    : `SMS ব্যালেন্স কম আছে — দরকার ${toBanglaNumber(totalSegments)} SMS। অ্যাডমিনের সাথে যোগাযোগ করুন।`}
                </p>
              )}
              {!centralReady && (
                <p className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs font-bold text-amber-700 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
                  {canManageCentral
                    ? 'কেন্দ্রীয় বান্ডেল সেটআপ হয়নি — সেটিংসে Worker URL ও Shared Key দিন।'
                    : 'SMS এখনো চালু হয়নি — অ্যাডমিনের সাথে যোগাযোগ করুন।'}
                </p>
              )}
            </div>
          </div>

          {confirmSummary ? (
            <div className="mt-4 rounded-xl border border-brand-300 bg-brand-50 p-4 dark:border-brand-700 dark:bg-brand-900/30">
              <p className="text-sm font-extrabold">
                {`নিশ্চিত করুন — ${toBanglaNumber(confirmSummary.count)} জনে ${toBanglaNumber(confirmSummary.segments)} SMS যাবে, খরচ আনুমানিক ৳${toBanglaNumber(confirmSummary.cost)}।`}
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
              <button type="button" disabled={sending || !centralReady || built.recipients.length === 0} onClick={handleSend} className="btn-primary">
                <Send size={15} /> {sending ? 'পাঠানো হচ্ছে…' : 'এখনই পাঠান'}
              </button>
            </div>
          )}

          {lastSummary && (
            <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm dark:border-emerald-800 dark:bg-emerald-950/30">
              <p className="font-extrabold">শেষ পাঠানো: {toBanglaNumber(lastSummary.sent)} জন পেয়েছে, {toBanglaNumber(lastSummary.failed)} জন ব্যর্থ, খরচ ৳{toBanglaNumber(lastSummary.totalCost)}।</p>
            </div>
          )}
        </Card>
      )}

      {activeTab === 'history' && (
        <Card>
          <CardHeader title="পাঠানো SMS-এর ইতিহাস" subtitle="নতুন আগে — সর্বোচ্চ ২০০টা" />
          {history.length === 0 ? (
            <EmptyState icon={History} title="এখনো কোনো SMS পাঠানো হয়নি" message="পাঠান ট্যাব থেকে প্রথম SMS পাঠান।" />
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className={`table-base ${canManageCentral ? 'min-w-[760px]' : 'min-w-[640px]'}`}>
                <thead><tr><th>সময়</th><th>শিক্ষার্থী</th><th>নম্বর</th><th>প্রান্তিক</th>{canManageCentral && <th>প্রোভাইডার</th>}<th>অবস্থা</th><th>খরচ</th></tr></thead>
                <tbody>
                  {history.map((row) => (
                    <tr key={row.id}>
                      <td>{row.sentAt ? new Date(row.sentAt).toLocaleString('bn-BD') : '—'}</td>
                      <td className="font-bold">{row.studentName || '—'}</td>
                      <td>{row.to}</td>
                      <td>{termNameOf(row.termId)}</td>
                      {canManageCentral && <td>{PROVIDER_LABELS[row.provider] || row.provider || '—'}</td>}
                      <td>{row.status === 'sent' ? <Badge tone="green">পাঠানো হয়েছে</Badge> : <Badge tone="red">ব্যর্থ{canManageCentral && row.error ? ` — ${row.error}` : ''}</Badge>}</td>
                      <td>৳{toBanglaNumber(row.cost)} ({toBanglaNumber(row.segments)} ভাগ)</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {activeTab === 'templates' && (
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

      {activeTab === 'settings' && (
        <Card>
          <CardHeader title="SMS সেটিংস" subtitle="কেন্দ্রীয় বাল্ক SMS সেটআপ" />
          <div className="mt-4">
            <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                <p className="font-extrabold">কেন্দ্রীয় বান্ডেল সেটআপ (প্ল্যাটফর্ম অ্যাডমিন)</p>
                <p className="mt-1 text-xs text-slate-500">Cloudflare Worker-এর ঠিকানা ও Shared Key দিন — সব স্কুল এই এক প্যাকেজ থেকে পাঠাবে, স্কুলের কোনো সেটআপ লাগবে না। BulkSMSBD API Key এখানে নয় — শুধু Cloudflare Worker-এর Secret-এ থাকবে।</p>
                <div className="mt-4">
                  <p className="text-sm font-extrabold text-slate-700 dark:text-slate-200">সেটআপের ধাপ (একটা একটা করে শেষ করুন)</p>
                  <div className="mt-2 space-y-1.5">
                    {centralSetupSteps(central, { connectionStatus: connectionTest?.status || '', testSent: testSentOk }).map((step, index) => (
                      <p key={step.id} className="text-sm text-slate-700 dark:text-slate-200">
                        <span className={step.done ? 'font-extrabold text-emerald-600 dark:text-emerald-400' : 'text-slate-400 dark:text-slate-500'}>{step.done ? '✓' : '○'}</span>
                        {' '}{['১', '২', '৩', '৪', '৫'][index]}.{' '}
                        {index === 0 && <>Cloudflare-এ Worker বানান — <a href="https://dash.cloudflare.com" target="_blank" rel="noreferrer" className="font-bold text-brand-700 underline dark:text-brand-300">dash.cloudflare.com</a></>}
                        {index === 1 && <>Worker-এ ৩টা Secret বসান: BULKSMSBD_API_KEY, BULKSMSBD_SENDER_ID, SHARED_KEY — আর BulkSMSBD প্যানেলে IP Whitelisting বন্ধ করুন।{!step.done && ' (নিচে "সংযোগ পরীক্ষা করুন" চাপলে বোঝা যাবে)'}</>}
                        {index === 2 && 'এখানে Worker URL + Shared Key দিন (নিচের ঘরে লিখে সংরক্ষণ করুন)'}
                        {index === 3 && 'কেন্দ্রীয় ব্যালেন্স টপ-আপ করুন'}
                        {index === 4 && 'নিজের নম্বরে টেস্ট SMS পাঠান (নিচের বাক্সে)'}
                      </p>
                    ))}
                  </div>
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <label><span className="label-base">Worker URL</span>
                    <input className="input-base" value={workerUrlInput} onChange={(e) => setWorkerUrlInput(e.target.value)} placeholder="https://primary-result-sms.….workers.dev" />
                    <span className="mt-1 block text-xs text-slate-500">Cloudflare Worker-এর ঠিকানা — Deploy-এর পর ড্যাশবোর্ডে পাবেন।</span>
                  </label>
                  <label><span className="label-base">Shared Key</span>
                    <input type="password" className="input-base" value={sharedKeyInput} onChange={(e) => setSharedKeyInput(e.target.value)} placeholder="Worker-এর Shared Key" />
                    <span className="mt-1 block text-xs text-slate-500">Worker-এর SHARED_KEY Secret-এ যেটা দিয়েছেন, হুবহু সেটাই এখানে দিন।</span>
                  </label>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" disabled={savingWorker} onClick={handleSaveWorkerSetup} className="btn-primary">
                    {savingWorker ? 'সংরক্ষণ হচ্ছে…' : 'Worker সেটআপ সংরক্ষণ করুন'}
                  </button>
                  <button type="button" disabled={testingConnection} onClick={handleTestConnection} className="btn-secondary">
                    {testingConnection ? 'পরীক্ষা হচ্ছে…' : 'সংযোগ পরীক্ষা করুন'}
                  </button>
                </div>
                {connectionTest && (
                  <p className={`mt-2 text-sm font-semibold ${connectionTest.status === 'ok' ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}`}>
                    {connectionTest.message}
                    {connectionTest.status === 'ok' && (workerUrlInput.trim() !== (central.workerUrl || '') || sharedKeyInput.trim() !== (central.sharedKey || ''))
                      ? ' মনে রাখবেন: "Worker সেটআপ সংরক্ষণ করুন" চাপলেই ধাপ ৩ শেষ হবে।'
                      : ''}
                  </p>
                )}
                <p className="mt-4 font-extrabold">কেন্দ্রীয় বান্ডেলে SMS যোগ করুন</p>
                <p className="mt-1 text-xs text-slate-500">বর্তমান ব্যালেন্স: {toBanglaNumber(central.balance)} SMS। গেটওয়ে থেকে কিনে এখানে যোগ করুন।</p>
                <div className="mt-3 flex gap-2">
                  <input type="number" min="1" className="input-base w-40" value={topUpAmount} onChange={(e) => setTopUpAmount(e.target.value)} placeholder="কত SMS" />
                  <button type="button" className="btn-primary" onClick={handleTopUp}>যোগ করুন</button>
                </div>
                <div className="mt-4 border-t border-slate-200 pt-4 dark:border-slate-700">
                  <p className="font-extrabold">নিজের নম্বরে টেস্ট SMS</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <input className="input-base w-52" value={testNumber} onChange={(e) => setTestNumber(e.target.value)} placeholder="যেমন: 01712345678" />
                    <button type="button" disabled={testSending} onClick={handleTestSend} className="btn-secondary">
                      {testSending ? 'পাঠানো হচ্ছে…' : 'টেস্ট SMS পাঠান'}
                    </button>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">এটা আসল SMS — কেন্দ্রীয় ব্যালেন্স থেকে ১ SMS কাটবে।</p>
                  {testResult && (
                    <p className={`mt-2 text-sm font-semibold ${testResult.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300'}`}>
                      {testResult.message}
                    </p>
                  )}
                </div>
              </div>
          </div>
        </Card>
      )}
    </div>
  );
}
