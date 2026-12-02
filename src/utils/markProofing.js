/**
 * নম্বরের ঘরের প্রুফিং রং (মেইন গ্রিড + প্রোফাইলের এন্ট্রি — দুটোতেই একই নিয়ম)।
 *
 * নিয়ম (পাস মার্ক কখনো হার্ড-কোড নয় — কনফিগের passMark থেকে আসে):
 *  1. ভুল নম্বর (সীমার বাইরে) — গাঢ় লাল, বর্ডারসহ।
 *  2. বিষয়ে ফেল (মোট পাস মার্কের নিচে) — হালকা লাল।
 *  3. একক কম্পোনেন্ট পাস মার্কের ৩৩%-এর নিচে (নিজের পূর্ণমানের হিসাবে) — হালকা হলুদ।
 *  4. গোল্ডেন (বিষয়ের শতাংশ goldenMark-এর উপরে) — হালকা সবুজ।
 *
 * অগ্রাধিকার: ভুল > ফেল-লাল > হলুদ > গোল্ডেন। ফাঁকা ঘরে কোনো রং নেই।
 */

/**
 * @param {{ entry: object|null, numeric: number|null, fieldMax: number,
 *   passMark: number, goldenMark: number, invalid: boolean }} args
 * `entry` — `subjectTermEntry`-এর ফল (hasAnyMark / isPass / percent)।
 */
export function proofTone({ entry, numeric, fieldMax, passMark, goldenMark, invalid }) {
  if (invalid) {
    return 'border-rose-600 bg-rose-100 text-rose-800 ring-1 ring-rose-500/50 dark:border-rose-400 dark:bg-rose-950/60 dark:text-rose-200';
  }
  if (numeric === null || !entry?.hasAnyMark) return '';
  if (!entry.isPass) {
    return 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-200';
  }
  const threshold = (Number(passMark) / 100) * Number(fieldMax);
  if (Number.isFinite(numeric) && numeric >= 0 && numeric < threshold) {
    return 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200';
  }
  if (entry.percent >= goldenMark) {
    return 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-200';
  }
  return '';
}

export default proofTone;
