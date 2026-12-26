import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  BadgeCheck, Building2, GraduationCap, LayoutDashboard, LogIn, Megaphone,
  MessageSquareText, Pencil, Plus, RefreshCw, Search, ShieldCheck, Trash2,
  UserPlus, Users, Wallet,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { Card, CardHeader, EmptyState, StatCard } from '../components/ui/Primitives.jsx';
import Modal from '../components/ui/Modal.jsx';
import { useToast } from '../components/ui/Toast.jsx';
import OwnerBadge from '../components/admin/OwnerBadge.jsx';
import { BD_LOCATIONS, findGeoNames } from '../data/bdLocations.js';
import { formatBanglaDate, toBanglaNumber } from '../utils/banglaNumberFormatter.js';
import { SUPER_CO_ADMIN_HINT } from '../utils/adminTier.js';
import { setSchoolVerified } from '../services/database/centralSchoolStore.js';
import { subscribeSmsCentral } from '../services/sms/smsService.js';
import {
  PAGE_SIZE, addUserToSchool, approveUserJoin, backfillAdminData,
  deleteDashboardNotice, filterSchools, isSummaryDue, listPlatformRoles,
  overviewTotals, paginateSchools, saveDashboardNotice, searchUsers,
  setSuperAdmin, setSuperCoAdmin, setUserSchoolAdmin, sortSchools,
  subscribeAdminSchools, subscribeAdminUsers, subscribeCentralUsageMonth,
  subscribeDashboardNotices, syncPlatformRoleLabels, transferUser,
} from '../services/database/adminService.js';

/**
 * AdminPanelPage — সুপার অ্যাডমিন ও সুপার কো-অ্যাডমিনের প্যানেল।
 * সব বিদ্যালয়, সব ব্যবহারকারী, ড্যাশবোর্ড বার্তা আর কেন্দ্রীয় SMS এক জায়গায়।
 * যেকোনো বিদ্যালয়ে প্রবেশ করে সেই বিদ্যালয়ের স্কুল অ্যাডমিনের মতোই সব
 * কাজ করা যায়। সাধারণ শিক্ষক/স্কুল অ্যাডমিন এখানে ঢুকতে পারেন না।
 *
 * ভূমিকা দুই স্তরের: ওয়েবসাইট-স্তরে সুপার অ্যাডমিন / সুপার কো-অ্যাডমিন
 * (শুধু সুপার অ্যাডমিনই বদলাতে পারেন; সুপার কো-অ্যাডমিন কেন্দ্রীয় SMS
 * সেটিংস/টপ-আপও পারেন না), আর প্রতিটা বিদ্যালয়ের ভেতরে স্কুল অ্যাডমিন /
 * শিক্ষক — বিদ্যালয়ের ভেতরে কোনো কো-অ্যাডমিন স্তর নেই।
 */

const TABS = [
  { id: 'overview', label: 'সারসংক্ষেপ', icon: LayoutDashboard },
  { id: 'schools', label: 'বিদ্যালয়', icon: Building2 },
  { id: 'users', label: 'ব্যবহারকারী', icon: Users },
  { id: 'notices', label: 'ড্যাশবোর্ড বার্তা', icon: Megaphone },
  { id: 'sms', label: 'কেন্দ্রীয় SMS', icon: MessageSquareText },
];

const SORTS = [
  { id: 'newest', label: 'নতুন আগে' },
  { id: 'oldest', label: 'পুরনো আগে' },
  { id: 'division', label: 'বিভাগ অনুযায়ী' },
  { id: 'teacher', label: 'শিক্ষক সংখ্যা' },
  { id: 'student', label: 'শিক্ষার্থী সংখ্যা' },
  { id: 'result', label: 'ফলাফল (গড় GPA)' },
];

const currentMonth = () => new Date().toISOString().slice(0, 7);
const bn = (value) => toBanglaNumber(value ?? 0);

/** বিদ্যালয়ের ভেতরের ভূমিকার লেখা — ব্যাজ শুধু ফাউন্ডারের (OwnerBadge)। */
function schoolRoleLabel(entry) {
  if (entry?.isFounder) return 'স্কুল অ্যাডমিন (প্রতিষ্ঠাতা)';
  if (entry?.isAdmin) return 'স্কুল অ্যাডমিন';
  return 'শিক্ষক';
}

const asUidList = (value) => {
  if (Array.isArray(value)) return value.filter(Boolean);
  if (value instanceof Set) return [...value].filter(Boolean);
  if (value && typeof value === 'object') {
    return Object.entries(value).filter(([, flag]) => flag).map(([uid]) => uid);
  }
  return [];
};

/** ওয়েবসাইট-স্তরের ভূমিকা (থাকলে) — স্কুলের ভূমিকার চেয়ে আগে দেখায়। */
function websiteRoleLabelOf(uid, platformRoles) {
  if (!uid || !platformRoles) return '';
  if (asUidList(platformRoles.superAdminUids).includes(uid)) return 'সুপার অ্যাডমিন';
  if (asUidList(platformRoles.superCoAdminUids).includes(uid)) return 'সুপার কো-অ্যাডমিন';
  return '';
}

/** শুধু বিদ্যালয়ের ভেতরের ভূমিকার লেখা। */
function schoolRoleSummary(entry) {
  const inSchool = Object.values(entry?.schools ?? {});
  if (inSchool.some((schoolEntry) => schoolEntry?.isAdmin || schoolEntry?.isFounder)) {
    return 'স্কুল অ্যাডমিন';
  }
  return 'শিক্ষক';
}

/**
 * ব্যবহারকারীর প্রধান ভূমিকার লেখা: ওয়েবসাইট ভূমিকা > স্কুল অ্যাডমিন >
 * শিক্ষক। তবে নামের পাশে সবুজ রোল-লেবেল থাকলে ওয়েবসাইট ভূমিকা
 * লেখায় আর দেখানো হয় না (পিলটাই তা বলছে) — তখন শুধু স্কুলের ভূমিকা।
 */
function userRoleLabel(entry, platformRoles, roleLabels = null) {
  if (roleLabels?.[entry?.uid]) return schoolRoleSummary(entry);
  const website = websiteRoleLabelOf(entry?.uid, platformRoles);
  if (website) return website;
  return schoolRoleSummary(entry);
}

function geoLabel(row) {
  const names = findGeoNames(row.divisionId, row.districtId, row.upazilaId);
  return [
    row.upazilaName || names.upazilaName,
    row.districtName || names.districtName,
    row.divisionName || names.divisionName,
  ].filter(Boolean).join(', ');
}

