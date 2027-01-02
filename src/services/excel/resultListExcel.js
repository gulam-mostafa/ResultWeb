/**
 * Result LIST Excel (.xlsx) export — the on-screen list, exactly as shown (হুবহু).
 *
 * This is a READ-ONLY report, NOT an upload template:
 * - One workbook, one sheet per class (CLASS_LEVELS order), for the ACTIVE tab
 *   only — clicking another tab downloads that term's own file.
 * - Each sheet mirrors the grid columns as displayed: রোল | শাখা | নাম |
 *   subject marks (গাঠনিক/সামষ্টিক per subject) | গাঠনিক মোট | সামষ্টিক মোট |
 *   মোট | GPA | গ্রেড | মেধাক্রম | নতুন রোল (when it exists) | মন্তব্য.
 *   The consolidated tab mirrors the বার্ষিক ফলাফল table instead: per-term
 *   weighted MARKS, গাঠনিক মোট / সামষ্টিক মোট (ওজনযুক্ত), মোট, ফলাফল, GPA,
 *   গ্রেড, মেধাক্রম, নতুন রোল, মন্তব্য.
 * - NO colouring anywhere (গোলামের নিয়ম ২০২৭-০১-০২: কোনো এক্সেল ফাইলে
 *   কালারিং থাকবে না) — no fills, no font colours, no tab colour; only
 *   bold/borders/widths/alignment remain.
 * - Every value is the COMPUTED/displayed value — totals, GPA, grade, merit
 *   and remarks come from the engine (`getClassRows` / `getRemark`), never
 *   recomputed here. Rows are ordered শাখা ক → খ → গ, then roll, exactly like
 *   the marks template (`sortStudentsForExcel`).
 * - Deliberately NOT parseable by the marks upload: the first cell carries
 *   `RESULTWEB RESULT LIST` instead of the template stamp, and there are no
 *   meta rows — `parseResultWorkbook` rejects it with `bad-magic`.
 */

import { configEntryFields, tabById } from '../../utils/resultConfig.js';
import {
  THIN_BORDER,
  columnLetter,
  fieldHeaders,
  loadExcelJs,
  sortStudentsForExcel,
} from './resultExcel.js';
import { termCellsOf } from '../../components/results/ConsolidatedAnnualTable.jsx';

export const LIST_MAGIC = 'RESULTWEB RESULT LIST';
const TITLE_ROW = 1;
const SUBTITLE_ROW = 2;
// Two-row grouped header (গোলাম ২০২৭-০১-০২): row 3 = গাঠনিক মূল্যায়ন /
// সামষ্টিক মূল্যায়ন merged over their subject columns, row 4 = subject names
// under each group; identity + derived columns span both rows. Compact cells,
// header text wraps (never cut), NO filter/down-arrow in header cells, and the
// sheet prints on ONE A4 landscape page (fitToWidth=1, fitToHeight=1).
const GROUP_ROW = 3;
const SUBJECT_ROW = 4;
const FIRST_DATA_ROW = 5;

