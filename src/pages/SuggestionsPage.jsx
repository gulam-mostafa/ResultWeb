import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, BookOpen, Lightbulb, Pencil, Plus, Printer, Trash2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { toBanglaNumber } from '../utils/banglaNumberFormatter.js';
import { Card, CardHeader, EmptyState } from '../components/ui/Primitives.jsx';
import { useToast } from '../components/ui/Toast.jsx';
import {
  SUGGESTION_CLASS_ID,
  SUGGESTION_SUBJECT_IDS,
  SUGGESTION_SUBJECTS,
  deleteSuggestion,
  resolvePublicSchoolName,
  saveSuggestion,
  subscribeGlobalSuggestions,
  subscribeSchoolSuggestions,
} from '../services/database/suggestionService.js';

/**
 * SuggestionsPage — ৫ম শ্রেণির সাজেশন, শুধু টেক্সট (কোনো PDF নয়)।
 *
 * দুইভাবে ব্যবহৃত হয় (একই কম্পোনেন্ট):
 * - পাবলিক (`/suggestions`, `manage` ছাড়া): লগইন ছাড়াই যে কেউ পড়তে পারে —
 *   গ্লোবাল সাজেশন সবসময়, আর `?school={schoolId}` দিলে ওই বিদ্যালয়ের নিজের
 *   সাজেশনও নিচে দেখায়। লগইন করা অ্যাডমিন এখান থেকে "এডিট করুন" লিংকে যায়।
 * - ম্যানেজ (`/suggestions/manage`, `manage`): সাইডবার থেকে আসে — গ্লোবাল
 *   (সুপার অ্যাডমিন / সুপার কো-অ্যাডমিন) বা নিজ বিদ্যালয়ের (অনুমোদিত শিক্ষক) সাজেশন
 *   যোগ / এডিট / ডিলিট করা যায়।
 *
 * সাজেশন শুধু টেক্সট বলে একেকটা রেকর্ড মাত্র কয়েক KB — মোবাইলে সাথে সাথে
 * খোলে, খুঁজে পাওয়া যায়, প্রিন্ট করা যায়।
 */

const BANGLA_MONTHS = [
  'জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন',
  'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর',
];

function formatSuggestionDate(iso) {
  const date = new Date(iso || '');
  if (Number.isNaN(date.getTime())) return '';
  return `${toBanglaNumber(date.getDate())} ${BANGLA_MONTHS[date.getMonth()]} ${toBanglaNumber(date.getFullYear())}`;
}

