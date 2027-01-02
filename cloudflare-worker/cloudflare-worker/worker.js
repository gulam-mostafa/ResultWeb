// কেন্দ্রীয় SMS Worker — সব স্কুলের SMS এক BulkSMSBD প্যাক থেকে যায়।
// API Key শুধু এই Worker-এর Secret-এ থাকে; ব্রাউজারে কখনো যায় না।
// এই ফাইল Cloudflare-এ বসাতে হবে, GitHub রিপোতে নয় (README_BN.md দেখুন)।

const ALLOWED_ORIGINS = [
  'https://primary-result.web.app',
  'http://localhost:5173',
];

const SMSAPI_URL = 'https://bulksmsbd.net/api/smsapi';
const SMSAPIMANY_URL = 'https://bulksmsbd.net/api/smsapimany';

// দৈনিক সীমার হিসাব মেমোরিতে — আনুমানিক বাধা মাত্র।
// Workers-এর প্রতিটি isolate আলাদা মেমোরি পায়, তাই হিসাব হুবহু নয়;
// আসল হিসাব অ্যাপের ব্যালেন্সেই থাকে।
const dailySegments = new Map(); // 'YYYY-MM-DD' (UTC) -> segment সংখ্যা

// শুধু টেস্টের জন্য — দৈনিক হিসাব মুছে দেয়।
export function _resetDailyCounterForTests() {
  dailySegments.clear();
}

function corsHeaders(request) {
  const origin = request.headers.get('Origin');
  if (!origin || !ALLOWED_ORIGINS.includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Shared-Key',
  };
}

function jsonResponse(request, status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders(request) },
  });
}

// গোপন লেখা মেলানো (সময়-নিরপেক্ষ তুলনা)।
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

// বাংলা/Unicode হলে ৭০ অক্ষরে ১ segment, ইংরেজি (GSM) হলে ১৬০ অক্ষরে।
// অ্যাপের হিসাবের সঙ্গে হুবহু একই নিয়ম।
function isUnicode(text) {
  for (const ch of text) {
    if (ch.codePointAt(0) > 0x7f) return true;
  }
  return false;
}

function segmentsOf(message) {
  const perSegment = isUnicode(message) ? 70 : 160;
  return Math.max(1, Math.ceil(message.length / perSegment));
}

// Provider-এর বার্তা ছোট করে, আর গোপন কিছু থাকলে মুছে দেয়।
function cleanProviderMessage(raw, env) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  let text = raw.trim();
  for (const secret of [env.BULKSMSBD_API_KEY, env.BULKSMSBD_SENDER_ID, env.SHARED_KEY]) {
    if (secret) text = text.split(secret).join('***');
  }
  return text.slice(0, 120);
}

function errorText(code, providerMessage, env) {
  const base = `bulksmsbd-${code}`;
  const msg = cleanProviderMessage(providerMessage, env);
  return msg ? `${base}: ${msg}` : base;
}

// Provider-এর জবাব থেকে প্রতিজনের ফল বের করে (request-এর ক্রমেই)।
// সাধারণত একটাই response_code আসে সবার জন্য; per-message তালিকা
// এলেও সামলানো হয় (ক্রম মিললে ক্রমে, না হলে নম্বর মিলিয়ে)।
function mapProviderResults(data, recipients, env) {
  const list = Array.isArray(data)
    ? data
    : Array.isArray(data?.results)
      ? data.results
      : Array.isArray(data?.messages)
        ? data.messages
        : Array.isArray(data?.data)
          ? data.data
          : null;

  if (list && list.length > 0 && list.every((x) => x && typeof x === 'object')) {
    const byNumber = new Map();
    for (const item of list) {
      const num = item.to ?? item.number ?? item.mobile;
      if (num != null) byNumber.set(String(num), item);
    }
    return recipients.map((r, i) => {
      const item = list.length === recipients.length ? list[i] : byNumber.get(String(r.to));
      if (!item) return { to: r.to, ok: false, error: 'bulksmsbd-unknown' };
      const code = item.response_code ?? item.code ?? item.status_code;
      const ok = code != null ? String(code) === '202' : item.ok === true || item.success === true;
      return {
        to: r.to,
        ok,
        error: ok ? '' : errorText(code ?? 'unknown', item.error_message ?? item.message, env),
      };
    });
  }

  const code = data?.response_code;
  if (code == null) return null; // চেনা যায় এমন জবাব নয়
  const ok = String(code) === '202'; // শুধু 202 মানেই সফল
  const error = ok ? '' : errorText(code, data.error_message ?? data.message, env);
  return recipients.map((r) => ({ to: r.to, ok, error }));
}

