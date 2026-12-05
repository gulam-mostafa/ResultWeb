/**
 * smsService — রেজাল্ট SMS-এর ক্লায়েন্ট পাশ।
 *
 * পাঠানো হয় Cloud Function (`sendSms`) দিয়ে — গেটওয়ের চাবি ব্রাউজারে থাকে না।
 * এই ফাইল শুধু: নম্বর ঠিক করা, SMS-এর ভাগ (segment) গোনা, খরচের হিসাব,
 * টেমপ্লেটে রেজাল্ট বসানো, আর RTDB-তে কনফিগ/টেমপ্লেট/ইতিহাস/কিউ পড়া-লেখা।
 *
 * Segment নিয়ম (গেটওয়ের মতোই): বাংলা/Unicode = ৭০ অক্ষরে ১ SMS,
 * ইংরেজি/GSM = ১৬০ অক্ষরে ১ SMS।
 */
import { getFunctions, httpsCallable } from 'firebase/functions';
import { cleanForCloud, safeRead, safeRemove, safeSubscribe, safeUpdate, safeWrite } from '../database/dbFallback.js';
import { dbPaths } from '../database/dbPaths.js';
import { renderTemplate, buildResultData } from './smsTemplates.js';

const BANGLA_DIGITS = { '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4', '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9' };

/** বাংলা সংখ্যা ➔ ইংরেজি সংখ্যা। */
export function toEnglishDigits(value) {
  return String(value ?? '').replace(/[০-৯]/g, (digit) => BANGLA_DIGITS[digit] ?? digit);
}

/**
 * নম্বর ঠিক করা: `০১৭১২৩৪৫৬৭৮` / `01712345678` / `+8801712345678`
 * ➔ `8801712345678`। ভুল নম্বর হলে null।
 */
export function normalizeSmsPhone(raw) {
  const digits = toEnglishDigits(raw).replace(/\D/g, '');
  if (digits.length === 13 && digits.startsWith('880')) return digits;
  if (digits.length === 11 && digits.startsWith('01')) return `880${digits.slice(1)}`;
  if (digits.length === 10 && digits.startsWith('1')) return `880${digits}`;
  return null;
}

/** মেসেজে বাংলা (Unicode) আছে কি না। */
export function isUnicodeMessage(message) {
  return /[^\u0000-\u007F]/.test(String(message ?? ''));
}

/** SMS-এর ভাগ (segment) গোনা — বাংলা ৭০/ভাগ, ইংরেজি ১৬০/ভাগ। */
export function countSegments(message) {
  const text = String(message ?? '');
  const unicode = isUnicodeMessage(text);
  const perSegment = unicode ? 70 : 160;
  const segments = text.length === 0 ? 0 : Math.max(1, Math.ceil(text.length / perSegment));
  return { segments, encoding: unicode ? 'unicode' : 'gsm', length: text.length, perSegment };
}

/** খরচের হিসাব (টাকা) — ভাগ × প্রতি ভাগের দর। */
export function estimateCost(message, ratePerSegment) {
  const { segments } = countSegments(message);
  const rate = Number(ratePerSegment) || 0;
  return Math.round(segments * rate * 100) / 100;
}

/**
 * এক শিক্ষার্থীর অভিভাবকের নম্বরগুলো (মা → বাবা → অভিভাবক)।
 * `both` true হলে সবগুলো নম্বর (বাবা + মা), নইলে শুধু প্রথমটা।
 */
export function parentPhonesOf(student, both = false) {
  const candidates = [
    { to: student?.motherPhone, label: 'মা' },
    { to: student?.fatherPhone, label: 'বাবা' },
    { to: student?.guardianPhone, label: 'অভিভাবক' },
  ];
  const seen = new Set();
  const phones = [];
  for (const candidate of candidates) {
    const to = normalizeSmsPhone(candidate.to);
    if (!to || seen.has(to)) continue;
    seen.add(to);
    phones.push({ to, label: candidate.label });
    if (!both) break;
  }
  return phones;
}

