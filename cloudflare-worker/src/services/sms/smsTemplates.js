/**
 * smsTemplates — রেজাল্ট SMS-এর টেমপ্লেট (স্কুল অনুযায়ী কাস্টমাইজ হয়)।
 *
 * প্লেসহোল্ডার (মেসেজে বসে যায়):
 *   {studentName} {className} {roll} {total} {gpa} {grade} {merit}
 *   {termName} {schoolName}
 * সংখ্যা বাংলায় দেখায় (৪.৫০, ৫৬৪, ৩) — অভিভাবকের ফোনে বাংলা মেসেজ যায়।
 */
import { toBanglaNumber } from '../../utils/banglaNumberFormatter.js';

export const TEMPLATE_PLACEHOLDERS = Object.freeze([
  { key: 'studentName', label: 'শিক্ষার্থীর নাম', example: 'রহিম উদ্দিন' },
  { key: 'className', label: 'শ্রেণি', example: '৫ম শ্রেণি' },
  { key: 'roll', label: 'রোল', example: '৩' },
  { key: 'total', label: 'মোট নম্বর', example: '৫৬৪' },
  { key: 'gpa', label: 'GPA', example: '৪.৫০' },
  { key: 'grade', label: 'গ্রেড', example: 'A' },
  { key: 'merit', label: 'মেধাক্রম', example: '৩' },
  { key: 'termName', label: 'প্রান্তিক', example: '১ম প্রান্তিক' },
  { key: 'schoolName', label: 'বিদ্যালয়ের নাম', example: 'আলিমপাড়া সপ্রাবি' },
]);

/** ডিফল্ট টেমপ্লেট — স্কুল চাইলে নিজের মতো করে বদলে নিতে পারে। */
export const DEFAULT_TEMPLATES = Object.freeze([
  {
    id: 'default-short',
    name: 'ছোট বার্তা (সস্তা — ১–২ SMS)',
    body: 'প্রিয় অভিভাবক, {studentName} ({className}, রোল {roll}) {termName} পরীক্ষায় মোট {total} নম্বর, GPA {gpa}, গ্রেড {grade} পেয়েছে। মেধাক্রম {merit}। - {schoolName}',
    isDefault: true,
  },
  {
    id: 'default-detailed',
    name: 'বিস্তারিত বার্তা',
    body: 'প্রিয় অভিভাবক, আপনার সন্তান {studentName} ({className}, রোল {roll}) {termName} পরীক্ষায় মোট {total} নম্বর পেয়ে GPA {gpa} (গ্রেড {grade}) অর্জন করেছে। শ্রেণিতে মেধাক্রম {merit}। - {schoolName}',
    isDefault: false,
  },
  {
    id: 'default-fail',
    name: 'অকৃতকার্য হলে',
    body: 'প্রিয় অভিভাবক, {studentName} ({className}, রোল {roll}) {termName} পরীক্ষায় মোট {total} নম্বর পেয়েছে (গ্রেড {grade})। সন্তানের পড়াশোনায় আরও যত্ন নিন। - {schoolName}',
    isDefault: false,
  },
]);

/** টেমপ্লেটের `{key}` জায়গায় আসল মান বসানো (অজানা key খালি হয়ে যায়)। */
export function renderTemplate(template, data = {}) {
  const body = String(template ?? '');
  return body.replace(/\{(\w+)\}/g, (match, key) => {
    const value = data?.[key];
    if (value === undefined || value === null || value === '') return '';
    return String(value);
  });
}

/**
 * এক শিক্ষার্থীর রেজাল্ট ➔ টেমপ্লেটের ডেটা।
 * `result` = getTermResult / getStudentResult-এর ফল; `merit` = মেধাক্রম (position)।
 */
export function buildResultData({ student, className, termName, schoolName, result, merit }) {
  const hasMarks = result?.hasAnyMark === true;
  const gpa = hasMarks && result?.gpa !== null && result?.gpa !== undefined
    ? toBanglaNumber(Number(result.gpa).toFixed(2))
    : '—';
  return {
    studentName: String(student?.name ?? '').trim() || 'শিক্ষার্থী',
    className: String(className ?? '').trim(),
    roll: toBanglaNumber(student?.roll ?? '—'),
    total: hasMarks ? toBanglaNumber(result?.totalMarks ?? 0) : '—',
    gpa,
    grade: hasMarks ? String(result?.grade ?? '—') : '—',
    merit: merit ? toBanglaNumber(merit) : '—',
    termName: String(termName ?? '').trim(),
    schoolName: String(schoolName ?? '').trim(),
  };
}

/** টেমপ্লেটে কোন প্লেসহোল্ডারগুলো আছে (প্রিভিউতে দেখানোর জন্য)। */
export function usedPlaceholders(template) {
  const keys = new Set();
  String(template ?? '').replace(/\{(\w+)\}/g, (match, key) => { keys.add(key); return match; });
  return [...keys];
}
