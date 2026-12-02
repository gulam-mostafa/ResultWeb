import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';

/**
 * সরাসরি PDF ডাউনলোড — প্রিন্ট ডায়ালগ ছাড়া।
 *
 * `window.print()` শুধু প্রিন্ট ডায়ালগ খোলে — সেখান থেকে "Save as PDF" বাছতে হয়।
 * এই ইউটিলিটি `.print-sheet` এলিমেন্টগুলোকে html2canvas দিয়ে ছবি বানিয়ে jsPDF-এ
 * A4 পেজে বসায় (ডিফল্ট ০.৭৫ ইঞ্চি = ১৯.০৫ মিমি মার্জিন, print.css-এর @page
 * নিয়মের সমান — `marginMm` দিলে সেই মার্জিন ব্যবহার হয়, যেমন ডকুমেন্টস
 * পেজের ১ ইঞ্চি = ২৫.৪ মিমি) এবং ব্রাউজারের ডাউনলোড ট্রিগার করে — কোনো
 * ডায়ালগ খোলে না।
 *
 * - ১টি/পেজ লেআউট: প্রতি শিট পুরো A4 পেজ ভরে (print.css-এর print-single নিয়ম)।
 * - ২টি/পেজ লেআউট: প্রতি A4 পেজে ২টি শিট, উপর-নিচে অর্ধেক-অর্ধেক করে
 *   (print.css-এর print-pair নিয়ম — compact শিটের উচ্চতা ১২৯.৪ মিমি)।
 *
 * আসল কারণ ও ঠিক করা (ব্যাচ ৫এফ): আগের কোড ছবিটাকে `contain` দিয়ে স্লটের
 * মাঝখানে বসাত — ক্যাপচার করা শিট স্লটের চেয়ে একটু ছোট হলেই উপরে-নিচে ফাঁকা
 * দেখাত, আর `@media print` নিয়ম ক্যাপচারে প্রযোজ্য হয় না বলে প্রিন্টের
 * ১২৯.৪ মিমি উচ্চতা স্ক্রিন-ক্যাপচারে কোনো কাজে আসত না। তাই এখন ক্যাপচারের
 * আগেই (`onclone`-এ, আসল পেজ না ছুঁয়ে) প্রতিটা শিটকে স্লটের ঠিক মাপে বসানো
 * হয় — চওড়া ১৭১.৯ মিমি, কমপক্ষে স্লটের উচ্চতা — ফলে ক্যাপচার করা ছবির
 * অনুপাত স্লটের অনুপাতের সঙ্গে হুবহু মেলে আর `fitSheetIntoSlot` সেটাকে
 * স্লটে একদম ভরে দেয় (মিলে গেলে মাঝখানে বসানোর অফসেট থাকে না)।
 *
 * দুটি সীমা জেনে রাখা ভালো:
 * - QR কোড `QRCodeSVG` (ইনলাইন SVG) — html2canvas SVG আঁকতে পারে না, তাই ক্যাপচারের
 *   আগে `onclone`-এ প্রতিটি SVG-কে একই মাপের `<img>` (data URL) দিয়ে বদলে দেওয়া হয়।
 * - মার্কশিটের রং/ফন্ট স্ক্রিনের মতোই আসে। কোনো শিটের বিষয়বস্তু স্লটের চেয়ে
 *   লম্বা হলে (স্বাভাবিকভাবে হয় না — compact শিটের বিষয়বস্তু ১২৯.৪ মিমিতে
 *   ধরার মতো করে সাজানো) ছবিটা ছোট করে পুরোটা দেখানো হয়, কাটা হয় না।
 */

const MM_PER_INCH = 25.4;
const MARGIN_MM = 0.75 * MM_PER_INCH; // ১৯.০৫ মিমি — print.css-এর @page margin
const PAGE_W_MM = 210;
const PAGE_H_MM = 297;
const CONTENT_W_MM = PAGE_W_MM - MARGIN_MM * 2; // ১৭১.৯ মিমি
const CONTENT_H_MM = PAGE_H_MM - MARGIN_MM * 2; // ২৫৮.৯ মিমি
/** html2canvas রেন্ডারের গুণমান (ক্যানভাস পিক্সেল = CSS পিক্সেল × SCALE)। */
const CANVAS_SCALE = 2;

/** ফাইলের নামে ব্যবহার করা যায় না এমন অক্ষর সরানো (বাংলা অক্ষর রাখা হয়)। */
export function sanitizePdfFilename(name) {
  return String(name ?? 'marksheet')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '') || 'marksheet';
}