/**
 * প্রাপক তালিকা বানানো — প্রত্যেক শিক্ষার্থীর রেজাল্ট টেমপ্লেটে বসিয়ে মেসেজ তৈরি।
 * `getResult(studentId, termId)` আর `getMerit(studentId)` কলার দেয় (রেজাল্ট ইঞ্জিন)।
 * নম্বর নেই বা নম্বর (মার্কস) নেই এমন শিক্ষার্থী `skipped`-এ যায়, কারণসহ।
 */
export function buildRecipients({
  students = [],
  templateBody = '',
  className = '',
  termName = '',
  schoolName = '',
  getResult = () => null,
  getMerit = () => null,
  termId = '',
  bothParents = false,
}) {
  const recipients = [];
  const skipped = [];
  for (const student of students) {
    const phones = parentPhonesOf(student, bothParents);
    if (phones.length === 0) {
      skipped.push({ student, reason: 'no-phone' });
      continue;
    }
    const result = getResult(student?.id, termId);
    if (!result?.hasAnyMark) {
      skipped.push({ student, reason: 'no-marks' });
      continue;
    }
    // সংখ্যা বাংলায় দেখানো হয় (অভিভাবকের কাছে বাংলা মেসেজ যায়)।
    const data = buildResultData({
      student,
      className,
      termName,
      schoolName,
      result,
      merit: getMerit(student?.id),
    });
    const rendered = renderTemplate(templateBody, data);
    for (const phone of phones) {
      recipients.push({
        to: phone.to,
        studentId: student?.id ?? '',
        studentName: data.studentName,
        message: rendered,
      });
    }
  }
  return { recipients, skipped };
}

/** Cloud Function `sendSms` ডাকা — এখনই পাঠানো। */
export async function callSendSms({ schoolId, recipients, termId, classId, mode, sentByName }) {
  const functions = getFunctions();
  const sendSms = httpsCallable(functions, 'sendSms');
  try {
    const response = await sendSms({
      schoolId,
      recipients,
      termId,
      classId,
      mode,
      sentByName: sentByName || '',
    });
    return response?.data ?? { sent: 0, failed: recipients.length, totalCost: 0, results: [] };
  } catch (error) {
    const code = String(error?.code || '');
    const message = String(error?.message || '');
    if (code.includes('permission-denied') || message.includes('permission-denied')) {
      throw new Error('এই বিদ্যালয়ের অনুমোদিত শিক্ষক নন — SMS পাঠানো যাবে না।');
    }
    if (code.includes('unauthenticated') || message.includes('unauthenticated')) {
      throw new Error('আবার লগইন করুন, তারপর পাঠান।');
    }
    if (code.includes('resource-exhausted') || message.includes('resource-exhausted')) {
      throw new Error('একসাথে অনেক বেশি — কমিয়ে পাঠান।');
    }
    throw new Error(message.replace(/^[^:]*:\s*/, '') || 'SMS পাঠানো যায়নি; আবার চেষ্টা করুন।');
  }
}

/* ---------------- সরাসরি পাঠানো (Cloud Function ছাড়া — কার্ড/Blaze ছাড়া) ---------------- */

export const DIRECT_PROVIDER = 'greenweb';
export const GREENWEB_DIRECT_URL = 'https://api.greenweb.com.bd/api.php?json';
export const GREENWEB_DIRECT_RATE = 0.30;
const monthKeyOf = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

/**
 * সরাসরি পাঠানো যাবে কি না — শুধু নিজের (own) মোড + GreenWeb টোকেন থাকলে।
 * কেন্দ্রীয় বান্ডেলের চাবি কখনো ব্রাউজারে আসে না, তাই কেন্দ্রীয় মোডে সরাসরি পাঠানো নেই।
 */
