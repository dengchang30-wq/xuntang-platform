const {
  CIRCLED_NUMS,
  parseDateParts,
  getClassMeta,
  getPeriodMeta
} = require('./constants');

const GRADE_ORDER = { '七年级': 1, '八年级': 2, '九年级': 3 };
const SLOT_ORDER = { 'early': 0, 'am': 1, 'pm': 2 };

function sortEntries(entries, classesList) {
  return [...entries].sort((a, b) => {
    const ma = getClassMeta(a.class_code, classesList);
    const mb = getClassMeta(b.class_code, classesList);
    const ga = GRADE_ORDER[ma.grade] || 9;
    const gb = GRADE_ORDER[mb.grade] || 9;
    if (ga !== gb) return ga - gb;
    const sa = SLOT_ORDER[a.slot] ?? 9;
    const sb = SLOT_ORDER[b.slot] ?? 9;
    if (sa !== sb) return sa - sb;
    if ((a.period_num || 0) !== (b.period_num || 0)) return (a.period_num || 0) - (b.period_num || 0);
    return (ma.classNum || 0) - (mb.classNum || 0);
  });
}

function buildOtherAdvice(otherEntries, defaultAdvice) {
  const combined = otherEntries.map(e => `${e.content || ''} ${e.issue_detail || ''}`).join(' ');
  const prohibited = [];
  if (/排球|篮球|足球|乒乓球|羽毛球|球/.test(combined)) prohibited.push('球类');
  if (/电子手表|电话手表|手机|平板|耳机|电子/.test(combined)) prohibited.push('电子产品');
  if (/零食|吃东西|饮料|早餐/.test(combined)) prohibited.push('零食饮品');

  if (prohibited.length > 0) {
    return `建议班主任重申${prohibited.join('、')}不得在课堂上使用，引导学生早读、课堂上专注学习。`;
  }
  if (/讲话|说话|打闹|喧哗|交头接耳/.test(combined)) {
    return '建议任课教师与班主任加强课堂纪律提醒，规范课堂秩序，引导学生专注听讲。';
  }
  return defaultAdvice;
}

function formatSleepDetail(entry) {
  const cnt = Number(entry.sleep_count) > 0 ? Number(entry.sleep_count) : 1;
  const seat = (entry.seat_location || '').trim();
  if (seat) {
    return `有 ${cnt} 名学生睡觉（${seat}）`;
  }
  // Fallback if seat was written directly inside content
  const raw = (entry.content || '').trim();
  const paren = raw.match(/[（(](.+?)[）)]/);
  if (paren) {
    return `有 ${cnt} 名学生睡觉（${paren[1]}）`;
  }
  if (raw && !/^\d+\s*名学生睡觉/.test(raw) && raw !== '睡觉') {
    return `有 ${cnt} 名学生睡觉（${raw.replace(/睡觉|打瞌睡/g, '').trim()}）`;
  }
  return `有 ${cnt} 名学生睡觉`;
}

function formatOtherDetail(entry) {
  const detail = (entry.issue_detail || entry.content || '').trim();
  const seat = (entry.seat_location || '').trim();
  let cleanDetail = detail;
  if (seat) {
    cleanDetail = cleanDetail.replace(new RegExp(`[（(]?${seat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[）)]?`), '').trim();
  }
  // Ensure clean phrasing like "有 1 名学生弄排球（第 2 组倒数第 1 位）"
  let body = cleanDetail;
  if (!/^有\s*/.test(body)) {
    body = `有 ${body}`;
  }
  if (seat && !body.includes(seat)) {
    return `${body}（${seat}）`;
  }
  return body;
}

function formatTeacherName(rawTeacher) {
  if (!rawTeacher) return '任课老师';
  const clean = String(rawTeacher).replace(/[（(][^）)]*[）)]/g, '').trim();
  if (!clean) return '任课老师';
  return clean.endsWith('老师') ? clean : `${clean}老师`;
}

/**
 * Generates exact Template 1 and Template 2 patrol feedback reports from a day's entries.
 */