/**
 * একটি SVG-এর RENDER করা (CSS) মাপ — PDF ক্যাপচারে SVG-কে `<img>` দিয়ে
 * বদলানোর সময় এই মাপটাই ব্যবহার হয়, SVG-র `width` অ্যাট্রিবিউট নয়।
 *
 * কেন: QRCodeSVG-তে `size={160}` থাকায় SVG-র width অ্যাট্রিবিউট 160 —
 * পুরনো কোড সেটাই ছবির মাপ ধরত (160px ≈ 42mm), ফলে কমপ্যাক্ট শিটে
 * CSS-এর 24mm QR-ও PDF-এ 42mm হয়ে যেত; বাড়তি ~18mm-এ শিটের
 * বিষয়বস্তু 129.4mm বাক্স ছাড়িয়ে যেত, টেবিলের সারি চাপা পড়ত আর
 * স্বাক্ষর কাটা যেত। রেন্ডার করা মাপ নিলে ছবিটা স্ক্রিনের মতোই 24mm থাকে।
 *
 * ক্রম: getBoundingClientRect (CSS-প্রযোজ্য আসল মাপ) → getComputedStyle →
 * width/height অ্যাট্রিবিউট → 160।
 */
export function svgRenderSize(svg) {
  const rect = svg?.getBoundingClientRect?.();
  if (rect && rect.width > 0 && rect.height > 0) {
    return { width: rect.width, height: rect.height };
  }
  const view = svg?.ownerDocument?.defaultView;
  const computed = view?.getComputedStyle?.(svg);
  const cw = Number.parseFloat(computed?.width ?? '');
  const ch = Number.parseFloat(computed?.height ?? '');
  if (Number.isFinite(cw) && cw > 0 && Number.isFinite(ch) && ch > 0) {
    return { width: cw, height: ch };
  }
  const aw = Number(svg?.getAttribute?.('width') || 0);
  const ah = Number(svg?.getAttribute?.('height') || 0);
  return { width: aw > 0 ? aw : 160, height: ah > 0 ? ah : 160 };
}

/**
 * ক্লোন করা ডকুমেন্টের প্রতিটি ইনলাইন SVG-কে data-URL ছবি দিয়ে বদলে দেওয়া —
 * html2canvas SVG আঁকতে পারে না, `<img>` পারে। QR কোড এভাবেই PDF-এ আসে।
 * ছবির মাপ SVG-র রেন্ডার করা মাপ (উপরের `svgRenderSize`) — অ্যাট্রিবিউট নয়।
 */
