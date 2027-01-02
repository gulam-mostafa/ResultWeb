import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownUp, CheckCircle2, Crown, Info, Star } from 'lucide-react';
import { formatBanglaDecimal, toBanglaNumber, toEnglishNumber } from '../../utils/banglaNumberFormatter.js';
import { proofTone } from '../../utils/markProofing.js';
import { configEntryFields } from '../../utils/resultConfig.js';
import { rankClassRows, subjectTermEntry } from '../../utils/resultEngine.js';
import { clsx } from '../../utils/clsx.js';
import Spinner from '../ui/Spinner.jsx';
import GridPinnedBar from './GridPinnedBar.jsx';

/**
 * Excel-like marks grid (one evaluation tab).
 *
 * Column order is GROUPED, not per-subject interleaved:
 *   শিক্ষার্থী │ গাঠনিক মূল্যায়ন (সব বিষয়) │ সামষ্টিক মূল্যায়ন (সব বিষয়) │
 *   একক নম্বর │ গাঠনিক মোট │ সামষ্টিক মোট │ মোট │ GPA │ গ্রেড │ মেধাক্রম │ নতুন রোল
 *
 * Each group carries its own header tint and cell tint (sky = গাঠনিক, violet = সামষ্টিক,
 * slate = একক, emerald = ফলাফল তৈরি) so a teacher can tell the groups apart at a glance.
 * Clicking a group header scrolls that section to the MIDDLE of the visible grid
 * (`centerSection`) — the sticky শিক্ষার্থী column stays put while the section centres
 * in the space to its right.
 * The section tabs ALSO live in a pinned bar above the grid (`GridPinnedBar`,
 * `position: fixed` + JS measurement): the in-table headers sit inside the
 * horizontal-scroll container, so they scroll away with the page — the pinned
 * bar only appears once the in-table header has scrolled past the top, so the
 * same three sections are never shown twice. Scroll further and the SUBJECT
 * row (বিষয়, পূর্ণমান, গাঠনিক, সামষ্টিক, মোট, GPA…) pins below the tabs the
 * same way, so the columns stay labelled deep down the list. The horizontal
 * scrollbar lives at the TOP of the grid (one bar, pinned with the header
 * while the grid is in view); the table's own native scrollbar is hidden.
 *
 * • Keyboard: arrows move one cell/row, `Tab`/`Shift+Tab` walk the natural order,
 *   `Enter` jumps to the same subject of the next pupil.
 * • Cells are proofed as the teacher types (`proofTone`, error > fail > weak > golden):
 *   a mark above the field's set max (or negative / not a number) is ERROR RED with a
 *   red border; a subject whose formative + summative combined total is below the
 *   pass mark is LIGHT RED; a single component below the pass mark's share of ITS
 *   own max is LIGHT YELLOW; 80+ is light green. Empty cells are never coloured.
 * • A pupil at/above the golden mark in EVERY subject carries the golden badge.
 * • Clicking a pupil's NAME opens the pupil's profile & result details (`onShowStudent`);
 *   the small info button beside it opens the same full record.
 * • Remarks are opened ONLY from the dedicated মন্তব্য column / remark button
 *   (`onShowRemark`) — a name click never hijacks remark editing.
 *
 * • বিষয় অনুযায়ী পাশাপাশি (টিক অপশন, localStorage-এ মনে থাকে): টিক দিলে প্রতি
 *   বিষয়ের গাঠনিক+সামষ্টিক পাশাপাশি আসে (বাংলা গা, বাংলা সা, গণিত গা, …),
 *   উপরে বিষয়ের গ্রুপ হেডার আর নিচে গাঠনিক/সামষ্টিক সাব-লেবেল থাকে; টিক না
 *   দিলে আগের গ্রুপ করা সাজানোই থাকে। দুই সাজানোতেই একই ঘর/কী, তাই টিক
 *   বদলালে লেখা নম্বর হারায় না।
 * • অটো এগিয়ে যাওয়া: নির্দিষ্ট ডিজিট (১/২/৩, ডিফল্ট ২) লিখলেই ফোকাস ডানে/
 *   নিচে/বামে পরের সম্পাদনযোগ্য ঘরে যায় (বন্ধও করা যায়; localStorage)।
 *   ডানে সারির শেষে থামে না — গ্রুপ-সাজানোতে শেষ গাঠনিকের পর পরের
 *   শিক্ষার্থীর প্রথম গাঠনিকে (সামষ্টিকেও তাই), পাশাপাশি-সাজানোতে শেষ
 *   বিষয়ের সামষ্টিকের পর পরের শিক্ষার্থীর প্রথম গাঠনিকে ঘুরে আসে।
 * • বিষয় ধরে (নতুন দিক, শুধু পাশাপাশি-সাজানোতে): এক শিক্ষার্থীর গাঠনিক →
 *   তার সামষ্টিক → পরের শিক্ষার্থীর গাঠনিক → সামষ্টিক … এক বিষয় ধরে নিচে;
 *   বিষয় শেষ হলে পরের বিষয়ের প্রথম শিক্ষার্থী থেকে। এই দিক বাছলেই টিক
 *   নিজে বসে; টিক তুললে দিক নিচে-তে ফিরে যায়।
 * • অটো এগিয়ে নিচের রোতে গেলে (নিচে / বিষয় ধরে / ডানে ঘুরে পরের জন)
 *   টাইপের রোটি উপরে উঠে আসে: পিনড হেডারের ঠিক নিচে আগের একটা রো,
 *   তার নিচে টাইপের রো — ফলে নিচের সব আসন্ন রো দেখা যায়। প্রথম/দ্বিতীয়
 *   রোতে জোর করে স্ক্রল হয় না; শেষের দিকে বাকি সব রো এমনিতেই দেখা
 *   গেলে স্ক্রল থেমে যায়। মাউস ক্লিকে স্ক্রল টানা হয় না। ArrowDown/
 *   Enter-এ নিচে নামলেও একই নিয়ম। মোবাইল কার্ড পর্দার চেয়ে লম্বা হলে
 *   আগের কার্ড পুরো রাখা যায় না — তখন টাইপের কার্ডটাই উপরে বসে।
 * • টেবিলের শেষে মাপা অতিরিক্ত স্ক্রল-জায়গা থাকে, যাতে উপরের স্ক্রল বার
 *   একদম শেষে টানলে শেষ নম্বর কলামটি আটকে-থাকা শিক্ষার্থী কলামের ঠিক
 *   পাশে এসে দাঁড়ায় — নাম দেখে শেষ বিষয়ের নম্বর দেওয়া যায়।
 *
 * Every typed value is committed WITH its term id — `setMark(studentId, fieldKey,
 * termId, value)` — so moving to another cell can never wipe a previously entered
 * cell. A committed value stays pinned locally until the store echoes it back, so the
 * input never flickers to a stale blank while the write is in flight.
 */
const cellKey = (studentId, fieldKey) => `${studentId}:${fieldKey}`;

// পূর্ণমান ০-ও বৈধ (গাঠনিক ০+সামষ্টিক ১০০) — ০-কে ১০০ ধরা যাবে না,
// নইলে হেডারে (১০০) দেখাত আর ০-পূর্ণমানের ঘরে নম্বর বসালেও লাল হতো না।
const fieldLimit = (field) => {
  const max = Number(field?.max);
  return Number.isFinite(max) && max >= 0 ? max : 100;
};

/**
 * গাঠনিক মোট / সামষ্টিক মোট of one result — engine totals when present,
 * else summed from the per-subject components (split subjects only; একক
 * নম্বর কোনোটাতেই পড়ে না). Blank component = ০, exactly like মোট.
 */
const componentTotalsOf = (result) => {
  if (Number.isFinite(Number(result?.formativeTotal)) && result?.formativeTotal != null
    && Number.isFinite(Number(result?.summativeTotal)) && result?.summativeTotal != null) {
    return { formative: result.formativeTotal, summative: result.summativeTotal };
  }
  const subjects = Array.isArray(result?.subjects) ? result.subjects : [];
  return {
    formative: Math.round(subjects.reduce((sum, item) => sum + (Number(item?.formative) || 0), 0) * 100) / 100,
    summative: Math.round(subjects.reduce((sum, item) => sum + (Number(item?.summative) || 0), 0) * 100) / 100,
  };
};

/** Value as shown inside an input (blank stays blank — never `undefined`). */
// The value a cell SHOWS: always Bangla digits ("50" -> "৫০"). The stored
// value stays an ASCII number; only the display is converted.
const displayValue = (value) => (value === null || value === undefined ? '' : toBanglaNumber(String(value)));

/** Loose numeric comparison so `"45"`, `45` and `45.00` are the same committed cell. */
const sameValue = (a, b) => {
  // Compare in ASCII so "50", "৫০" and "৫০.০০" stay the same committed cell.
  const left = toEnglishNumber(displayValue(a)).trim();
  const right = toEnglishNumber(displayValue(b)).trim();
  if (left === right) return true;
  const leftNumber = Number(left);
  const rightNumber = Number(right);
  return Number.isFinite(leftNumber) && Number.isFinite(rightNumber) && leftNumber === rightNumber;
};

/** A committed value waits at most this long for the store to confirm it. */
const PENDING_TTL_MS = 8000;


/** Visual class of one group (header / cell background / input tint). */
const GROUP_STYLE = {
  formative: {
    head: 'mark-group-head-formative',
    cell: 'mark-group-cell-formative',
    input: 'mark-cell-formative',
    edge: 'border-l-2 border-l-sky-400 dark:border-l-sky-600',
    label: 'গাঠনিক মূল্যায়ন',
    hint: 'শ্রেণিকাজ · উপস্থিতি · কার্যক্রম',
  },
  summative: {
    head: 'mark-group-head-summative',
    cell: 'mark-group-cell-summative',
    input: 'mark-cell-summative',
    edge: 'border-l-2 border-l-violet-400 dark:border-l-violet-600',
    label: 'সামষ্টিক মূল্যায়ন',
    hint: 'প্রান্তিক পরীক্ষা',
  },
  single: {
    head: 'mark-group-head-single',
    cell: 'mark-group-cell-single',
    input: 'mark-cell-single',
    edge: 'border-l-2 border-l-slate-300 dark:border-l-slate-600',
    label: 'একক নম্বর',
    hint: 'বিভাজন ছাড়া বিষয়',
  },
  /** ফলাফল তৈরি — trailing গাঠনিক মোট / সামষ্টিক মোট / মোট / GPA / গ্রেড / মেধাক্রম / নতুন রোল / মন্তব্য. */
  result: {
    head: 'mark-group-head-result',
    cell: 'mark-group-cell-result',
    input: 'mark-cell-single',
    edge: 'border-l-2 border-l-emerald-400 dark:border-l-emerald-600',
    label: 'ফলাফল তৈরি',
    hint: 'গাঠনিক মোট · সামষ্টিক মোট · মোট · GPA · গ্রেড · মেধাক্রম',
  },
};

