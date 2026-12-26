/**
 * ভূমিকা-সহায়ক (role helpers) — দুই আলাদা স্তর:
 *
 * ১. ওয়েবসাইট-স্তর (পুরো প্ল্যাটফর্ম):
 *    - সুপার অ্যাডমিন (Super Admin): `platformAdmins/{uid} === true`
 *      অথবা `users/{uid}`-এর role `'super_admin'`। ওয়েবসাইটের মালিক-স্তর;
 *      অন্য সুপার অ্যাডমিন ও সুপার কো-অ্যাডমিন নিয়োগ/অপসারণ, কেন্দ্রীয়
 *      SMS সেটিংস/টপ-আপ — সবই পারেন।
 *    - সুপার কো-অ্যাডমিন (Super Co-Admin): `platformCoAdmins/{uid} === true`।
 *      সহ-মালিক — অ্যাডমিন প্যানেলের প্রায় সব কাজ পারেন, কিন্তু সুপার
 *      অ্যাডমিন/সুপার কো-অ্যাডমিন নিয়োগ-অপসারণ, কেন্দ্রীয় SMS
 *      সেটিংস/টপ-আপ এবং ফাউন্ডারকে সরানো পারেন না।
 *    - দুটোই থাকলে সুপার অ্যাডমিনই প্রাধান্য পায়।
 *    - "ফাউন্ডার" ব্যাজ শুধু একজনের নামের পাশেই বসে
 *      (`platformOwnerBadges/{uid}`)।
 *    - নামের পাশে সবুজ রোল-লেবেল (`platformRoleLabels/{uid}` =
 *      'super_admin' | 'super_co_admin') সুপার অ্যাডমিন ও সুপার
 *      কো-অ্যাডমিন দুজনেরই থাকে; ফাউন্ডারের নামে ফাউন্ডার ব্যাজের
 *      পাশাপাশি সবুজ 'সুপার অ্যাডমিন' লেবেলও বসে। সাধারণ স্কুল
 *      অ্যাডমিন/শিক্ষকের কোনো লেবেল নেই।
 *
 * ২. বিদ্যালয়-স্তর (আগের নিয়মই, কোনো স্তরভেদ নেই):
 *    - স্কুল অ্যাডমিন: বিদ্যালয় প্রথম খোলা ব্যক্তি স্বয়ংক্রিয়ভাবে অ্যাডমিন
 *      (`isFounder` / `isAdmin` / `canApprove` পতাকা); তিনিই অন্যদের
 *      অনুমোদন/অ্যাডমিন করেন।
 *    - সাধারণ শিক্ষক: অনুমোদিত সদস্য।
 *    - পুরনো `adminLevel` ফিল্ড আর লেখা হয় না; কোথাও থাকলেও উপেক্ষা করা হয়।
 */

/**
 * সুপার কো-অ্যাডমিনকে দেখানো বাংলা ব্যাখ্যা — যেসব কাজ শুধু সুপার
 * অ্যাডমিনই পারেন, সেখানে নিষ্ক্রিয় বোতাম/নোটিশে এই লেখাটাই বসবে।
 */
export const SUPER_CO_ADMIN_HINT =
  'আপনি সুপার কো-অ্যাডমিন — অ্যাডমিন প্যানেলের প্রায় সব কাজই করতে পারবেন, '
  + 'কিন্তু সুপার অ্যাডমিন/সুপার কো-অ্যাডমিন নিয়োগ বা অপসারণ এবং কেন্দ্রীয় '
  + 'SMS সেটিংস/টপ-আপ শুধু সুপার অ্যাডমিনই করতে পারেন।';

/**
 * ওয়েবসাইট-স্তরের ভূমিকার বাংলা নাম, না থাকলে null।
 * ফাউন্ডার + সুপার অ্যাডমিন হলে দুটোই ('ফাউন্ডার · সুপার অ্যাডমিন');
 * শুধু ফাউন্ডার ব্যাজ হলে 'ফাউন্ডার'; তারপর সুপার অ্যাডমিন; তারপর
 * সুপার কো-অ্যাডমিন (দুটোই থাকলে সুপার অ্যাডমিন জেতে)।
 */
