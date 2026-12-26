import { useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Crown, LogOut } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import { useSchoolData } from '../../context/SchoolDataContext.jsx';
import { academicYearOf, fullAddress, schoolDisplayName } from '../../utils/schoolProfile.js';
import { lockedViewClass, yearLockBannerText } from '../../services/database/promotionService.js';
import Sidebar from './Sidebar.jsx';
import Topbar from './Topbar.jsx';

/**
 * AppLayout — the authenticated shell (sidebar + topbar + routed content).
 * Print rules hide sidebar/topbar so only `.print-sheet` reaches paper.
 */
/**
 * Page titles, exactly as the sidebar labels them (Sidebar.jsx `NAV_ITEMS`).
 * The header used to say "ড্যাশবোর্ড" on every page because AppLayout never
 * received a title and Topbar falls back to it. An explicit `title` prop still
 * wins (per-page override); otherwise the route decides; 'ড্যাশবোর্ড' remains
 * only as the last-resort fallback for an unknown path.
 */
const ROUTE_TITLES = Object.freeze({
  '/dashboard': 'ড্যাশবোর্ড',
  '/students': 'শিক্ষার্থী',
  '/results': 'রেজাল্ট',
  '/sms': 'এসএমএস',
  '/student-activity': 'শিক্ষার্থীর অ্যাক্টিভিটি',
  '/attendance': 'উপস্থিতি',
  '/documents': 'ডকুমেন্টস',
  '/suggestions/manage': 'সাজেশন',
  '/admin': 'অ্যাডমিন প্যানেল',
  '/my-profile': 'আমার প্রোফাইল',
  '/my-result': 'আমার ফলাফল',
  '/schools': 'স্কুল ডিরেক্টরি',
  '/school-profile': 'বিদ্যালয় প্রোফাইল',
  '/teacher-management': 'শিক্ষক ম্যানেজমেন্ট',
  '/settings': 'সেটিংস',
});

export default function AppLayout({ title, subtitle }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const { isOwnerViewing, ownerSchool, exitOwnerSchool, isSuperAdmin } = useAuth();
  const { schoolProfile, isReadOnly, isViewYearComplete, viewYear, activeYear, setViewYear } = useSchoolData();
  const pageTitle = title ?? ROUTE_TITLES[location.pathname]
    ?? (location.pathname.startsWith('/teachers/') ? 'শিক্ষকের বিস্তারিত' : 'ড্যাশবোর্ড');

  return (
    <div className={`app-shell ${lockedViewClass(isReadOnly)}`}>
      <Sidebar mobileOpen={mobileOpen} onNavigate={() => setMobileOpen(false)} />

      <div className="flex min-h-screen w-full min-w-0 flex-col">
        <Topbar
          onMenuClick={() => setMobileOpen((prev) => !prev)}
          title={pageTitle}
          subtitle={subtitle}
        />
        {isOwnerViewing && location.pathname !== '/admin' ? (
          <div
            role="status"
            className="flex flex-wrap items-center justify-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-center text-xs font-bold text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-100"
          >
            <span className="inline-flex items-center gap-1.5">
              <Crown size={13} strokeWidth={2.5} aria-hidden="true" />
              {isSuperAdmin ? 'সুপার অ্যাডমিন' : 'সুপার কো-অ্যাডমিন'} হিসেবে দেখছেন: {ownerSchool?.name || ownerSchool?.schoolName || ownerSchool?.schoolId || ''}
            </span>
            <button
              type="button"
              onClick={() => { exitOwnerSchool(); navigate('/admin'); }}
              className="inline-flex items-center gap-1 rounded-lg bg-amber-700 px-2.5 py-1 text-[11px] font-bold text-white transition hover:bg-amber-800"
            >
              <LogOut size={11} aria-hidden="true" />
              বেরিয়ে অ্যাডমিন প্যানেলে ফিরুন
            </button>
          </div>
        ) : null}
        {isReadOnly ? (
          <div
            role="status"
            className="flex flex-wrap items-center justify-center gap-2 border-b border-slate-300 bg-white px-4 py-2 text-center text-xs font-bold text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          >
            <span>
              {yearLockBannerText({ year: viewYear, isComplete: isViewYearComplete })}
            </span>
            <button
              type="button"
              onClick={() => setViewYear(activeYear)}
              className="rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] font-bold text-white transition hover:bg-slate-700 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-200"
            >
              সক্রিয় সালে ({activeYear}) ফিরুন
            </button>
          </div>
        ) : null}
        <main
          key={location.pathname}
          className="min-w-0 flex-1 px-4 py-5 sm:px-6 sm:py-6"
        >
          <Outlet />
        </main>
        <footer className="app-footer border-t border-slate-200 bg-white px-4 py-3 text-center text-[11px] text-slate-400 sm:px-6">
          {schoolDisplayName(schoolProfile)}{fullAddress(schoolProfile) ? ` · ${fullAddress(schoolProfile)}` : ''} · শিক্ষাবর্ষ {academicYearOf(schoolProfile)} · ডিজিটাল রেজাল্ট সিস্টেম
        </footer>
      </div>
    </div>
  );
}