const safe = (value) => String(value ?? '').replace(/[\\/:*?"<>|]+/g, '-').trim();

/** Header row of a term-tab sheet (grid columns as displayed). */
export function listHeaders({ config, tabId, showNewRoll = false }) {
  if (tabId === 'consolidated') {
    return [
      'রোল', 'শাখা', 'শিক্ষার্থীর নাম',
      '১ম প্রান্তিক', '২য় প্রান্তিক', 'বার্ষিক মূল্যায়ন',
      'গাঠনিক মোট', 'সামষ্টিক মোট',
      'মোট নম্বর', 'ফলাফল', 'GPA', 'গ্রেড', 'মেধাক্রম', 'নতুন রোল', 'মন্তব্য',
    ];
  }
  const headers = [
    'রোল', 'শাখা', 'শিক্ষার্থীর নাম',
    ...fieldHeaders(config),
    'গাঠনিক মোট', 'সামষ্টিক মোট', 'মোট', 'GPA', 'গ্রেড', 'মেধাক্রম',
  ];
  if (showNewRoll) headers.push('নতুন রোল');
  headers.push('মন্তব্য');
  return headers;
}

const blank = (value) => (value === null || value === undefined || value === '' ? '' : value);

/** Subject-mark cells of one pupil on a term tab (computed values, never re-derived). */
const termSubjectCells = (result, fields) => fields.map((field) => {
  const subject = (result?.subjects ?? []).find((item) => item.id === field.subjectId);
  if (!subject) return '';
  if (field.component === 'formative') return blank(subject.formative);
  if (field.component === 'summative') return blank(subject.summative);
  return blank(subject.total ?? subject.mark);
});

/** One data row of a class sheet, in the exact order of `headers`. */
const listRowValues = ({ tabId, headers, fields, student, row, remark }) => {
  const result = row?.result ?? {};
  const hasAny = result.hasAnyMark === true;
  const values = [student.roll, student.section, student.name];
  if (tabId === 'consolidated') {
    const terms = termCellsOf(result);
    terms.forEach((cell) => values.push(cell?.weightedMarks ?? ''));
    values.push(
      hasAny ? (result.formativeTotal ?? '') : '',
      hasAny ? (result.summativeTotal ?? '') : '',
      hasAny ? result.totalMarks : '',
      !hasAny ? 'মূল্যায়ন হয়নি' : (result.isPass ? 'উত্তীর্ণ' : 'অনুত্তীর্ণ'),
      hasAny ? result.gpa : '',
      hasAny ? result.grade : '',
      hasAny ? row.position : '',
      hasAny ? (row.newRoll ?? '') : '',
      remark || '',
    );
    return values;
  }
  values.push(
    ...termSubjectCells(result, fields),
    hasAny ? (result.formativeTotal ?? '') : '',
    hasAny ? (result.summativeTotal ?? '') : '',
    hasAny ? result.totalMarks : '',
    hasAny ? result.gpa : '',
    hasAny ? result.grade : '',
    hasAny ? row.position : '',
  );
  if (headers.includes('নতুন রোল')) values.push(hasAny ? (row.newRoll ?? '') : '');
  values.push(remark || '');
  return values;
};

/**
 * Column model of a class sheet: label (subject/derived name), group (merged
 * row-3 header or null = spans both header rows) and compact width. Number
 * cells are just wide enough for 3-digit marks; subject names wrap in row 4.
 */
const headerColumns = ({ tabId, fields, showNewRoll }) => {
  const identity = [
    { label: 'রোল', group: null, width: 4.5 },
    { label: 'শাখা', group: null, width: 4.5 },
    { label: 'শিক্ষার্থীর নাম', group: null, width: 16 },
  ];
  if (tabId === 'consolidated') {
    return [
      ...identity,
      { label: '১ম প্রান্তিক', group: 'প্রান্তিক নম্বর (ওজনযুক্ত)', width: 8 },
      { label: '২য় প্রান্তিক', group: 'প্রান্তিক নম্বর (ওজনযুক্ত)', width: 8 },
      { label: 'বার্ষিক মূল্যায়ন', group: 'প্রান্তিক নম্বর (ওজনযুক্ত)', width: 9 },
      { label: 'গাঠনিক মোট', group: null, width: 7.5 },
      { label: 'সামষ্টিক মোট', group: null, width: 7.5 },
      { label: 'মোট নম্বর', group: null, width: 7 },
      { label: 'ফলাফল', group: null, width: 9 },
      { label: 'GPA', group: null, width: 5.5 },
      { label: 'গ্রেড', group: null, width: 5.5 },
      { label: 'মেধাক্রম', group: null, width: 6.5 },
      { label: 'নতুন রোল', group: null, width: 6.5 },
      { label: 'মন্তব্য', group: null, width: 13 },
    ];
  }
  const groupOf = (field) => (field.component === 'formative'
    ? 'গাঠনিক মূল্যায়ন'
    : field.component === 'summative' ? 'সামষ্টিক মূল্যায়ন' : 'অন্যান্য বিষয়');
  const seen = new Map();
  const subjectColumns = fields.map((field) => {
    const group = groupOf(field);
    const key = `${group}|${field.subjectName}`;
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return {
      label: count === 1 ? field.subjectName : `${field.subjectName} ${count}`,
      group,
      width: 5.5,
    };
  });
  return [
    ...identity,
    ...subjectColumns,
    { label: 'গাঠনিক মোট', group: null, width: 6.5 },
    { label: 'সামষ্টিক মোট', group: null, width: 6.5 },
    { label: 'মোট', group: null, width: 5.5 },
    { label: 'GPA', group: null, width: 5 },
    { label: 'গ্রেড', group: null, width: 5 },
    { label: 'মেধাক্রম', group: null, width: 6 },
    ...(showNewRoll ? [{ label: 'নতুন রোল', group: null, width: 6 }] : []),
    { label: 'মন্তব্য', group: null, width: 13 },
  ];
};

/** Rough display width of Bangla text (combining vowel signs/virama ≈ 0). */
const estTextWidth = (text) => [...String(text ?? '')]
  .filter((ch) => !/[\u0981-\u0983\u09bc\u09be-\u09cd\u09d7]/.test(ch)).length;

/** Wrapped line count of `text` inside a column of `width` Excel units. */
const wrappedLines = (text, width) => Math.max(
  1,
  Math.ceil(estTextWidth(text) / Math.max(2, width * 0.92)),
);

/** Builds ONE class sheet inside an ExcelJS workbook. */
const addListSheet = (workbook, cls, { schoolName, year, tabId, tabName }) => {
  const tab = tabById(tabId);
  const fields = configEntryFields(cls.config);
  const students = sortStudentsForExcel(cls.students ?? [], cls.sections ?? []);
  const rowById = new Map((cls.rows ?? []).map((row) => [row.studentId, row]));
  const showNewRoll = tabId === 'consolidated'
    || (cls.rows ?? []).some((row) => row?.newRoll != null);
  const headers = listHeaders({ config: cls.config, tabId, showNewRoll });
  const columnCount = headers.length;
  const lastLetter = columnLetter(columnCount - 1);
  const sheet = workbook.addWorksheet(cls.className);

  const columns = headerColumns({ tabId, fields, showNewRoll });
  sheet.columns = columns.map(({ width }) => ({ width }));

  // Row 1 — list stamp (A1:C1) + school name as the visible title.
  sheet.mergeCells('A1:C1');
  sheet.getCell('A1').value = LIST_MAGIC;
  sheet.getCell('A1').font = { size: 8, italic: true };
  sheet.getCell('A1').alignment = { horizontal: 'left', vertical: 'middle' };
  if (schoolName) {
    sheet.mergeCells(`D1:${lastLetter}1`);
    const title = sheet.getCell('D1');
    title.value = schoolName;
    title.font = { size: 12, bold: true };
    title.alignment = { horizontal: 'left', vertical: 'middle' };
  }
  sheet.getRow(TITLE_ROW).height = 17;

  // Row 2 — what this list is (and that it is a read-only report, not a template).
  sheet.mergeCells(`A2:${lastLetter}2`);
  const subtitle = sheet.getCell('A2');
  subtitle.value = `তালিকা · ${cls.className} · ${tabName} · ${year} শিক্ষাবর্ষ (শুধু দেখার জন্য — আপলোডের টেমপ্লেট নয়)`;
  subtitle.font = { size: 10, bold: true };
  subtitle.alignment = { horizontal: 'left', vertical: 'middle' };
  sheet.getRow(SUBTITLE_ROW).height = 15;

  // Rows 3–4 — two-row grouped header, bold only (no fill/colour, no filter
  // arrows): গাঠনিক মূল্যায়ন merged over its subjects, then সামষ্টিক মূল্যায়ন
  // over its subjects; subject names below each group; identity/derived
  // columns span both rows. Header text wraps — row height fits the longest.
  const styleHeaderCell = (cell, size) => {
    cell.font = { bold: true, size };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = THIN_BORDER;
  };
  let subjectLines = 1;
  columns.forEach((column, index) => {
    const col = index + 1;
    if (column.group) {
      const subjectCell = sheet.getCell(SUBJECT_ROW, col);
      subjectCell.value = column.label;
      styleHeaderCell(subjectCell, 9);
      subjectLines = Math.max(subjectLines, wrappedLines(column.label, column.width));
      styleHeaderCell(sheet.getCell(GROUP_ROW, col), 10);
    } else {
      sheet.mergeCells(GROUP_ROW, col, SUBJECT_ROW, col);
      const cell = sheet.getCell(GROUP_ROW, col);
      cell.value = column.label;
      styleHeaderCell(cell, 9.5);
      styleHeaderCell(sheet.getCell(SUBJECT_ROW, col), 9.5);
    }
  });
  // Merge each contiguous group run in row 3 and label it.
  for (let i = 0; i < columns.length;) {
    const { group } = columns[i];
    if (!group) { i += 1; continue; }
    let j = i;
    while (j + 1 < columns.length && columns[j + 1].group === group) j += 1;
    if (j > i) sheet.mergeCells(GROUP_ROW, i + 1, GROUP_ROW, j + 1);
    sheet.getCell(GROUP_ROW, i + 1).value = group;
    i = j + 1;
  }
  sheet.getRow(GROUP_ROW).height = 16;
  sheet.getRow(SUBJECT_ROW).height = Math.min(84, Math.max(30, subjectLines * 11.5 + 6));

  // Rows 5+ — one pupil per row (শাখা ক → খ → গ, roll inside each শাখা).
  students.forEach((student, index) => {
    const row = sheet.getRow(FIRST_DATA_ROW + index);
    const ranked = rowById.get(student.id) ?? {};
    const remark = cls.remarks?.[student.id] ?? '';
    const values = listRowValues({
      tabId,
      headers,
      fields,
      student: {
        roll: student.roll,
        section: String(student.section ?? '').trim() || 'ক',
        name: student.name,
      },
      row: ranked,
      remark,
    });
    const markEnd = tabId === 'consolidated' ? 6 : 3 + fields.length;
    values.forEach((value, colIndex) => {
      const cell = row.getCell(colIndex + 1);
      cell.value = value;
      cell.border = THIN_BORDER;
      cell.font = { size: 9.5 };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      if (colIndex === 2) {
        cell.font = { size: 9.5, bold: true };
        cell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
      }
      // No fills/colours anywhere — only alignment + bold মোট.
      if (colIndex === markEnd + 2) cell.font = { size: 9.5, bold: true };
      if (colIndex === values.length - 1) {
        // মন্তব্য — full sentences, left-aligned and wrapped.
        cell.font = { size: 9 };
        cell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
      }
    });
    const lines = Math.max(
      wrappedLines(student.name, columns[2].width),
      wrappedLines(remark, columns[columns.length - 1].width),
    );
    row.height = Math.min(45, Math.max(15, lines * 11 + 4));
  });

  // Header + first 3 columns stay put while the teacher scrolls the list.
  // NO autoFilter — header cells carry no down-arrow (গোলাম ২০২৭-০১-০২).
  sheet.views = [{ state: 'frozen', xSplit: 3, ySplit: SUBJECT_ROW }];
  // Print: ONE A4 landscape page per sheet, narrow-but-safe margins,
  // grouped header rows repeat if a printer still paginates.
  sheet.pageSetup = {
    orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 1,
    horizontalCentered: true,
    margins: { left: 0.25, right: 0.25, top: 0.3, bottom: 0.3, header: 0.15, footer: 0.15 },
    printTitlesRow: `${GROUP_ROW}:${SUBJECT_ROW}`,
  };
  sheet.printOptions = { gridLines: false };
  return sheet;
};

/**
 * Builds the `.xlsx` workbook (and returns its binary buffer) — one formatted
 * sheet per class, for the ACTIVE tab only. `classes` is the array of per-class
 * inputs (`{ classId, className, config, students, sections, rows, remarks }`)
 * in CLASS_LEVELS order; a single class object is also accepted and wrapped.
 */
export async function buildResultListWorkbook({ classes, schoolName = '', year = '', tabId, tabName = '' }) {
  const list = Array.isArray(classes) ? classes : [classes].filter(Boolean);
  if (!list.length) throw new Error('কোনো শ্রেণির তালিকা দেওয়া হয়নি।');
  const tab = tabById(tabId);
  const { default: ExcelJS } = await loadExcelJs();
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'ResultWeb';
  workbook.created = new Date();
  list.forEach((cls) => addListSheet(workbook, cls, {
    schoolName: String(schoolName ?? '').trim(),
    year: String(year ?? ''),
    tabId: tab.id,
    tabName: tabName || tab.name,
  }));
  return workbook.xlsx.writeBuffer();
}

/** A safe, human-readable file name: তালিকা–বিদ্যালয়–মূল্যায়ন–শিক্ষাবর্ষ. */
export function resultListFileName({ schoolName, tabName, year }) {
  const parts = ['তালিকা', safe(schoolName), safe(tabName), safe(year)].filter(Boolean);
  return `${parts.join('-')}.xlsx`.replace(/\s+/g, '_');
}

/** Triggers a browser download of the generated list workbook. */
export async function downloadResultList(options) {
  const buffer = await buildResultListWorkbook(options);
  const name = resultListFileName(options);
  if (typeof document === 'undefined') return { buffer, name };
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { buffer, name };
}

export default {
  LIST_MAGIC,
  listHeaders,
  buildResultListWorkbook,
  downloadResultList,
  resultListFileName,
};
