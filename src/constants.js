const DEFAULT_SCHOOL_NAME = '株洲市二中莲花中学';

const DEFAULT_TEACHERS = ['邓畅', '谭梅娟', '邹媛', '高雪洁'];

// 默认周一至周五排班（每人1-2天，可在设置中随时修改；实际登记以当前登录人自动记录）
const DEFAULT_DUTY_SCHEDULE = {
  1: '邓畅',
  2: '谭梅娟',
  3: '邹媛',
  4: '高雪洁',
  5: '邓畅'
};

// 根据 2026年12月18日（星期五）为第16周反推，第1周周一为 2026-08-31
const DEFAULT_TERM_START_MONDAY = '2026-08-31';

const GRADES_CONFIG = [
  { grade: '七年级', prefix: '26', count: 16 },
  { grade: '八年级', prefix: '25', count: 16 },
  { grade: '九年级', prefix: '24', count: 17 }
];

function buildDefaultClasses(gradesConfig = GRADES_CONFIG) {
  const list = [];
  for (const g of gradesConfig) {
    for (let i = 1; i <= g.count; i++) {
      const numStr = String(i).padStart(2, '0');
      list.push({
        classCode: `${g.prefix}${numStr}`,
        grade: g.grade,
        classNum: i,
        displayName: `${g.grade}（${i}）班`
      });
    }
  }
  return list;
}

const DEFAULT_PERIODS = [
  { slotKey: 'early', slot: 'early', periodNum: 0, excelLabel: '早自习', label: '早自习', shortLabel: '早自习', start: '07:30', end: '08:05' },
  { slotKey: 'am1', slot: 'am', periodNum: 1, excelLabel: '上午1', label: '上午第一节课', shortLabel: '第一节课', start: '08:15', end: '09:00' },
  { slotKey: 'am2', slot: 'am', periodNum: 2, excelLabel: '上午2', label: '上午第二节课', shortLabel: '第二节课', start: '09:10', end: '09:55' },
  { slotKey: 'am3', slot: 'am', periodNum: 3, excelLabel: '上午3', label: '上午第三节课', shortLabel: '第三节课', start: '10:20', end: '11:05' },
  { slotKey: 'am4', slot: 'am', periodNum: 4, excelLabel: '上午4', label: '上午第四节课', shortLabel: '第四节课', start: '11:15', end: '12:00' },
  { slotKey: 'pm1', slot: 'pm', periodNum: 5, excelLabel: '下午1', label: '下午第五节课', shortLabel: '第五节课', start: '14:30', end: '15:15' },
  { slotKey: 'pm2', slot: 'pm', periodNum: 6, excelLabel: '下午2', label: '下午第六节课', shortLabel: '第六节课', start: '15:25', end: '16:10' },
  { slotKey: 'pm3', slot: 'pm', periodNum: 7, excelLabel: '下午3', label: '下午第七节课', shortLabel: '第七节课', start: '16:20', end: '17:05' }
];

const DEFAULT_TEMPLATE_CONFIG = {
  sleepAdvice: '建议相关任课教师加强课堂巡视，及时提醒、唤醒睡觉或打瞌睡的学生；班主任关注学生作息和课堂状态。',
  otherDefaultAdvice: '建议班主任及任课教师加强课堂纪律管理，引导学生早读、课堂上专注学习。',
  t2WarmTips: [
    '1. 老师们一定要提高对学生上课睡觉情况的重视程度，上课时间不允许学生睡觉这是保障学生安全，也是履行一岗双责保障我们自身安全必不可少的一道程序。',
    '2. 如有学生犯困可以先口头、动作提醒；如无效可要求站立上课保持清醒；如学生还不听管教顶撞老师，可将此学生交年级组、教务处处理。',
    '3. 后续还有学生上课睡觉不管的情况，年级组、教务处将找对应老师谈话，通报至大群，考核到老师个人。'
  ].join(' '),
  t2Closing: '辛苦各位老师认真对待此项工作，在教学的同时也不能忘了育人，希望我们一起携手助力全体同学的健康成长，保障同学们和我们自身的安全。'
};

