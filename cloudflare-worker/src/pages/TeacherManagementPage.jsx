import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Check,
  Loader2,
  RotateCcw,
  Search,
  ShieldCheck,
  ShieldOff,
  ShieldAlert,
  UserRoundX,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { MEMBER_STATUS } from '../utils/constants.js';
import { toBanglaNumber, formatBanglaDate } from '../utils/banglaNumberFormatter.js';
import {
  removeMember,
  restoreMember,
  setMemberApprover,
  setMemberStatus,
  subscribeMembers,
} from '../services/database/index.js';
import { setTeacherSchoolAdmin } from '../services/database/memberService.js';
import OwnerBadge from '../components/admin/OwnerBadge.jsx';
import { isFullAdminMember } from '../utils/adminTier.js';
import { Card, CardHeader, EmptyState } from '../components/ui/Primitives.jsx';
import { useToast } from '../components/ui/Toast.jsx';
import { clsx } from '../utils/clsx.js';

const asList = (record) => Object.values(record || {}).filter((member) => member?.uid);

// ভূমিকার ব্যাজ নেই — শুধু ফাউন্ডারের নামেই "ফাউন্ডার" ব্যাজ
// (OwnerBadge)। বিদ্যালয়ের ভেতরে ভূমিকা দুটোই: স্কুল অ্যাডমিন / শিক্ষক
// (সাধারণ লেখায় দেখায়)। সুপার অ্যাডমিন/সুপার কো-অ্যাডমিন ওয়েবসাইট-স্তরের
// ভূমিকা — তা শুধু অ্যাডমিন প্যানেল থেকে বদলায়।

function MemberMeta({ member }) {
  const approverLabel = member.approvedByName || member.approvedBy || '';
  return (
    <div className="min-w-0">
      <p className="flex flex-wrap items-center gap-1.5 text-sm font-bold text-slate-900">
        <Link to={`/teachers/${member.uid}`} className="truncate hover:text-brand-700 hover:underline" title="বিস্তারিত দেখুন">
          {member.name || 'নামহীন শিক্ষক'}
        </Link>
        <OwnerBadge uid={member.uid} showSelf />
      </p>
      <p className="mt-0.5 truncate text-[11px] text-slate-500">
        {member.designation || 'শিক্ষক'} · {isFullAdminMember(member) ? 'স্কুল অ্যাডমিন' : 'শিক্ষক'} · {member.email || member.phone || member.uid}
      </p>
      {member.createdAt ? (
        <p className="text-[10px] text-slate-400">আবেদন: {formatBanglaDate(member.createdAt)}</p>
      ) : null}
      {member.status === MEMBER_STATUS.APPROVED && (approverLabel || member.approvedAt) ? (
        <p className="text-[10px] text-emerald-700">
          অনুমোদন করেছেন: {approverLabel || '—'}
          {member.approvedAt ? ` (${formatBanglaDate(member.approvedAt)})` : ''}
        </p>
      ) : null}
    </div>
  );
}

