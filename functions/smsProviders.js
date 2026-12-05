/**
 * smsProviders — SMS gateway adapters (Cloud Functions, Node 20, global fetch).
 *
 * VERIFIED providers (public docs, checked 2026-12-05):
 * - SMSGAT — POST https://api.smsgat.com/v1/sms/send, `Authorization: Bearer <key>`,
 *   JSON { to, message, type: 'NON_MASKING' | 'MASKING', sender_id? }.
 *   Success = HTTP 200 + { status: 'success', message_id, charge }.
 *   Docs: https://docs.smsgat.com, https://www.smsgat.com/llms-full.txt
 *   Rates: non-masking ৳0.40/SMS, masking ৳0.60/SMS.
 * - GreenWeb — POST https://api.greenweb.com.bd/api.php?json, JSON { token, to, message }
 *   (token = panel-generated access token; NO sender-ID parameter — the sender is the
 *   account's fixed number / approved brand name, set in the panel).
 *   Success = per-recipient { status: 'SENT' } (failure = 'FAILED').
 *   Docs: https://www.greenweb.com.bd/bd-bulk-free-sms.php,
 *   https://bdbulksms.net/bulk-sms-api-bd-english.php
 *   Rates: non-masking ৳0.30–0.36/SMS (by volume), masking ৳0.55/SMS.
 *
 * UNVERIFIED providers — NO public API docs exist (docs are login-gated inside the
 * customer portal). These adapters are BEST-EFFORT and FAIL FAST when their endpoint
 * is not configured in the school/central config, so the fallback chain simply moves
 * to the next provider. Do NOT treat them as working until the portal docs are read:
 * - Qolek (qsms.com.bd) — claims "REST API v2 keys"; no endpoint/method/params public.
 *   Configure `apiUrl` + `apiKey` in the config to enable it.
 * - SMS Extreme (sms.extremecoder.net) — claims Bearer token + JSON single/bulk
 *   endpoints; no base URL/params public. Configure `apiUrl` + `apiKey` to enable it.
 *   Rates (from its site, verified): ৳0.40 (1,000) / ৳0.35 (5,000) / ৳0.30 (20,000)
 *   / ৳0.25 (100,000) per SMS.
 *
 * Segment rule (matches the client): Bangla/Unicode = 70 chars per segment,
 * GSM (ASCII) = 160 chars per segment.
 */
'use strict';

const FETCH_TIMEOUT_MS = 15000;

/** Default per-segment rates (BDT) — the central config may override them. */
const PROVIDER_RATES = Object.freeze({
  greenweb: { nonMasking: 0.30, masking: 0.55 },
  smsgat: { nonMasking: 0.40, masking: 0.60 },
  qolek: { nonMasking: 0.28, masking: 0.65 },
  smsextreme: { nonMasking: 0.30, masking: 0.55 },
});

/** Cheapest-first default order (verified rates first). */
const DEFAULT_PROVIDER_ORDER = Object.freeze(['greenweb', 'smsgat', 'qolek', 'smsextreme']);

const PROVIDER_META = Object.freeze([
  { id: 'greenweb', name: 'GreenWeb', verified: true },
  { id: 'smsgat', name: 'SMSGAT', verified: true },
  { id: 'qolek', name: 'Qolek', verified: false },
  { id: 'smsextreme', name: 'SMS Extreme', verified: false },
]);

/** Rate for one segment on a provider (BDT). */
function rateFor(providerId, masking, rates = PROVIDER_RATES) {
  const table = rates?.[providerId] ?? PROVIDER_RATES[providerId] ?? {};
  const fallback = PROVIDER_RATES[providerId] ?? { nonMasking: 0.40, masking: 0.60 };
  const value = Number(masking ? (table.masking ?? fallback.masking) : (table.nonMasking ?? fallback.nonMasking));
  return Number.isFinite(value) && value > 0 ? value : 0.40;
}

