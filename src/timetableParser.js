const ExcelJS = require('exceljs');
const { buildDefaultClasses } = require('./constants');

const WEEKDAY_MAP = {
  '星期一': 1, '周一': 1,
  '星期二': 2, '周二': 2,
  '星期三': 3, '周三': 3,
  '星期四': 4, '周四': 4,
  '星期五': 5, '周五': 5
};

const PERIOD_HEADER_MAP = {
  '早自习': { slotKey: 'early', periodNum: 0 },
  '早读': { slotKey: 'early', periodNum: 0 },
  '上午1': { slotKey: 'am1', periodNum: 1 },
  '上午一': { slotKey: 'am1', periodNum: 1 },
  '第1节': { slotKey: 'am1', periodNum: 1 },
  '上午2': { slotKey: 'am2', periodNum: 2 },
  '上午二': { slotKey: 'am2', periodNum: 2 },
  '第2节': { slotKey: 'am2', periodNum: 2 },
  '上午3': { slotKey: 'am3', periodNum: 3 },
  '上午三': { slotKey: 'am3', periodNum: 3 },
  '第3节': { slotKey: 'am3', periodNum: 3 },
  '上午4': { slotKey: 'am4', periodNum: 4 },
  '上午四': { slotKey: 'am4', periodNum: 4 },
  '第4节': { slotKey: 'am4', periodNum: 4 },
  '下午1': { slotKey: 'pm1', periodNum: 5 },
  '下午一': { slotKey: 'pm1', periodNum: 5 },
  '第5节': { slotKey: 'pm1', periodNum: 5 },
  '下午2': { slotKey: 'pm2', periodNum: 6 },
  '下午二': { slotKey: 'pm2', periodNum: 6 },
  '第6节': { slotKey: 'pm2', periodNum: 6 },
  '下午3': { slotKey: 'pm3', periodNum: 7 },
  '下午三': { slotKey: 'pm3', periodNum: 7 },
  '第7节': { slotKey: 'pm3', periodNum: 7 }
};

function cellToString(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    if (val.richText) return val.richText.map(r => r.text || '').join('');
    if (val.text !== undefined) return String(val.text);
    if (val.result !== undefined) return String(val.result);
  }
  return String(val);
}

function parseClassLabel(rawLabel, classesList) {
  const s = String(rawLabel || '').trim();
  if (!s) return null;

  // Direct 4-digit code like 2601, 2701, 2801
  const codeMatch = s.match(/\b(\d{4})\b/);
  if (codeMatch) {
    const code = codeMatch[1];
    const found = classesList.find(c => c.classCode === code);
    if (found) return found;
  }

  // Format like 七年级(1)班 / 八年级（10）班 / 九年级12班
  const m = s.match(/(七|八|九)年级[（(]?(\d{1,2})[）)]?班?/);
  if (m) {
    const grade = `${m[1]}年级`;
    const classNum = parseInt(m[2], 10);
    const found = classesList.find(c => c.grade === grade && c.classNum === classNum);
    if (found) return found;
    const sameGrade = classesList.find(c => c.grade === grade);
    const prefix = sameGrade ? sameGrade.classCode.slice(0, 2) : (grade === '七年级' ? '26' : grade === '八年级' ? '25' : '24');
    return {
      classCode: `${prefix}${String(classNum).padStart(2, '0')}`,
      grade,
      classNum,
      displayName: `${grade}（${classNum}）班`
    };
  }
  return null;
}

