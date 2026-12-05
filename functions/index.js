/**
 * SMS Cloud Functions — primary-result.web.app (Firebase Functions v2, Node 20).
 *
 * `sendSms` (callable): an approved teacher/admin sends result SMS to parents.
 * The API keys NEVER live in the browser — they live here, as Functions secrets
 * (central bundle) or in RTDB `smsConfig/{schoolId}` (a school's own account),
 * read by the Admin SDK. Providers are tried IN ORDER until one succeeds
 * (fallback) — so if GreenWeb is down, SMSGAT sends, and so on.
 *
 * `processSmsQueue` (scheduled, every 5 min): sends due jobs from
 * `smsQueue/{schoolId}/{jobId}` (status 'scheduled', sendAt <= now).
 *
 * SETUP (one-time, in the repo root):
 *   1. `firebase functions:secrets:set SMS_SMSGAT_KEY`          (SMSGAT API key)
 *   2. `firebase functions:secrets:set SMS_GREENWEB_TOKEN`      (GreenWeb token)
 *   3. Optional: `SMS_QOLEK_KEY` + `SMS_QOLEK_API_URL`,
 *      `SMS_SMSXTREME_KEY` + `SMS_SMSXTREME_API_URL` (see smsProviders.js —
 *      Qolek / SMS Extreme publish no public API docs; their adapters are
 *      UNVERIFIED and fail fast until the portal endpoint is configured).
 *   4. `firebase deploy --only functions` (needs the Blaze pay-as-you-go plan;
 *      the functions themselves cost ~nothing at school scale).
 *   5. A super_admin sets the central bundle in RTDB `smsCentral`
 *      { balance, senderId, masking, rates } from the SMS page (Settings tab).
 *
 * RTDB layout (written by these functions, Admin SDK bypasses the rules):
 *   smsConfig/{schoolId}   { mode: 'central'|'own', providerOrder: [...],
 *                            senderId, masking, ownCredentials: { provider: {...} },
 *                            autoSendOnPublish, defaultTemplateId }
 *   smsCentral             { balance (SMS segments left), senderId, masking,
 *                            rates: { provider: { nonMasking, masking } }, updatedAt }
 *   smsHistory/{schoolId}/{id} { to, studentId, studentName, message, termId,
 *                            classId, provider, status, segments, cost, sentAt,
 *                            sentBy, error }
 *   smsUsage/{schoolId}/{yyyy-MM} { sent, failed, segments, cost }
 *   smsQueue/{schoolId}/{jobId}   { recipients, message, termId, classId,
 *                            sendAt, status, createdBy, createdAt, summary,
 *                            via: 'phone' হলে ফোনের Termux ক্লায়েন্ট পাঠায় —
 *                            processSmsQueue সেটা বাদ দেয় (নইলে দুবার যেত) }
 *   phoneGateway/{schoolId}/status { lastSeen, phone } — ফোনের heartbeat।
 */
'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');
const admin = require('firebase-admin');
const {
  DEFAULT_PROVIDER_ORDER,
  PROVIDER_RATES,
  rateFor,
  countSegments,
  sendWithFallback,
} = require('./smsProviders');

admin.initializeApp();
const db = admin.database();

// Central gateway credentials — Functions secrets (never in the browser, never in git).
const SMS_SMSGAT_KEY = defineSecret('SMS_SMSGAT_KEY');
const SMS_GREENWEB_TOKEN = defineSecret('SMS_GREENWEB_TOKEN');
const SMS_QOLEK_KEY = defineSecret('SMS_QOLEK_KEY');
const SMS_QOLEK_API_URL = defineSecret('SMS_QOLEK_API_URL');
const SMS_SMSXTREME_KEY = defineSecret('SMS_SMSXTREME_KEY');
const SMS_SMSXTREME_API_URL = defineSecret('SMS_SMSXTREME_API_URL');
const ALL_SECRETS = [SMS_SMSGAT_KEY, SMS_GREENWEB_TOKEN, SMS_QOLEK_KEY, SMS_QOLEK_API_URL, SMS_SMSXTREME_KEY, SMS_SMSXTREME_API_URL];

const MAX_RECIPIENTS = 500;
const MAX_JOBS_PER_RUN = 10;