export default function AdminPanelPage() {
  const auth = useAuth() || {};
  const {
    user, canAccessAdminPanel, isSuperAdmin, isSuperCoAdmin, enterSchool,
    platformOwnerUids, platformRoleLabels,
  } = auth;
  // সার্ভিসের actor-পরীক্ষা পতাকা দেখে — user অবজেক্টে ওয়েবসাইট ভূমিকার
  // পতাকা নাও থাকতে পারে, তাই AuthContext-এর মান বসিয়ে দেওয়া হয়।
  const actor = {
    ...(user ?? {}),
    isSuperAdmin: Boolean(isSuperAdmin),
    isSuperCoAdmin: Boolean(isSuperCoAdmin),
    isPlatformAdmin: Boolean(isSuperAdmin || isSuperCoAdmin),
  };
  const navigate = useNavigate();
  const toast = useToast();

  const [tab, setTab] = useState('overview');
  const [schools, setSchools] = useState([]);
  const [users, setUsers] = useState([]);
  const [notices, setNotices] = useState([]);
  const [central, setCentral] = useState({ balance: 0, workerUrl: '', sharedKey: '' });
  const [month, setMonth] = useState(currentMonth());
  const [usage, setUsage] = useState([]);
  const [backfilling, setBackfilling] = useState(false);
  const [confirm, setConfirm] = useState(null); // {title, body, actionLabel, onConfirm}
  const [busy, setBusy] = useState(false);
  const backfillRunningRef = useRef(false);
  const backfillAttemptedRef = useRef(new Set());
  const roleLabelSyncDoneRef = useRef(false);

  // বিদ্যালয় ট্যাব
  const [schoolQuery, setSchoolQuery] = useState('');
  const [divisionId, setDivisionId] = useState('');
  const [districtId, setDistrictId] = useState('');
  const [upazilaId, setUpazilaId] = useState('');
  const [sort, setSort] = useState('newest');
  const [page, setPage] = useState(1);

  // ব্যবহারকারী ট্যাব
  const [userQuery, setUserQuery] = useState('');
  const [userSchoolFilter, setUserSchoolFilter] = useState(null); // school row
  const [selectedUid, setSelectedUid] = useState('');
  const [addSchoolId, setAddSchoolId] = useState('');
  const [addAsAdmin, setAddAsAdmin] = useState(false);
  const [transferTargets, setTransferTargets] = useState({});
  const [addUserSchool, setAddUserSchool] = useState(null); // বিদ্যালয় সারি থেকে যোগ
  const [addUserUid, setAddUserUid] = useState('');
  const [addUserAsAdmin, setAddUserAsAdmin] = useState(true);
  // ওয়েবসাইট-স্তরের ভূমিকা (listPlatformRoles) — লেবেল ও বোতামের অবস্থা।
  const [platformRoles, setPlatformRoles] = useState({
    superAdminUids: [], superCoAdminUids: [], founderUids: [],
  });

  // বার্তা ট্যাব
  const [noticeForm, setNoticeForm] = useState({ id: '', title: '', body: '', link: '', active: true });

  useEffect(() => {
    if (!canAccessAdminPanel) return undefined;
    const offs = [
      subscribeAdminSchools(setSchools),
      subscribeAdminUsers(setUsers),
      subscribeDashboardNotices(setNotices),
      subscribeSmsCentral(setCentral),
    ];
    return () => offs.forEach((off) => off?.());
  }, [canAccessAdminPanel]);

  useEffect(() => {
    if (!canAccessAdminPanel) return undefined;
    return subscribeCentralUsageMonth(month, setUsage);
  }, [canAccessAdminPanel, month]);

  const refreshPlatformRoles = async () => {
    try {
      const roles = await listPlatformRoles();
      if (roles && typeof roles === 'object') {
        setPlatformRoles({
          superAdminUids: asUidList(roles.superAdminUids),
          superCoAdminUids: asUidList(roles.superCoAdminUids),
          founderUids: asUidList(roles.founderUids),
        });
      }
    } catch {
      /* ভূমিকার তালিকা না এলে লেবেল স্কুলের ভূমিকা থেকেই দেখাবে */
    }
  };

  useEffect(() => {
    if (!canAccessAdminPanel) return;
    refreshPlatformRoles();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canAccessAdminPanel]);

  const totals = useMemo(() => overviewTotals(schools, users, usage), [schools, users, usage]);
  const schoolById = useMemo(
    () => new Map(schools.map((row) => [row.schoolId, row])),
    [schools],
  );

  const runBackfill = async (force = false, { silent = false } = {}) => {
    if (backfillRunningRef.current) return;
    backfillRunningRef.current = true;
    setBackfilling(true);
    try {
      const counts = await backfillAdminData({ indexRows: schools, actor, force });
      if (!silent) {
        toast.success(`তথ্য হালনাগাদ হয়েছে — ${bn(counts.schools)}টি বিদ্যালয়, ${bn(counts.users)}জন ব্যবহারকারী।`);
      }
    } catch {
      if (!silent) toast.error('তথ্য হালনাগাদ করা যায়নি — আবার চেষ্টা করুন।');
    } finally {
      backfillRunningRef.current = false;
      setBackfilling(false);
    }
  };

  // due সারসংক্ষেপ (stale চিহ্ন / সংখ্যা অনুপস্থিত / পুরনো) থাকলেই
  // নিজে থেকে backfill — শুধু প্রথমবার নয়। একই অবস্থায় (schoolId +
  // updatedAt + staleAt) বারবার চেষ্টা হয় না; নতুন stale চিহ্ন এলে
  // আবার হয়। চলমান backfill থাকলে অপেক্ষা করে।
  useEffect(() => {
    if (!canAccessAdminPanel || !schools.length || backfillRunningRef.current) return undefined;
    const dueKeys = schools
      .filter((row) => isSummaryDue(row, false))
      .map((row) => `${row.schoolId}|${row.updatedAt ?? ''}|${row.staleAt ?? ''}|${row.summaryStale ? 'stale' : ''}`)
      .filter((key) => !backfillAttemptedRef.current.has(key));
    if (!dueKeys.length) return undefined;
    const timer = setTimeout(() => {
      dueKeys.forEach((key) => backfillAttemptedRef.current.add(key));
      runBackfill(false, { silent: true });
    }, 600);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canAccessAdminPanel, schools]);

  // প্যানেল খুললেই সবুজ রোল-লেবেল ফ্ল্যাগের সঙ্গে মিলিয়ে দেওয়া
  // (শুধু সুপার অ্যাডমিন) — লেবেল চালুর আগের নিয়োগপ্রাপ্তদের নামেও
  // লেবেল বসে, পুরনো ভুল লেবেল মুছে যায়।
  useEffect(() => {
    if (!canAccessAdminPanel || !isSuperAdmin || roleLabelSyncDoneRef.current) return;
    roleLabelSyncDoneRef.current = true;
    syncPlatformRoleLabels(actor)
      .then(() => refreshPlatformRoles())
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canAccessAdminPanel, isSuperAdmin]);

  if (!canAccessAdminPanel) {
    return (
      <Card>
        <EmptyState
          icon={ShieldCheck}
          title="এই প্যানেল শুধু সুপার অ্যাডমিন ও সুপার কো-অ্যাডমিনের জন্য"
          message="অ্যাডমিন প্যানেল শুধু সুপার অ্যাডমিন ও সুপার কো-অ্যাডমিন ব্যবহার করতে পারবেন। স্কুল অ্যাডমিন/শিক্ষকদের কাজ নিজ নিজ বিদ্যালয়ের পেজ থেকেই হয়।"
        />
      </Card>
    );
  }

  const districts = BD_LOCATIONS.find((d) => d.id === divisionId)?.districts ?? [];
  const upazilas = districts.find((d) => d.id === districtId)?.upazilas ?? [];
  const filteredSchools = sortSchools(
    filterSchools(schools, { query: schoolQuery, divisionId, districtId, upazilaId }),
    sort,
  );
  const paged = paginateSchools(filteredSchools, page, PAGE_SIZE);

  const visibleUsers = searchUsers(users, userQuery)
    .filter((entry) => !userSchoolFilter || entry.schools?.[userSchoolFilter.schoolId]);
  const selectedUser = users.find((entry) => entry.uid === selectedUid) ?? null;

  const act = async (promise, successMessage) => {
    setBusy(true);
    try {
      const result = await promise;
      if (result?.ok === false) {
        const reason = String(result.reason || '');
        toast.error(
          reason === 'sole-admin'
            ? 'এই বিদ্যালয়ের একমাত্র স্কুল অ্যাডমিন — আগে আরেকজনকে স্কুল অ্যাডমিন করুন, তারপর এই কাজ করা যাবে।'
            : reason === 'founder' || reason === 'founder-protected'
              ? 'ফাউন্ডারকে এভাবে সরানো যায় না।'
              : reason === 'role-super-admin'
                ? 'তাঁর অ্যাকাউন্টে পুরনো super_admin ভূমিকা আছে — তিনি ওই ভূমিকা দিয়েই সুপার অ্যাডমিন থাকবেন।'
              : reason === 'last-super-admin' || reason === 'sole-super-admin' || reason === 'last-super'
                ? 'তিনি একমাত্র সুপার অ্যাডমিন — আগে আরেকজনকে সুপার অ্যাডমিন করুন, তারপর এই কাজ করা যাবে।'
                : reason === 'not-super-admin' || reason === 'no-permission' || reason === 'forbidden'
                  ? 'এই কাজ শুধু সুপার অ্যাডমিনই করতে পারেন।'
                  : /[\u0980-\u09FF]/.test(reason)
                    ? reason
                    : 'কাজটি করা যায়নি — আবার চেষ্টা করুন।',
        );
        return result;
      }
      if (successMessage) toast.success(successMessage);
      return result;
    } catch {
      toast.error('কাজটি করা যায়নি — আবার চেষ্টা করুন।');
      return { ok: false };
    } finally {
      setBusy(false);
    }
  };

  const askConfirm = (title, body, actionLabel, onConfirm) => setConfirm({ title, body, actionLabel, onConfirm });

  const enter = async (row) => {
    if (typeof enterSchool !== 'function') {
      toast.error('বিদ্যালয়ে প্রবেশের সুবিধা এখনো প্রস্তুত নয়।');
      return;
    }
    const result = await enterSchool(row);
    if (result?.ok === false) {
      toast.error('বিদ্যালয়ে প্রবেশ করা যায়নি — আবার চেষ্টা করুন।');
      return;
    }
    navigate('/dashboard');
  };

  const toggleVerified = (row) => act(
    setSchoolVerified(row, row.schoolId, !row.verified, user?.uid || '')
      .then((result) => ({ ok: result?.synced !== false })),
    row.verified ? 'যাচাই তুলে নেওয়া হয়েছে।' : 'বিদ্যালয় যাচাইকৃত করা হয়েছে।',
  );

  const schoolOptions = schools
    .slice()
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'bn'));

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-extrabold">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-700 text-white">
              <ShieldCheck size={18} aria-hidden="true" />
            </span>
            অ্যাডমিন প্যানেল
            {user?.uid ? <OwnerBadge uid={user.uid} /> : null}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            পুরো সিস্টেমের নিয়ন্ত্রণ — সব বিদ্যালয়, ব্যবহারকারী, ড্যাশবোর্ড বার্তা ও কেন্দ্রীয় SMS।
            {isSuperAdmin
              ? ' আপনি সুপার অ্যাডমিন হিসেবে ঢুকেছেন।'
              : isSuperCoAdmin
                ? ' আপনি সুপার কো-অ্যাডমিন হিসেবে ঢুকেছেন।'
                : ''}
            {Array.isArray(platformOwnerUids) && platformOwnerUids.length
              ? ` ফাউন্ডার ${bn(platformOwnerUids.length)}জন।` : ''}
          </p>
        </div>
        <button
          type="button"
          className="btn-secondary"
          disabled={backfilling || !schools.length}
          onClick={() => runBackfill(true)}
        >
          <RefreshCw size={14} className={backfilling ? 'animate-spin' : ''} aria-hidden="true" />
          তথ্য হালনাগাদ করুন
        </button>
      </header>

      <nav className="flex flex-wrap gap-2" aria-label="অ্যাডমিন প্যানেলের অংশ">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={tab === id
              ? 'inline-flex items-center gap-1.5 rounded-full bg-brand-700 px-3.5 py-1.5 text-sm font-bold text-white shadow-sm'
              : 'inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-sm font-semibold text-slate-600 hover:border-brand-300 hover:text-brand-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'}
          >
            <Icon size={14} aria-hidden="true" /> {label}
          </button>
        ))}
      </nav>

      {tab === 'overview' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label="মোট বিদ্যালয়" value={bn(totals.schoolCount)} hint={`যাচাইকৃত ${bn(totals.verifiedCount)}টি`} icon={Building2} />
            <StatCard label="মোট ব্যবহারকারী" value={bn(totals.userCount)} hint="নিবন্ধিত অ্যাকাউন্ট" icon={Users} tone="violet" />
            <StatCard label="মোট শিক্ষার্থী" value={bn(totals.studentCount)} hint="সব বিদ্যালয়ের চলতি বছর" icon={GraduationCap} tone="emerald" />
            <StatCard label="মোট শিক্ষক" value={bn(totals.teacherCount)} hint="অনুমোদিত শিক্ষক" icon={Users} tone="amber" />
            <StatCard label="কেন্দ্রীয় SMS ব্যালেন্স" value={bn(central.balance)} hint="অবশিষ্ট ভাগ (segment)" icon={Wallet} tone="emerald" />
            <StatCard label="এ মাসে পাঠানো SMS" value={bn(totals.smsSent)} hint={`${bn(totals.smsSegments)} ভাগ · ব্যর্থ ${bn(totals.smsFailed)}`} icon={MessageSquareText} />
            <StatCard label="সক্রিয় ড্যাশবোর্ড বার্তা" value={bn(notices.filter((n) => n.active).length)} hint="সব বিদ্যালয়ে দেখাচ্ছে" icon={Megaphone} tone="violet" />
            <StatCard label="যাচাই বাকি বিদ্যালয়" value={bn(totals.schoolCount - totals.verifiedCount)} hint="বিদ্যালয় ট্যাব থেকে যাচাই করুন" icon={BadgeCheck} tone="slate" />
          </div>
          <Card>
            <CardHeader title="দ্রুত যান" subtitle="সবচেয়ে বেশি দরকারি কাজগুলো" />
            <div className="flex flex-wrap gap-2 pt-3">
              <button type="button" className="btn-secondary" onClick={() => setTab('schools')}><Building2 size={14} /> বিদ্যালয়ের তালিকা</button>
              <button type="button" className="btn-secondary" onClick={() => setTab('users')}><Users size={14} /> ব্যবহারকারী খুঁজুন</button>
              <button type="button" className="btn-secondary" onClick={() => setTab('notices')}><Megaphone size={14} /> নতুন বার্তা দিন</button>
              {isSuperAdmin ? (
                <Link to="/sms" className="btn-secondary"><MessageSquareText size={14} /> SMS সেটিংস</Link>
              ) : null}
              <Link to="/dashboard" className="btn-secondary"><LayoutDashboard size={14} /> নিজের ড্যাশবোর্ড</Link>
            </div>
            <p className="pt-3 text-xs leading-6 text-slate-500">
              শিক্ষার্থী/শিক্ষকের সংখ্যা প্রতিটা বিদ্যালয়ের সারসংক্ষেপ থেকে আসে — সংখ্যা পুরনো মনে হলে
              উপরের ‘তথ্য হালনাগাদ করুন’ চাপুন। ফলাফলের মাপকাঠি: সর্বশেষ বার্ষিক পরীক্ষার গড় GPA
              (GPA না থাকলে পাসের হার); ফলাফলহীন বিদ্যালয় সাজানোতে সবার শেষে থাকে।
            </p>
          </Card>
        </div>
      ) : null}

      {tab === 'schools' ? (
        <Card padded={false}>
          <div className="space-y-3 p-4">
            <CardHeader
              title="সব বিদ্যালয়"
              subtitle={`মোট ${bn(schools.length)}টি · পৃষ্ঠাপ্রতি ${bn(PAGE_SIZE)}টি · ফলাফল = সর্বশেষ বার্ষিক গড় GPA, ফলাফলহীন শেষে`}
            />
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
              <label className="relative lg:col-span-2">
                <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
                <input
                  className="input-base pl-9"
                  placeholder="নাম, EMIS বা প্রধান শিক্ষক দিয়ে খুঁজুন"
                  value={schoolQuery}
                  onChange={(e) => { setSchoolQuery(e.target.value); setPage(1); }}
                />
              </label>
              <select className="input-base" value={divisionId} onChange={(e) => { setDivisionId(e.target.value); setDistrictId(''); setUpazilaId(''); setPage(1); }} aria-label="বিভাগ">
                <option value="">সব বিভাগ</option>
                {BD_LOCATIONS.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
              <select className="input-base" value={districtId} disabled={!divisionId} onChange={(e) => { setDistrictId(e.target.value); setUpazilaId(''); setPage(1); }} aria-label="জেলা">
                <option value="">সব জেলা</option>
                {districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
              <select className="input-base" value={upazilaId} disabled={!districtId} onChange={(e) => { setUpazilaId(e.target.value); setPage(1); }} aria-label="উপজেলা">
                <option value="">সব উপজেলা</option>
                {upazilas.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-slate-500">সাজানো:</span>
              {SORTS.map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => { setSort(id); setPage(1); }}
                  className={sort === id
                    ? 'rounded-full bg-brand-50 px-2.5 py-1 text-xs font-bold text-brand-700 ring-1 ring-brand-200'
                    : 'rounded-full px-2.5 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-50'}
                >
                  {label}
                </button>
              ))}
              <span className="ml-auto text-xs text-slate-500">{bn(filteredSchools.length)}টি মিলেছে</span>
            </div>
          </div>

          {paged.rows.length === 0 ? (
            <EmptyState icon={Building2} title="কোনো বিদ্যালয় মেলেনি" message="খোঁজা বা ফিল্টার বদলে দেখুন।" />
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {paged.rows.map((row) => (
                <div key={row.schoolId} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-200">
                    <Building2 size={18} aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="truncate font-bold">{row.name || 'নামহীন বিদ্যালয়'}</p>
                    <p className="truncate text-xs text-slate-500">
                      {geoLabel(row) || 'এলাকা অজানা'}
                      {row.emisCode ? ` · EMIS ${bn(row.emisCode)}` : ''}
                      {row.headTeacher ? ` · প্রধান শিক্ষক: ${row.headTeacher}` : ''}
                    </p>
                    <p className="text-xs text-slate-500">
                      শিক্ষক {row.teacherCount === undefined || row.teacherCount === null ? '—' : bn(row.teacherCount)} · শিক্ষার্থী {row.studentCount === undefined || row.studentCount === null ? '—' : bn(row.studentCount)}
                      {row.resultLabel ? ` · ${row.resultLabel.replace(/[0-9]/g, (d) => bn(d))}` : ' · ফলাফল নেই'}
                      {row.createdAt ? ` · তৈরি ${formatBanglaDate(row.createdAt)}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => toggleVerified(row)}
                    className={row.verified
                      ? 'rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 ring-1 ring-emerald-200'
                      : 'rounded-full bg-amber-50 px-2.5 py-1 text-xs font-bold text-amber-700 ring-1 ring-amber-200'}
                    title="চাপ দিলে যাচাই বদলাবে"
                  >
                    {row.verified ? 'যাচাইকৃত' : 'যাচাই বাকি'}
                  </button>
                  <div className="flex flex-wrap gap-1.5">
                    <button type="button" className="btn-primary" onClick={() => enter(row)}>
                      <LogIn size={13} aria-hidden="true" /> প্রবেশ
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => { setUserSchoolFilter(row); setTab('users'); }}
                    >
                      <Users size={13} aria-hidden="true" /> শিক্ষক
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => { setAddUserSchool(row); setAddUserUid(''); setAddUserAsAdmin(true); }}
                    >
                      <UserPlus size={13} aria-hidden="true" /> ব্যবহারকারী যোগ
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {paged.pageCount > 1 ? (
            <div className="flex items-center justify-between gap-2 p-4">
              <button type="button" className="btn-secondary" disabled={paged.page <= 1} onClick={() => setPage(paged.page - 1)}>আগের পৃষ্ঠা</button>
              <span className="text-xs font-semibold text-slate-500">
                পৃষ্ঠা {bn(paged.page)} / {bn(paged.pageCount)}
              </span>
              <button type="button" className="btn-secondary" disabled={paged.page >= paged.pageCount} onClick={() => setPage(paged.page + 1)}>পরের পৃষ্ঠা</button>
            </div>
          ) : null}
        </Card>
      ) : null}

      {tab === 'users' ? (
        <div className="grid gap-4 lg:grid-cols-5">
          <Card padded={false} className="lg:col-span-2">
            <div className="space-y-3 p-4">
              <CardHeader title="ব্যবহারকারী" subtitle={`মোট ${bn(users.length)}জন · নাম, ইমেইল, ফোন বা বিদ্যালয় দিয়ে খুঁজুন`} />
              <label className="relative block">
                <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
                <input
                  className="input-base pl-9"
                  placeholder="খুঁজুন…"
                  value={userQuery}
                  onChange={(e) => setUserQuery(e.target.value)}
                />
              </label>
              {userSchoolFilter ? (
                <p className="flex items-center justify-between gap-2 rounded-xl bg-brand-50 px-3 py-2 text-xs font-semibold text-brand-800">
                  শুধু ‘{userSchoolFilter.name}’-এর ব্যবহারকারী
                  <button type="button" className="font-bold underline" onClick={() => setUserSchoolFilter(null)}>সব দেখুন</button>
                </p>
              ) : null}
            </div>
            {visibleUsers.length === 0 ? (
              <EmptyState icon={Users} title="কেউ মেলেনি" message="খোঁজা বদলে দেখুন, অথবা উপরে ‘তথ্য হালনাগাদ করুন’ চাপুন।" />
            ) : (
              <div className="max-h-[32rem] divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">
                {visibleUsers.slice(0, 200).map((entry) => (
                  <button
                    key={entry.uid}
                    type="button"
                    onClick={() => setSelectedUid(entry.uid)}
                    className={`block w-full px-4 py-3 text-left hover:bg-brand-50/60 ${selectedUid === entry.uid ? 'bg-brand-50' : ''}`}
                  >
                    <span className="flex flex-wrap items-center gap-1.5 font-bold">
                      {entry.name || 'নামহীন'}
                      <OwnerBadge uid={entry.uid} showSelf />
                      <span className="text-xs font-semibold text-slate-500">
                        {userRoleLabel(entry, platformRoles, platformRoleLabels)}
                      </span>
                    </span>
                    <span className="block truncate text-xs text-slate-500">
                      {[entry.email, entry.phone ? bn(entry.phone) : ''].filter(Boolean).join(' · ') || 'যোগাযোগের তথ্য নেই'}
                    </span>
                    <span className="block truncate text-xs text-slate-500">
                      {Object.entries(entry.schools ?? {}).map(([schoolId, schoolEntry]) => (
                        `${schoolEntry.name || schoolById.get(schoolId)?.name || schoolId} (${schoolRoleLabel(schoolEntry)}${schoolEntry.status && schoolEntry.status !== 'approved' ? `, ${schoolEntry.status === 'pending' ? 'অনুমোদন বাকি' : schoolEntry.status}` : ''})`
                      )).join(' · ') || 'কোনো বিদ্যালয়ে নেই'}
                    </span>
                  </button>
                ))}
                {visibleUsers.length > 200 ? (
                  <p className="px-4 py-2 text-xs text-slate-500">প্রথম {bn(200)}জন দেখানো হচ্ছে — খুঁজে সংকুচিত করুন।</p>
                ) : null}
              </div>
            )}
          </Card>

          <Card className="lg:col-span-3">
            {!selectedUser ? (
              <EmptyState
                icon={Users}
                title="ব্যবহারকারী বেছে নিন"
                message="বাম পাশ থেকে একজনকে বেছে নিলে তাঁর বিদ্যালয়, স্কুল অ্যাডমিন ভূমিকা, অনুমোদন, বদলি ও নতুন বিদ্যালয়ে যোগ করার কাজ এখানে আসবে।"
              />
            ) : (
              <div className="space-y-4">
                <div>
                  <h3 className="flex flex-wrap items-center gap-1.5 text-base font-extrabold">
                    {selectedUser.name || 'নামহীন'}
                    <OwnerBadge uid={selectedUser.uid} showSelf />
                  </h3>
                  <p className="text-xs text-slate-500">
                    {[selectedUser.email, selectedUser.phone ? bn(selectedUser.phone) : '', userRoleLabel(selectedUser, platformRoles, platformRoleLabels)].filter(Boolean).join(' · ')}
                  </p>
                </div>

                {isSuperAdmin ? (() => {
                  const websiteRole = websiteRoleLabelOf(selectedUser.uid, platformRoles);
                  const isTargetSuper = websiteRole === 'সুপার অ্যাডমিন';
                  const isTargetSuperCo = websiteRole === 'সুপার কো-অ্যাডমিন';
                  const isTargetFounder = asUidList(platformRoles.founderUids).includes(selectedUser.uid)
                    || asUidList(platformOwnerUids).includes(selectedUser.uid);
                  const changeWebsiteRole = (make, setter, successMessage, title, body, actionLabel) => askConfirm(
                    title, body, actionLabel,
                    async () => {
                      const result = await act(setter(selectedUser.uid, make, actor), null);
                      if (result?.alreadySuperAdmin) {
                        toast.success('তিনি ইতিমধ্যে সুপার অ্যাডমিন — আলাদা করে সুপার কো-অ্যাডমিন করার দরকার নেই।');
                      } else if (result?.ok !== false) {
                        toast.success(successMessage);
                      }
                      if (result?.ok !== false) refreshPlatformRoles();
                    },
                  );
                  const name = selectedUser.name || 'এই ব্যবহারকারী';
                  return (
                    <div className="space-y-2 rounded-2xl border border-brand-100 bg-brand-50/50 p-3 dark:border-brand-900/40 dark:bg-brand-900/10">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-bold">
                        ওয়েবসাইট ভূমিকা
                        <span className="text-xs font-semibold text-slate-500">
                          {websiteRole || 'নেই'}
                          {isTargetFounder ? ' · ফাউন্ডার' : ''}
                        </span>
                      </p>
                      <p className="text-xs leading-6 text-slate-500">
                        সুপার অ্যাডমিন ও সুপার কো-অ্যাডমিন পুরো ওয়েবসাইটের দায়িত্বে থাকেন।
                        সুপার কো-অ্যাডমিন প্রায় সবই পারেন, তবে ওয়েবসাইট ভূমিকা বদলানো আর
                        কেন্দ্রীয় SMS সেটিংস/টপ-আপ শুধু সুপার অ্যাডমিনের কাজ।
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {isTargetSuper ? (
                          <button type="button" className="btn-secondary text-rose-600" disabled={busy}
                            onClick={() => changeWebsiteRole(false, setSuperAdmin, 'সুপার অ্যাডমিন ভূমিকা সরানো হয়েছে।',
                              'সুপার অ্যাডমিন সরাবেন?',
                              `‘${name}’ আর সুপার অ্যাডমিন থাকবেন না। তিনি একমাত্র সুপার অ্যাডমিন বা ফাউন্ডার হলে এই কাজ আটকে যাবে।`,
                              'সরান')}>
                            সুপার অ্যাডমিন সরান
                          </button>
                        ) : (
                          <button type="button" className="btn-secondary" disabled={busy}
                            onClick={() => changeWebsiteRole(true, setSuperAdmin, 'সুপার অ্যাডমিন করা হয়েছে।',
                              'সুপার অ্যাডমিন বানাবেন?',
                              `‘${name}’ পুরো ওয়েবসাইটের সুপার অ্যাডমিন হবেন — সব বিদ্যালয়, ব্যবহারকারী, কেন্দ্রীয় SMS ও ওয়েবসাইট ভূমিকা বদলানোর ক্ষমতাসহ।`,
                              'সুপার অ্যাডমিন বানান')}>
                            সুপার অ্যাডমিন বানান
                          </button>
                        )}
                        {isTargetSuperCo ? (
                          <button type="button" className="btn-secondary text-rose-600" disabled={busy}
                            onClick={() => changeWebsiteRole(false, setSuperCoAdmin, 'সুপার কো-অ্যাডমিন ভূমিকা সরানো হয়েছে।',
                              'সুপার কো-অ্যাডমিন সরাবেন?',
                              `‘${name}’ আর সুপার কো-অ্যাডমিন থাকবেন না।`,
                              'সরান')}>
                            সুপার কো-অ্যাডমিন সরান
                          </button>
                        ) : (
                          <button type="button" className="btn-secondary" disabled={busy || isTargetSuper}
                            title={isTargetSuper ? 'তিনি ইতিমধ্যে সুপার অ্যাডমিন' : undefined}
                            onClick={() => changeWebsiteRole(true, setSuperCoAdmin, 'সুপার কো-অ্যাডমিন করা হয়েছে।',
                              'সুপার কো-অ্যাডমিন বানাবেন?',
                              `‘${name}’ সুপার কো-অ্যাডমিন হবেন — পুরো ওয়েবসাইটের প্রায় সব কাজ পারবেন, তবে ওয়েবসাইট ভূমিকা বদলানো আর কেন্দ্রীয় SMS সেটিংস/টপ-আপ নয়।`,
                              'সুপার কো-অ্যাডমিন বানান')}>
                            সুপার কো-অ্যাডমিন বানান
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })() : null}

                {Object.entries(selectedUser.schools ?? {}).length === 0 ? (
                  <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">
                    এই অ্যাকাউন্ট এখনো কোনো বিদ্যালয়ে নেই — নিচ থেকে বিদ্যালয়ে যোগ করুন।
                  </p>
                ) : Object.entries(selectedUser.schools ?? {}).map(([schoolId, schoolEntry]) => {
                  const row = schoolById.get(schoolId) ?? { schoolId, name: schoolEntry.name || schoolId };
                  const isSchoolAdmin = Boolean(schoolEntry.isAdmin || schoolEntry.isFounder);
                  return (
                    <div key={schoolId} className="space-y-2 rounded-2xl border border-slate-100 p-3 dark:border-slate-800">
                      <p className="flex flex-wrap items-center gap-2 font-bold">
                        {row.name || schoolEntry.name || schoolId}
                        <span className="text-xs font-semibold text-slate-500">
                          {schoolRoleLabel(schoolEntry)}
                          {schoolEntry.status === 'pending' ? ' · অনুমোদন বাকি' : ''}
                          {schoolEntry.status === 'rejected' ? ' · বাতিল/সরানো' : ''}
                        </span>
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {schoolEntry.status === 'pending' ? (
                          <button type="button" className="btn-primary" disabled={busy}
                            onClick={() => act(approveUserJoin(row, selectedUser.uid, actor), 'যোগদান অনুমোদন হয়েছে।')}>
                            অনুমোদন করুন
                          </button>
                        ) : null}
                        <button type="button" className="btn-secondary" disabled={busy || isSchoolAdmin}
                          onClick={() => act(setUserSchoolAdmin(row, selectedUser.uid, true, actor), 'স্কুল অ্যাডমিন করা হয়েছে।')}>
                          স্কুল অ্যাডমিন বানান
                        </button>
                        <button type="button" className="btn-secondary text-rose-600" disabled={busy || !isSchoolAdmin}
                          onClick={() => askConfirm(
                            'স্কুল অ্যাডমিন ভূমিকা সরাবেন?',
                            `‘${selectedUser.name || 'এই ব্যবহারকারী'}’ আর ‘${row.name}’-এর স্কুল অ্যাডমিন থাকবেন না। তিনি একমাত্র স্কুল অ্যাডমিন হলে এই কাজ আটকে যাবে — আগে আরেকজনকে স্কুল অ্যাডমিন করতে হবে।`,
                            'ভূমিকা সরান',
                            () => act(setUserSchoolAdmin(row, selectedUser.uid, false, actor), 'স্কুল অ্যাডমিন ভূমিকা সরানো হয়েছে।'),
                          )}>
                          ভূমিকা সরান
                        </button>
                        <button type="button" className="btn-secondary" onClick={() => enter(row)}>
                          <LogIn size={13} aria-hidden="true" /> বিদ্যালয়ে প্রবেশ
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <select
                          className="input-base w-64"
                          value={transferTargets[schoolId] ?? ''}
                          onChange={(e) => setTransferTargets((prev) => ({ ...prev, [schoolId]: e.target.value }))}
                          aria-label="বদলির লক্ষ্য বিদ্যালয়"
                        >
                          <option value="">বদলি: লক্ষ্য বিদ্যালয় বেছে নিন</option>
                          {schoolOptions.filter((option) => option.schoolId !== schoolId)
                            .map((option) => <option key={option.schoolId} value={option.schoolId}>{option.name}</option>)}
                        </select>
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={busy || !transferTargets[schoolId]}
                          onClick={() => {
                            const target = schoolById.get(transferTargets[schoolId]);
                            askConfirm(
                              'বদলি নিশ্চিত করুন',
                              `‘${selectedUser.name || 'এই ব্যবহারকারী'}’ ‘${row.name}’ থেকে ‘${target?.name}’-এ যাবেন। প্রোফাইল ও দায়িত্ব (assignments) সঙ্গে যাবে, পুরনো বিদ্যালয় থেকে তিনি সরিয়ে দেওয়া হবেন। তিনি পুরনো বিদ্যালয়ের একমাত্র স্কুল অ্যাডমিন হলে বদলি আটকে যাবে।`,
                              'বদলি করুন',
                              () => act(transferUser({
                                fromSchool: row, toSchool: target, uid: selectedUser.uid,
                                makeAdmin: isSchoolAdmin, actor,
                              }), 'বদলি সম্পন্ন হয়েছে।'),
                            );
                          }}
                        >
                          বদলি করুন
                        </button>
                      </div>
                    </div>
                  );
                })}

                <div className="space-y-2 rounded-2xl bg-slate-50 p-3 dark:bg-slate-800/50">
                  <p className="text-sm font-bold">অন্য বিদ্যালয়ে যোগ করুন</p>
                  <p className="text-xs text-slate-500">
                    অ্যাকাউন্টটি আগে থেকে নিবন্ধিত থাকতেই হবে — এখানে নতুন অ্যাকাউন্ট তৈরি হয় না।
                    ব্যবহারকারীহীন বিদ্যালয়ে স্কুল অ্যাডমিন বসাতেও এই পথই।
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    <select className="input-base w-64" value={addSchoolId} onChange={(e) => setAddSchoolId(e.target.value)} aria-label="যোগ করার বিদ্যালয়">
                      <option value="">বিদ্যালয় বেছে নিন</option>
                      {schoolOptions.map((option) => <option key={option.schoolId} value={option.schoolId}>{option.name}</option>)}
                    </select>
                    <select className="input-base w-44" value={addAsAdmin ? 'admin' : 'teacher'} onChange={(e) => setAddAsAdmin(e.target.value === 'admin')} aria-label="ভূমিকা">
                      <option value="teacher">শিক্ষক</option>
                      <option value="admin">স্কুল অ্যাডমিন</option>
                    </select>
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={busy || !addSchoolId}
                      onClick={() => act(
                        addUserToSchool(schoolById.get(addSchoolId), selectedUser, addAsAdmin, actor),
                        'বিদ্যালয়ে যোগ করা হয়েছে।',
                      )}
                    >
                      <UserPlus size={13} aria-hidden="true" /> যোগ করুন
                    </button>
                  </div>
                </div>
              </div>
            )}
          </Card>
        </div>
      ) : null}

      {tab === 'notices' ? (
        <div className="grid gap-4 lg:grid-cols-5">
          <Card className="lg:col-span-2">
            <CardHeader
              title={noticeForm.id ? 'বার্তা সম্পাদনা' : 'নতুন বার্তা'}
              subtitle="সক্রিয় বার্তা সব বিদ্যালয়ের ড্যাশবোর্ডে দেখাবে"
            />
            <div className="space-y-2 pt-3">
              <input
                className="input-base"
                placeholder="শিরোনাম"
                value={noticeForm.title}
                onChange={(e) => setNoticeForm((f) => ({ ...f, title: e.target.value }))}
              />
              <textarea
                className="input-base min-h-28"
                placeholder="বার্তা / নির্দেশনা"
                value={noticeForm.body}
                onChange={(e) => setNoticeForm((f) => ({ ...f, body: e.target.value }))}
              />
              <input
                className="input-base"
                placeholder="লিংক (ঐচ্ছিক) — https://…"
                value={noticeForm.link}
                onChange={(e) => setNoticeForm((f) => ({ ...f, link: e.target.value }))}
              />
              <label className="flex items-center gap-2 text-sm font-semibold text-slate-600">
                <input
                  type="checkbox"
                  checked={noticeForm.active}
                  onChange={(e) => setNoticeForm((f) => ({ ...f, active: e.target.checked }))}
                />
                সক্রিয় (ড্যাশবোর্ডে দেখাবে)
              </label>
              <div className="flex gap-1.5 pt-1">
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || (!noticeForm.title.trim() && !noticeForm.body.trim())}
                  onClick={async () => {
                    const result = await act(saveDashboardNotice(noticeForm, actor), 'বার্তা সংরক্ষণ হয়েছে।');
                    if (result?.ok !== false) setNoticeForm({ id: '', title: '', body: '', link: '', active: true });
                  }}
                >
                  <Plus size={13} aria-hidden="true" /> {noticeForm.id ? 'হালনাগাদ করুন' : 'বার্তা দিন'}
                </button>
                {noticeForm.id ? (
                  <button type="button" className="btn-secondary"
                    onClick={() => setNoticeForm({ id: '', title: '', body: '', link: '', active: true })}>
                    বাতিল
                  </button>
                ) : null}
              </div>
            </div>
          </Card>

          <Card padded={false} className="lg:col-span-3">
            <div className="p-4">
              <CardHeader title="সব বার্তা" subtitle={`মোট ${bn(notices.length)}টি · সক্রিয় ${bn(notices.filter((n) => n.active).length)}টি`} />
            </div>
            {notices.length === 0 ? (
              <EmptyState icon={Megaphone} title="কোনো বার্তা নেই" message="বাম পাশ থেকে প্রথম বার্তাটি দিন — সব বিদ্যালয়ের ড্যাশবোর্ডে দেখাবে।" />
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {notices.map((notice) => (
                  <div key={notice.id} className="space-y-1 px-4 py-3">
                    <p className="flex flex-wrap items-center gap-2 font-bold">
                      {notice.title || '(শিরোনামহীন)'}
                      <span className={notice.active
                        ? 'rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700'
                        : 'rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-500'}>
                        {notice.active ? 'সক্রিয়' : 'বন্ধ'}
                      </span>
                      {notice.createdAt ? (
                        <span className="text-xs font-normal text-slate-400">{formatBanglaDate(notice.createdAt)}</span>
                      ) : null}
                    </p>
                    {notice.body ? <p className="whitespace-pre-line text-sm leading-6 text-slate-600 dark:text-slate-300">{notice.body}</p> : null}
                    {notice.link ? (
                      <a href={notice.link} target="_blank" rel="noreferrer" className="text-xs font-bold text-brand-700 hover:underline">{notice.link}</a>
                    ) : null}
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      <button type="button" className="btn-secondary" disabled={busy}
                        onClick={() => act(saveDashboardNotice({ ...notice, active: !notice.active }, actor),
                          notice.active ? 'বার্তা বন্ধ করা হয়েছে।' : 'বার্তা সক্রিয় করা হয়েছে।')}>
                        {notice.active ? 'বন্ধ করুন' : 'সক্রিয় করুন'}
                      </button>
                      <button type="button" className="btn-secondary"
                        onClick={() => setNoticeForm({
                          id: notice.id, title: notice.title || '', body: notice.body || '',
                          link: notice.link || '', active: notice.active === true,
                        })}>
                        <Pencil size={13} aria-hidden="true" /> সম্পাদনা
                      </button>
                      <button type="button" className="btn-secondary text-rose-600" disabled={busy}
                        onClick={() => askConfirm(
                          'বার্তা মুছে ফেলবেন?',
                          `‘${notice.title || 'এই বার্তা'}’ সব ড্যাশবোর্ড থেকে সরে যাবে। এই কাজ ফেরানো যাবে না।`,
                          'মুছে ফেলুন',
                          () => act(deleteDashboardNotice(notice.id), 'বার্তা মোছা হয়েছে।'),
                        )}>
                        <Trash2 size={13} aria-hidden="true" /> মুছুন
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      ) : null}

      {tab === 'sms' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label="কেন্দ্রীয় ব্যালেন্স" value={bn(central.balance)} hint="অবশিষ্ট ভাগ (segment)" icon={Wallet} tone="emerald" />
            <StatCard label="এ মাসে পাঠানো" value={bn(totals.smsSent)} hint={`${bn(totals.smsSegments)} ভাগ`} icon={MessageSquareText} />
            <StatCard label="এ মাসে ব্যর্থ" value={bn(totals.smsFailed)} hint="সব বিদ্যালয় মিলিয়ে" icon={MessageSquareText} tone="amber" />
            <StatCard label="এ মাসের খরচ" value={`৳${bn(totals.smsCost)}`} hint="কেন্দ্রীয় বান্ডেল" icon={Wallet} tone="violet" />
          </div>
          <Card>
            <CardHeader title="কেন্দ্রীয় সেটআপের অবস্থা" subtitle="চাবি এখানে কখনো দেখানো হয় না" />
            <div className="space-y-1.5 pt-3 text-sm text-slate-600 dark:text-slate-300">
              <p>Worker URL: {central.workerUrl
                ? <span className="font-semibold text-emerald-700">দেওয়া আছে</span>
                : <span className="font-semibold text-amber-700">দেওয়া হয়নি</span>}</p>
              <p>Shared Key: {central.sharedKey
                ? <span className="font-semibold text-emerald-700">দেওয়া আছে</span>
                : <span className="font-semibold text-amber-700">দেওয়া হয়নি</span>}</p>
              {isSuperAdmin ? (
                <p className="pt-1">
                  <Link to="/sms" className="font-bold text-brand-700 hover:underline">
                    SMS পেজের সেটিংসে যান (Worker URL / Shared Key / টপ-আপ)
                  </Link>
                </p>
              ) : (
                <p className="pt-1 text-xs leading-6 text-slate-500">{SUPER_CO_ADMIN_HINT}</p>
              )}
            </div>
          </Card>
          <Card padded={false}>
            <div className="flex flex-wrap items-center justify-between gap-2 p-4">
              <CardHeader title="বিদ্যালয়ওয়ারি ব্যবহার" subtitle="কেন্দ্রীয় বান্ডেল থেকে পাঠানো SMS" />
              <input
                type="month"
                className="input-base w-44"
                value={month}
                onChange={(e) => setMonth(e.target.value || currentMonth())}
                aria-label="মাস"
              />
            </div>
            {usage.length === 0 ? (
              <EmptyState icon={MessageSquareText} title="এ মাসে কেন্দ্রীয় SMS পাঠানো হয়নি" message="কোনো বিদ্যালয় কেন্দ্রীয় বান্ডেল থেকে SMS পাঠালে এখানে হিসাব আসবে।" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[34rem] text-sm">
                  <thead>
                    <tr className="border-y border-slate-100 text-left text-xs text-slate-500 dark:border-slate-800">
                      <th className="px-4 py-2 font-semibold">বিদ্যালয়</th>
                      <th className="px-4 py-2 font-semibold">পাঠানো</th>
                      <th className="px-4 py-2 font-semibold">ব্যর্থ</th>
                      <th className="px-4 py-2 font-semibold">ভাগ</th>
                      <th className="px-4 py-2 font-semibold">খরচ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50 dark:divide-slate-800/60">
                    {usage.map((row) => (
                      <tr key={row.schoolId}>
                        <td className="px-4 py-2 font-semibold">{schoolById.get(row.schoolId)?.name || row.schoolId}</td>
                        <td className="px-4 py-2">{bn(row.sent)}</td>
                        <td className="px-4 py-2">{bn(row.failed)}</td>
                        <td className="px-4 py-2">{bn(row.segments)}</td>
                        <td className="px-4 py-2">৳{bn(row.cost)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      ) : null}

      <Modal
        open={Boolean(confirm)}
        onClose={() => setConfirm(null)}
        title={confirm?.title}
        footer={(
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={() => setConfirm(null)}>বাতিল</button>
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={async () => { const fn = confirm?.onConfirm; setConfirm(null); await fn?.(); }}
            >
              {confirm?.actionLabel || 'নিশ্চিত করুন'}
            </button>
          </div>
        )}
      >
        <p className="text-sm leading-7 text-slate-600 dark:text-slate-300">{confirm?.body}</p>
      </Modal>

      <Modal
        open={Boolean(addUserSchool)}
        onClose={() => setAddUserSchool(null)}
        title="ব্যবহারকারী যোগ করুন"
        subtitle={addUserSchool?.name}
        footer={(
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={() => setAddUserSchool(null)}>বাতিল</button>
            <button
              type="button"
              className="btn-primary"
              disabled={busy || !addUserUid}
              onClick={async () => {
                const entry = users.find((u) => u.uid === addUserUid);
                const result = await act(
                  addUserToSchool(addUserSchool, entry, addUserAsAdmin, actor),
                  'ব্যবহারকারী যোগ করা হয়েছে।',
                );
                if (result?.ok !== false) setAddUserSchool(null);
              }}
            >
              যোগ করুন
            </button>
          </div>
        )}
      >
        <div className="space-y-2">
          <p className="text-sm leading-7 text-slate-600 dark:text-slate-300">
            অ্যাকাউন্টটি আগে থেকে নিবন্ধিত থাকতেই হবে — এখানে নতুন অ্যাকাউন্ট তৈরি হয় না।
            বিদ্যালয়ে কোনো ব্যবহারকারী না থাকলে এখান থেকে স্কুল অ্যাডমিন বসানো যায়।
          </p>
          <select className="input-base" value={addUserUid} onChange={(e) => setAddUserUid(e.target.value)} aria-label="ব্যবহারকারী">
            <option value="">ব্যবহারকারী বেছে নিন</option>
            {searchUsers(users, '').map((entry) => (
              <option key={entry.uid} value={entry.uid}>
                {entry.name || 'নামহীন'}{entry.email ? ` (${entry.email})` : ''}
              </option>
            ))}
          </select>
          <select className="input-base" value={addUserAsAdmin ? 'admin' : 'teacher'} onChange={(e) => setAddUserAsAdmin(e.target.value === 'admin')} aria-label="ভূমিকা">
            <option value="admin">স্কুল অ্যাডমিন</option>
            <option value="teacher">শিক্ষক</option>
          </select>
        </div>
      </Modal>
    </div>
  );
}