export function websiteRoleLabel({ isSuperAdmin, isSuperCoAdmin, isFounderBadge } = {}) {
  if (isFounderBadge && isSuperAdmin) return 'ফাউন্ডার · সুপার অ্যাডমিন';
  if (isFounderBadge) return 'ফাউন্ডার';
  if (isSuperAdmin) return 'সুপার অ্যাডমিন';
  if (isSuperCoAdmin) return 'সুপার কো-অ্যাডমিন';
  return null;
}

/**
 * `platformRoleLabels/{uid}`-এর মান → নামের পাশের সবুজ লেবেলের লেখা।
 * অজানা/খালি মান হলে null (কোনো লেবেল বসবে না)।
 */
export function platformRoleLabelText(label) {
  if (label === 'super_admin') return 'সুপার অ্যাডমিন';
  if (label === 'super_co_admin') return 'সুপার কো-অ্যাডমিন';
  return null;
}

/** তালিকার এই অ্যাকাউন্টটি সাইন-ইন করা ব্যবহারকারীর নিজের কি না ('আপনি' পিল)। */
export function isOwnAccount(uid, currentUid) {
  const target = String(uid ?? '').trim();
  const current = String(currentUid ?? '').trim();
  return Boolean(target && current && target === current);
}

/**
 * বিদ্যালয়ের পূর্ণ অ্যাডমিন কি না — প্রতিষ্ঠাতা (`isFounder`), নিয়োগপ্রাপ্ত
 * অ্যাডমিন (`isAdmin`) অথবা অনুমোদনকারী (`canApprove`)। পুরনো
 * `adminLevel` ফিল্ড সম্পূর্ণ উপেক্ষা করা হয়।
 */
export function isFullAdminMember(member) {
  if (!member || typeof member !== 'object') return false;
  return Boolean(member.isFounder || member.isAdmin || member.canApprove);
}

/**
 * বিদ্যালয়ের সেটিংস/প্রোফাইল সম্পাদনা ও বার্ষিক উত্তরণের সাধারণ নিয়ম
 * (স্তরভেদের আগের আচরণই):
 * - সুপার অ্যাডমিন / সুপার কো-অ্যাডমিন (`isPlatformAdmin` উপনাম): হ্যাঁ
 * - স্কুল অ্যাডমিন ও সাধারণ অনুমোদিত শিক্ষক: হ্যাঁ — কারো বিদ্যমান
 *   অধিকার কেড়ে নেওয়া হয় না।
 * - অপেক্ষমাণ/বাতিল/অজানা: না
 */
function canDoAdminOnlyWork(user, isPlatformAdmin) {
  if (isPlatformAdmin || user?.isPlatformAdmin) return true;
  if (!user) return false;
  if (user.role === 'super_admin' || user.isSuperAdmin || user.isSuperCoAdmin) return true;
  if (user.isOwnerViewing) return true;
  if (user.status && user.status !== 'approved') return false;
  if (user.role && user.role !== 'school_admin') return false;
  // স্কুল অ্যাডমিন ও সাধারণ অনুমোদিত শিক্ষক — দুজনেই আগের মতো পারবেন।
  return user.status === 'approved' || isFullAdminMember(user);
}

/** বিদ্যালয়ের প্রোফাইল/সেটিংস সম্পাদনা করা যাবে কি না। */
export function canManageSchoolSettings(user, isPlatformAdmin = false) {
  return canDoAdminOnlyWork(user, isPlatformAdmin);
}

/** বার্ষিক উত্তরণ / লক / আনলক চালানো যাবে কি না। */
export function canRunPromotion(user, isPlatformAdmin = false) {
  return canDoAdminOnlyWork(user, isPlatformAdmin);
}