const secretValue = (secret) => {
  try {
    const value = secret.value();
    return typeof value === 'string' ? value.trim() : '';
  } catch {
    return '';
  }
};

/** `01XXXXXXXXX` / `8801XXXXXXXXX` / Bangla digits → `8801XXXXXXXXX`, else null. */
function normalizePhone(raw) {
  const bangla = { '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4', '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9' };
  const ascii = String(raw ?? '').replace(/[০-৯]/g, (d) => bangla[d] ?? d);
  const digits = ascii.replace(/\D/g, '');
  if (digits.length === 13 && digits.startsWith('880')) return digits;
  if (digits.length === 11 && digits.startsWith('01')) return `880${digits.slice(1)}`;
  if (digits.length === 10 && digits.startsWith('1')) return `880${digits}`;
  return null;
}

const asRecord = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const cleanText = (value) => String(value ?? '').trim();
const monthKey = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

/** Caller must be a super_admin, or an APPROVED teacher of this school. */
async function assertCanSendSms(uid, schoolId) {
  if (!uid || !schoolId) throw new HttpsError('permission-denied', 'লগইন করুন।');
  const userSnap = await db.ref(`users/${uid}`).get();
  if (asRecord(userSnap.val()).role === 'super_admin') return true;
  const locatorSnap = await db.ref(`schoolLocator/${schoolId}`).get();
  const loc = asRecord(locatorSnap.val());
  if (!loc.divisionId || !loc.districtId || !loc.upazilaId) {
    throw new HttpsError('not-found', 'বিদ্যালয় পাওয়া যায়নি।');
  }
  const memberSnap = await db
    .ref(`divisions/${loc.divisionId}/districts/${loc.districtId}/upazilas/${loc.upazilaId}/schools/${schoolId}/teachers/${uid}`)
    .get();
  if (asRecord(memberSnap.val()).status !== 'approved') {
    throw new HttpsError('permission-denied', 'এই বিদ্যালয়ের অনুমোদিত শিক্ষক নন।');
  }
  return true;
}

/** Central credentials (secrets) + central sender/rates from RTDB `smsCentral`. */
async function centralRoute() {
  const centralSnap = await db.ref('smsCentral').get();
  const central = asRecord(centralSnap.val());
  return {
    credentials: {
      smsgat: { apiKey: secretValue(SMS_SMSGAT_KEY) },
      greenweb: { token: secretValue(SMS_GREENWEB_TOKEN) },
      qolek: { apiKey: secretValue(SMS_QOLEK_KEY), apiUrl: secretValue(SMS_QOLEK_API_URL) },
      smsextreme: { apiKey: secretValue(SMS_SMSXTREME_KEY), apiUrl: secretValue(SMS_SMSXTREME_API_URL) },
    },
    senderId: cleanText(central.senderId),
    masking: central.masking === true,
    rates: asRecord(central.rates),
    balance: Number(central.balance) || 0,
  };
}

/**
 * Shared send core — used by `sendSms` (now) and `processSmsQueue` (scheduled).
 * `recipients` = [{ to, studentId, studentName, message }], `termId`/`classId`
 * are recorded in the history rows. Returns { sent, failed, totalCost,
 * totalSegments, results: [{ to, studentId, status, provider, segments, cost, error }] }.
 */
