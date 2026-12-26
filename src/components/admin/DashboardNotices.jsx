import { useEffect, useState } from 'react';
import { ExternalLink, Megaphone } from 'lucide-react';
import { subscribeDashboardNotices } from '../../services/database/adminService.js';

/**
 * DashboardNotices — প্ল্যাটফর্ম মালিকের বার্তা, সব বিদ্যালয়ের ড্যাশবোর্ডে।
 * অ্যাডমিন প্যানেলের 'ড্যাশবোর্ড বার্তা' ট্যাব থেকে যোগ/সম্পাদনা/মোছা হয়;
 * এখানে শুধু সক্রিয় বার্তাগুলো হালকা কার্ডে দেখায়। বার্তা না থাকলে
 * কিছুই রেন্ডার হয় না (ড্যাশবোর্ডে ফাঁকা জায়গা পড়ে থাকে না)।
 */
export default function DashboardNotices({ className = '' }) {
  const [notices, setNotices] = useState([]);

  useEffect(() => subscribeDashboardNotices(setNotices, { activeOnly: true }), []);

  if (!notices.length) return null;

  return (
    <section className={`space-y-3 ${className}`} aria-label="ঘোষণা">
      {notices.map((notice) => {
        const link = String(notice.link || '').trim();
        const external = /^https?:\/\//i.test(link);
        return (
          <article
            key={notice.id}
            className="rounded-2xl border border-brand-100 bg-gradient-to-r from-brand-50 to-white p-4 shadow-sm dark:border-brand-900/40 dark:from-brand-950/40 dark:to-slate-900"
          >
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-700 text-white">
                <Megaphone size={16} aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                {notice.title ? (
                  <h3 className="text-sm font-extrabold text-slate-800 dark:text-slate-100">{notice.title}</h3>
                ) : null}
                {notice.body ? (
                  <p className="mt-0.5 whitespace-pre-line text-sm leading-6 text-slate-600 dark:text-slate-300">
                    {notice.body}
                  </p>
                ) : null}
                {link ? (
                  <a
                    href={link}
                    {...(external ? { target: '_blank', rel: 'noreferrer' } : {})}
                    className="mt-1.5 inline-flex items-center gap-1 text-xs font-bold text-brand-700 hover:underline dark:text-brand-300"
                  >
                    বিস্তারিত দেখুন <ExternalLink size={11} aria-hidden="true" />
                  </a>
                ) : null}
              </div>
            </div>
          </article>
        );
      })}
    </section>
  );
}
