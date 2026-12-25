const ExcelJS = require('exceljs');
const { parseDateParts, WEEKDAY_SHORT } = require('./constants');

const THIN_BORDER = {
  top: { style: 'thin', color: { argb: 'FF333333' } },
  left: { style: 'thin', color: { argb: 'FF333333' } },
  bottom: { style: 'thin', color: { argb: 'FF333333' } },
  right: { style: 'thin', color: { argb: 'FF333333' } }
};

function populateDayWorksheet(ws, dateStr, dayInfo, entries, settings) {
  ws.columns = [
    { width: 8 },   // A: 班级
    { width: 9 },   // B: 早自习 教师
    { width: 22 },  // C: 早自习 课堂情况记载
    { width: 6 },   // D: 早自习 等第
    { width: 6 },   // E: 上午 节次
    { width: 9 },   // F: 上午 教师
    { width: 28 },  // G: 上午 课堂情况记载
    { width: 6 },   // H: 上午 等第
    { width: 6 },   // I: 下午 节次
    { width: 9 },   // J: 下午 教师
    { width: 28 },  // K: 下午 课堂情况记载
    { width: 6 }    // L: 下午 等第
  ];

  const { year, month, day, weekday } = parseDateParts(dateStr);
  const weekNum = dayInfo.week_num || 1;
  const weekdayChar = WEEKDAY_SHORT[weekday] || '';

  const entryMap = new Map();
  for (const e of entries) {
    entryMap.set(`${e.class_code}:${e.slot}`, e);
  }

  const allRecorders = [...new Set(entries.map(e => e.recorder).filter(Boolean))];
  const actualFromDay = Array.isArray(dayInfo.actual_patrollers) ? dayInfo.actual_patrollers : [];
  const fallbackRecorder = allRecorders.join('、') || actualFromDay.join('、') || '';

  const grades = ['七年级', '八年级', '九年级'];
  let curRow = 1;

  for (const grade of grades) {
    const gradeClasses = settings.classes.filter(c => c.grade === grade);
    const gradeRecorders = [...new Set(
      entries
        .filter(e => gradeClasses.some(c => c.classCode === e.class_code) && e.recorder)
        .map(e => e.recorder)
    )];
    const recorderText = gradeRecorders.join('、') || fallbackRecorder;

    // Title
    ws.mergeCells(curRow, 1, curRow, 12);
    const titleCell = ws.getCell(curRow, 1);
    titleCell.value = '课堂巡查记载表';
    titleCell.font = { name: '宋体', size: 14, bold: true };
    titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
    ws.getRow(curRow).height = 24;
    curRow++;

    // Metadata bar
    ws.mergeCells(curRow, 1, curRow, 12);
    const metaCell = ws.getCell(curRow, 1);
    metaCell.value = `第 ${weekNum} 周        ${year} 年   ${month} 月   ${day} 日        星期 ${weekdayChar}        巡查记载：${recorderText}`;
    metaCell.font = { name: '宋体', size: 10.5 };
    metaCell.alignment = { horizontal: 'center', vertical: 'middle' };
    ws.getRow(curRow).height = 20;
    curRow++;

    // Two-tier header
    const headerRow1 = curRow;
    const headerRow2 = curRow + 1;

    ws.mergeCells(headerRow1, 1, headerRow2, 1);
    ws.getCell(headerRow1, 1).value = '班级';

    ws.mergeCells(headerRow1, 2, headerRow1, 4);
    ws.getCell(headerRow1, 2).value = '早自习';

    ws.mergeCells(headerRow1, 5, headerRow1, 8);
    ws.getCell(headerRow1, 5).value = '上午';

    ws.mergeCells(headerRow1, 9, headerRow1, 12);
    ws.getCell(headerRow1, 9).value = '下午';

    const subHeaders = [
      '', '教师', '课堂情况记载', '等第',
      '节次', '教师', '课堂情况记载', '等第',
      '节次', '教师', '课堂情况记载', '等第'
    ];
    for (let col = 2; col <= 12; col++) {
      ws.getCell(headerRow2, col).value = subHeaders[col - 1];
    }

    for (let r = headerRow1; r <= headerRow2; r++) {
      ws.getRow(r).height = 20;
      for (let col = 1; col <= 12; col++) {
        const cell = ws.getCell(r, col);
        cell.font = { name: '宋体', size: 10, bold: true };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border = THIN_BORDER;
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F5F8' } };
      }
    }
    curRow += 2;

    // Class data rows
    for (const cls of gradeClasses) {
      const early = entryMap.get(`${cls.classCode}:early`) || {};
      const am = entryMap.get(`${cls.classCode}:am`) || {};
      const pm = entryMap.get(`${cls.classCode}:pm`) || {};

      const rowVals = [
        cls.classCode,
        early.teacher || '',
        early.content || '',
        early.rating || '',
        am.period_num ? String(am.period_num) : '',
        am.teacher || '',
        am.content || '',
        am.rating || '',
        pm.period_num ? String(pm.period_num) : '',
        pm.teacher || '',
        pm.content || '',
        pm.rating || ''
      ];

      const calcLines = (text, charsPerLine) => {
        const s = String(text || '').trim();
        if (!s) return 1;
        return s.split('\n').reduce((sum, part) => sum + Math.max(1, Math.ceil(part.length / charsPerLine)), 0);
      };
      const maxLines = Math.max(
        1,
        calcLines(early.content, 10),
        calcLines(am.content, 13),
        calcLines(pm.content, 13)
      );

      const row = ws.getRow(curRow);
      row.height = Math.max(20, maxLines * 15 + 6);
      rowVals.forEach((v, idx) => {
        const col = idx + 1;
        const cell = ws.getCell(curRow, col);
        cell.value = v;
        cell.font = { name: '宋体', size: 10 };
        cell.border = THIN_BORDER;
        const isContentCol = col === 3 || col === 7 || col === 11;
        cell.alignment = {
          horizontal: isContentCol && v.length > 8 ? 'left' : 'center',
          vertical: 'middle',
          wrapText: true
        };
      });
      curRow++;
    }

    curRow++;
  }
}