export async function handleRequest(request, env) {
  env = env || {};

  // Preflight — Shared Key ছাড়াই আসে, তাই সবার আগে।
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }
  if (request.method !== 'POST') {
    return jsonResponse(request, 405, { error: 'method-not-allowed' });
  }

  // Secret বসানো না থাকলে কিছুই পাঠানো যাবে না।
  if (!env.BULKSMSBD_API_KEY || !env.BULKSMSBD_SENDER_ID || !env.SHARED_KEY) {
    return jsonResponse(request, 500, {
      error: 'worker-not-configured',
      message: 'Worker-এ Secret সেট করা হয়নি।',
    });
  }

  let body = null;
  let bodyOk = true;
  try {
    body = await request.json();
  } catch {
    bodyOk = false;
  }

  // Shared Key: header-এ, না হলে body-র sharedKey-তে।
  const headerKey = request.headers.get('X-Shared-Key');
  const keyOk =
    safeEqual(headerKey, env.SHARED_KEY) ||
    (bodyOk && safeEqual(body?.sharedKey, env.SHARED_KEY));
  if (!keyOk) {
    return jsonResponse(request, 401, {
      error: 'bad-shared-key',
      message: 'Shared Key মিলছে না — কেন্দ্রীয় সেটিংস দেখুন।',
    });
  }
  if (!bodyOk || !body || typeof body !== 'object') {
    return jsonResponse(request, 400, {
      error: 'bad-request',
      message: 'অনুরোধ ঠিকমতো পাওয়া যায়নি — আবার চেষ্টা করুন।',
    });
  }

  const recipients = body.recipients;
  if (!Array.isArray(recipients) || recipients.length === 0) {
    return jsonResponse(request, 400, {
      error: 'bad-request',
      message: 'কাউকে SMS পাঠানোর তালিকা পাওয়া যায়নি।',
    });
  }
  for (const r of recipients) {
    if (
      !r ||
      typeof r.to !== 'string' ||
      !r.to.trim() ||
      typeof r.message !== 'string' ||
      !r.message
    ) {
      return jsonResponse(request, 400, {
        error: 'bad-request',
        message: 'কারো নম্বর বা বার্তা বাদ পড়েছে — তালিকা দেখে আবার চেষ্টা করুন।',
      });
    }
  }

  const maxRecipients = positiveInt(env.MAX_RECIPIENTS, 500);
  if (recipients.length > maxRecipients) {
    return jsonResponse(request, 400, {
      error: 'too-many-recipients',
      message: `একসাথে সর্বোচ্চ ${maxRecipients} জনে পাঠানো যাবে।`,
    });
  }

  // দৈনিক সীমা (segment হিসেবে)।
  const dailyCap = positiveInt(env.DAILY_CAP_SEGMENTS, 5000);
  const today = new Date().toISOString().slice(0, 10); // UTC তারিখ
  const needed = recipients.reduce((sum, r) => sum + segmentsOf(r.message), 0);
  const usedToday = dailySegments.get(today) || 0;
  if (usedToday + needed > dailyCap) {
    return jsonResponse(request, 429, {
      error: 'daily-cap',
      message: 'আজকের কেন্দ্রীয় SMS-এর সীমা শেষ — কাল আবার চেষ্টা করুন।',
    });
  }
  // Provider-কে ডাকার মুহূর্তেই হিসাব ধরা হয় — provider ব্যর্থ হলেও।
  // (বারবার ব্যর্থ চেষ্টা দিয়ে সীমা ফাঁকি দেওয়া ঠেকাতে।)
  dailySegments.set(today, usedToday + needed);

  // সবার বার্তা এক হলে smsapi, আলাদা হলে smsapimany।
  const allSame = recipients.every((r) => r.message === recipients[0].message);
  const form = new URLSearchParams();
  form.set('api_key', env.BULKSMSBD_API_KEY);
  form.set('senderid', env.BULKSMSBD_SENDER_ID);
  let url;
  if (allSame) {
    url = SMSAPI_URL;
    form.set('number', recipients.map((r) => r.to).join(','));
    form.set('message', recipients[0].message);
    form.set('type', isUnicode(recipients[0].message) ? 'unicode' : 'text');
  } else {
    url = SMSAPIMANY_URL;
    form.set(
      'messages',
      JSON.stringify(recipients.map((r) => ({ to: r.to, message: r.message }))),
    );
  }

  let data;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    const text = await res.text();
    try {
      data = JSON.parse(text);
    } catch {
      data = null; // JSON নয় — গেটওয়ে থেকে ঠিক জবাব আসেনি
    }
  } catch {
    data = null; // গেটওয়েতে পৌঁছানোই যায়নি
  }

  const results = data ? mapProviderResults(data, recipients, env) : null;
  if (!results) {
    return jsonResponse(request, 502, {
      error: 'provider-failed',
      message: 'SMS গেটওয়ে থেকে জবাব আসেনি — আবার চেষ্টা করুন।',
    });
  }

  const sent = results.filter((r) => r.ok).length;
  return jsonResponse(request, 200, {
    results,
    sent,
    failed: results.length - sent,
  });
}

export default {
  async fetch(request, env) {
    return handleRequest(request, env);
  },
};