async function sendBatch({ schoolId, recipients, termId, classId, mode, actor }) {
  const configSnap = await db.ref(`smsConfig/${schoolId}`).get();
  const config = asRecord(configSnap.val());
  const effectiveMode = mode === 'own' || mode === 'central' ? mode : (config.mode === 'own' ? 'own' : 'central');
  const providerOrder = (Array.isArray(config.providerOrder) && config.providerOrder.length > 0)
    ? config.providerOrder
    : [...DEFAULT_PROVIDER_ORDER];

  let credentials;
  let senderId = '';
  let masking = false;
  let rates = PROVIDER_RATES;
  let centralBalance = 0;
  if (effectiveMode === 'own') {
    const own = asRecord(config.ownCredentials);
    credentials = {
      smsgat: { apiKey: cleanText(own.smsgat?.apiKey) },
      greenweb: { token: cleanText(own.greenweb?.token || own.greenweb?.apiKey) },
      qolek: { apiKey: cleanText(own.qolek?.apiKey), apiUrl: cleanText(own.qolek?.apiUrl) },
      smsextreme: { apiKey: cleanText(own.smsextreme?.apiKey), apiUrl: cleanText(own.smsextreme?.apiUrl) },
    };
    senderId = cleanText(config.senderId);
    masking = config.masking === true;
    rates = asRecord(config.rates);
    if (Object.keys(rates).length === 0) rates = PROVIDER_RATES;
  } else {
    const central = await centralRoute();
    credentials = central.credentials;
    senderId = central.senderId;
    masking = central.masking;
    rates = Object.keys(central.rates).length > 0 ? central.rates : PROVIDER_RATES;
    centralBalance = central.balance;
  }

  const nowISO = new Date().toISOString();
  const results = [];
  const historyUpdates = {};
  let sent = 0;
  let failed = 0;
  let totalCost = 0;
  let totalSegments = 0;
  let remainingBalance = centralBalance;

  for (const recipient of recipients) {
    const to = normalizePhone(recipient?.to);
    const message = cleanText(recipient?.message);
    const studentId = cleanText(recipient?.studentId);
    const studentName = cleanText(recipient?.studentName);
    const historyKey = db.ref(`smsHistory/${schoolId}`).push().key;
    const baseRow = {
      to: to || cleanText(recipient?.to),
      studentId,
      studentName,
      message,
      termId: cleanText(termId),
      classId: cleanText(classId),
      provider: '',
      status: 'failed',
      segments: 0,
      cost: 0,
      sentAt: nowISO,
      sentBy: asRecord(actor),
      error: '',
    };
    if (!to || !message) {
      failed += 1;
      historyUpdates[`smsHistory/${schoolId}/${historyKey}`] = {
        ...baseRow,
        error: !to ? 'invalid-number' : 'empty-message',
      };
      results.push({ to: baseRow.to, studentId, status: 'failed', provider: '', segments: 0, cost: 0, error: !to ? 'invalid-number' : 'empty-message' });
      continue;
    }
    const { segments } = countSegments(message);
    if (effectiveMode === 'central' && remainingBalance < segments) {
      failed += 1;
      historyUpdates[`smsHistory/${schoolId}/${historyKey}`] = { ...baseRow, segments, error: 'insufficient-balance' };
      results.push({ to, studentId, status: 'failed', provider: '', segments, cost: 0, error: 'insufficient-balance' });
      continue;
    }
    const attempt = await sendWithFallback({
      to,
      message,
      providerOrder,
      credentials,
      senderId,
      masking,
      rates,
    });
    if (attempt.ok) {
      const cost = Number(attempt.cost) || segments * rateFor(attempt.provider, masking, rates);
      sent += 1;
      totalCost += cost;
      totalSegments += segments;
      if (effectiveMode === 'central') remainingBalance -= segments;
      historyUpdates[`smsHistory/${schoolId}/${historyKey}`] = {
        ...baseRow,
        provider: attempt.provider,
        status: 'sent',
        segments,
        cost: Math.round(cost * 100) / 100,
        providerMessageId: attempt.providerMessageId || '',
      };
      results.push({ to, studentId, status: 'sent', provider: attempt.provider, segments, cost: Math.round(cost * 100) / 100, error: '' });
    } else {
      failed += 1;
      historyUpdates[`smsHistory/${schoolId}/${historyKey}`] = {
        ...baseRow,
        segments,
        error: cleanText(attempt.error).slice(0, 200),
      };
      results.push({ to, studentId, status: 'failed', provider: '', segments, cost: 0, error: cleanText(attempt.error).slice(0, 200) });
    }
  }

  // History (one multi-path write) + monthly usage counters (atomic increments).
  if (Object.keys(historyUpdates).length > 0) {
    await db.ref().update(historyUpdates);
  }
  const usagePath = `smsUsage/${schoolId}/${monthKey()}`;
  await db.ref(usagePath).update({
    sent: admin.database.ServerValue.increment(sent),
    failed: admin.database.ServerValue.increment(failed),
    segments: admin.database.ServerValue.increment(totalSegments),
    cost: admin.database.ServerValue.increment(Math.round(totalCost * 100) / 100),
    updatedAt: nowISO,
  });

  // Central bundle: deduct exactly the segments that were SENT (never below 0).
  if (effectiveMode === 'central' && totalSegments > 0) {
    try {
      await db.ref('smsCentral/balance').transaction((current) => {
        const value = Number(current) || 0;
        return Math.max(0, value - totalSegments);
      });
      await db.ref('smsCentral/updatedAt').set(nowISO);
    } catch (error) {
      // The SMS already went out and the history is written — report the
      // deduction failure instead of failing the whole send.
      // eslint-disable-next-line no-console
      console.error('smsCentral deduction failed:', error?.message || error);
    }
  }

  return {
    sent,
    failed,
    totalCost: Math.round(totalCost * 100) / 100,
    totalSegments,
    mode: effectiveMode,
    results,
  };
}