const WEEKDAY_NAMES = ['', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日'];
const WEEKDAY_SHORT = ['', '一', '二', '三', '四', '五', '六', '日'];
const PERIOD_CN = ['早自习', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const CIRCLED_NUMS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩', '⑪', '⑫', '⑬', '⑭', '⑮', '⑯', '⑰', '⑱', '⑲', '⑳'];

function getTodayDateStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseDateParts(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const jsDay = dt.getDay(); // 0=Sun..6=Sat
  const weekday = jsDay === 0 ? 7 : jsDay;
  return { year: y, month: m, day: d, weekday };
}

function getWeekNumber(dateStr, termStartMonday = DEFAULT_TERM_START_MONDAY) {
  const [y1, m1, d1] = termStartMonday.split('-').map(Number);
  const [y2, m2, d2] = dateStr.split('-').map(Number);
  const start = new Date(y1, m1 - 1, d1);
  const cur = new Date(y2, m2 - 1, d2);
  const diffDays = Math.floor((cur - start) / (24 * 60 * 60 * 1000));
  if (diffDays < 0) return 1;
  return Math.floor(diffDays / 7) + 1;
}

function getClassMeta(classCode, classesList = null) {
  const list = classesList || buildDefaultClasses();
  const found = list.find(c => c.classCode === String(classCode));
  if (found) return found;
  const str = String(classCode || '').trim();
  if (/^26\d{2}$/.test(str)) {
    const num = parseInt(str.slice(2), 10);
    return { classCode: str, grade: '七年级', classNum: num, displayName: `七年级（${num}）班` };
  }
  if (/^25\d{2}$/.test(str)) {
    const num = parseInt(str.slice(2), 10);
    return { classCode: str, grade: '八年级', classNum: num, displayName: `八年级（${num}）班` };
  }
  if (/^24\d{2}$/.test(str)) {
    const num = parseInt(str.slice(2), 10);
    return { classCode: str, grade: '九年级', classNum: num, displayName: `九年级（${num}）班` };
  }
  return { classCode: str, grade: '其他', classNum: 0, displayName: `${str}班` };
}

function getPeriodMeta(slot, periodNum) {
  if (slot === 'early' || Number(periodNum) === 0) {
    return DEFAULT_PERIODS[0];
  }
  const num = Number(periodNum);
  const found = DEFAULT_PERIODS.find(p => p.periodNum === num);
  if (found) return found;
  const cn = PERIOD_CN[num] || String(num);
  if (slot === 'pm') {
    return {
      slotKey: `pm${num - 4}`,
      slot: 'pm',
      periodNum: num,
      label: `下午第${cn}节课`,
      shortLabel: `第${cn}节课`
    };
  }
  return {
    slotKey: `am${num}`,
    slot: 'am',
    periodNum: num,
    label: `上午第${cn}节课`,
    shortLabel: `第${cn}节课`
  };
}

function slotKeyFromSlotAndPeriod(slot, periodNum) {
  if (slot === 'early' || !periodNum) return 'early';
  const num = Number(periodNum);
  if (num >= 1 && num <= 4) return `am${num}`;
  if (num >= 5 && num <= 7) return `pm${num - 4}`;
  return slot === 'pm' ? 'pm1' : 'am1';
}

function detectCurrentPeriod(periods = DEFAULT_PERIODS) {
  const now = new Date();
  const mins = now.getHours() * 60 + now.getMinutes();
  for (const p of periods) {
    const [sh, sm] = p.start.split(':').map(Number);
    const [eh, em] = p.end.split(':').map(Number);
    if (mins >= sh * 60 + sm - 10 && mins <= eh * 60 + em + 10) {
      return p;
    }
  }
  if (mins < 8 * 60 + 10) return periods[0];
  if (mins < 12 * 60 + 30) return periods[1];
  return periods[6] || periods[5];
}

module.exports = {
  DEFAULT_SCHOOL_NAME,
  DEFAULT_TEACHERS,
  DEFAULT_DUTY_SCHEDULE,
  DEFAULT_TERM_START_MONDAY,
  GRADES_CONFIG,
  DEFAULT_PERIODS,
  DEFAULT_TEMPLATE_CONFIG,
  WEEKDAY_NAMES,
  WEEKDAY_SHORT,
  PERIOD_CN,
  CIRCLED_NUMS,
  buildDefaultClasses,
  getTodayDateStr,
  parseDateParts,
  getWeekNumber,
  getClassMeta,
  getPeriodMeta,
  slotKeyFromSlotAndPeriod,
  detectCurrentPeriod
};