export function directSendReady(config) {
  const record = asRecord(config);
  const creds = asRecord(record.ownCredentials);
  return record.mode === 'own' && String(creds.greenweb?.token ?? '').trim() !== '';
}

/**
 * GreenWeb-এ সরাসরি একটা SMS (ব্রাউজার থেকে)।
 * CORS কৌশল: `Content-Type: text/plain` দিয়ে পাঠালে ব্রাউজার preflight পাঠায় না
 * (simple request), আর GreenWeb `Access-Control-Allow-Origin: *` দেয় বলে জবাব পড়া যায়।
 * যাচাই করা 2026-12-05: text/plain POST-এ JSON অ্যারে জবাব আসে (SMSGAT দেয় না —
 * তার preflight 404 হয়, তাই SMSGAT সরাসরি পাঠানো যাবে না)।
 */
export async function sendViaGreenwebDirect({ to, message, token, timeoutMs = 15000 }) {
  const segments = countSegments(message).segments;
  if (!String(token ?? '').trim()) return { ok: false, error: 'greenweb-token-missing', segments, cost: 0 };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(GREENWEB_DIRECT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ token, to, message }),
      signal: controller.signal,
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    const cost = Math.round(segments * GREENWEB_DIRECT_RATE * 100) / 100;
    if (Array.isArray(data) && data.length > 0) {
      const row = data[0];
      if (String(row?.status ?? '').toUpperCase() === 'SENT') return { ok: true, segments, cost };
      return { ok: false, segments, cost: 0, error: String(row?.statusmsg || row?.status || 'failed').slice(0, 200) };
    }
    if (typeof text === 'string' && text.length > 0) {
      if (/^Ok:/i.test(text.trim())) return { ok: true, segments, cost };
      return { ok: false, segments, cost: 0, error: text.trim().slice(0, 200) };
    }
    return { ok: false, segments, cost: 0, error: `http-${res.status}` };
  } catch (error) {
    return { ok: false, segments, cost: 0, error: error?.name === 'AbortError' ? 'timeout' : String(error?.message || error) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * ব্রাউজার থেকে একে একে পাঠানো + প্রতিটার ইতিহাস ও মাসের ব্যবহার লেখা।
 * `onProgress(done, total)` — পাঠানোর অগ্রগতি দেখাতে। জবাবের আকার
 * `callSendSms`-এর মতোই, যাতে পেজের কোড একই থাকে।
 */
export async function sendDirectSms({ schoolId, recipients = [], termId, classId, token, sentByName, onProgress }) {
  const list = Array.isArray(recipients) ? recipients : [];
  const results = [];
  let sent = 0, failed = 0, totalCost = 0, totalSegments = 0;
  const stamp = Date.now().toString(36);
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index];
    const outcome = await sendViaGreenwebDirect({ to: item.to, message: item.message, token });
    if (outcome.ok) { sent += 1; totalCost += outcome.cost; totalSegments += outcome.segments; }
    else { failed += 1; }
    const row = cleanForCloud({
      to: item.to, studentId: item.studentId ?? '', studentName: item.studentName ?? '',
      message: item.message, termId: termId || '', classId: classId || '',
      provider: 'greenweb', status: outcome.ok ? 'sent' : 'failed',
      segments: outcome.segments, cost: outcome.ok ? outcome.cost : 0,
      sentAt: new Date().toISOString(), sentBy: { name: sentByName || '' },
      error: outcome.ok ? '' : String(outcome.error || ''),
    });
    await safeWrite(dbPaths.smsHistoryEntry(schoolId, `sms-${stamp}-${index}`), row);
    results.push({
      to: item.to, studentId: item.studentId ?? '', ok: outcome.ok,
      error: outcome.ok ? '' : String(outcome.error || ''), segments: outcome.segments,
      cost: outcome.ok ? outcome.cost : 0,
    });
    if (typeof onProgress === 'function') { try { onProgress(index + 1, list.length); } catch { /* অগ্রগতি না দেখাতে পারলে থামবে না */ } }
  }
  // মাসের ব্যবহার — আগেরটা পড়ে তার উপর যোগ করা।
  const month = monthKeyOf(new Date());
  const prev = asRecord(await safeRead(dbPaths.smsUsageMonth(schoolId, month), null));
  await safeUpdate(dbPaths.smsUsageMonth(schoolId, month), cleanForCloud({
    sent: (Number(prev.sent) || 0) + sent,
    failed: (Number(prev.failed) || 0) + failed,
    segments: (Number(prev.segments) || 0) + totalSegments,
    cost: Math.round(((Number(prev.cost) || 0) + totalCost) * 100) / 100,
  }));
  return { sent, failed, totalCost: Math.round(totalCost * 100) / 100, results };
}

