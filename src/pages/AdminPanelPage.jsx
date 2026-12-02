import { Link } from 'react-router-dom';
import { ArrowRight, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { Card, EmptyState } from '../components/ui/Primitives.jsx';

/**
 * AdminPanelPage — সাইডবারের অ্যাডমিন প্যানেল (সিস্টেমের পুরো কন্ট্রোলার)।
 *
 * আপাতত শুধু খোলস: পেজ আছে, রুট আছে, ঢুকতে পারে শুধু অ্যাডমিন
 * (সুপার অ্যাডমিন ও প্রতিষ্ঠাতা অ্যাডমিন)। ভেতরের কাজগুলো পরে যোগ হবে —
 * এখন এখানে কিছুই নিয়ন্ত্রণ করা যায় না, শুধু এই বার্তাটাই দেখাবে।
 */
export default function AdminPanelPage() {
  const { canAccessAdminPanel } = useAuth() || {};

  if (!canAccessAdminPanel) {
    return (
      <Card>
        <EmptyState
          icon={ShieldCheck}
          title="এই প্যানেল শুধু অ্যাডমিনের জন্য"
          message="অ্যাডমিন প্যানেল শুধু সুপার অ্যাডমিন ও প্রতিষ্ঠাতা অ্যাডমিন ব্যবহার করতে পারবেন।"
        />
      </Card>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <header>
        <h1 className="flex items-center gap-2 text-xl font-extrabold">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-700 text-white">
            <ShieldCheck size={18} aria-hidden="true" />
          </span>
          অ্যাডমিন প্যানেল
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          পুরো সিস্টেমের নিয়ন্ত্রণ — এক জায়গা থেকে।
        </p>
      </header>
      <Card>
        <p className="p-4 text-sm leading-7 text-slate-600 dark:text-slate-300">
          অ্যাডমিন প্যানেলের ভেতরের কাজগুলো পরে যোগ করা হবে। আপাতত এখানে কিছুই
          নিয়ন্ত্রণ করা যায় না — শিক্ষক, বিদ্যালয় ও সিস্টেমের বড় কাজগুলো
          এখান থেকেই পরিচালিত হবে।
        </p>
        <div className="px-4 pb-4">
          <Link to="/dashboard" className="inline-flex items-center gap-1 text-xs font-bold text-brand-700 hover:underline">
            ড্যাশবোর্ডে ফিরুন <ArrowRight size={12} />
          </Link>
        </div>
      </Card>
    </div>
  );
}