/** A remark preview: one sentence, trimmed, or the `মন্তব্য লিখুন` prompt. */
const remarkPreview = (text) => {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const sentences = clean.match(/[^।]+।?/g) ?? [clean];
  const first = (sentences[0] ?? clean).trim();
  return first.length > 34 ? `${first.slice(0, 32)}…` : first;
};

/** The three renderable groups, in display order. */
const GROUP_ORDER = ['formative', 'summative', 'single'];

/** localStorage কী — শিক্ষকের পছন্দ এই ব্রাউজারেই মনে থাকে। */
const PAIRED_STORAGE_KEY = 'result-grid-paired-subjects';
const AUTO_DIRECTION_STORAGE_KEY = 'result-grid-auto-advance-direction';
const AUTO_DIGITS_STORAGE_KEY = 'result-grid-auto-advance-digits';

const readStored = (key) => {
  try { return window.localStorage?.getItem(key) ?? null; } catch { return null; }
};
const writeStored = (key, value) => {
  try { window.localStorage?.setItem(key, value); } catch { /* প্রাইভেট মোডে না থাকলেও চলবে */ }
};

/** ইংরেজি/বাংলা ডিজিটের সংখ্যা (দশমিক বিন্দু গণনায় আসে না)। */
const digitCount = (text) => (String(text ?? '').match(/[0-9\u09E6-\u09EF]/g) ?? []).length;

/** ঘরের গ্রুপ কী — গাঠনিক/সামষ্টিক/একক। */
const groupKeyOf = (field) => (field?.component === 'formative'
  ? 'formative'
  : field?.component === 'summative' ? 'summative' : 'single');