function parseLessonCell(rawText, slotKey) {
  const text = String(rawText || '').replace(/\r\n/g, '\n').trim();
  if (!text) return null;

  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  if (lines.length === 0) return null;

  // 早自习 typically only has teacher name (1 line)
  if (slotKey === 'early' && lines.length === 1 && !lines[0].includes('|')) {
    return {
      subject: '早自习',
      teacher: lines[0],
      room: '',
      oddSubject: null,
      oddTeacher: null,
      evenSubject: null,
      evenTeacher: null,
      rawText: text
    };
  }

  // Single / double week split format:
  // e.g. "美术1-单 | 美术-双\n陶雪舟 | 李印"
  // or   "地常-单 | 地常1-双\n肖华安 | 张娜"
  if (lines[0].includes('|')) {
    const subjParts = lines[0].split('|').map(x => x.trim());
    const teacherParts = (lines[1] || '').split('|').map(x => x.trim());
    const room = lines[2] || '';

    let oddSubject = subjParts[0] || '';
    let evenSubject = subjParts[1] || subjParts[0] || '';
    let oddTeacher = teacherParts[0] || '';
    let evenTeacher = teacherParts[1] || teacherParts[0] || '';

    const cleanSubj = s => s.replace(/1?-?[单双]周?/g, '').trim() || s;

    // Check if order is 双 | 单 instead of 单 | 双
    if (subjParts[0].includes('双') && subjParts[1] && subjParts[1].includes('单')) {
      oddSubject = cleanSubj(subjParts[1]);
      evenSubject = cleanSubj(subjParts[0]);
      oddTeacher = teacherParts[1] || teacherParts[0] || '';
      evenTeacher = teacherParts[0] || '';
    } else {
      oddSubject = cleanSubj(subjParts[0]);
      evenSubject = cleanSubj(subjParts[1] || subjParts[0]);
    }

    return {
      subject: `${oddSubject}/${evenSubject}`,
      teacher: `${oddTeacher}/${evenTeacher}`,
      room,
      oddSubject,
      oddTeacher,
      evenSubject,
      evenTeacher,
      rawText: text
    };
  }

  // Standard 2-line or 3-line cell: Subject \n Teacher (\n Room)
  if (lines.length >= 2) {
    return {
      subject: lines[0],
      teacher: lines[1],
      room: lines.slice(2).join(' '),
      oddSubject: null,
      oddTeacher: null,
      evenSubject: null,
      evenTeacher: null,
      rawText: text
    };
  }

  return {
    subject: slotKey === 'early' ? '早自习' : lines[0],
    teacher: lines[0],
    room: '',
    oddSubject: null,
    oddTeacher: null,
    evenSubject: null,
    evenTeacher: null,
    rawText: text
  };
}

/**
 * Parse school timetable Excel (buffer or filepath).
 * Supports 株洲市二中莲花中学全校班级总课表 format directly.
 */