export default function TeacherManagementPage() {
  const { user, canApproveTeachers, isPlatformAdmin, isSuperAdmin, isSuperCoAdmin, isOwnerViewing } = useAuth();
  const toast = useToast();
  const [members, setMembers] = useState({});
  const [busyId, setBusyId] = useState('');
  const [notice, setNotice] = useState(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!user?.schoolId) return undefined;
    return subscribeMembers(user.schoolId, setMembers);
  }, [user?.schoolId]);

  const matchesQuery = (member) => {
    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    const haystack = [member.name, member.designation, member.email, member.phone, member.uid]
      .filter(Boolean).join(' ').toLowerCase();
    return haystack.includes(needle);
  };

  const { pending, approved, rejected } = useMemo(() => {
    const all = asList(members).filter((member) => member.uid !== user?.uid).filter(matchesQuery);
    return {
      pending: all.filter((member) => member.status === MEMBER_STATUS.PENDING),
      approved: all
        .filter((member) => member.status === MEMBER_STATUS.APPROVED)
        .sort((a, b) => Number(Boolean(b.isFounder)) - Number(Boolean(a.isFounder))),
      rejected: all.filter((member) => member.status === MEMBER_STATUS.REJECTED),
    };
  }, [members, user?.uid, query]);

  const roster = useMemo(
    () => [
      ...approved,
      ...(user?.uid
        ? [{
            uid: user.uid,
            name: user.name,
            designation: user.designation,
            email: user.email,
            isFounder: Boolean(user.isFounder),
            isAdmin: Boolean(user.isAdmin),
            canApprove: Boolean(user.canApprove),
            status: MEMBER_STATUS.APPROVED,
            isSelf: true,
          }]
        : []),
    ],
    [approved, user],
  );

  const canDelegateAdmin = Boolean(isPlatformAdmin || isOwnerViewing || isFullAdminMember(user));

  const act = async (member, action, value) => {
    if (!user?.schoolId || busyId) return;
    setBusyId(member.uid);
    setNotice(null);
    let result = { synced: false };
    if (action === 'status') result = await setMemberStatus(user.schoolId, member.uid, value, user);
    else if (action === 'approver') result = await setMemberApprover(user.schoolId, member.uid, value, user);
    else if (action === 'admin') {
      // স্কুল অ্যাডমিন বানানো/সরানো — boolean (true = স্কুল অ্যাডমিন)।
      const actor = {
        ...(user ?? {}),
        isSuperAdmin: Boolean(isSuperAdmin),
        isSuperCoAdmin: Boolean(isSuperCoAdmin),
        isPlatformAdmin: Boolean(isPlatformAdmin),
        isOwnerViewing: Boolean(isOwnerViewing),
      };
      const adminResult = await setTeacherSchoolAdmin(user.schoolId, member.uid, Boolean(value), actor);
      result = { synced: Boolean(adminResult?.ok ?? adminResult?.synced), reason: adminResult?.reason || '' };
    }
    else if (action === 'remove') result = await removeMember(user.schoolId, member.uid, user);
    else if (action === 'restore') result = await restoreMember(user.schoolId, member.uid, user);
    setBusyId('');
    setNotice({
      ok: Boolean(result?.synced),
      text: result?.synced
        ? action === 'remove'
          ? 'শিক্ষককে এই বিদ্যালয় থেকে সরানো হয়েছে।'
          : action === 'restore'
            ? 'শিক্ষককে ফিরিয়ে আনা হয়েছে — আবার অনুমোদনের জন্য অপেক্ষমাণ তালিকায় যাবে।'
            : 'পরিবর্তন সংরক্ষণ হয়েছে।'
        : (result?.reason === 'sole-admin'
          ? 'এই বিদ্যালয়ের একমাত্র স্কুল অ্যাডমিন — আগে আরেকজনকে স্কুল অ্যাডমিন করুন, তারপর ভূমিকা সরানো যাবে।'
          : result?.reason === 'founder' || result?.reason === 'founder-protected'
            ? 'বিদ্যালয়ের প্রতিষ্ঠাতার ভূমিকা এভাবে সরানো যায় না।'
            : result?.reason === 'no-permission'
              ? 'এই কাজের অনুমতি নেই।'
              : 'পরিবর্তন সংরক্ষণ করা যায়নি; অনুমতি ও সংযোগ যাচাই করে আবার চেষ্টা করুন।'),
    });
    if (result?.synced) toast.success('সংরক্ষণ হয়েছে');
    else toast.error('সংরক্ষণ করা যায়নি — আবার চেষ্টা করুন');
  };

  const confirmRemove = (member) => {
    const label = member.name || 'এই শিক্ষক';
    if (typeof window !== 'undefined' && !window.confirm(`${label}-কে এই বিদ্যালয়ের তালিকা থেকে সরিয়ে দেবেন?`)) return;
    act(member, 'remove');
  };

  if (!canApproveTeachers) {
    return (
      <Card>
        <EmptyState
          icon={ShieldAlert}
          title="এই প্যানেল দেখার অনুমতি নেই"
          message="শিক্ষক অনুমোদন ও ক্ষমতা ব্যবস্থাপনা শুধু স্কুল অ্যাডমিন বা অনুমোদন-ক্ষমতাধারী শিক্ষকের জন্য প্রযোজ্য।"
        />
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold">শিক্ষক ম্যানেজমেন্ট</h1>
          <p className="mt-1 text-sm text-slate-500">
            শিক্ষক আবেদন অনুমোদন/বাতিল, স্কুল অ্যাডমিন ভূমিকা প্রদান এবং সদস্য অপসারণ করুন।
          </p>
        </div>
        <div className="relative">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="নাম, পদবি বা মোবাইল দিয়ে খুঁজুন…"
            className="w-64 rounded-full border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm dark:border-slate-700 dark:bg-slate-800"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
          <span className="badge bg-rose-100 text-rose-700">অপেক্ষমাণ {toBanglaNumber(pending.length)}</span>
          <span className="badge bg-emerald-100 text-emerald-800">অনুমোদিত {toBanglaNumber(roster.length)}</span>
          <span className="badge bg-slate-100 text-slate-700">বাতিল {toBanglaNumber(rejected.length)}</span>
        </div>
      </header>

      {notice ? (
        <p
          role="status"
          className={clsx(
            'rounded-lg p-3 text-sm',
            notice.ok
              ? 'bg-brand-50 text-brand-800 dark:bg-brand-900/30 dark:text-brand-200'
              : 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300',
          )}
        >
          {notice.text}
        </p>
      ) : null}

      <Card>
        <CardHeader
          title="অপেক্ষমাণ আবেদন (Pending Requests)"
          subtitle={`${toBanglaNumber(pending.length)}টি আবেদন`}
        />
        {pending.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-500">কোনো অপেক্ষমাণ আবেদন নেই।</p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {pending.map((member) => {
              const busy = busyId === member.uid;
              return (
                <li key={member.uid} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <MemberMeta member={member} />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="btn-emerald btn-sm"
                      disabled={busy}
                      onClick={() => act(member, 'status', MEMBER_STATUS.APPROVED)}
                    >
                      {busy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} অনুমোদন দিন
                    </button>
                    <button
                      type="button"
                      className="btn-danger btn-sm"
                      disabled={busy}
                      onClick={() => act(member, 'status', MEMBER_STATUS.REJECTED)}
                    >
                      <X size={14} /> বাতিল করুন
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card>
        <CardHeader
          title="অনুমোদিত শিক্ষক ও ক্ষমতা প্রদান (Approved Teachers & Delegation)"
          subtitle={`${toBanglaNumber(roster.length)} জন অনুমোদিত সদস্য`}
        />
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {roster.map((member) => {
            const busy = busyId === member.uid;
            const locked = member.isFounder || member.isSelf;
            return (
              <li key={member.uid} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <MemberMeta member={member} />
                {locked ? (
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
                    <ShieldCheck size={13} className="text-amber-500" />
                    {member.isSelf ? 'আপনার নিজের অ্যাকাউন্ট' : 'প্রতিষ্ঠাতা ক্ষমতা সুরক্ষিত'}
                  </span>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      className={member.canApprove ? 'btn-secondary btn-sm' : 'btn-primary btn-sm'}
                      onClick={() => act(member, 'approver', !member.canApprove)}
                      title="শিক্ষক আবেদন অনুমোদনের ক্ষমতা"
                    >
                      {member.canApprove ? <ShieldOff size={14} /> : <ShieldCheck size={14} />}
                      {member.canApprove ? 'অনুমোদন ক্ষমতা সরান' : 'অনুমোদন ক্ষমতা দিন'}
                    </button>
                    <button
                      type="button"
                      disabled={busy || !canDelegateAdmin || isFullAdminMember(member)}
                      className="btn-secondary btn-sm"
                      onClick={() => act(member, 'admin', true)}
                      title="স্কুল অ্যাডমিন বানান — অনুমোদন, প্রোফাইল ও উত্তরণসহ সব ক্ষমতা"
                    >
                      <ShieldCheck size={14} /> স্কুল অ্যাডমিন বানান
                    </button>
                    {member.isAdmin ? (
                      <button
                        type="button"
                        disabled={busy || !canDelegateAdmin}
                        className="btn-secondary btn-sm"
                        onClick={() => act(member, 'admin', false)}
                        title="স্কুল অ্যাডমিন ভূমিকা সরিয়ে সাধারণ শিক্ষক করুন"
                      >
                        <ShieldOff size={14} /> ভূমিকা সরান
                      </button>
                    ) : null}
                    <button
                      type="button"
                      disabled={busy}
                      className="btn-danger btn-sm"
                      onClick={() => confirmRemove(member)}
                      title="বিদ্যালয়ের সদস্য তালিকা থেকে সরান"
                    >
                      {busy ? <Loader2 size={14} className="animate-spin" /> : <UserRoundX size={14} />}
                      সরিয়ে ফেলুন
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </Card>

      {rejected.length > 0 ? (
        <Card>
          <CardHeader
            title="বাতিলকৃত আবেদন (Rejected Requests)"
            subtitle={`${toBanglaNumber(rejected.length)}টি আবেদন`}
          />
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {rejected.map((member) => {
              const busy = busyId === member.uid;
              return (
                <li key={member.uid} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <MemberMeta member={member} />
                  <div className="flex flex-wrap gap-2">
                    {member.isDeleted === true ? (
                      <button
                        type="button"
                        className="btn-emerald btn-sm"
                        disabled={busy}
                        onClick={() => act(member, 'restore')}
                        title="সরানো শিক্ষককে আবার আবেদন হিসেবে ফিরিয়ে আনুন — অ্যাকাউন্ট আগেরটাই থাকবে"
                      >
                        {busy ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />} ফিরিয়ে আনুন
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn-emerald btn-sm"
                        disabled={busy}
                        onClick={() => act(member, 'status', MEMBER_STATUS.APPROVED)}
                      >
                        {busy ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />} পুনরায় অনুমোদন
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() => confirmRemove(member)}
                    >
                      <UserRoundX size={14} /> সরিয়ে ফেলুন
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}