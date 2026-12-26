# কেন্দ্রীয় SMS — Cloudflare Worker সেটআপ

> ⚠️ **এই ফোল্ডারটি Cloudflare-এর জন্য — GitHub রিপোতে পেস্ট করবেন না।**
> (phone-gateway ফোল্ডারের মতোই — এটা আলাদা জায়গায় বসে।)

একটা BulkSMSBD প্যাক কিনলেই সব স্কুল কেন্দ্রীয় বান্ডেল থেকে SMS পাঠাতে পারবে।
BulkSMSBD-র API Key শুধু এই Worker-এর ভেতরে গোপন থাকবে — কোনো স্কুলের
ব্রাউজারে বা অ্যাপে তা যাবে না। পুরো সেটআপে প্রায় ১৫ মিনিট লাগবে।

## ১. BulkSMSBD থেকে প্যাক কিনুন

1. [bulksmsbd.net](https://bulksmsbd.net)-এ অ্যাকাউন্ট খুলে SMS প্যাক কিনুন।
2. প্যানেল থেকে **API Key** আর **Sender ID** নোট করে রাখুন।
3. **IP Whitelisting বন্ধ (OFF) করুন** — এটা না করলে Worker থেকে SMS যাবে না,
   কারণ Worker-এর IP বারবার বদলায়। প্যানেলে Phone Book → IP White List
   অংশে গিয়ে IP White Listing Setting **disabled** করে দিন
   (মোবাইলে আসা OTP লাগতে পারে)।

## ২. Cloudflare-এ Worker বসান

1. [cloudflare.com](https://cloudflare.com)-এ ফ্রি অ্যাকাউন্ট খুলুন
   (শুধু ইমেইল লাগে, কার্ড লাগে না)।
2. **Workers & Pages** → **Create Worker** → একটা নাম দিন → Deploy করুন।
3. **Edit code**-এ গিয়ে ওখানকার সব কোড মুছে এই ফোল্ডারের
   `worker.js`-এর **পুরো কোড** বসিয়ে আবার **Deploy** করুন।

## ৩. তিনটা Secret বসান

Worker-এর **Settings → Variables and Secrets**-এ গিয়ে তিনটা **Secret**
যোগ করুন (নাম হুবহু এভাবে):

| Secret-এর নাম | কী বসাবেন |
| --- | --- |
| `BULKSMSBD_API_KEY` | BulkSMSBD প্যানেলের API Key |
| `BULKSMSBD_SENDER_ID` | BulkSMSBD প্যানেলের Sender ID |
| `SHARED_KEY` | নিজে বানানো একটা লম্বা গোপন লেখা (যেমন ৩০–৪০ অক্ষরের এলোমেলো লেখা) |

> 🔒 **API Key শুধু Cloudflare-এই লিখবেন — চ্যাটে কাউকে পাঠাবেন না,**
> অ্যাপেও বসাবেন না। `SHARED_KEY` অ্যাপেও হুবহু একই লেখা বসাতে হবে
> (পরের ধাপে), তাই কোথাও নোট করে রাখুন।

## ৪. অ্যাপে Worker URL + Shared Key বসান

1. Cloudflare থেকে Worker-এর URL কপি করুন
   (দেখতে এমন: `https://....workers.dev`)।
2. অ্যাপে **SMS পেজ → সেটিংস → কেন্দ্রীয় বান্ডেল (সুপার অ্যাডমিন)**
   অংশে Worker URL আর একই **Shared Key** বসিয়ে সংরক্ষণ করুন।

## ৫. ব্যালেন্স দিয়ে টেস্ট করুন

1. অ্যাপে কেন্দ্রীয় ব্যালেন্সে SMS যোগ করুন (টপ-আপ)।
2. প্রথমে **নিজের নম্বরে ১টা টেস্ট SMS** পাঠান।
3. ঠিক থাকলে স্কুলগুলো SMS পেজে **"কেন্দ্রীয় বান্ডেল"** বেছে পাঠাতে
   পারবে — তাদের কোনো সেটআপ লাগবে না।

## সমস্যা হলে

| লক্ষণ | কী দেখবেন |
| --- | --- |
| `bad-shared-key` | Cloudflare-এর `SHARED_KEY` আর অ্যাপে বসানো Shared Key হুবহু এক কি না (আগে-পরে ফাঁকা জায়গা থাকলেও মিলবে না)। |
| `daily-cap` | আজকের কেন্দ্রীয় সীমা শেষ। কাল আবার চলবে; দরকার হলে Cloudflare-এ `DAILY_CAP_SEGMENTS` নামে Variable বসিয়ে সীমা বাড়ানো যায়। |
| `bulksmsbd-1002` | Sender ID ঠিক নেই বা বন্ধ আছে — BulkSMSBD প্যানেলের Sender ID হুবহু বসানো হয়েছে কি না দেখুন। |
| `bulksmsbd-1032` / SMS যাচ্ছে না | BulkSMSBD প্যানেলে **IP Whitelisting OFF** করা হয়েছে কি না দেখুন (ধাপ ১)। |
| জবাবই আসছে না | অ্যাপে বসানো Worker URL ঠিক আছে কি না দেখুন (`https://....workers.dev`); Cloudflare-এ Worker Deploy হয়েছে কি না-ও দেখুন। |
| `worker-not-configured` | তিনটা Secret-এর কোনোটা বসানো হয়নি বা নামে ভুল আছে (ধাপ ৩)। |