export default function SuggestionsPage({ manage = false }) {
  const { user, isSuperAdmin, isSuperCoAdmin, isPlatformAdmin, canManageStudents } = useAuth() || {};
  const toast = useToast();
  const [searchParams] = useSearchParams();

  // পাবলিক মোডে `?school=` থেকে, ম্যানেজ মোডে লগইন করা শিক্ষকের নিজের স্কুল।
  const publicSchoolId = manage ? '' : String(searchParams.get('school') || '').trim();
  const manageSchoolId = manage ? String(user?.schoolId || '').trim() : '';
  const schoolId = manage ? manageSchoolId : publicSchoolId;

  // গ্লোবাল সাজেশন শুধু সুপার অ্যাডমিন ও সুপার কো-অ্যাডমিনের
  // (isPlatformAdmin = দুজনেরই alias; security rules-ও তাই বলে);
  // প্রতিটি স্কুলের প্রতিষ্ঠাতা/স্কুল অ্যাডমিন গ্লোবাল তালিকা বদলাতে পারবেন না।
  const canManageGlobal = Boolean(isSuperAdmin || isSuperCoAdmin || isPlatformAdmin);
  const canManageSchool = Boolean(manage && canManageStudents && manageSchoolId);

  const [subject, setSubject] = useState(SUGGESTION_SUBJECT_IDS[0]);
  const [globalData, setGlobalData] = useState({});
  const [schoolData, setSchoolData] = useState({});
  const [schoolName, setSchoolName] = useState('');
  const [scopeTab, setScopeTab] = useState('global');
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState('');

  useEffect(() => subscribeGlobalSuggestions(SUGGESTION_CLASS_ID, setGlobalData), []);

  useEffect(() => {
    if (!schoolId) {
      setSchoolData({});
      setSchoolName('');
      return undefined;
    }
    return subscribeSchoolSuggestions(schoolId, SUGGESTION_CLASS_ID, setSchoolData);
  }, [schoolId]);

  useEffect(() => {
    if (!publicSchoolId) return undefined;
    let alive = true;
    resolvePublicSchoolName(publicSchoolId).then((name) => {
      if (alive) setSchoolName(name);
    });
    return () => { alive = false; };
  }, [publicSchoolId]);

  const manageScopes = useMemo(() => {
    const scopes = [];
    if (canManageGlobal) scopes.push('global');
    if (canManageSchool) scopes.push('school');
    return scopes;
  }, [canManageGlobal, canManageSchool]);
  const activeScope = manage
    ? (manageScopes.includes(scopeTab) ? scopeTab : (manageScopes[0] || 'global'))
    : 'global';

  const switchSubject = (next) => {
    setSubject(next);
    setConfirmDeleteId('');
  };

  const openAddForm = (scope) => setForm({ scope, subjectId: subject, id: '', title: '', body: '' });
  const openEditForm = (scope, item) => setForm({ scope, subjectId: subject, id: item.id, title: item.title, body: item.body });

  const submitForm = async (event) => {
    event.preventDefault();
    if (!form || saving) return;
    if (!form.title.trim() || !form.body.trim()) {
      toast.error('শিরোনাম ও সাজেশন — দুটোই লিখুন');
      return;
    }
    setSaving(true);
    const result = await saveSuggestion({
      scope: form.scope,
      schoolId: manageSchoolId,
      classId: SUGGESTION_CLASS_ID,
      subjectId: form.subjectId,
      id: form.id || undefined,
      title: form.title,
      body: form.body,
      actor: { uid: user?.uid, name: user?.name },
    });
    setSaving(false);
    if (result?.synced) {
      toast.success('সংরক্ষণ হয়েছে');
      setForm(null);
    } else {
      toast.error('সংরক্ষণ করা যায়নি — সংযোগ পরীক্ষা করে আবার চেষ্টা করুন');
    }
  };

  const removeSuggestion = async (scope, item) => {
    if (confirmDeleteId !== item.id) {
      setConfirmDeleteId(item.id);
      return;
    }
    setConfirmDeleteId('');
    const result = await deleteSuggestion({
      scope,
      schoolId: manageSchoolId,
      classId: SUGGESTION_CLASS_ID,
      subjectId: subject,
      id: item.id,
    });
    if (result?.synced) toast.success('সাজেশনটি মোছা হয়েছে');
    else toast.error('মোছা যায়নি — আবার চেষ্টা করুন');
  };

  const subjectTabs = (data) => (
    <div className="flex flex-wrap gap-2" role="tablist" aria-label="বিষয়">
      {SUGGESTION_SUBJECTS.map((item) => {
        const count = (data?.[item.id] || []).length;
        const active = subject === item.id;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => switchSubject(item.id)}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition ${
              active
                ? 'border-brand-700 bg-brand-700 text-white shadow-sm'
                : 'border-slate-200 bg-white text-slate-700 hover:border-brand-300 hover:text-brand-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
            }`}
          >
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: active ? '#fff' : (item.color || '#64748b') }} aria-hidden="true" />
            {item.name}
            <span className={`rounded-full px-1.5 text-[10px] ${active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300'}`}>
              {toBanglaNumber(count)}
            </span>
          </button>
        );
      })}
    </div>
  );

  const suggestionList = (items, scope, canManage) => {
    if (!items.length) {
      return (
        <EmptyState
          icon={Lightbulb}
          title="এখনো কোনো সাজেশন নেই"
          message="এই বিষয়ে এখনো কোনো সাজেশন যোগ করা হয়নি।"
        />
      );
    }
    return (
      <ul className="space-y-3">
        {items.map((item) => (
          <li key={item.id} className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">{item.title}</h3>
              {canManage ? (
                <span className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => openEditForm(scope, item)}
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-bold text-brand-700 transition hover:bg-brand-50 dark:hover:bg-brand-900/30"
                  >
                    <Pencil size={13} /> এডিট
                  </button>
                  <button
                    type="button"
                    onClick={() => removeSuggestion(scope, item)}
                    className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-bold transition ${
                      confirmDeleteId === item.id
                        ? 'bg-rose-600 text-white'
                        : 'text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/30'
                    }`}
                  >
                    <Trash2 size={13} /> {confirmDeleteId === item.id ? 'নিশ্চিত করুন' : 'ডিলিট'}
                  </button>
                </span>
              ) : null}
            </div>
            <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-7 text-slate-700 dark:text-slate-200">
              {item.body}
            </p>
            <p className="mt-2 text-[11px] text-slate-400">
              {formatSuggestionDate(item.updatedAt || item.createdAt)}
              {item.createdBy?.name ? ` · ${item.createdBy.name}` : ''}
            </p>
          </li>
        ))}
      </ul>
    );
  };

  const manageForm = () => {
    if (!form) return null;
    const subjectName = SUGGESTION_SUBJECTS.find((item) => item.id === form.subjectId)?.name || '';
    return (
      <Card className="mb-4 border-brand-200 bg-brand-50/50 dark:border-brand-800 dark:bg-brand-900/20">
        <form onSubmit={submitForm} className="space-y-3 p-4">
          <p className="text-sm font-extrabold text-slate-900 dark:text-white">
            {form.id ? 'সাজেশন এডিট করুন' : 'নতুন সাজেশন যোগ করুন'} — {subjectName}
            <span className="ml-2 text-xs font-semibold text-slate-500">
              ({form.scope === 'global' ? 'গ্লোবাল — সব স্কুলে যাবে' : 'আমার বিদ্যালয়'})
            </span>
          </p>
          <label className="block">
            <span className="label-base">শিরোনাম</span>
            <input
              className="input-base"
              value={form.title}
              maxLength={120}
              onChange={(event) => setForm((current) => ({ ...current, title: event.target.value }))}
              placeholder="যেমন: বাংলা — গুরুত্বপূর্ণ প্রশ্ন"
            />
          </label>
          <label className="block">
            <span className="label-base">সাজেশন</span>
            <textarea
              className="input-base min-h-32"
              value={form.body}
              maxLength={5000}
              onChange={(event) => setForm((current) => ({ ...current, body: event.target.value }))}
              placeholder={'একেক লাইনে একেকটা প্রশ্ন বা বিষয় লিখুন।\nযেমন:\n১. …\n২. …'}
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" className="btn-primary" disabled={saving}>
              {saving ? 'সংরক্ষণ হচ্ছে…' : 'সংরক্ষণ করুন'}
            </button>
            <button type="button" className="btn-ghost" onClick={() => setForm(null)} disabled={saving}>
              বাতিল
            </button>
          </div>
        </form>
      </Card>
    );
  };

  const body = (
    <div className="mx-auto w-full max-w-4xl space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-extrabold text-slate-900 dark:text-white">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-700 text-white">
              <Lightbulb size={18} aria-hidden="true" />
            </span>
            ৫ম শ্রেণির সাজেশন
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            {manage
              ? 'গ্লোবাল ও নিজ বিদ্যালয়ের সাজেশন — লিখুন, এডিট করুন, প্রকাশ করুন।'
              : 'পরীক্ষার গুরুত্বপূর্ণ প্রশ্ন ও বিষয় — লগইন ছাড়াই পড়ুন।'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!manage ? (
            <>
              <button
                type="button"
                onClick={() => window.print()}
                className="btn-ghost inline-flex items-center gap-1"
              >
                <Printer size={14} /> প্রিন্ট
              </button>
              {user && (canManageGlobal || canManageSchool) ? (
                <Link to="/suggestions/manage" className="btn-primary inline-flex items-center gap-1">
                  <Pencil size={14} /> এডিট করুন
                </Link>
              ) : null}
            </>
          ) : (
            <Link to="/suggestions" target="_blank" rel="noreferrer" className="btn-ghost inline-flex items-center gap-1">
              পাবলিক পেজ দেখুন <ArrowRight size={14} />
            </Link>
          )}
        </div>
      </header>

      {manage && manageScopes.length > 1 ? (
        <div className="flex gap-2" role="tablist" aria-label="সাজেশনের ধরন">
          {manageScopes.includes('global') ? (
            <button
              type="button"
              role="tab"
              aria-selected={activeScope === 'global'}
              onClick={() => { setScopeTab('global'); setForm(null); setConfirmDeleteId(''); }}
              className={`rounded-full px-4 py-2 text-xs font-bold transition ${activeScope === 'global' ? 'bg-brand-700 text-white shadow-sm' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:text-brand-800 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700'}`}
            >
              গ্লোবাল — সব স্কুলে যাবে
            </button>
          ) : null}
          {manageScopes.includes('school') ? (
            <button
              type="button"
              role="tab"
              aria-selected={activeScope === 'school'}
              onClick={() => { setScopeTab('school'); setForm(null); setConfirmDeleteId(''); }}
              className={`rounded-full px-4 py-2 text-xs font-bold transition ${activeScope === 'school' ? 'bg-brand-700 text-white shadow-sm' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:text-brand-800 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700'}`}
            >
              আমার বিদ্যালয়
            </button>
          ) : null}
        </div>
      ) : null}

      {manage ? (
        <Card>
          <CardHeader
            title={activeScope === 'global' ? 'গ্লোবাল সাজেশন' : (user?.schoolName || 'আমার বিদ্যালয়ের সাজেশন')}
            subtitle="বিষয় বেছে সাজেশন দেখুন, যোগ করুন বা এডিট করুন"
            action={!form ? (
              <button type="button" onClick={() => openAddForm(activeScope)} className="btn-primary inline-flex items-center gap-1">
                <Plus size={14} /> নতুন সাজেশন
              </button>
            ) : undefined}
          />
          <div className="space-y-4 p-4 pt-0">
            {subjectTabs(activeScope === 'global' ? globalData : schoolData)}
            {manageForm()}
            {suggestionList(
              (activeScope === 'global' ? globalData : schoolData)?.[subject] || [],
              activeScope,
              true,
            )}
          </div>
        </Card>
      ) : (
        <>
          <Card>
            <CardHeader title="সকল বিদ্যালয়ের জন্য" subtitle="অ্যাডমিনের দেওয়া গ্লোবাল সাজেশন" />
            <div className="space-y-4 p-4 pt-0">
              {subjectTabs(globalData)}
              {suggestionList(globalData?.[subject] || [], 'global', false)}
            </div>
          </Card>
          {schoolId ? (
            <Card>
              <CardHeader
                title={`${schoolName || 'এই বিদ্যালয়ের'} সাজেশন`}
                subtitle="বিদ্যালয়ের নিজের দেওয়া সাজেশন"
              />
              <div className="space-y-4 p-4 pt-0">
                {subjectTabs(schoolData)}
                {suggestionList(schoolData?.[subject] || [], 'school', false)}
              </div>
            </Card>
          ) : (
            <p className="rounded-xl border border-dashed border-slate-300 p-4 text-center text-xs leading-relaxed text-slate-500 dark:border-slate-700 dark:text-slate-400">
              কোনো বিদ্যালয়ের নিজস্ব সাজেশন দেখতে সেই বিদ্যালয়ের দেওয়া লিংকটি খুলুন
              (যেমন: /suggestions?school=বিদ্যালয়ের-আইডি)।
            </p>
          )}
          <p className="text-center text-xs text-slate-400">
            <Link to="/" className="font-bold text-brand-700 hover:underline dark:text-brand-300">
              শিক্ষক লগইন
            </Link>
            {' '}· সাজেশন দিতে বা এডিট করতে লগইন করুন।
          </p>
        </>
      )}
    </div>
  );

  if (manage) return body;

  return (
    <main className="min-h-screen bg-gradient-to-br from-brand-50 via-slate-100 to-slate-200 px-4 py-8 dark:from-slate-950 dark:via-slate-900 dark:to-slate-950">
      {body}
      <p className="mx-auto mt-6 flex max-w-4xl items-center justify-center gap-1 text-center text-xs text-slate-400">
        <BookOpen size={13} aria-hidden="true" />
        প্রাথমিক বিদ্যালয় ব্যবস্থাপনা ও ডিজিটাল ফলাফল
      </p>
    </main>
  );
}
