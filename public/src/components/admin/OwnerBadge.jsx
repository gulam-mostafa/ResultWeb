import { Crown } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import { clsx } from '../../utils/clsx.js';
import { isOwnAccount, platformRoleLabelText } from '../../utils/adminTier.js';

/**
 * OwnerBadge — নামের পাশের ছোট পিলগুলো:
 *
 * ১. "ফাউন্ডার" ব্যাজ (অ্যাম্বার, মুকুটসহ) — শুধু ফাউন্ডারের নামে
 *    (`platformOwnerBadges/{uid}`, AuthContext-এর `platformOwnerUids`)।
 *    নিয়োগপ্রাপ্ত সুপার অ্যাডমিন/সুপার কো-অ্যাডমিন কিংবা কোনো
 *    বিদ্যালয়ের প্রতিষ্ঠাতা — কারো নামেই এই ব্যাজ বসে না।
 * ২. সবুজ রোল-লেবেল — সুপার অ্যাডমিন হলে 'সুপার অ্যাডমিন', সুপার
 *    কো-অ্যাডমিন হলে 'সুপার কো-অ্যাডমিন' (`platformRoleLabels/{uid}`)।
 *    ফাউন্ডারের নামে ফাউন্ডার ব্যাজের পাশাপাশি সবুজ 'সুপার অ্যাডমিন'
 *    লেবেলও বসে। সাধারণ স্কুল অ্যাডমিন/শিক্ষকের কোনো লেবেল নেই।
 * ৩. 'আপনি' পিল (হালকা বেগুনি) — শুধু `showSelf` দিলে, আর
 *    অ্যাকাউন্টটি সাইন-ইন করা ব্যবহারকারীর নিজের হলেই। তালিকায়
 *    (অ্যাডমিন প্যানেলের ব্যবহারকারী, শিক্ষক তালিকা) নিজের নামটা
 *    এক নজরে চেনার জন্য; তিনটি পিল একসঙ্গেও বসতে পারে।
 *
 * ব্যবহার: `<OwnerBadge uid={member.uid} showSelf />`
 * (বা `member={member}`)।
 */
export default function OwnerBadge({ uid, member, className, showSelf = false }) {
  const { platformOwnerUids, platformRoleLabels, user, homeUser } = useAuth();
  const targetUid = String(uid ?? member?.uid ?? member?.id ?? '').trim();
  if (!targetUid) return null;
  const isFounder = Array.isArray(platformOwnerUids) && platformOwnerUids.includes(targetUid);
  const roleText = platformRoleLabelText(platformRoleLabels?.[targetUid]);
  const isSelf = showSelf && isOwnAccount(targetUid, homeUser?.uid ?? user?.uid);
  if (!isFounder && !roleText && !isSelf) return null;
  return (
    <>
      {isFounder ? (
        <span
          className={clsx(
            'badge shrink-0 bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
            className,
          )}
          title="ফাউন্ডার — ওয়েবসাইটের সুপার অ্যাডমিন"
        >
          <Crown size={11} strokeWidth={2.5} aria-hidden="true" />
          ফাউন্ডার
        </span>
      ) : null}
      {roleText ? (
        <span
          className="badge shrink-0 border border-green-300 bg-green-50 text-green-700 dark:border-green-700 dark:bg-green-900/30 dark:text-green-300"
          title={`${roleText} — ওয়েবসাইটের ভূমিকা`}
        >
          {roleText}
        </span>
      ) : null}
      {isSelf ? (
        <span
          className="badge shrink-0 border border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-700 dark:bg-violet-900/30 dark:text-violet-300"
          title="এটি আপনার নিজের অ্যাকাউন্ট"
        >
          আপনি
        </span>
      ) : null}
    </>
  );
}