/** Is the message Unicode (Bangla / non-ASCII)? */
function isUnicodeMessage(message) {
  return /[^\u0000-\u007F]/.test(String(message ?? ''));
}

/** Segment count for a message (Bangla Unicode 70/segment, GSM 160/segment). */
function countSegments(message) {
  const text = String(message ?? '');
  const unicode = isUnicodeMessage(text);
  const perSegment = unicode ? 70 : 160;
  const segments = text.length === 0 ? 0 : Math.max(1, Math.ceil(text.length / perSegment));
  return { segments, encoding: unicode ? 'unicode' : 'gsm', length: text.length, perSegment };
}

async function postJson(url, { headers = {}, body = null, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === null ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    return { ok: res.ok, status: res.status, data, text };
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- SMSGAT (VERIFIED) ---------------- */
async function sendViaSmsgat({ to, message, apiKey, senderId, masking, rates }) {
  if (!apiKey) return { ok: false, error: 'smsgat-key-missing' };
  try {
    const { ok, status, data } = await postJson('https://api.smsgat.com/v1/sms/send', {
      headers: { Authorization: `Bearer ${apiKey}` },
      body: {
        to,
        message,
        type: masking ? 'MASKING' : 'NON_MASKING',
        ...(masking && senderId ? { sender_id: senderId } : {}),
      },
    });
    if (ok && data?.status === 'success') {
      const segments = Number(data.sms_count) || countSegments(message).segments;
      const cost = Number(data.charge) || segments * rateFor('smsgat', masking, rates);
      return { ok: true, providerMessageId: String(data.message_id ?? ''), segments, cost };
    }
    const code = data?.error?.code || data?.error || data?.message || `http-${status}`;
    return { ok: false, error: String(code) };
  } catch (error) {
    return { ok: false, error: error?.name === 'AbortError' ? 'timeout' : String(error?.message || error) };
  }
}

/* ---------------- GreenWeb (VERIFIED) ---------------- */
async function sendViaGreenweb({ to, message, token, rates }) {
  if (!token) return { ok: false, error: 'greenweb-token-missing' };
  try {
    const { ok, status, data, text } = await postJson('https://api.greenweb.com.bd/api.php?json', {
      body: { token, to, message },
    });
    // JSON mode returns an array of per-recipient objects.
    if (Array.isArray(data) && data.length > 0) {
      const row = data[0];
      if (String(row?.status ?? '').toUpperCase() === 'SENT') {
        return { ok: true, providerMessageId: '', segments: countSegments(message).segments, cost: countSegments(message).segments * rateFor('greenweb', false, rates) };
      }
      return { ok: false, error: String(row?.statusmsg || row?.status || 'failed') };
    }
    // Plain-text fallback: one line per recipient, `Ok: …` vs `Error: …`.
    if (typeof text === 'string' && text.length > 0) {
      if (/^Ok:/i.test(text.trim())) {
        return { ok: true, providerMessageId: '', segments: countSegments(message).segments, cost: countSegments(message).segments * rateFor('greenweb', false, rates) };
      }
      return { ok: false, error: text.trim().slice(0, 200) };
    }
    return { ok: false, error: `http-${status}` };
  } catch (error) {
    return { ok: false, error: error?.name === 'AbortError' ? 'timeout' : String(error?.message || error) };
  }
}

/* ---------------- Qolek (UNVERIFIED — see header) ---------------- */
async function sendViaQolek({ to, message, apiKey, apiUrl, senderId, masking, rates }) {
  if (!apiKey || !apiUrl) return { ok: false, error: 'qolek-api-not-configured' };
  try {
    const { ok, status, data } = await postJson(String(apiUrl), {
      headers: { Authorization: `Bearer ${apiKey}` },
      body: {
        to,
        message,
        type: masking ? 'MASKING' : 'NON_MASKING',
        ...(senderId ? { sender_id: senderId } : {}),
      },
    });
    const success = ok && data && (data.status === 'success' || data.success === true || String(data.status ?? '').toUpperCase() === 'SENT');
    if (success) {
      return { ok: true, providerMessageId: String(data.message_id ?? data.id ?? ''), segments: countSegments(message).segments, cost: countSegments(message).segments * rateFor('qolek', masking, rates) };
    }
    return { ok: false, error: String(data?.error?.code || data?.error || data?.message || `http-${status}`) };
  } catch (error) {
    return { ok: false, error: error?.name === 'AbortError' ? 'timeout' : String(error?.message || error) };
  }
}

/* ---------------- SMS Extreme (UNVERIFIED — see header) ---------------- */
async function sendViaSmsExtreme({ to, message, apiKey, apiUrl, senderId, masking, rates }) {
  if (!apiKey || !apiUrl) return { ok: false, error: 'smsextreme-api-not-configured' };
  try {
    const { ok, status, data } = await postJson(String(apiUrl), {
      headers: { Authorization: `Bearer ${apiKey}` },
      body: {
        to,
        message,
        ...(senderId ? { sender_id: senderId } : {}),
        ...(masking ? { type: 'MASKING' } : {}),
      },
    });
    const success = ok && data && (data.status === 'success' || data.success === true || String(data.status ?? '').toUpperCase() === 'SENT');
    if (success) {
      return { ok: true, providerMessageId: String(data.message_id ?? data.id ?? ''), segments: countSegments(message).segments, cost: countSegments(message).segments * rateFor('smsextreme', masking, rates) };
    }
    return { ok: false, error: String(data?.error?.code || data?.error || data?.message || `http-${status}`) };
  } catch (error) {
    return { ok: false, error: error?.name === 'AbortError' ? 'timeout' : String(error?.message || error) };
  }
}

const SENDERS = Object.freeze({
  smsgat: sendViaSmsgat,
  greenweb: sendViaGreenweb,
  qolek: sendViaQolek,
  smsextreme: sendViaSmsExtreme,
});

/**
 * Try providers in order until one succeeds (fallback).
 * `credentials` = { [providerId]: { apiKey | token, apiUrl? } }.
 * Returns { ok, provider, providerMessageId, segments, cost, error, tried: [{provider, error}] }.
 */
async function sendWithFallback({ to, message, providerOrder, credentials, senderId, masking, rates }) {
  const order = (Array.isArray(providerOrder) ? providerOrder : [])
    .map((id) => String(id ?? '').trim())
    .filter((id) => SENDERS[id]);
  const finalOrder = order.length > 0 ? order : [...DEFAULT_PROVIDER_ORDER];
  const tried = [];
  for (const providerId of finalOrder) {
    const creds = credentials?.[providerId] ?? {};
    const result = await SENDERS[providerId]({
      to,
      message,
      apiKey: creds.apiKey ?? creds.key ?? '',
      token: creds.token ?? creds.apiKey ?? '',
      apiUrl: creds.apiUrl ?? '',
      senderId: senderId || '',
      masking: Boolean(masking),
      rates: rates || undefined,
    });
    if (result.ok) {
      return { ok: true, provider: providerId, providerMessageId: result.providerMessageId || '', segments: result.segments, cost: result.cost, tried };
    }
    tried.push({ provider: providerId, error: result.error || 'failed' });
  }
  return { ok: false, provider: '', providerMessageId: '', segments: countSegments(message).segments, cost: 0, error: tried.length > 0 ? tried[tried.length - 1].error : 'no-provider-configured', tried };
}

module.exports = {
  PROVIDER_RATES,
  DEFAULT_PROVIDER_ORDER,
  PROVIDER_META,
  rateFor,
  isUnicodeMessage,
  countSegments,
  sendViaSmsgat,
  sendViaGreenweb,
  sendViaQolek,
  sendViaSmsExtreme,
  sendWithFallback,
};