/** Send result SMS now — callable from the SMS page. */
exports.sendSms = onCall({ secrets: ALL_SECRETS }, async (request) => {
  const uid = request.auth?.uid || '';
  const data = asRecord(request.data);
  const schoolId = cleanText(data.schoolId);
  const recipients = Array.isArray(data.recipients) ? data.recipients : [];
  if (!schoolId) throw new HttpsError('invalid-argument', 'বিদ্যালয় নির্বাচন করুন।');
  if (recipients.length === 0) throw new HttpsError('invalid-argument', 'প্রাপক নেই।');
  if (recipients.length > MAX_RECIPIENTS) {
    throw new HttpsError('invalid-argument', `একসাথে সর্বোচ্চ ${MAX_RECIPIENTS} জনে পাঠানো যায়।`);
  }
  await assertCanSendSms(uid, schoolId);
  const actor = { uid, name: cleanText(data.sentByName) };
  return sendBatch({
    schoolId,
    recipients,
    termId: data.termId,
    classId: data.classId,
    mode: data.mode,
    actor,
  });
});

/** Send due scheduled jobs (every 5 minutes). */
exports.processSmsQueue = onSchedule(
  { schedule: 'every 5 minutes', secrets: ALL_SECRETS, timeoutSeconds: 300 },
  async () => {
    const snap = await db.ref('smsQueue').get();
    const all = asRecord(snap.val());
    const now = Date.now();
    const due = [];
    Object.entries(all).forEach(([schoolId, jobs]) => {
      Object.entries(asRecord(jobs)).forEach(([jobId, job]) => {
        const record = asRecord(job);
        if (record.status !== 'scheduled') return;
        // ফোনের জব (via: 'phone') — Termux ক্লায়েন্ট পাঠায়; Function ছুঁলে দুবার যেত।
        if (record.via === 'phone') return;
        const sendAt = Date.parse(record.sendAt || '');
        if (Number.isFinite(sendAt) && sendAt <= now) due.push({ schoolId, jobId, job: record });
      });
    });
    due.sort((a, b) => Date.parse(a.job.sendAt || '') - Date.parse(b.job.sendAt || ''));
    for (const { schoolId, jobId, job } of due.slice(0, MAX_JOBS_PER_RUN)) {
      try {
        const recipients = Array.isArray(job.recipients) ? job.recipients : [];
        const summary = await sendBatch({
          schoolId,
          recipients,
          termId: job.termId,
          classId: job.classId,
          mode: job.mode,
          actor: asRecord(job.createdBy),
        });
        const status = summary.failed === 0 ? 'sent' : (summary.sent > 0 ? 'partial' : 'failed');
        await db.ref(`smsQueue/${schoolId}/${jobId}`).update({
          status,
          sentAt: new Date().toISOString(),
          summary: { sent: summary.sent, failed: summary.failed, totalCost: summary.totalCost, totalSegments: summary.totalSegments },
        });
      } catch (error) {
        // eslint-disable-next-line no-console
        console.error('smsQueue job failed:', schoolId, jobId, error?.message || error);
        await db.ref(`smsQueue/${schoolId}/${jobId}`).update({
          status: 'failed',
          sentAt: new Date().toISOString(),
          error: String(error?.message || error).slice(0, 200),
        });
      }
    }
    return null;
  },
);
