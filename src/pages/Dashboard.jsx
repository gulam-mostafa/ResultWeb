import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bar } from 'react-chartjs-2';
import { useSchoolData } from '../context/SchoolDataContext.jsx';
import PromotionJanuaryWarning from '../components/students/PromotionJanuaryWarning.jsx';
import DashboardNotices from '../components/admin/DashboardNotices.jsx';
import { websiteRoleLabel } from '../utils/adminTier.js';
import { useAuth } from '../context/AuthContext.jsx';
import { toBanglaNumber } from '../utils/banglaNumberFormatter.js';
import { academicYearOf, addressLine, schoolDisplayName } from '../utils/schoolProfile.js';
import { Card, CardHeader, StatCard, Badge } from '../components/ui/Primitives.jsx';
import { SUGGESTION_CLASS_ID, SUGGESTION_SUBJECTS, subscribeGlobalSuggestions, subscribeSchoolSuggestions } from '../services/database/suggestionService.js';
import { Users, School, GraduationCap, FileText, Lightbulb, ArrowRight } from 'lucide-react';

export default function Dashboard() {
  const { summary, getClassAnalytics, getResultConfig, schoolProfile, viewYear, januaryWarning, autoPromotionNotice, isReadOnly } = useSchoolData();
  const { user, canManageStudents, isSuperAdmin, isSuperCoAdmin, isFounderBadge } = useAuth();
  // ভূমিকার নাম: ফাউন্ডার ব্যাজ থাকলে ফাউন্ডার; নইলে ওয়েবসাইট-স্তরের
  // সুপার অ্যাডমিন/সুপার কো-অ্যাডমিন; নইলে বিদ্যালয়ের নিজের ভূমিকা।
  const roleSubtitle = websiteRoleLabel({ isSuperAdmin, isSuperCoAdmin, isFounderBadge })
    ?? (user?.isFounder || user?.isAdmin ? 'স্কুল অ্যাডমিন' : user?.canApprove ? 'অনুমোদনকারী শিক্ষক' : 'শিক্ষক');
  const analytics = getClassAnalytics('c5');
  // ৫ম শ্রেণির সাজেশনের সংখ্যা (গ্লোবাল + এই বিদ্যালয়ের) — কার্ডে দেখানোর জন্য।
  const [suggestionCounts, setSuggestionCounts] = useState({ global: {}, school: {} });
  useEffect(() => subscribeGlobalSuggestions(SUGGESTION_CLASS_ID, (data) =>
    setSuggestionCounts((current) => ({ ...current, global: data || {} }))), []);
  useEffect(() => {
    if (!user?.schoolId) return undefined;
    return subscribeSchoolSuggestions(user.schoolId, SUGGESTION_CLASS_ID, (data) =>
      setSuggestionCounts((current) => ({ ...current, school: data || {} })));
  }, [user?.schoolId]);
  // Subject labels/colours come from this school's own class configuration, so a
  // customised subject list is reflected on the dashboard too.
  const subjects = getResultConfig?.('c5')?.subjects ?? [];
  const chart = {
    labels: subjects.map((subject) => subject.name),
    datasets: [{
      label: 'গড় নম্বর',
      data: subjects.map((subject) => {
        const values = analytics.rows
          .map((row) => row.result.subjects.find((item) => item.id === subject.id)?.total)
          .filter(Number.isFinite);
        return values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : 0;
      }),
      backgroundColor: subjects.map((subject) => subject.color || '#64748b'),
      borderRadius: 6,
    }],
  };

  return <>
    <div className="mb-5">
      <h2 className="text-xl font-extrabold">ড্যাশবোর্ড</h2>
      <p className="text-xs text-slate-500">শিক্ষাবর্ষ {viewYear || academicYearOf(schoolProfile)} · {schoolDisplayName(schoolProfile)} · বিদ্যালয়ের সার্বিক চিত্র</p>
    </div>
    {(januaryWarning || autoPromotionNotice) && canManageStudents && !isReadOnly ? (
      <PromotionJanuaryWarning warning={januaryWarning} autoNotice={autoPromotionNotice} className="mb-4" />
    ) : null}
    <DashboardNotices />
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <StatCard label="মোট শিক্ষার্থী" value={toBanglaNumber(summary.activeStudents)} hint="সক্রিয় শিক্ষার্থী" icon={Users} tone="brand" />
      <StatCard label="শ্রেণি" value={toBanglaNumber(summary.classCount)} hint="প্রাক-প্রাথমিক থেকে ৫ম" icon={School} tone="emerald" />
      <StatCard label="ছাত্র / ছাত্রী" value={`${toBanglaNumber(summary.maleCount)} / ${toBanglaNumber(summary.femaleCount)}`} hint="সক্রিয় রোস্টার" icon={GraduationCap} tone="violet" />
      <StatCard label="আর্কাইভ" value={toBanglaNumber(summary.archivedStudents)} hint="প্রাক্তন শিক্ষার্থী" icon={FileText} tone="amber" />
    </div>
    <div className="mt-5 grid gap-4 xl:grid-cols-3">
      <Card className="xl:col-span-2">
        <CardHeader title="৫ম শ্রেণির বিষয়ভিত্তিক গড়" subtitle="বার্ষিক মূল্যায়নের ফলাফল" />
        <div className="h-72">
          <Bar data={chart} options={{ responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, max: 100 } } }} />
        </div>
      </Card>
      <Card>
        <CardHeader title="বিদ্যালয়ের তথ্য" subtitle={schoolDisplayName(schoolProfile)} />
        <div className="space-y-3 text-sm">
          <p><span className="text-slate-500">{schoolProfile?.headTeacherDesignation || 'প্রধান শিক্ষক'}:</span> {schoolProfile?.headTeacher || '—'}</p>
          <p><span className="text-slate-500">ইএমআইএস:</span> {schoolProfile?.emisCode ? toBanglaNumber(schoolProfile.emisCode) : '—'}</p>
          <p><span className="text-slate-500">ঠিকানা:</span> {addressLine(schoolProfile) || '—'}</p>
          <p><span className="text-slate-500">শিক্ষার্থী:</span> {toBanglaNumber(summary.activeStudents)}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="emerald">{academicYearOf(schoolProfile)} শিক্ষাবর্ষ</Badge>
            <Link to="/school-profile" className="inline-flex items-center gap-1 text-xs font-bold text-brand-700 hover:underline">
              প্রোফাইল হালনাগাদ <ArrowRight size={12} />
            </Link>
          </div>
        </div>
      </Card>
    </div>
    <Card className="mt-5">
      <CardHeader
        title="৫ম শ্রেণির সাজেশন"
        subtitle="গ্লোবাল + এই বিদ্যালয়ের — লগইন ছাড়াই সবাই পড়তে পারে"
        action={(
          <Link to="/suggestions/manage" className="inline-flex items-center gap-1 text-xs font-bold text-brand-700 hover:underline">
            সাজেশন পরিচালনা <ArrowRight size={12} />
          </Link>
        )}
      />
      <div className="flex flex-wrap gap-2 p-4 pt-0">
        {SUGGESTION_SUBJECTS.map((subject) => {
          const globalCount = (suggestionCounts.global?.[subject.id] || []).length;
          const schoolCount = (suggestionCounts.school?.[subject.id] || []).length;
          return (
            <span
              key={subject.id}
              title={`গ্লোবাল ${toBanglaNumber(globalCount)}টি · এই বিদ্যালয়ের ${toBanglaNumber(schoolCount)}টি`}
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: subject.color || '#64748b' }} aria-hidden="true" />
              {subject.name} · {toBanglaNumber(globalCount + schoolCount)}
            </span>
          );
        })}
        <Link to="/suggestions" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-3 py-1.5 text-xs font-bold text-brand-700 transition hover:bg-brand-100 dark:bg-brand-900/30">
          <Lightbulb size={13} /> পাবলিক পেজ দেখুন
        </Link>
      </div>
    </Card>
    <Card className="mt-5">
      <CardHeader title="আপনার ভূমিকা" subtitle={roleSubtitle} />
      <p className="p-4 pt-0 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
        এই কর্মস্থলের সকল অনুমোদিত শিক্ষক একই ডেটা সম্পাদনা করেন — শিক্ষার্থী, উপস্থিতি, নম্বর ও বিদ্যালয়ের তথ্য। কোনো পরিবর্তন করলেই তা রিয়েলটাইমে সকল শিক্ষকের কাছে পৌঁছে যায়।
      </p>
    </Card>
  </>;
}