/* ---------------- RTDB — কনফিগ / টেমপ্লেট / ইতিহাস / কিউ ---------------- */

const asRecord = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const nowISO = () => new Date().toISOString();

/** এক বিদ্যালয়ের SMS কনফিগ (ডিফল্টসহ)। */
export function normalizeSmsConfig(node) {
  const record = asRecord(node);
  const mode = record.mode === 'own' ? 'own' : 'central';
  return {
    mode,
    // পাঠানোর পথ — সংরক্ষিত মান বৈধ হলে সেটাই; নইলে সংরক্ষিত মোড থেকে:
    // 'central' → 'function', 'own'/কিছু না থাকলে → 'direct' (কিছু না থাকলে
    // কেন্দ্রীয় কখনো ডিফল্ট নয় — পেজে direct না চললে phone-এ পড়ে)।
    sendPath: ['function', 'direct', 'phone'].includes(record.sendPath)
      ? record.sendPath
      : (record.mode === 'central' ? 'function' : 'direct'),
    providerOrder: Array.isArray(record.providerOrder) && record.providerOrder.length > 0
      ? record.providerOrder.filter((id) => typeof id === 'string')
      : ['greenweb', 'smsgat', 'qolek', 'smsextreme'],
    senderId: String(record.senderId ?? '').trim(),
    masking: record.masking === true,
    ownCredentials: asRecord(record.ownCredentials),
    autoSendOnPublish: record.autoSendOnPublish === true,
    defaultTemplateId: String(record.defaultTemplateId ?? '').trim(),
    rates: asRecord(record.rates),
  };
}

export function subscribeSmsConfig(schoolId, callback) {
  if (!String(schoolId ?? '').trim()) { callback(normalizeSmsConfig(null)); return () => {}; }
  return safeSubscribe(dbPaths.smsConfig(schoolId), (node) => callback(normalizeSmsConfig(node)), normalizeSmsConfig(null));
}

export async function saveSmsConfig(schoolId, patch) {
  if (!String(schoolId ?? '').trim()) return { synced: false };
  const result = await safeUpdate(dbPaths.smsConfig(schoolId), cleanForCloud({ ...patch, updatedAt: nowISO() }));
  return { synced: result?.synced === true };
}