async function parseTimetableExcel(input, classesList = null) {
  const classes = classesList || buildDefaultClasses();
  const workbook = new ExcelJS.Workbook();
  if (Buffer.isBuffer(input)) {
    await workbook.xlsx.load(input);
  } else {
    await workbook.xlsx.readFile(input);
  }

  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error('Excel 文件中没有工作表');

  // Detect weekday header row & period header row
  let weekdayRowIdx = 2;
  let periodRowIdx = 3;
  for (let r = 1; r <= Math.min(8, sheet.rowCount); r++) {
    const row = sheet.getRow(r);
    let foundWeekdays = 0;
    row.eachCell(cell => {
      const s = cellToString(cell.value).trim();
      if (WEEKDAY_MAP[s]) foundWeekdays++;
    });
    if (foundWeekdays >= 3) {
      weekdayRowIdx = r;
      periodRowIdx = r + 1;
      break;
    }
  }

  // Map column index -> { weekday, slotKey, periodNum }
  const weekdayRow = sheet.getRow(weekdayRowIdx);
  const periodRow = sheet.getRow(periodRowIdx);
  const maxCol = Math.max(weekdayRow.cellCount, periodRow.cellCount, sheet.columnCount);

  const colMeta = {};
  let currentWeekday = 0;
  let seenPeriodInDay = new Set();

  for (let c = 2; c <= maxCol; c++) {
    const wVal = cellToString(weekdayRow.getCell(c).value).trim();
    if (WEEKDAY_MAP[wVal]) {
      currentWeekday = WEEKDAY_MAP[wVal];
      seenPeriodInDay = new Set();
    }
    if (!currentWeekday) continue;

    const pVal = cellToString(periodRow.getCell(c).value).replace(/\s+/g, '');
    if (pVal && PERIOD_HEADER_MAP[pVal]) {
      colMeta[c] = {
        weekday: currentWeekday,
        ...PERIOD_HEADER_MAP[pVal]
      };
      seenPeriodInDay.add(PERIOD_HEADER_MAP[pVal].slotKey);
    } else if (!pVal && !seenPeriodInDay.has('early')) {
      // Handle Monday B3 being blank while B2='星期一' and C3='上午1'
      const nextPVal = cellToString(periodRow.getCell(c + 1).value).replace(/\s+/g, '');
      if (PERIOD_HEADER_MAP[nextPVal] && PERIOD_HEADER_MAP[nextPVal].slotKey === 'am1') {
        colMeta[c] = {
          weekday: currentWeekday,
          slotKey: 'early',
          periodNum: 0
        };
        seenPeriodInDay.add('early');
      }
    }
  }

  const entries = [];
  const parsedClasses = new Set();

  for (let r = periodRowIdx + 1; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const classLabel = cellToString(row.getCell(1).value).trim();
    const classInfo = parseClassLabel(classLabel, classes);
    if (!classInfo) continue;

    parsedClasses.add(classInfo.classCode);

    for (const [colStr, meta] of Object.entries(colMeta)) {
      const col = Number(colStr);
      const raw = cellToString(row.getCell(col).value);
      const parsed = parseLessonCell(raw, meta.slotKey);
      if (!parsed) continue;

      entries.push({
        classCode: classInfo.classCode,
        grade: classInfo.grade,
        classNum: classInfo.classNum,
        weekday: meta.weekday,
        slotKey: meta.slotKey,
        periodNum: meta.periodNum,
        ...parsed
      });
    }
  }

  return {
    classCount: parsedClasses.size,
    entryCount: entries.length,
    entries
  };
}

function resolveLessonForWeek(lesson, isOddWeek) {
  if (!lesson) return null;
  const hasSplit = Boolean(lesson.odd_teacher || lesson.even_teacher || lesson.oddTeacher || lesson.evenTeacher);
  if (!hasSplit) {
    return {
      classCode: lesson.class_code || lesson.classCode,
      grade: lesson.grade,
      classNum: lesson.class_num || lesson.classNum,
      weekday: lesson.weekday,
      slotKey: lesson.slot_key || lesson.slotKey,
      periodNum: lesson.period_num ?? lesson.periodNum,
      subject: lesson.subject || '',
      teacher: lesson.teacher || '',
      oddSubject: '',
      oddTeacher: '',
      evenSubject: '',
      evenTeacher: '',
      room: lesson.room || '',
      isSplitWeek: false,
      splitHint: ''
    };
  }
  const oddS = lesson.odd_subject || lesson.oddSubject || lesson.subject;
  const oddT = lesson.odd_teacher || lesson.oddTeacher || lesson.teacher;
  const evenS = lesson.even_subject || lesson.evenSubject || lesson.subject;
  const evenT = lesson.even_teacher || lesson.evenTeacher || lesson.teacher;

  return {
    classCode: lesson.class_code || lesson.classCode,
    grade: lesson.grade,
    classNum: lesson.class_num || lesson.classNum,
    weekday: lesson.weekday,
    slotKey: lesson.slot_key || lesson.slotKey,
    periodNum: lesson.period_num ?? lesson.periodNum,
    subject: isOddWeek ? oddS : evenS,
    teacher: isOddWeek ? oddT : evenT,
    oddSubject: lesson.odd_subject || lesson.oddSubject || '',
    oddTeacher: lesson.odd_teacher || lesson.oddTeacher || '',
    evenSubject: lesson.even_subject || lesson.evenSubject || '',
    evenTeacher: lesson.even_teacher || lesson.evenTeacher || '',
    room: lesson.room || '',
    isSplitWeek: true,
    splitHint: `单周:${oddS}(${oddT}) / 双周:${evenS}(${evenT})`
  };
}

module.exports = {
  parseTimetableExcel,
  parseLessonCell,
  resolveLessonForWeek
};