async function exportPatrolExcelBuffer(dateStr, dayInfo, entries, settings) {
  const wb = new ExcelJS.Workbook();
  wb.creator = settings.schoolName || '课堂巡查协作平台';
  wb.created = new Date();
  const ws = wb.addWorksheet('课堂巡查记载表', {
    pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
  });
  populateDayWorksheet(ws, dateStr, dayInfo, entries, settings);
  return await wb.xlsx.writeBuffer();
}

/**
 * Export an entire Mon-Fri week's 《课堂巡查记载表》 as a single 5-sheet Excel workbook.
 */
async function exportWeekExcelBuffer(dayPayloads, settings) {
  const wb = new ExcelJS.Workbook();
  wb.creator = settings.schoolName || '课堂巡查协作平台';
  wb.created = new Date();

  for (const item of dayPayloads) {
    const { month, day, weekday } = parseDateParts(item.date);
    const wdChar = WEEKDAY_SHORT[weekday] || '';
    const sheetName = `周${wdChar}_${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const ws = wb.addWorksheet(sheetName, {
      pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
    });
    populateDayWorksheet(ws, item.date, item.day, item.entries, settings);
  }
  return await wb.xlsx.writeBuffer();
}

/**
 * Export ALL patrol records from term start up to download date:
 * - Sheet 1: 本学期巡查总汇总 (chronological summary + totals row for leadership review)
 * - Subsequent sheets: one exact-layout 《课堂巡查记载表》 per recorded patrol day
 */
async function exportTermExcelBuffer(dayPayloads, settings, { termStart, uptoDate }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = settings.schoolName || '课堂巡查协作平台';
  wb.created = new Date();

  // Sheet 1: Executive Summary
  const sumWs = wb.addWorksheet('本学期巡查汇总', {
    pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
  });
  sumWs.columns = [
    { width: 7 },  // 序号
    { width: 10 }, // 周次
    { width: 13 }, // 日期
    { width: 9 },  // 星期
    { width: 16 }, // 实际巡课老师
    { width: 11 }, // 巡查班次
    { width: 11 }, // 表扬班次
    { width: 11 }, // 睡觉班数
    { width: 11 }, // 睡觉人数
    { width: 12 }, // 其他问题数
    { width: 12 }  // 反馈状态
  ];

  sumWs.mergeCells(1, 1, 1, 11);
  const tCell = sumWs.getCell(1, 1);
  tCell.value = `${settings.schoolName || ''} 课堂巡查学期累计台账（${termStart} 至 ${uptoDate}）`;
  tCell.font = { name: '宋体', size: 14, bold: true };
  tCell.alignment = { horizontal: 'center', vertical: 'middle' };
  sumWs.getRow(1).height = 26;

  const headers = ['序号', '周次', '日期', '星期', '巡查记载老师', '已巡班次', '表扬班次', '睡觉班数', '睡觉人数', '其他问题', '反馈状态'];
  sumWs.getRow(2).height = 22;
  headers.forEach((h, i) => {
    const c = sumWs.getCell(2, i + 1);
    c.value = h;
    c.font = { name: '宋体', size: 10.5, bold: true };
    c.alignment = { horizontal: 'center', vertical: 'middle' };
    c.border = THIN_BORDER;
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEBF2F5' } };
  });

  let totLogged = 0, totPraise = 0, totSleepCls = 0, totSleepStu = 0, totOther = 0;

  dayPayloads.forEach((item, idx) => {
    const rowIdx = idx + 3;
    const { weekday } = parseDateParts(item.date);
    const wdChar = WEEKDAY_SHORT[weekday] || '';
    const entries = item.entries || [];
    const logged = entries.filter(e => e.teacher || e.content || e.rating).length;
    const praise = entries.filter(e => e.category === 'praise').length;
    const sleepEntries = entries.filter(e => e.category === 'sleep');
    const sleepCls = new Set(sleepEntries.map(e => e.class_code)).size;
    const sleepStu = sleepEntries.reduce((s, e) => s + (Number(e.sleep_count) > 0 ? Number(e.sleep_count) : 1), 0);
    const other = entries.filter(e => e.category === 'other').length;
    const recorders = [...new Set(entries.map(e => e.recorder).filter(Boolean))].join('、')
      || (item.day.actual_patrollers || []).join('、')
      || item.day.scheduled_teacher
      || '';
    const statusText = item.day.feedback_status === 'completed' ? '已完成' : '进行中';

    totLogged += logged;
    totPraise += praise;
    totSleepCls += sleepCls;
    totSleepStu += sleepStu;
    totOther += other;

    const vals = [
      idx + 1,
      `第 ${item.day.week_num || 1} 周`,
      item.date,
      `星期${wdChar}`,
      recorders,
      logged,
      praise,
      sleepCls,
      sleepStu,
      other,
      statusText
    ];
    sumWs.getRow(rowIdx).height = 20;
    vals.forEach((v, ci) => {
      const c = sumWs.getCell(rowIdx, ci + 1);
      c.value = v;
      c.font = { name: '宋体', size: 10 };
      c.alignment = { horizontal: 'center', vertical: 'middle' };
      c.border = THIN_BORDER;
    });
  });

  // Totals row
  const totRowIdx = dayPayloads.length + 3;
  sumWs.getRow(totRowIdx).height = 22;
  const totVals = ['合计', `共 ${dayPayloads.length} 天`, '', '', '', totLogged, totPraise, totSleepCls, totSleepStu, totOther, ''];
  totVals.forEach((v, ci) => {
    const c = sumWs.getCell(totRowIdx, ci + 1);
    c.value = v;
    c.font = { name: '宋体', size: 10.5, bold: true };
    c.alignment = { horizontal: 'center', vertical: 'middle' };
    c.border = THIN_BORDER;
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
  });

  // Add one worksheet per day chronologically
  const usedNames = new Set(['本学期巡查汇总']);
  for (const item of dayPayloads) {
    const { month, day, weekday } = parseDateParts(item.date);
    const wdChar = WEEKDAY_SHORT[weekday] || '';
    let sheetName = `第${item.day.week_num || 1}周_${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}周${wdChar}`;
    if (sheetName.length > 31) sheetName = sheetName.slice(0, 31);
    while (usedNames.has(sheetName)) sheetName = sheetName.slice(0, 29) + '_1';
    usedNames.add(sheetName);

    const ws = wb.addWorksheet(sheetName, {
      pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
    });
    populateDayWorksheet(ws, item.date, item.day, item.entries, settings);
  }

  return await wb.xlsx.writeBuffer();
}

module.exports = {
  exportPatrolExcelBuffer,
  exportWeekExcelBuffer,
  exportTermExcelBuffer
};