export default function SpreadsheetMarksGrid({
  students = [],
  marks = {},
  config,
  tabId = 'term1',
  getResult,
  onEntry,
  setMark,
  canEdit = false,
  /** `(subjectId, sectionId) => boolean` — this teacher may edit only their own subjects. */
  canEditSubject = null,
  /** `(studentId, subjectId, termId) => { total, scalePercent } | null` — activity marks. */
  activityFor = null,
  /** Click on a pupil's NAME → the profile & result-details modal. */
  onShowStudent,
  /** Click on the মন্তব্য cell → the editable remark modal. */
  onShowRemark,
  onShowResult,
  /** `(studentId) => string` — the saved remark of the ACTIVE term (preview column). */
  getRemark,
  sortMode = 'roll',
  onSortModeChange,
  saving = false,
  /** `{studentId: newRoll}` from the CONSOLIDATED result — `{}` until it is calculated. */
  newRollMap = null,
}) {
  const fields = useMemo(() => configEntryFields(config), [config]);
  const passMark = Number(config?.passMark) || 33;
  const goldenMark = Number(config?.goldenMark) || 80;
  const isConsolidated = tabId === 'consolidated';
  /** Term id used by every write of this tab (the consolidated tab is read-only). */
  const termForTab = tabId || 'term1';
  /** Term the per-subject entry highlighting is computed from. */
  const entryTerm = isConsolidated ? 'annual' : termForTab;
  // নতুন রোল only exists once the combined বার্ষিক ফলাফল has been calculated. The
  // caller passes the consolidated map, so a per-term tab shows মেধাক্রম only until then.
  const showNewRoll = Boolean(newRollMap) || isConsolidated;
  const safeStudents = useMemo(
    () => (Array.isArray(students) ? students.filter((student) => student && student.id) : []),
    [students],
  );
  const disabled = !canEdit || isConsolidated;

  const [drafts, setDrafts] = useState({});
  const draftsRef = useRef(drafts);
  // entries-এর সর্বশেষ কপি — sync effect ও commitCell এখান থেকে নেয়।
  const entriesRef = useRef({});
  const pendingRef = useRef({});
  const editingKey = useRef(null);
  const gridRef = useRef(null);
  /** The desktop table's horizontal scroll container (the pinned top bar syncs with it). */
  const tableWrapRef = useRef(null);
  /** The thead group-header row — the pinned bar appears once it scrolls past the top. */
  const headerRowRef = useRef(null);
  /** The thead subject-header row — pinned below the tabs once IT scrolls past. */
  const subjectRowRef = useRef(null);
  /** পুরো গ্রিডের রুট — দৃশ্যমান (ডেস্কটপ/মোবাইল) ইনপুট খুঁজতে। */
  const rootRef = useRef(null);
  const tableRef = useRef(null);
  /**
   * বিষয় অনুযায়ী গাঠনিক+সামষ্টিক পাশাপাশি দেখানো হবে কি না (ডিফল্ট: না —
   * আগের গ্রুপ করা সাজানো)। পছন্দ localStorage-এ থাকে।
   */
  const [paired, setPaired] = useState(
    () => readStored(PAIRED_STORAGE_KEY) === '1'
      // 'বিষয় ধরে' দিক মনে থাকলে টিকও বসানো থাকে (ওই দিক টিক ছাড়া চলে না)।
      || readStored(AUTO_DIRECTION_STORAGE_KEY) === 'subject',
  );
  /**
   * অটো এগিয়ে যাওয়া: দিক (ডিফল্ট ডানে) ও ডিজিট সংখ্যা (ডিফল্ট ২)।
   * 'subject' = বিষয় ধরে (শুধু পাশাপাশি-সাজানোতে), 'off' = বন্ধ।
   * পছন্দ localStorage-এ থাকে।
   */
  const [autoDirection, setAutoDirection] = useState(() => {
    const stored = readStored(AUTO_DIRECTION_STORAGE_KEY);
    return ['right', 'down', 'left', 'subject', 'off'].includes(stored) ? stored : 'right';
  });
  const [autoDigits, setAutoDigits] = useState(() => {
    const stored = Number(readStored(AUTO_DIGITS_STORAGE_KEY));
    return [1, 2, 3].includes(stored) ? stored : 2;
  });
  /** চলতি ঘরে কয়টি ডিজিট লেখা হয়েছে (ফোকাস বদলালেই শূন্য থেকে)। */
  const typedRef = useRef({ key: null, count: 0 });
  /**
   * টেবিলের শেষের অতিরিক্ত স্ক্রল-জায়গা (px): স্ক্রল বার একদম শেষে টানলে
   * শেষ নম্বর কলাম আটকে-থাকা শিক্ষার্থী কলামের ঠিক পাশে আসে। মাপা হয়
   * রেন্ডারের পর (নিচের effect); টেবিল ভিউপোর্টে পুরো ধরে গেলে ০।
   */
  const [endSpacer, setEndSpacer] = useState(0);

  useEffect(() => { writeStored(PAIRED_STORAGE_KEY, paired ? '1' : '0'); }, [paired]);
  useEffect(() => { writeStored(AUTO_DIRECTION_STORAGE_KEY, autoDirection); }, [autoDirection]);
  useEffect(() => { writeStored(AUTO_DIGITS_STORAGE_KEY, String(autoDigits)); }, [autoDigits]);

  /**
   * Brief "সংরক্ষণ হয়েছে" confirmation after the "সংরক্ষণ হচ্ছে…" spinner clears.
   * A toast per typed cell would spam the teacher, so the grid shows this inline
   * flash instead: it appears only on a `saving: true → false` transition (never
   * on first render) and hides itself after 2.5 s or when the next save starts.
   */
  const [justSaved, setJustSaved] = useState(false);
  const prevSavingRef = useRef(saving);
  const savedTimerRef = useRef(null);
  useEffect(() => {
    if (prevSavingRef.current && !saving) {
      setJustSaved(true);
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
      savedTimerRef.current = setTimeout(() => setJustSaved(false), 2500);
    } else if (saving) {
      setJustSaved(false);
    }
    prevSavingRef.current = saving;
  }, [saving]);
  useEffect(() => () => {
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
  }, []);

  const changeDraft = useCallback((key, value) => {
    // What the teacher types is shown in Bangla at once — "50" becomes "৫০"
    // while typing, "৫০" stays "৫০". The commit path (setMark) converts it
    // back to ASCII before saving.
    const next = { ...draftsRef.current, [key]: toBanglaNumber(value ?? '') };
    draftsRef.current = next;
    setDrafts(next);
  }, []);

  useEffect(() => {
    draftsRef.current = drafts;
  }, [drafts]);

  /**
   * A draft/pinned value belongs to ONE term. Switching the evaluation tab must drop
   * them, otherwise the previous term's typed value could be re-pinned into the new one.
   */
  const previousTermRef = useRef(termForTab);
  useEffect(() => {
    if (previousTermRef.current === termForTab) return;
    previousTermRef.current = termForTab;
    draftsRef.current = {};
    pendingRef.current = {};
    editingKey.current = null;
    setDrafts({});
  }, [termForTab]);

  /**
   * Columns grouped by evaluation type — ALL গাঠনিক columns first, then ALL সামষ্টিক
   * columns, then the single-score subjects. `ordered` drives rendering AND keyboard
   * navigation, so Tab / arrows always walk the grid left-to-right, top-to-bottom.
   */
  const columnGroups = useMemo(() => {
    const subjects = Array.isArray(config?.subjects) ? config.subjects : [];
    const groups = { formative: [], summative: [], single: [] };
    subjects.forEach((subject) => {
      if (!subject?.id) return;
      fields
        .filter((field) => field.subjectId === subject.id)
        .forEach((field) => {
          const bucket = field.component === 'formative'
            ? 'formative'
            : field.component === 'summative' ? 'summative' : 'single';
          groups[bucket].push({ ...field, subject });
        });
    });
    return {
      ...groups,
      ordered: GROUP_ORDER.flatMap((groupKey) => groups[groupKey]),
    };
  }, [config, fields]);

  const ordered = columnGroups.ordered;

  /**
   * বিষয় অনুযায়ী কলাম: প্রতি বিষয়ের ঘরগুলো (গাঠনিক → সামষ্টিক → একক)
   * পাশাপাশি। পাশাপাশি-সাজানোতে এটাই প্রদর্শন ক্রম; গ্রুপ-সাজানোতে
   * `ordered`। দুই ক্রমেই একই ঘর, একই কী — শুধু সাজানো বদলায়।
   */
  const subjectColumns = useMemo(() => {
    const subjects = Array.isArray(config?.subjects) ? config.subjects : [];
    const componentOrder = { formative: 0, summative: 1, total: 2 };
    return subjects
      .filter((subject) => subject?.id)
      .map((subject) => ({
        subject,
        fields: fields
          .filter((field) => field.subjectId === subject.id)
          .map((field) => ({ ...field, subject }))
          .sort((a, b) => (componentOrder[a.component] ?? 2) - (componentOrder[b.component] ?? 2)),
      }))
      .filter((entry) => entry.fields.length > 0);
  }, [config, fields]);

  /** পাশাপাশি অপশন শুধু তখনই অর্থবহ যখন গাঠনিক ও সামষ্টিক দুটোই আছে। */
  const canPair = columnGroups.formative.length > 0 && columnGroups.summative.length > 0;
  const pairedLayout = paired && canPair;
  const displayColumns = useMemo(
    () => (pairedLayout ? subjectColumns.flatMap((entry) => entry.fields) : ordered),
    [pairedLayout, subjectColumns, ordered],
  );

  /**
   * Commits one typed cell WITH the active term id — this is the fix for previously
   * entered cells being wiped when the teacher moves to another cell.
   */
  const writeCell = useCallback((studentId, fieldKey, value) => {
    if (typeof setMark === 'function') {
      setMark(studentId, fieldKey, termForTab, value);
      return;
    }
    onEntry?.(studentId, fieldKey, termForTab, value);
  }, [setMark, onEntry, termForTab]);

  /**
   * ঘরে দেখানো কার্যকর নম্বর (মূল + অ্যাক্টিভিটি, পারসেন্টে স্কেল করা) থেকে
   * কাঁচা নম্বর বের করা — সেভ হয় কাঁচা নম্বরই। কার্যকর = (কাঁচা + অ্যাক্টিভিটি)
   * × স্কেল / ১০০, তাই কাঁচা = কার্যকর × ১০০ / স্কেল − অ্যাক্টিভিটি।
   */
  const effectiveToRaw = (typedValue, entry, component) => {
    if (component !== 'formative' || !entry) return typedValue;
    const effective = Number(toEnglishNumber(String(typedValue ?? '')));
    if (!Number.isFinite(effective)) return typedValue;
    const activity = Number(entry.activityTotal) || 0;
    const scale = Number(entry.activityScalePercent);
    if (!Number.isFinite(scale) || scale <= 0) return typedValue;
    const raw = (effective * 100) / scale - activity;
    if (!Number.isFinite(raw)) return typedValue;
    return String(Math.max(0, Math.round(raw * 100) / 100));
  };

  const commitCell = useCallback((studentId, fieldKey, inputValue, entry = null) => {
    const key = cellKey(studentId, fieldKey);
    const hasDraft = Object.prototype.hasOwnProperty.call(draftsRef.current, key);
    const raw = hasDraft ? draftsRef.current[key] : inputValue;
    editingKey.current = null;
    if (raw === undefined || raw === null) return;
    const value = String(raw);
    // Pin the committed value until the store echoes it back (no flicker / no wipe).
    pendingRef.current[key] = { value, at: Date.now() };
    // ঘরে কার্যকর নম্বর (মূল + অ্যাক্টিভিটি) দেখায় — সেভের সময় সেটাকে
    // কাঁচা নম্বরে ফিরিয়ে নিতে হয়, নইলে অ্যাক্টিভিটি দুবার যোগ হতো।
    const parts = String(fieldKey).split(':');
    const component = parts[1] ?? '';
    const resolvedEntry = entry ?? entriesRef.current?.[studentId]?.[parts[0]];
    writeCell(studentId, fieldKey, effectiveToRaw(value, resolvedEntry, component));
  }, [writeCell]);

  // Store → local sync. A focused cell is never touched; a committed cell keeps its
  // typed value until the store confirms it, then the draft is released.
  useEffect(() => {
    if (!safeStudents.length || !ordered.length) return;
    const focusedKey = document.activeElement?.closest?.('input[data-grid]')
      ?.getAttribute?.('data-grid-key') ?? null;
    const now = Date.now();
    setDrafts((previous) => {
      let changed = false;
      const next = { ...previous };
      safeStudents.forEach((student) => {
        ordered.forEach((column) => {
          const key = cellKey(student.id, column.key);
          const remote = displayValue(marks?.[student?.id]?.[column.key]?.[termForTab]);
          // ঘরে যা দেখায় (গাঠনিকের ক্ষেত্রে কার্যকর নম্বর) সেটাই ড্রাফটে বসে —
          // কাঁচা নম্বর বসালে ক্লিকে নম্বর বদলে যেত।
          const columnEntry = entriesRef.current?.[student.id]?.[column.subjectId];
          const shown = column.component === 'formative'
            && columnEntry?.formative !== null && columnEntry?.formative !== undefined
            ? displayValue(columnEntry.formative)
            : remote;
          if (editingKey.current === key || focusedKey === key) {
            if (!Object.prototype.hasOwnProperty.call(next, key) && shown !== '') {
              next[key] = shown;
              changed = true;
            }
            return;
          }
          const pending = pendingRef.current[key];
          if (pending) {
            if (sameValue(pending.value, remote) || now - pending.at > PENDING_TTL_MS) {
              delete pendingRef.current[key];
              if (Object.prototype.hasOwnProperty.call(next, key)) {
                delete next[key];
                changed = true;
              }
              return;
            }
            if (next[key] !== pending.value) {
              next[key] = pending.value;
              changed = true;
            }
            return;
          }
          if (Object.prototype.hasOwnProperty.call(next, key) && next[key] !== shown) {
            next[key] = shown;
            changed = true;
          }
        });
      });
      return changed ? next : previous;
    });
  }, [safeStudents, ordered, marks, termForTab]);

  const rows = useMemo(() => {
    const computed = safeStudents.map((student) => ({
      student,
      result: getResult?.(student.id) ?? { hasAnyMark: false, totalMarks: 0, subjects: [] },
    }));
    return rankClassRows(computed, { assignNewRoll: isConsolidated });
  }, [safeStudents, getResult, isConsolidated]);

  /** `studentId ➔ ranked row` — O(1) lookup instead of a `find` per pupil. */
  const rankMap = useMemo(() => {
    const map = new Map();
    rows.forEach((row) => map.set(row.studentId, row));
    return map;
  }, [rows]);

  /** Presentation order: current roll, or merit position (both ascending). */
  const visibleRows = useMemo(() => {
    const list = [...rows];
    if (sortMode === 'merit') return list.sort((a, b) => a.position - b.position);
    return list.sort((a, b) => (Number(a.student?.roll) || Number.MAX_SAFE_INTEGER)
      - (Number(b.student?.roll) || Number.MAX_SAFE_INTEGER));
  }, [rows, sortMode]);

  /**
   * দৃশ্যমান নম্বর-ঘরগুলো প্রদর্শন ক্রমে — ডেস্কটপে টেবিলের ঘর, মোবাইলে
   * কার্ডের ঘর (অন্যটি `display:none`, তাই offsetParent থাকে না)।
   */
  const visibleInputs = useCallback(() => [...(rootRef.current?.querySelectorAll('input[data-grid]') ?? [])]
    .filter((input) => input.offsetParent !== null), []);

  /**
   * পিনড হেডার এলাকার নিচের কিনারা (viewport px) — টাইপের রো এর নিচে
   * বসবে, ঢাকা পড়বে না। হিসাব: টপবার + গ্রুপ হেডার সারি + সাবজেক্ট
   * সারি + স্ক্রল-বার/ইঙ্গিতের ফালি (~৩৩px)। পিনড বার আংশিক দেখালেও
   * (শুধু ট্যাব, সাবজেক্ট সারি এখনো আসেনি) পুরো হিসাবটাই ধরা হয় —
   * নইলে সাবজেক্ট সারি এসে রো ঢেকে দিত। বার পুরো দেখালে তার আসল
   * মাপের সঙ্গে যেটা বড় সেটাই। মোবাইলে পিনড বার নেই — শুধু টপবার।
   */
  const pinnedAnchorTop = useCallback(() => {
    const topbar = document.querySelector('.app-topbar');
    const headerRow = headerRowRef.current;
    const isDesktopTable = Boolean(headerRow && headerRow.offsetParent !== null);
    const topbarHeight = topbar
      ? topbar.getBoundingClientRect().height
      : (isDesktopTable ? 64 : 0);
    if (!isDesktopTable) return topbarHeight;
    const headerHeight = headerRow.getBoundingClientRect().height;
    const subjectHeight = subjectRowRef.current?.getBoundingClientRect().height ?? 0;
    const estimated = topbarHeight + headerHeight + subjectHeight + 33;
    const pinned = rootRef.current?.querySelector('[data-grid-pinned-bar="true"]');
    const pinnedRect = pinned?.getBoundingClientRect();
    const actual = pinnedRect && pinnedRect.height > 0 ? pinnedRect.bottom : 0;
    return Math.max(estimated, actual);
  }, []);

  /**
   * Scroll-ahead (একই রোতে এগোলে / উপরে ফিরলে / প্রথম-দ্বিতীয় রোতে):
   * ফোকাসের রো-র নিচে অন্তত পরের শিক্ষার্থীর রোটা পুরো দেখা যেতে হবে —
   * চলতি রো পর্দার একদম নিচের কিনারায় আটকে থাকে না। তবে স্ক্রল কখনো
   * টাইপের ঘরটাকেই পর্দার বাইরে ঠেলবে না (মোবাইলের লম্বা কার্ডে
   * পরের কার্ড পুরো দেখাতে গেলে ঠিক সেটাই হতো)।
   * পেজ স্ক্রলই এখানে উল্লম্ব স্ক্রল (ডেস্কটপ টেবিল/মোবাইল কার্ড দুটোই)।
   */
  const scrollAhead = useCallback((input) => {
    const rowEl = input?.closest?.('[data-grid-row]');
    if (!rowEl) return;
    const nextRow = rowEl.nextElementSibling;
    const anchor = nextRow ?? rowEl;
    const rect = anchor.getBoundingClientRect();
    const overflow = rect.bottom - window.innerHeight;
    if (overflow <= 0) return;
    const maxScroll = input.getBoundingClientRect().top - (pinnedAnchorTop() + 2);
    const scroll = Math.min(overflow + 8, Math.max(0, maxScroll));
    if (scroll > 0) window.scrollBy({ top: scroll, behavior: 'instant' });
  }, [pinnedAnchorTop]);

  /**
   * নিচের রোতে অটো এগোলে টাইপের রো উপরে তোলা (গোলামের নিয়ম,
   * ২০২৭-০১-০২): পিনড হেডারের ঠিক নিচে আগের ঠিক একটা শিক্ষার্থীর রো,
   * তার নিচে টাইপের রো — নিচের সব আসন্ন রো দেখা যায়।
   * • প্রথম/দ্বিতীয় রোতে জোর করে স্ক্রল নয় (শুধু scroll-ahead)।
   * • বাকি সব রো এমনিতেই পর্দায় থাকলে (শেষের দিকে / ছোট ক্লাস)
   *   স্ক্রল থেমে যায় — অযথা টানাটানি নয়।
   * • মোবাইল কার্ড এত লম্বা যে আগের কার্ড পুরো + টাইপের ঘর একসঙ্গে
   *   ধরে না — তখন টাইপের কার্ডের মাথা টপবারের নিচে বসে (আগের
   *   কার্ডের শুধু তলা দেখা যায়, এটাই সীমা)।
   * মাউস ক্লিকে এই ফাংশন ডাকা হয় না — ক্লিকে স্ক্রল টানা হয় না।
   * স্ক্রলের পর পিনড বার এসে/বদলে জায়গা নড়লে পরের ফ্রেমে একবার
   * মিলিয়ে নেওয়া হয় (ফোকাস তখনো ওই ঘরেই থাকলে)।
   */
  const positionRowNearTop = useCallback((input) => {
    const rowEl = input?.closest?.('[data-grid-row]');
    if (!rowEl) return;
    // আগের শিক্ষার্থীর রো (মাঝে সেকশন হেডার থাকলেও পেরিয়ে খোঁজে)।
    let prevRow = rowEl.previousElementSibling;
    while (prevRow && !prevRow.hasAttribute('data-grid-row')) {
      prevRow = prevRow.previousElementSibling;
    }
    if (!prevRow) { scrollAhead(input); return; }
    // কত নম্বর রো (০-ভিত্তিক) — প্রথম/দ্বিতীয় রোতে জোর স্ক্রল নয়।
    let rowIndex = 0;
    for (let el = rowEl.previousElementSibling; el; el = el.previousElementSibling) {
      if (el.hasAttribute('data-grid-row')) rowIndex += 1;
    }
    if (rowIndex < 2) { scrollAhead(input); return; }
    let lastRow = rowEl;
    for (let el = rowEl.nextElementSibling; el; el = el.nextElementSibling) {
      if (el.hasAttribute('data-grid-row')) lastRow = el;
    }
    const GAP = 2;
    const applyPosition = () => {
      const anchorTop = pinnedAnchorTop();
      const prevRect = prevRow.getBoundingClientRect();
      const rowRect = rowEl.getBoundingClientRect();
      // শেষ রো পর্যন্ত সব দেখা যাচ্ছে আর উপরে এক রো আছেই — থামো।
      if (lastRow.getBoundingClientRect().bottom <= window.innerHeight
        && prevRect.top >= anchorTop - 1
        && rowRect.bottom <= window.innerHeight) return;
      const inputRect = input.getBoundingClientRect();
      // আগের রো পুরো + টাইপের ঘর পর্দায় ধরে কি না (মোবাইল কার্ডে ধরে না)।
      const inputBottomInRow = inputRect.bottom - rowRect.top;
      const fitsPrevRow = prevRect.height + inputBottomInRow + GAP
        <= window.innerHeight - anchorTop;
      const desiredTop = anchorTop + GAP;
      const delta = fitsPrevRow
        ? prevRect.top - desiredTop
        : rowRect.top - desiredTop;
      if (Math.abs(delta) > 2) window.scrollBy({ top: delta, behavior: 'instant' });
      // নিরাপত্তা: টাইপের ঘর যেন পিনড হেডারের নিচে ঢাকা না পড়ে,
      // পর্দার নিচ দিয়েও বেরিয়ে না যায়।
      const after = input.getBoundingClientRect();
      if (after.bottom > window.innerHeight - 4) {
        window.scrollBy({ top: after.bottom - (window.innerHeight - 4), behavior: 'instant' });
      } else if (after.top < anchorTop + 2) {
        window.scrollBy({ top: after.top - (anchorTop + 2), behavior: 'instant' });
      }
    };
    applyPosition();
    requestAnimationFrame(() => {
      if (document.activeElement === input) applyPosition();
    });
  }, [pinnedAnchorTop, scrollAhead]);

  /** Arrow/Tab/Enter navigation over the whole grid (row-major, Excel-like). */
  const move = useCallback((event) => {
    const { key } = event;
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Enter', 'Tab'].includes(key)) return;
    const inputs = visibleInputs();
    const index = inputs.indexOf(event.currentTarget);
    if (index < 0) return;
    const width = Math.max(1, displayColumns.length);
    let delta = 0;
    if (key === 'ArrowDown') delta = width;
    else if (key === 'ArrowUp') delta = -width;
    else if (key === 'ArrowRight') delta = 1;
    else if (key === 'ArrowLeft') delta = -1;
    else if (key === 'Enter') delta = event.shiftKey ? -width : width;
    else if (key === 'Tab') delta = event.shiftKey ? -1 : 1;
    event.preventDefault();
    const targetIndex = Math.max(0, Math.min(inputs.length - 1, index + delta));
    const target = inputs[targetIndex];
    target?.focus?.();
    target?.select?.();
    // ArrowDown/Enter-এ নিচের রোতে নামলে অটো-এগোনোর একই নিয়ম:
    // টাইপের রো উপরে, উপরে একটা রো। বাকি দিকে স্ক্রল টানা হয় না।
    if (target && Math.floor(targetIndex / width) > Math.floor(index / width)
      && (key === 'ArrowDown' || key === 'Enter')) {
      positionRowNearTop(target);
    }
  }, [displayColumns.length, positionRowNearTop, visibleInputs]);

  /**
   * অটো এগিয়ে যাওয়া — চলতি ঘর থেকে নির্দিষ্ট দিকে পরের সম্পাদনযোগ্য
   * ঘরে ফোকাস (লক/ডিজেবল ঘর পেরিয়ে যায়)। নতুন ঘরের লেখা সিলেক্ট
   * থাকে, যাতে সরাসরি ওভাররাইট করা যায়।
   *
   * দিক অনুযায়ী ক্রম (sequence) বানিয়ে চলতি ঘরের পরের খোলা ঘরটাই লক্ষ্য:
   * • বিষয় ধরে (শুধু পাশাপাশি-সাজানো): প্রতি বিষয়ে সব শিক্ষার্থীর
   *   গাঠনিক→সামষ্টিক জোড়া নিচে নামে; বিষয় শেষ হলে পরের বিষয়ের
   *   প্রথম শিক্ষার্থী; একদম শেষে থামে। টিক না থাকলে নিচে-এর মতো চলে।
   * • ডানে, গ্রুপ-সাজানো: একই গ্রুপে (গাঠনিক/সামষ্টিক/একক) ডানে;
   *   গ্রুপের শেষ বিষয়ের পর পরের শিক্ষার্থীর ওই গ্রুপের প্রথম ঘরে
   *   ঘুরে আসে (অন্য গ্রুপে ঢোকে না); শেষ শিক্ষার্থীতে থামে।
   * • ডানে, পাশাপাশি-সাজানো: গা→সা→পরের বিষয়… সারির শেষের পর পরের
   *   শিক্ষার্থীর প্রথম গাঠনিকে; শেষ শিক্ষার্থীতে থামে।
   * • বামে/নিচে: আগের মতোই, প্রান্তে থামে (ঘোরে না)।
   */
  const advanceFrom = useCallback((currentInput) => {
    if (autoDirection === 'off' || !currentInput) return;
    const inputs = visibleInputs();
    const index = inputs.indexOf(currentInput);
    if (index < 0) return;
    const width = Math.max(1, displayColumns.length);
    const rowCount = Math.ceil(inputs.length / width);
    const row = Math.floor(index / width);
    const column = index % width;
    const direction = autoDirection === 'subject' && !pairedLayout ? 'down' : autoDirection;
    let target = null;
    const nextEnabledIn = (sequence) => {
      const at = sequence.indexOf(index);
      if (at < 0) return null;
      for (let i = at + 1; i < sequence.length; i += 1) {
        if (!inputs[sequence[i]].disabled) return inputs[sequence[i]];
      }
      return null;
    };
    if (direction === 'subject') {
      // বিষয় ধরে: বিষয় → শিক্ষার্থী → (গাঠনিক, সামষ্টিক) ক্রম।
      const columnOf = new Map(displayColumns.map((field, col) => [field.key, col]));
      const sequence = [];
      subjectColumns.forEach(({ fields: subjectFields }) => {
        for (let r = 0; r < rowCount; r += 1) {
          subjectFields.forEach((field) => {
            const col = columnOf.get(field.key);
            if (col !== undefined && r * width + col < inputs.length) sequence.push(r * width + col);
          });
        }
      });
      target = nextEnabledIn(sequence);
    } else if (direction === 'right' && !pairedLayout) {
      // ডানে (গ্রুপ): শুধু চলতি গ্রুপের কলামগুলো, সারি ধরে ঘুরে আসে।
      const group = groupKeyOf(displayColumns[column]);
      const groupColumns = displayColumns
        .map((field, col) => (groupKeyOf(field) === group ? col : -1))
        .filter((col) => col >= 0);
      const sequence = [];
      for (let r = 0; r < rowCount; r += 1) {
        groupColumns.forEach((col) => {
          if (r * width + col < inputs.length) sequence.push(r * width + col);
        });
      }
      target = nextEnabledIn(sequence);
    } else if (direction === 'right') {
      // ডানে (পাশাপাশি): পুরো গ্রিড সারি ধরে — সারি শেষে পরের জন।
      target = nextEnabledIn(inputs.map((_, i) => i));
    } else if (direction === 'left') {
      for (let i = index - 1; i >= 0 && Math.floor(i / width) === row; i -= 1) {
        if (!inputs[i].disabled) { target = inputs[i]; break; }
      }
    } else if (direction === 'down') {
      for (let i = index + width; i < inputs.length; i += width) {
        if (!inputs[i].disabled) { target = inputs[i]; break; }
      }
    }
    if (target) {
      target.focus();
      target.select?.();
      // নিচের রোতে গেলে (নিচে / বিষয় ধরে পরের জন / ডানে ঘুরে পরের জন)
      // টাইপের রো উপরে ওঠে, উপরে একটা রো থাকে; একই রোতে বা উপরে
      // ফিরলে (বিষয় শেষে প্রথম জন) আগের হালকা scroll-ahead-ই থাকে।
      const targetRow = Math.floor(inputs.indexOf(target) / width);
      if (targetRow > row) positionRowNearTop(target);
      else scrollAhead(target);
    }
  }, [autoDirection, displayColumns, pairedLayout, positionRowNearTop, scrollAhead, subjectColumns, visibleInputs]);

  /**
   * ঘরে লেখা — আগের মতোই ড্রাফট বসে; সঙ্গে অটো-এগিয়ে-যাওয়ার ডিজিট
   * গণনা: শুধু নতুন লেখা ডিজিট গণনায় আসে (বাংলা ডিজিটও, দশমিক বিন্দু
   * নয়)। সিলেক্ট করা লেখা ওভাররাইট করলে গণনা নতুন করে শুরু হয়
   * (ফোকাসে শূন্য করা থাকে), ব্যাকস্পেসে গণনা এক কমে — ব্যাকস্পেসে
   * কখনো ফোকাস সরে না। গণনা সেটিংয়ে পৌঁছালেই পরের ঘরে যায়; বর্তমান
   * ঘরটি blur-এ আগের নিয়মেই সেভ হয়।
   */
  const handleCellChange = useCallback((key, event) => {
    const previous = draftsRef.current[key] ?? '';
    const nextValue = event.target.value;
    changeDraft(key, nextValue);
    if (autoDirection === 'off') return;
    if (typedRef.current.key !== key) typedRef.current = { key, count: 0 };
    const native = event.nativeEvent ?? {};
    const inputType = native.inputType ?? '';
    if (inputType.startsWith('delete')) {
      typedRef.current.count = Math.max(0, typedRef.current.count - 1);
      return;
    }
    let added = 0;
    if (typeof native.data === 'string' && native.data !== '') {
      added = digitCount(native.data);
    } else if (nextValue !== previous) {
      // পেস্ট/IME: নতুন ডিজিটের পার্থক্য; ওভাররাইট পেস্টে পুরো নতুন মান।
      const diff = digitCount(nextValue) - digitCount(previous);
      added = diff > 0 ? diff : digitCount(nextValue);
    }
    if (added <= 0) return;
    typedRef.current.count += added;
    if (typedRef.current.count >= autoDigits) {
      typedRef.current = { key: null, count: 0 };
      advanceFrom(event.currentTarget);
    }
  }, [advanceFrom, autoDigits, autoDirection, changeDraft]);

  /** `{ [studentId]: { [subjectId]: {formative, summative, total} } }` of this tab. */
  const entries = useMemo(() => {
    const map = {};
    const subjects = Array.isArray(config?.subjects) ? config.subjects : [];
    safeStudents.forEach((student) => {
      map[student.id] = {};
      subjects.forEach((subject) => {
        if (!subject?.id) return;
        map[student.id][subject.id] = subjectTermEntry(
          subject, marks?.[student.id] ?? {}, entryTerm, passMark,
          typeof activityFor === 'function'
            ? activityFor(student.id, subject.id, entryTerm) ?? null
            : null,
        );
      });
    });
    return map;
  }, [safeStudents, config, marks, entryTerm, passMark, activityFor]);
  entriesRef.current = entries;

  const goldenOf = (studentId) => {
    const subjects = Array.isArray(config?.subjects) ? config.subjects : [];
    if (!subjects.length) return false;
    const row = entries?.[studentId] ?? {};
    return subjects.every((subject) => {
      const entry = row?.[subject?.id];
      return Boolean(entry?.hasAnyMark) && Number(entry?.percent) >= goldenMark;
    });
  };

  const valueOf = (student, field, entry) => {
    const key = cellKey(student.id, field.key);
    if (Object.prototype.hasOwnProperty.call(drafts, key)) return drafts[key];
    // গাঠনিক ঘরে কার্যকর নম্বর দেখায় (মূল + অ্যাক্টিভিটি, পারসেন্টে স্কেল করা,
    // পূর্ণমানে আটকানো) — এটাই ফলাফলে ধরা হয়। অন্য ঘরে কাঁচা নম্বরই দেখায়।
    if (field.component === 'formative' && entry?.formative !== null && entry?.formative !== undefined) {
      return displayValue(entry.formative);
    }
    return displayValue(marks?.[student.id]?.[field.key]?.[termForTab]);
  };

  const renderInput = (student, field) => {
    const key = cellKey(student.id, field.key);
    const entry = entries?.[student.id]?.[field.subjectId];
    const value = valueOf(student, field, entry);
    const blank = value === '' || value === null || value === undefined;
    // The displayed value is Bangla ("৫০") — convert back before judging
    // it, otherwise every Bangla mark looked invalid (red) while typing.
    const numeric = blank ? null : Number(toEnglishNumber(value));
    const invalid = numeric !== null
      && (!Number.isFinite(numeric) || numeric < 0 || numeric > fieldLimit(field));
    // নিজের বিষয় নয় — এই ঘর লক থাকে (অ্যাডমিনের সব বিষয় খোলা)।
    // শাখাও মেলে — অন্য শাখার একই বিষয়ে লেখা যাবে না।
    const cellDisabled = disabled || (typeof canEditSubject === 'function' && !canEditSubject(field.subjectId, student?.section ?? null));
    // Proofing (error > combined-fail > single-component > golden) wins over the
    // section tint; the `mark-cell-invalid` class keeps the error focus ring too.
    const tone = cellDisabled ? '' : proofTone({
      entry,
      numeric,
      fieldMax: fieldLimit(field),
      passMark,
      goldenMark,
      invalid,
    });
    const groupStyle = GROUP_STYLE[field.component] ?? GROUP_STYLE.single;
    // অ্যাক্টিভিটি মূল ঘরেই যোগ হয় (valueOf কার্যকর নম্বর দেখায়) — আলাদা
    // (+৫) চিহ্ন দেখানো হয় না।
    // সংখ্যা যত বড় হবে ঘর তত বড় হবে — `size` পুরনো ব্রাউজারের ফলব্যাক,
    // আধুনিক ব্রাউজারে `.mark-cell`-এর `field-sizing: content` মাপ দেয়।
    const inputSize = Math.max(3, String(value ?? '').length + 1);
    return (
      <span className="flex min-w-0 flex-1 items-center justify-center gap-1">
        <input
          data-grid="true"
          data-grid-key={key}
          data-group={field.component === 'formative' || field.component === 'summative' ? field.component : 'single'}
          aria-label={`${student.name}, ${field.label}`}
          disabled={cellDisabled}
          type="text"
          inputMode="decimal"
          size={inputSize}
          className={clsx('mark-cell min-w-0 flex-1', groupStyle.input, tone, invalid && 'mark-cell-invalid')}
          value={value}
          onFocus={(event) => {
            editingKey.current = key;
            // নতুন ঘরে ডিজিট গণনা শূন্য থেকে — সিলেক্ট করা লেখা
            // ওভাররাইট করলে গণনা তাজা ডিজিট দিয়েই হয়।
            typedRef.current = { key, count: 0 };
            if (!Object.prototype.hasOwnProperty.call(draftsRef.current, key)) {
              // ঘরে কার্যকর নম্বরই দেখায় — ক্লিক করলেও সেই নম্বরটাই বসে
              // (কাঁচা নম্বর নয়), নইলে ক্লিকে নম্বর বদলে যেত। সেভের সময়
              // কার্যকর থেকে কাঁচা বের করে নেওয়া হয় (commitCell)।
              const shown = field.component === 'formative'
                && entry?.formative !== null && entry?.formative !== undefined
                ? displayValue(entry.formative)
                : displayValue(marks?.[student.id]?.[field.key]?.[termForTab]);
              changeDraft(key, shown);
            }
          }}
          onChange={(event) => handleCellChange(key, event)}
          onBlur={(event) => commitCell(student.id, field.key, event.currentTarget.value, entry)}
          onKeyDown={move}
        />
      </span>
    );
  };

  const rankOf = (studentId) => rankMap.get(studentId) ?? null;

  /** Saved remark of a pupil for the ACTIVE term (undefined when the caller has none). */
  const remarkOf = (studentId) => {
    if (typeof getRemark !== 'function') return '';
    return String(getRemark(studentId) ?? '');
  };

  /**
   * নতুন রোল of one pupil: the consolidated map wins; the consolidated tab falls back to
   * its own ranking. A per-term tab therefore shows `—` until বার্ষিক ফলাফল exists.
   */
  const newRollOf = (studentId) => {
    if (newRollMap && Object.prototype.hasOwnProperty.call(newRollMap, studentId)) {
      return newRollMap[studentId];
    }
    if (!isConsolidated) return null;
    return rankOf(studentId)?.newRoll ?? null;
  };

  /** The group buckets that actually carry columns, in display order. */
  const activeGroups = useMemo(
    () => GROUP_ORDER.filter((groupKey) => columnGroups[groupKey].length > 0),
    [columnGroups],
  );

  /** Trailing result columns (গাঠনিক মোট … মন্তব্য) — the ফলাফল তৈরি section. */
  const resultColumnCount = 6 + (showNewRoll ? 1 : 0) + 1;

  /**
   * Section tabs for the pinned bar — same order as the in-table group header row.
   * পাশাপাশি-সাজানোতে ট্যাব হয় প্রতি বিষয় (ক্লিকে সেই বিষয়ের জোড়া মাঝখানে
   * আসে) — হেডার সারির ঘরসংখ্যার সঙ্গে মিলিয়ে।
   */
  const pinnedTabs = useMemo(() => {
    if (pairedLayout) {
      return [
        ...subjectColumns.map(({ subject, fields: subjectFields }) => ({
          key: `subject:${subject.id}`,
          label: subject.name,
          hint: subjectFields.map((field) => GROUP_STYLE[groupKeyOf(field)].label.replace(' মূল্যায়ন', '')).join(' + '),
          head: 'mark-group-head-single',
        })),
        {
          key: 'result',
          label: GROUP_STYLE.result.label,
          hint: GROUP_STYLE.result.hint,
          head: GROUP_STYLE.result.head,
        },
      ];
    }
    return [...activeGroups, 'result'].map((groupKey) => ({
      key: groupKey,
      label: GROUP_STYLE[groupKey].label,
      hint: GROUP_STYLE[groupKey].hint,
      head: GROUP_STYLE[groupKey].head,
    }));
  }, [activeGroups, pairedLayout, subjectColumns]);

  /**
   * Subject-header cells for the pinned bar — same order, labels and tints as the
   * in-table subject row (thead row 2), so the pinned copy looks identical.
   * The pinned bar measures each cell's real offset/width from the row itself.
   */
  const subjectCells = useMemo(() => {
    // পাশাপাশি-সাজানোতে সাবজেক্ট সারিতে বিষয়ের নামের বদলে গাঠনিক/সামষ্টিক
    // সাব-লেবেল থাকে (বিষয়ের নাম উপরের গ্রুপ হেডারে) — পিনড কপিও তাই।
    const cells = displayColumns.map((field) => {
      const groupKey = groupKeyOf(field);
      return {
        key: `subject-${field.key}`,
        label: pairedLayout
          ? (field.component === 'formative' ? 'গাঠনিক' : field.component === 'summative' ? 'সামষ্টিক' : 'একক')
          : (field.subject?.name ?? field.subjectName ?? ''),
        sub: `(${toBanglaNumber(fieldLimit(field))})`,
        className: clsx(GROUP_STYLE[groupKey].cell, GROUP_STYLE[groupKey].edge),
      };
    });
    const resultCells = [
      { key: 'subject-result-formative-total', label: 'গাঠনিক মোট', sub: '', className: clsx(GROUP_STYLE.result.cell, GROUP_STYLE.result.edge) },
      { key: 'subject-result-summative-total', label: 'সামষ্টিক মোট', sub: '', className: GROUP_STYLE.result.cell },
      { key: 'subject-result-total', label: 'মোট', sub: '', className: GROUP_STYLE.result.cell },
      { key: 'subject-result-gpa', label: 'GPA', sub: '', className: GROUP_STYLE.result.cell },
      { key: 'subject-result-grade', label: 'গ্রেড', sub: '', className: GROUP_STYLE.result.cell },
      { key: 'subject-result-merit', label: 'মেধাক্রম', sub: '', className: GROUP_STYLE.result.cell },
    ];
    if (showNewRoll) {
      resultCells.push({ key: 'subject-result-newroll', label: 'নতুন রোল', sub: '', className: GROUP_STYLE.result.cell });
    }
    resultCells.push({ key: 'subject-result-remark', label: 'মন্তব্য', sub: '', className: GROUP_STYLE.result.cell });
    return [...cells, ...resultCells];
  }, [displayColumns, pairedLayout, showNewRoll]);

  /**
   * শেষের স্ক্রল-জায়গা মাপা: উপরের স্ক্রল বার একদম শেষে টানলে শেষ নম্বর
   * কলামটি আটকে-থাকা শিক্ষার্থী কলামের ঠিক পাশে আসতে হবে। দরকারি
   * অতিরিক্ত জায়গা = দৃশ্যমান প্রস্থ − শিক্ষার্থী কলাম − (শেষ নম্বর
   * কলামের শুরু থেকে টেবিলের শেষ পর্যন্ত অংশ)। টেবিল পুরো ধরে গেলে
   * (স্ক্রলই লাগে না) জায়গা ০। জানালা/কলাম বদলালে আবার মাপা হয়।
   */
  useEffect(() => {
    const wrap = tableWrapRef.current;
    const table = tableRef.current;
    if (!wrap || !table) return undefined;
    const measure = () => {
      const nameTh = table.querySelector('thead th');
      const inputs = table.querySelectorAll('tbody tr:first-child input[data-grid]');
      const lastInput = inputs[inputs.length - 1];
      if (!nameTh || !lastInput) { setEndSpacer(0); return; }
      const wrapRect = wrap.getBoundingClientRect();
      const tableRect = table.getBoundingClientRect();
      const nameWidth = nameTh.getBoundingClientRect().width;
      const lastLeft = lastInput.closest('td').getBoundingClientRect().left
        - wrapRect.left + wrap.scrollLeft;
      const spacerWidth = table.querySelector('th[data-spacer]')?.getBoundingClientRect().width ?? 0;
      const tableWidth = tableRect.width - spacerWidth;
      const needed = tableWidth > wrap.clientWidth
        ? Math.max(0, Math.round(wrap.clientWidth - nameWidth - (tableWidth - lastLeft)))
        : 0;
      setEndSpacer((previous) => (previous === needed ? previous : needed));
    };
    measure();
    const raf = requestAnimationFrame(measure);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(wrap);
    observer?.observe(table);
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [pairedLayout, displayColumns.length, safeStudents.length]);

  /**
   * Click a section header → scroll the grid so that section sits in the MIDDLE of
   * the visible display. The sticky শিক্ষার্থী column stays put, so the section is
   * centred in the space to its right; a section wider than that space is shown
   * from its first column instead. ONE click, instantly: `behavior: 'smooth'` never
   * finished — the pinned bar's scroll-sync echo (its own scroll event, fired
   * asynchronously) kept resetting the table's scrollLeft mid-animation, so each
   * click moved only a few pixels and the teacher had to click many times.
   * `behavior: 'instant'` jumps in one step (and ignores any CSS
   * `scroll-behavior`), and the sync in GridPinnedBar now ignores its own
   * programmatic echoes — so the target is reached on the first click.
   */
  const centerSection = useCallback((sectionKey) => {
    const wrap = tableWrapRef.current;
    if (!wrap) return;
    const cells = [...wrap.querySelectorAll(`th[data-section="${sectionKey}"]`)];
    if (!cells.length) return;
    const first = cells[0];
    const last = cells[cells.length - 1];
    const wrapRect = wrap.getBoundingClientRect();
    const firstRect = first.getBoundingClientRect();
    const lastRect = last.getBoundingClientRect();
    const sectionLeft = wrap.scrollLeft + (firstRect.left - wrapRect.left);
    const sectionWidth = lastRect.right - firstRect.left;
    const stickyTh = wrap.querySelector('thead th.sticky');
    const stickyWidth = stickyTh ? stickyTh.getBoundingClientRect().width : 0;
    const visibleWidth = Math.max(1, wrap.clientWidth - stickyWidth);
    const target = sectionWidth >= visibleWidth
      ? sectionLeft - stickyWidth
      : sectionLeft + sectionWidth / 2 - stickyWidth - visibleWidth / 2;
    const max = Math.max(0, wrap.scrollWidth - wrap.clientWidth);
    wrap.scrollTo({ left: Math.max(0, Math.min(max, target)), behavior: 'instant' });
  }, []);

  /** One clickable group header — label + hint, hover hint so teachers discover it. */
  const renderGroupHeader = (groupKey) => (
    <button
      type="button"
      onClick={() => centerSection(groupKey)}
      className="block w-full cursor-pointer rounded-md px-1 py-0.5 transition hover:bg-white/40 hover:underline hover:underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/60 dark:hover:bg-white/10"
      title={`${GROUP_STYLE[groupKey].label} — ক্লিক করলে এই অংশ মাঝখানে আসবে`}
      aria-label={`${GROUP_STYLE[groupKey].label} মাঝখানে দেখুন`}
    >
      {GROUP_STYLE[groupKey].label}
      <span className="ml-1 block text-[10px] font-normal opacity-80">
        {GROUP_STYLE[groupKey].hint}
      </span>
    </button>
  );

  /** পাশাপাশি-সাজানোতে বিষয়ের গ্রুপ হেডার — ক্লিকে বিষয়ের জোড়া মাঝখানে আসে। */
  const renderSubjectHeader = ({ subject, fields: subjectFields }) => (
    <button
      type="button"
      onClick={() => centerSection(`subject:${subject.id}`)}
      className="block w-full cursor-pointer rounded-md px-1 py-0.5 transition hover:bg-white/40 hover:underline hover:underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/60 dark:hover:bg-white/10"
      title={`${subject.name} — ক্লিক করলে এই বিষয় মাঝখানে আসবে`}
      aria-label={`${subject.name} মাঝখানে দেখুন`}
    >
      {subject.name}
      <span className="ml-1 block text-[10px] font-normal opacity-80">
        {subjectFields.map((field) => (field.component === 'formative' ? 'গাঠনিক' : field.component === 'summative' ? 'সামষ্টিক' : 'একক')).join(' + ')}
      </span>
    </button>
  );

  return (
    <div ref={rootRef} className="min-w-0 rounded-xl border border-slate-200 dark:border-slate-700">
      {onSortModeChange || canPair || !disabled ? (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-slate-100 px-2.5 py-1.5 dark:border-slate-800">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-semibold text-slate-500" title="তীরচিহ্ন / Tab / Enter দিয়ে ঘর বদলান · খালি ঘর ০ হিসেবে গণ্য হবে">
            <Info size={12} aria-hidden="true" />
            তীরচিহ্ন / Tab / Enter · খালি ঘর ০
            {saving ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-2 py-0.5 font-bold text-brand-700 dark:bg-brand-900/40 dark:text-brand-200">
                <Spinner size="xs" tone="brand" label="নম্বর সংরক্ষণ হচ্ছে…" /> সংরক্ষণ হচ্ছে…
              </span>
            ) : justSaved ? (
              <span role="status" className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2 py-0.5 font-bold text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-200">
                <CheckCircle2 size={12} aria-hidden="true" /> সংরক্ষণ হয়েছে
              </span>
            ) : null}
            {/* Group legend একই সারিতে — আলাদা সারি লাগে না */}
            {activeGroups.map((groupKey) => (
              <span key={groupKey} className={clsx('badge border px-2 py-0 text-[10px]', GROUP_STYLE[groupKey].head)}>
                {GROUP_STYLE[groupKey].label}
                <span className="font-normal opacity-80">· {toBanglaNumber(columnGroups[groupKey].length)} কলাম</span>
              </span>
            ))}
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            {canPair ? (
              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-brand-700"
                  checked={paired}
                  onChange={(event) => {
                    setPaired(event.target.checked);
                    // 'বিষয় ধরে' শুধু পাশাপাশি-সাজানোতে চলে — টিক তুললে
                    // দিক নিচে-তে ফিরে যায় (একই ধারার নিচে-নামা চলন)।
                    if (!event.target.checked && autoDirection === 'subject') {
                      setAutoDirection('down');
                    }
                  }}
                />
                বিষয় অনুযায়ী গাঠনিক+সামষ্টিক পাশাপাশি
              </label>
            ) : null}
            {!disabled ? (
              <>
                <label className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  অটো এগিয়ে যান
                  <select
                    className="input-base h-8 w-[6.75rem] rounded-lg px-2 py-0 text-xs"
                    value={autoDirection}
                    onChange={(event) => {
                      setAutoDirection(event.target.value);
                      // 'বিষয় ধরে' বাছলেই পাশাপাশি টিক নিজে বসে যায়।
                      if (event.target.value === 'subject') setPaired(true);
                    }}
                    aria-label="অটো এগিয়ে যাওয়ার দিক"
                  >
                    <option value="right">ডানে</option>
                    <option value="down">নিচে</option>
                    <option value="left">বামে</option>
                    <option value="subject" disabled={!canPair}>বিষয় ধরে</option>
                    <option value="off">বন্ধ</option>
                  </select>
                </label>
                <label className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  <select
                    className="input-base h-8 w-[5.75rem] rounded-lg px-2 py-0 text-xs"
                    value={autoDigits}
                    onChange={(event) => setAutoDigits(Number(event.target.value))}
                    aria-label="অটো এগিয়ে যাওয়ার ডিজিট সংখ্যা"
                    disabled={autoDirection === 'off'}
                  >
                    <option value={1}>১ ডিজিট</option>
                    <option value={2}>২ ডিজিট</option>
                    <option value={3}>৩ ডিজিট</option>
                  </select>
                  লিখলেই
                </label>
              </>
            ) : null}
          {onSortModeChange ? (
          <label className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
            <ArrowDownUp size={13} aria-hidden="true" /> ক্রম
            <select
              className="input-base h-8 w-32 rounded-lg px-2 py-0 text-xs"
              value={sortMode}
              onChange={(event) => onSortModeChange(event.target.value)}
              aria-label="সাজানোর ক্রম"
            >
              <option value="roll">বর্তমান রোল</option>
              <option value="merit">মেধাক্রম</option>
            </select>
          </label>
          ) : null}
          </div>
        </div>
      ) : null}

      {/* Group legend: which tint belongs to which evaluation group. */}
      {activeGroups.length && !(onSortModeChange || canPair || !disabled) ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-2.5 py-1.5 dark:border-slate-800">
          {activeGroups.map((groupKey) => (
            <span key={groupKey} className={clsx('badge border', GROUP_STYLE[groupKey].head)}>
              {GROUP_STYLE[groupKey].label}
              <span className="font-normal opacity-80">· {toBanglaNumber(columnGroups[groupKey].length)} কলাম</span>
            </span>
          ))}
        </div>
      ) : null}

      {/* Desktop / tablet: one spreadsheet row per pupil. */}
      <GridPinnedBar
        tableWrapRef={tableWrapRef}
        headerRowRef={headerRowRef}
        subjectRowRef={subjectRowRef}
        tabs={pinnedTabs}
        subjectCells={subjectCells}
        onTabClick={centerSection}
        label="নম্বর গ্রিড পাশে স্ক্রল করুন"
      />
      <div ref={tableWrapRef} className="hidden max-w-full overflow-x-auto grid-scroll-hidden md:block">
        <table ref={tableRef} className="table-base min-w-[980px]">
          <thead>
            <tr ref={headerRowRef}>
              <th rowSpan={2} style={{ zIndex: 30 }} className="sticky left-0 top-0 shadow-[4px_0_6px_-4px_rgba(15,23,42,0.25)]">শিক্ষার্থী / রোল</th>
              {pairedLayout ? subjectColumns.map((entry) => (
                <th
                  key={`subject-group-${entry.subject.id}`}
                  colSpan={entry.fields.length}
                  className={clsx('top-0 z-20 text-center', GROUP_STYLE.single.head, GROUP_STYLE.single.edge)}
                >
                  {renderSubjectHeader(entry)}
                </th>
              )) : activeGroups.map((groupKey) => (
                <th
                  key={`group-${groupKey}`}
                  colSpan={columnGroups[groupKey].length}
                  className={clsx('top-0 z-20 text-center', GROUP_STYLE[groupKey].head, GROUP_STYLE[groupKey].edge)}
                >
                  {renderGroupHeader(groupKey)}
                </th>
              ))}
              {/* ফলাফল তৈরি — its own clickable header over the trailing result columns. */}
              <th
                colSpan={resultColumnCount}
                className={clsx('top-0 z-20 text-center', GROUP_STYLE.result.head, GROUP_STYLE.result.edge)}
              >
                {renderGroupHeader('result')}
              </th>
              {/* শেষের স্ক্রল-জায়গা: স্ক্রল বার একদম শেষে টানলে শেষ নম্বর
                  কলাম শিক্ষার্থী কলামের ঠিক পাশে আসে (endSpacer মাপা)।
                  পিনড বার এই ঘরটি গণনায় ধরে না (data-spacer)। */}
              <th
                data-spacer="true"
                aria-hidden="true"
                className="border-0 bg-transparent p-0"
                style={{ width: endSpacer, minWidth: endSpacer, maxWidth: endSpacer }}
              />
            </tr>
            <tr ref={subjectRowRef}>
              {displayColumns.map((field) => {
                const groupKey = groupKeyOf(field);
                return (
                  <th
                    key={`head-${field.key}`}
                    data-section={pairedLayout ? `subject:${field.subjectId}` : groupKey}
                    className={clsx('top-[2.4rem] z-10 text-center', GROUP_STYLE[groupKey].cell, GROUP_STYLE[groupKey].edge)}
                    title={`${field.subject?.name ?? field.subjectName} · ${field.label}`}
                  >
                    <span className="block max-w-24 truncate">
                      {pairedLayout
                        ? (field.component === 'formative' ? 'গাঠনিক' : field.component === 'summative' ? 'সামষ্টিক' : 'একক')
                        : (field.subject?.name ?? field.subjectName)}
                    </span>
                    <span className="block text-[10px] font-normal opacity-70">({toBanglaNumber(fieldLimit(field))})</span>
                  </th>
                );
              })}
              <th data-section="result" className={clsx('top-[2.4rem] z-10 text-center', GROUP_STYLE.result.cell, GROUP_STYLE.result.edge)}>গাঠনিক মোট</th>
              <th data-section="result" className={clsx('top-[2.4rem] z-10 text-center', GROUP_STYLE.result.cell)}>সামষ্টিক মোট</th>
              <th data-section="result" className={clsx('top-[2.4rem] z-10 text-center', GROUP_STYLE.result.cell)}>মোট</th>
              <th data-section="result" className={clsx('top-[2.4rem] z-10 text-center', GROUP_STYLE.result.cell)}>GPA</th>
              <th data-section="result" className={clsx('top-[2.4rem] z-10 text-center', GROUP_STYLE.result.cell)}>গ্রেড</th>
              <th data-section="result" className={clsx('top-[2.4rem] z-10 text-center', GROUP_STYLE.result.cell)}>মেধাক্রম</th>
              {showNewRoll ? <th data-section="result" className={clsx('top-[2.4rem] z-10 text-center', GROUP_STYLE.result.cell)}>নতুন রোল</th> : null}
              <th data-section="result" className={clsx('top-[2.4rem] z-10 text-center', GROUP_STYLE.result.cell)}>মন্তব্য</th>
              <th
                data-spacer="true"
                aria-hidden="true"
                className="border-0 bg-transparent p-0"
                style={{ width: endSpacer, minWidth: endSpacer, maxWidth: endSpacer }}
              />
            </tr>
          </thead>
          <tbody ref={gridRef}>
            {visibleRows.map(({ student, result }) => {
              const golden = goldenOf(student.id);
              const rankRow = rankOf(student.id);
              return (
                <tr key={student.id} data-grid-row="true">
                  <td className="sticky left-0 z-10 border-r border-slate-200 bg-white shadow-[4px_0_6px_-4px_rgba(15,23,42,0.25)] dark:border-slate-700 dark:bg-slate-900">
                    <div className="flex items-start gap-1.5">
                      <button
                        type="button"
                        className="text-left"
                        onClick={() => onShowStudent?.(student)}
                        title="পূর্ণাঙ্গ তথ্য ও ফলাফল দেখুন"
                        aria-label={`${student.name} এর পূর্ণাঙ্গ তথ্য ও ফলাফল`}
                      >
                        <span className="inline-flex flex-wrap items-center gap-1 font-bold text-brand-800 underline decoration-brand-300 underline-offset-2 hover:decoration-brand-700 dark:text-brand-200">
                          {student.name}
                          {golden ? (
                            <span className="badge bg-amber-100 text-amber-800" title="সব বিষয়ে ৮০+ — গোল্ডেন ব্যাজ">
                              <Crown size={11} strokeWidth={2.6} aria-hidden="true" /> গোল্ডেন
                            </span>
                          ) : null}
                        </span>
                      </button>
                      {onShowStudent ? (
                        <button
                          type="button"
                          onClick={() => onShowStudent(student)}
                          className="mt-0.5 shrink-0 rounded p-0.5 text-slate-400 transition hover:bg-slate-100 hover:text-brand-700 dark:hover:bg-slate-800"
                          title="পূর্ণাঙ্গ তথ্য"
                          aria-label={`${student.name} এর পূর্ণাঙ্গ তথ্য`}
                        >
                          <Info size={12} aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>
                    <div className="text-[10px] text-slate-400">রোল {toBanglaNumber(student.roll)}</div>
                  </td>
                  {displayColumns.map((field) => {
                    const groupKey = groupKeyOf(field);
                    return (
                      <td
                        key={field.key}
                        className={clsx('min-w-16 p-1', GROUP_STYLE[groupKey].cell, GROUP_STYLE[groupKey].edge)}
                      >
                        {renderInput(student, field)}
                      </td>
                    );
                  })}
                  <td data-component-total="formative" className={clsx('font-semibold', GROUP_STYLE.result.cell, GROUP_STYLE.result.edge)}>{toBanglaNumber(componentTotalsOf(result).formative)}</td>
                  <td data-component-total="summative" className={clsx('font-semibold', GROUP_STYLE.result.cell)}>{toBanglaNumber(componentTotalsOf(result).summative)}</td>
                  <td className={clsx('font-bold', GROUP_STYLE.result.cell)}>{toBanglaNumber(result?.totalMarks ?? 0)}</td>
                  <td className={GROUP_STYLE.result.cell}>{result?.gpa == null ? '—' : formatBanglaDecimal(result.gpa, 2)}</td>
                  <td className={GROUP_STYLE.result.cell}>
                    <button
                      type="button"
                      onClick={() => onShowResult?.(student)}
                      aria-label={`${student.name} এর ফলাফল`}
                      disabled={!onShowResult}
                      className={`badge ${result?.isPass ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'} underline-offset-2 hover:underline`}
                    >
                      {result?.grade ?? '—'}
                    </button>
                  </td>
                  <td className={GROUP_STYLE.result.cell}>{toBanglaNumber(result?.hasAnyMark ? rankRow?.position ?? '—' : '—')}</td>
                  {showNewRoll ? (
                    <td className={clsx('font-bold text-brand-700 dark:text-brand-300', GROUP_STYLE.result.cell)}>
                      {toBanglaNumber(newRollOf(student.id) ?? '—')}
                    </td>
                  ) : null}
                  <td className={clsx('min-w-32 align-top', GROUP_STYLE.result.cell)}>
                    {/* মন্তব্য — the ONLY place a remark modal opens (name clicks open the profile). */}
                    <button
                      type="button"
                      onClick={() => (onShowRemark ?? onShowStudent)?.(student)}
                      className="w-full rounded-lg px-1.5 py-1 text-left text-[11px] font-semibold leading-snug text-slate-600 transition hover:bg-brand-50 hover:text-brand-800 dark:text-slate-300 dark:hover:bg-slate-800"
                      title="মন্তব্য দেখুন ও সম্পাদনা করুন"
                      aria-label={`${student.name} এর মন্তব্য`}
                    >
                      {remarkOf(student.id)
                        ? remarkPreview(remarkOf(student.id))
                        : <span className="text-slate-400 underline decoration-dotted underline-offset-2">মন্তব্য লিখুন</span>}
                    </button>
                  </td>
                  <td
                    data-spacer="true"
                    aria-hidden="true"
                    className="border-0 bg-transparent p-0"
                    style={{ width: endSpacer, minWidth: endSpacer, maxWidth: endSpacer }}
                  />
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile: each pupil is a card; গাঠনিক and সামষ্টিক stay in their own tinted areas. */}
      <div className="divide-y divide-slate-100 md:hidden dark:divide-slate-800">
        {visibleRows.map(({ student, result }) => {
          const golden = goldenOf(student.id);
          const rankRow = rankOf(student.id);
          return (
            <div key={student.id} data-grid-row="true" className="p-3">
              <div className="mb-2 flex items-start justify-between gap-2">
                <div className="flex items-start gap-1.5">
                  <button
                    type="button"
                    className="text-left"
                    onClick={() => onShowStudent?.(student)}
                    title="পূর্ণাঙ্গ তথ্য ও ফলাফল দেখুন"
                    aria-label={`${student.name} এর পূর্ণাঙ্গ তথ্য ও ফলাফল`}
                  >
                    <span className="inline-flex flex-wrap items-center gap-1 text-sm font-bold text-brand-800 dark:text-brand-200">
                      {student.name}
                      {golden ? (
                        <span className="badge bg-amber-100 text-amber-800">
                          <Crown size={10} strokeWidth={2.6} aria-hidden="true" /> গোল্ডেন
                        </span>
                      ) : null}
                    </span>
                    <span className="block text-[10px] text-slate-400">রোল {toBanglaNumber(student.roll)}</span>
                  </button>
                  {onShowStudent ? (
                    <button
                      type="button"
                      onClick={() => onShowStudent(student)}
                      className="mt-0.5 shrink-0 rounded p-0.5 text-slate-400 transition hover:bg-slate-100 hover:text-brand-700 dark:hover:bg-slate-800"
                      title="পূর্ণাঙ্গ তথ্য"
                      aria-label={`${student.name} এর পূর্ণাঙ্গ তথ্য`}
                    >
                      <Info size={12} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => onShowResult?.(student)}
                  disabled={!onShowResult}
                  className={`badge ${result?.isPass ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'}`}
                >
                  {result?.grade ?? '—'}
                </button>
              </div>
              <div className="space-y-1.5">
                {pairedLayout ? subjectColumns.map(({ subject, fields: subjectFields }) => (
                  <div
                    key={`${student.id}-subject-${subject.id}`}
                    className={clsx('rounded-lg p-1.5', GROUP_STYLE.single.cell, GROUP_STYLE.single.edge)}
                  >
                    <p className="mb-1 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                      {subject.name}
                    </p>
                    <div className="grid gap-1.5 sm:grid-cols-2">
                      {subjectFields.map((field) => (
                        <label key={field.key} className="flex min-w-0 items-center gap-1.5">
                          <span className="w-20 shrink-0 truncate text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                            {field.component === 'formative' ? 'গাঠনিক' : field.component === 'summative' ? 'সামষ্টিক' : 'একক'}
                            <span className="block text-[9px] font-normal text-slate-400">
                              ({toBanglaNumber(fieldLimit(field))})
                            </span>
                          </span>
                          {renderInput(student, field)}
                        </label>
                      ))}
                    </div>
                  </div>
                )) : activeGroups.map((groupKey) => (
                  <div
                    key={`${student.id}-${groupKey}`}
                    className={clsx('rounded-lg p-1.5', GROUP_STYLE[groupKey].cell, GROUP_STYLE[groupKey].edge)}
                  >
                    <p className="mb-1 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                      {GROUP_STYLE[groupKey].label}
                    </p>
                    <div className="grid gap-1.5 sm:grid-cols-2">
                      {columnGroups[groupKey].map((field) => (
                        <label key={field.key} className="flex min-w-0 items-center gap-1.5">
                          <span className="w-20 shrink-0 truncate text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                            {field.subject?.name ?? field.subjectName}
                            <span className="block text-[9px] font-normal text-slate-400">
                              ({toBanglaNumber(fieldLimit(field))})
                            </span>
                          </span>
                          {renderInput(student, field)}
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              <div className={clsx('mt-1.5 flex flex-wrap items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300', GROUP_STYLE.result.cell)}>
                <span>গাঠনিক মোট {toBanglaNumber(componentTotalsOf(result).formative)}</span>
                <span>· সামষ্টিক মোট {toBanglaNumber(componentTotalsOf(result).summative)}</span>
                <span>· মোট {toBanglaNumber(result?.totalMarks ?? 0)}</span>
                <span>· GPA {result?.gpa == null ? '—' : formatBanglaDecimal(result.gpa, 2)}</span>
                <span>· মেধাক্রম {toBanglaNumber(result?.hasAnyMark ? rankRow?.position ?? '—' : '—')}</span>
                {showNewRoll ? (
                  <span>· নতুন রোল {toBanglaNumber(newRollOf(student.id) ?? '—')}</span>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => (onShowRemark ?? onShowStudent)?.(student)}
                className="mt-1.5 w-full rounded-lg border border-dashed border-slate-300 px-2 py-1.5 text-left text-[11px] font-semibold text-slate-600 transition hover:border-brand-300 hover:bg-brand-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-800"
                aria-label={`${student.name} এর মন্তব্য`}
              >
                <span className="text-slate-400">মন্তব্য: </span>
                {remarkOf(student.id)
                  ? remarkPreview(remarkOf(student.id))
                  : <span className="text-slate-400">মন্তব্য লিখুন</span>}
              </button>
            </div>
          );
        })}
      </div>

      {!visibleRows.length ? (
        <p className="py-8 text-center text-sm text-slate-400">
          <Star size={14} className="mr-1 inline" aria-hidden="true" />
          এই শ্রেণিতে কোনো শিক্ষার্থী নেই।
        </p>
      ) : null}
    </div>
  );
}