function swapSvgsForImages(clonedDoc) {
  clonedDoc.querySelectorAll('svg').forEach((svg) => {
    try {
      const { width, height } = svgRenderSize(svg);
      const clone = svg.cloneNode(true);
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      clone.setAttribute('width', String(width));
      clone.setAttribute('height', String(height));
      const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
        new globalThis.XMLSerializer().serializeToString(clone),
      )}`;
      const img = clonedDoc.createElement('img');
      img.src = dataUrl;
      // SVG-র ক্লাস (যেমন .rsheet__qr / .doc-qr) ছবিতেও রাখা হয়, যাতে
      // CSS-এর বাকি নিয়ম (display, margin) একই থাকে।
      if (svg.getAttribute('class')) img.setAttribute('class', svg.getAttribute('class'));
      img.width = width;
      img.height = height;
      img.style.width = `${width}px`;
      img.style.height = `${height}px`;
      svg.replaceWith(img);
    } catch {
      // একটি SVG বদলানো না গেলে সেটি বাদ যাবে; বাকি শিট তবুও তৈরি হবে।
    }
  });
}

/**
 * একটি ছবিকে (w × h মিমি) স্লটের ভেতরে বিকৃতি ছাড়া বসানোর মাপ।
 *
 * ছবির অনুপাত স্লটের অনুপাতের সঙ্গে মিলে গেলে (১ মিমির ভেতরে — গোল করার
 * ভুলটুকু) ছবিটা স্লটে একদম ভরে যায়: মাঝখানে বসানোর অফসেট থাকে না, তাই
 * উপরে-নিচে কোনো সাদা ফাঁকা থাকে না। অনুপাত না মিললে (শিটের বিষয়বস্তু
 * স্লটের চেয়ে লম্বা হলে) আগের মতো `contain` — পুরোটা দেখা যায়, কাটা হয় না।
 *
 * @returns {{x:number, y:number, w:number, h:number}} — স্লটের ভেতরে অফসেটসহ মাপ।
 */
export function fitSheetIntoSlot(imgW, imgH, slotW, slotH) {
  const scale = Math.min(slotW / imgW, slotH / imgH);
  let w = imgW * scale;
  let h = imgH * scale;
  if (Math.abs(w - slotW) < 1 && Math.abs(h - slotH) < 1) {
    w = slotW;
    h = slotH;
  }
  return { x: (slotW - w) / 2, y: (slotH - h) / 2, w, h };
}

/**
 * কনটেইনারের ভেতরের প্রতিটি `.print-sheet` এলিমেন্টকে A4 PDF-এ রেন্ডার করে
 * সরাসরি ডাউনলোড করে।
 *
 * @param {Element} containerEl `.print-sheet` এলিমেন্টগুলোর ধারক (print-root)
 * @param {{ filename?: string, sheetsPerPage?: 1|2, marginMm?: number }} options
 * @returns {Promise<{ pages: number, sheets: number }>}
 * @throws কনটেইনারে কোনো শিট না থাকলে বা রেন্ডারে ব্যর্থ হলে
 */
export async function downloadSheetsAsPdf(containerEl, { filename = 'marksheet.pdf', sheetsPerPage = 1, marginMm = MARGIN_MM } = {}) {
  const sheets = [...(containerEl?.querySelectorAll?.('.print-sheet') ?? [])]
    .filter((sheet) => sheet.offsetParent !== null || sheet.getClientRects().length > 0);
  if (!sheets.length) {
    throw new Error('PDF-এর জন্য কোনো মার্কশিট পাওয়া যায়নি।');
  }
  const margin = Number.isFinite(marginMm) && marginMm > 0 ? marginMm : MARGIN_MM;
  const contentW = PAGE_W_MM - margin * 2;
  const contentH = PAGE_H_MM - margin * 2;
  const perPage = sheetsPerPage === 2 ? 2 : 1;
  const slotH = contentH / perPage;

  const pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });
  let pageCount = 0;

  /**
   * আসল ফিক্স (ব্যাচ ৫j2): html2canvas ১.৪.১-এর ফন্ট-বেসলাইন প্রোব আসল
   * document.body-র line-height (Tailwind preflight ১.৫) থেকে মাপে, ক্লোন
   * থেকে নয় — ৭pt বাংলায় মেট্রিক ১৬px হয়, ব্রাউজারের ~১০.৫px-এর বদলে,
   * তাই PDF-এ লেখা ~৫.৫px নিচে আঁকা হতো আর নিচের বর্ডারে বসে কাটা যেত।
   * ক্যাপচারের সময় body-র line-height সাময়িক '5px' করলে প্রোব ~৫px মাপে
   * আর লেখা সারির একদম মাঝখানে বসে; শিটের লেআউট একটুও বদলায় না (শিটের
   * নিজের লাইন-হাইট আলাদা করে দেওয়া আছে)। লুপ শেষে — বা কোনো ক্যাপচার
   * ব্যর্থ হলেও — আগের মান finally-তে ফেরানো হয়, তাই লাইভ পেজে এর ছাপ
   * থাকে না (শুধু ক্যাপচার চলাকালীন কয়েক সেকেন্ড body-নির্ভর লেখা
   * সাময়িক চাপা দেখাতে পারে)।
   */
  const bodyEl = typeof document !== 'undefined' ? document.body : null;
  const prevBodyLineHeight = bodyEl?.style?.lineHeight ?? '';
  if (bodyEl) bodyEl.style.lineHeight = '5px';
  try {
    for (let index = 0; index < sheets.length; index += 1) {
      const sheet = sheets[index];
      const isCompact = sheet.classList?.contains('print-sheet--compact') ?? false;
      const canvas = await html2canvas(sheet, {
        scale: CANVAS_SCALE,
        useCORS: true,
        backgroundColor: '#ffffff',
        logging: false,
        /**
         * ক্যাপচারের আগেই ক্লোন করা শিটকে স্লটের ঠিক মাপে বসানো — আসল পেজ
         * ছোঁয়া হয় না। চওড়া ১৭১.৯ মিমি আর কমপক্ষে স্লটের উচ্চতা থাকলে
         * ক্যাপচার করা ছবির অনুপাত স্লটের সঙ্গে হুবহু মেলে, ফলে
         * `fitSheetIntoSlot` সেটাকে স্লটে একদম ভরে দেয়। compact (অর্ধেক-পেজ)
         * শিটে `overflow: hidden`-ও দেওয়া হয়, যাতে লম্বা বিষয়বস্তু বাক্সের
         * বাইরে গিয়ে ক্যানভাসটা স্লটের চেয়ে লম্বা করে না ফেলে (বিষয়বস্তু
         * ১২৯.৪ মিমিতে ধরার মতো করে সাজানো — ছোট ফন্ট, ছোট মন্তব্য)।
         */
        onclone: (clonedDoc, clonedSheet) => {
          swapSvgsForImages(clonedDoc);
          if (clonedSheet && clonedSheet.style) {
            clonedSheet.style.width = `${contentW}mm`;
            clonedSheet.style.minHeight = `${slotH}mm`;
            if (isCompact) clonedSheet.style.overflow = 'hidden';
          }
        },
      });
      const imgData = canvas.toDataURL('image/jpeg', 0.92);
      // ক্যানভাস পিক্সেল = CSS পিক্সেল × CANVAS_SCALE — মিমিতে ফেরাতে SCALE দিয়ে ভাগ।
      const imgW = (canvas.width / CANVAS_SCALE / 96) * MM_PER_INCH;
      const imgH = (canvas.height / CANVAS_SCALE / 96) * MM_PER_INCH;
      const slotIndex = index % perPage;
      if (slotIndex === 0) {
        if (index > 0) pdf.addPage('a4', 'portrait');
        pageCount += 1;
      }
      const slotTop = margin + slotIndex * slotH;
      const placed = fitSheetIntoSlot(imgW, imgH, contentW, slotH);
      pdf.addImage(imgData, 'JPEG', margin + placed.x, slotTop + placed.y, placed.w, placed.h);
    }
  } finally {
    if (bodyEl) bodyEl.style.lineHeight = prevBodyLineHeight;
  }

  pdf.save(sanitizePdfFilename(filename));
  return { pages: pageCount, sheets: sheets.length };
}

export default downloadSheetsAsPdf;