function generateFeedbackReports(dateStr, entries, settings) {
  const { year, month, day } = parseDateParts(dateStr);
  const dateLabel = `${year} 年 ${month} 月 ${day} 日`;
  const classesList = settings.classes;
  const tpl = settings.templateConfig;

  const sorted = sortEntries(entries, classesList);

  const praiseEntries = sorted.filter(e => e.category === 'praise' && (e.content || '').trim());
  const sleepEntries = sorted.filter(e => e.category === 'sleep');
  const otherEntries = sorted.filter(e => e.category === 'other' && (e.content || e.issue_detail || '').trim());

  // ===== 模板一：巡堂反馈 =====
  const t1Lines = [];
  t1Lines.push(`${dateLabel}巡堂反馈`);

  // 一、表扬情况
  t1Lines.push('一、表扬情况');
  if (praiseEntries.length === 0) {
    t1Lines.push('暂无特别表扬记载。');
  } else {
    const groups = new Map();
    for (const e of praiseEntries) {
      const meta = getClassMeta(e.class_code, classesList);
      const pMeta = getPeriodMeta(e.slot, e.period_num);
      const groupKey = `${meta.grade}${pMeta.label}`;
      if (!groups.has(groupKey)) groups.set(groupKey, []);
      groups.get(groupKey).push(`${e.class_code} 班${(e.content || '').trim()}`);
    }
    for (const [groupHeader, items] of groups.entries()) {
      t1Lines.push(`${groupHeader}：${items.join('，')}。`);
    }
  }

  // 二、上课睡觉情况
  t1Lines.push('二、上课睡觉情况');
  const sleepClassSet = new Set(sleepEntries.map(e => `${e.class_code}-${e.slot}-${e.period_num}`));
  const totalSleepClasses = sleepClassSet.size;
  const totalSleepStudents = sleepEntries.reduce((sum, e) => sum + (Number(e.sleep_count) > 0 ? Number(e.sleep_count) : 1), 0);

  if (sleepEntries.length === 0) {
    t1Lines.push('本次巡堂未发现学生上课睡觉或打瞌睡情况。');
  } else {
    t1Lines.push(`本次共记载 ${totalSleepClasses} 个班、${totalSleepStudents} 名学生上课睡觉或打瞌睡，具体情况如下：`);
    for (const e of sleepEntries) {
      const pMeta = getPeriodMeta(e.slot, e.period_num);
      const teacherText = formatTeacherName(e.teacher);
      t1Lines.push(`${e.class_code} 班${pMeta.label}，${teacherText}课堂上${formatSleepDetail(e)}。`);
    }
    t1Lines.push(tpl.sleepAdvice);
  }

  // 三、其他问题
  t1Lines.push('三、其他问题');
  if (otherEntries.length === 0) {
    t1Lines.push('本次巡堂未发现其他明显课堂违纪问题。');
  } else {
    for (const e of otherEntries) {
      const pMeta = getPeriodMeta(e.slot, e.period_num);
      const teacherText = formatTeacherName(e.teacher);
      t1Lines.push(`${e.class_code} 班${pMeta.label}，${teacherText}课堂上${formatOtherDetail(e)}。`);
    }
    t1Lines.push(buildOtherAdvice(otherEntries, tpl.otherDefaultAdvice));
  }

  // ===== 模板二：巡堂通报（睡觉专项） =====
  const t2Lines = [];
  t2Lines.push(`巡堂通报（${dateLabel}）`);
  if (sleepEntries.length === 0) {
    t2Lines.push('今天巡堂未发现学生上课睡觉情况，特此表扬全体任课老师和同学！');
  } else {
    t2Lines.push(`今天共有 ${totalSleepClasses} 个班、${totalSleepStudents} 名学生上课睡觉，具体情况如下：`);
    sleepEntries.forEach((e, idx) => {
      const numIcon = CIRCLED_NUMS[idx] || `(${idx + 1})`;
      const meta = getClassMeta(e.class_code, classesList);
      const pMeta = getPeriodMeta(e.slot, e.period_num);
      const teacherText = formatTeacherName(e.teacher);
      const punct = idx === sleepEntries.length - 1 ? '。' : '；';
      t2Lines.push(`${numIcon} ${meta.displayName}${pMeta.shortLabel}，${teacherText}课堂上${formatSleepDetail(e)}${punct}`);
    });
    t2Lines.push('温馨提示：');
    t2Lines.push(tpl.t2WarmTips);
    t2Lines.push(tpl.t2Closing);
  }

  return {
    template1: t1Lines.join('\n'),
    template2: t2Lines.join('\n'),
    stats: {
      praiseCount: praiseEntries.length,
      sleepClassCount: totalSleepClasses,
      sleepStudentCount: totalSleepStudents,
      otherCount: otherEntries.length,
      totalLogged: sorted.filter(e => e.teacher || e.content || e.rating).length
    }
  };
}

module.exports = {
  generateFeedbackReports
};