/** এক বিদ্যালয়ের টেমপ্লেট — নতুন আগে সাজানো তালিকা। */
export function normalizeSmsTemplates(node) {
  return Object.entries(asRecord(node))
    .map(([id, row]) => {
      const record = asRecord(row);
      return {
        id,
        name: String(record.name ?? '').trim() || 'নামহীন টেমপ্লেট',
        body: String(record.body ?? '').trim(),
        isDefault: record.isDefault === true,
        createdAt: String(record.createdAt ?? ''),
        updatedAt: String(record.updatedAt ?? ''),
      };
    })
    .filter((item) => item.body !== '')
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

export function subscribeSmsTemplates(schoolId, callback) {
  if (!String(schoolId ?? '').trim()) { callback([]); return () => {}; }
  return safeSubscribe(dbPaths.smsTemplates(schoolId), (node) => callback(normalizeSmsTemplates(node)), []);
}

export async function saveSmsTemplate(schoolId, { id, name, body, isDefault }) {
  const cleanName = String(name ?? '').trim().slice(0, 80);
  const cleanBody = String(body ?? '').trim().slice(0, 1000);
  if (!String(schoolId ?? '').trim() || !cleanName || !cleanBody) return { synced: false, id: id || '' };
  const templateId = String(id ?? '').trim() || `tpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const path = dbPaths.smsTemplate(schoolId, templateId);
  if (String(id ?? '').trim()) {
    const result = await safeUpdate(path, cleanForCloud({ name: cleanName, body: cleanBody, isDefault: isDefault === true, updatedAt: nowISO() }));
    return { synced: result?.synced === true, id: templateId };
  }
  const result = await safeWrite(path, cleanForCloud({
    name: cleanName, body: cleanBody, isDefault: isDefault === true, createdAt: nowISO(), updatedAt: nowISO(),
  }));
  return { synced: result?.synced === true, id: templateId };
}

export async function deleteSmsTemplate(schoolId, id) {
  if (!String(schoolId ?? '').trim() || !String(id ?? '').trim()) return { synced: false };
  const result = await safeRemove(dbPaths.smsTemplate(schoolId, id));
  return { synced: result?.synced === true };
}

/** কেন্দ্রীয় বান্ডেল (ব্যালেন্স, রেট, Sender ID) — শুধু পড়া (লেখা সুপার অ্যাডমিনের)। */
export function subscribeSmsCentral(callback) {
  return safeSubscribe(dbPaths.smsCentral(), (node) => {
    const record = asRecord(node);
    callback({
      balance: Number(record.balance) || 0,
      senderId: String(record.senderId ?? '').trim(),
      masking: record.masking === true,
      rates: asRecord(record.rates),
      updatedAt: String(record.updatedAt ?? ''),
    });
  }, { balance: 0, senderId: '', masking: false, rates: {}, updatedAt: '' });
}

/** এক বিদ্যালয়ের পাঠানো SMS-এর ইতিহাস — নতুন আগে, সর্বোচ্চ ২০০টা। */
export function subscribeSmsHistory(schoolId, callback) {
  if (!String(schoolId ?? '').trim()) { callback([]); return () => {}; }
  return safeSubscribe(dbPaths.smsHistory(schoolId), (node) => {
    const rows = Object.entries(asRecord(node)).map(([id, row]) => {
      const record = asRecord(row);
      return {
        id,
        to: String(record.to ?? ''),
        studentId: String(record.studentId ?? ''),
        studentName: String(record.studentName ?? ''),
        message: String(record.message ?? ''),
        termId: String(record.termId ?? ''),
        classId: String(record.classId ?? ''),
        provider: String(record.provider ?? ''),
        status: record.status === 'sent' ? 'sent' : 'failed',
        segments: Number(record.segments) || 0,
        cost: Number(record.cost) || 0,
        sentAt: String(record.sentAt ?? ''),
        sentBy: asRecord(record.sentBy),
        error: String(record.error ?? ''),
      };
    });
    rows.sort((a, b) => String(b.sentAt || '').localeCompare(String(a.sentAt || '')));
    callback(rows.slice(0, 200));
  }, []);
}

/** এক বিদ্যালয়ের মাসভিত্তিক ব্যবহার — `YYYY-MM`। */
export function subscribeSmsUsage(schoolId, month, callback) {
  if (!String(schoolId ?? '').trim()) { callback({ sent: 0, failed: 0, segments: 0, cost: 0 }); return () => {}; }
  return safeSubscribe(dbPaths.smsUsageMonth(schoolId, month), (node) => {
    const record = asRecord(node);
    callback({
      sent: Number(record.sent) || 0,
      failed: Number(record.failed) || 0,
      segments: Number(record.segments) || 0,
      cost: Number(record.cost) || 0,
    });
  }, { sent: 0, failed: 0, segments: 0, cost: 0 });
}

/** সময় ঠিক করে রাখা SMS জব — কিউতে দেওয়া। */
export async function queueSmsJob(schoolId, job) {
  if (!String(schoolId ?? '').trim()) return { synced: false, id: '' };
  const jobId = `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const row = cleanForCloud({
    ...job,
    id: jobId,
    status: 'scheduled',
    createdAt: nowISO(),
  });
  const result = await safeWrite(dbPaths.smsQueueJob(schoolId, jobId), row);
  return { synced: result?.synced === true, id: jobId };
}

/** এক বিদ্যালয়ের কিউ — নতুন আগে। */
export function subscribeSmsQueue(schoolId, callback) {
  if (!String(schoolId ?? '').trim()) { callback([]); return () => {}; }
  return safeSubscribe(dbPaths.smsQueue(schoolId), (node) => {
    const rows = Object.entries(asRecord(node)).map(([id, row]) => ({ id, ...asRecord(row) }));
    rows.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    callback(rows);
  }, []);
}

/** সময় ঠিক করা জব বাতিল করা (শুধু scheduled জব)। */
export async function cancelSmsJob(schoolId, jobId) {
  if (!String(schoolId ?? '').trim() || !String(jobId ?? '').trim()) return { synced: false };
  const result = await safeUpdate(dbPaths.smsQueueJob(schoolId, jobId), { status: 'cancelled', updatedAt: nowISO() });
  return { synced: result?.synced === true };
}

/* ---------------- ফোনের SMS বান্ডেল (Termux গেটওয়ে) ----------------
 * ওয়েব শুধু কিউতে জব দেয় (via: 'phone'); পাঠায় ফোনের Termux ক্লায়েন্ট —
 * নিজের নম্বর থেকে। Cloud Function `processSmsQueue` এই জব ছোঁয় না। */

/**
 * ফোনের বান্ডেল দিয়ে পাঠানোর জব — কিউতে দেওয়া।
 * `queueSmsJob`-এর মতোই, শুধু via 'phone' বাধ্যতামূলক (নইলে Function তুলে নিত)।
 * job: { recipients, termId, classId, sectionId, mode, sendAt, createdBy }।
 */
export async function enqueuePhoneSmsJob(schoolId, job) {
  if (!String(schoolId ?? '').trim()) return { synced: false, id: '' };
  return queueSmsJob(schoolId, { ...(job || {}), via: 'phone' });
}

/** ফোন গেটওয়ের অবস্থা — `phoneGateway/{schoolId}/status` { lastSeen, phone }। */
export function subscribePhoneStatus(schoolId, callback) {
  if (!String(schoolId ?? '').trim()) { callback({ lastSeen: '', phone: '' }); return () => {}; }
  return safeSubscribe(dbPaths.phoneGatewayStatus(schoolId), (node) => {
    const record = asRecord(node);
    callback({ lastSeen: String(record.lastSeen ?? ''), phone: String(record.phone ?? '') });
  }, { lastSeen: '', phone: '' });
}

/** একটা কিউ জব — ফোনে পাঠানোর লাইভ অগ্রগতি দেখতে (জব না থাকলে null)। */
export function subscribeSmsJob(schoolId, jobId, callback) {
  if (!String(schoolId ?? '').trim() || !String(jobId ?? '').trim()) { callback(null); return () => {}; }
  return safeSubscribe(dbPaths.smsQueueJob(schoolId, jobId), (node) => {
    const record = asRecord(node);
    callback(Object.keys(record).length > 0 ? { id: jobId, ...record } : null);
  }, null);
}

/** RTDB থেকে একবার পড়া — কনফিগ (Results পেজের অটো-সেন্ড সিদ্ধান্তের জন্য)। */
export async function readSmsConfigOnce(schoolId) {
  if (!String(schoolId ?? '').trim()) return normalizeSmsConfig(null);
  const node = await safeRead(dbPaths.smsConfig(schoolId), null);
  return normalizeSmsConfig(node);
}
