const {
  CIRCLED_NUMS,
  WEEKDAY_NAMES,
  parseDateParts,
  getWeekNumber,
  getClassMeta,
  getPeriodMeta
} = require('./constants');

const GRADE_ORDER = { '七年级': 1, '八年级': 2, '九年级': 3 };
const SLOT_ORDER = { 'early': 0, 'am': 1, 'pm': 2 };
const SECTION_CN = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];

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

function formatSleepDetail(entry) {
  const cnt = Number(entry.sleep_count) > 0 ? Number(entry.sleep_count) : 1;
  const seat = (entry.seat_location || '').trim();
  if (seat) {
    return `有 ${cnt} 名学生睡觉（${seat}）`;
  }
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

function formatTeacherName(rawTeacher) {
  if (!rawTeacher) return '任课老师';
  const clean = String(rawTeacher).replace(/[（(][^）)]*[）)]/g, '').trim();
  if (!clean) return '任课老师';
  return clean.endsWith('老师') ? clean : `${clean}老师`;
}

function compactSeatText(seatStr) {
  let s = String(seatStr || '').trim();
  if (!s) return '';
  // "第 2 组倒数第 1 位" -> "2-倒1"
  s = s.replace(/第\s*(\d+)\s*大?[组排列]\s*倒数\s*第?\s*(\d+)\s*[位个排]?/g, '$1-倒$2');
  // "第 2 组第 4 位" -> "2-4"
  s = s.replace(/第\s*(\d+)\s*大?[组排列]\s*第\s*(\d+)\s*[位个排]?/g, '$1-$2');
  // "倒数第 1 位" -> "倒1"
  s = s.replace(/倒数\s*第?\s*(\d+)\s*[位个排]?/g, '倒$1');
  return s.replace(/\s+/g, '').trim();
}

/**
 * Formats a single class violation concisely, e.g.:
 * - Manual input "1-3和2-3讲话" -> "2402班1-3和2-3讲话"
 * - Voice input "1名学生睡觉（第 2 组倒数第 1 位）" -> "2512班2-倒1睡觉"
 */
function formatCompactViolation(entry) {
  const code = String(entry.class_code || '').trim();
  let raw = String(entry.content || entry.issue_detail || '').trim();
  raw = raw.replace(/[。；;，,\s]+$/g, '');
  if (code) {
    raw = raw.replace(new RegExp(`^${code}\\s*班?\\s*`), '').trim();
  }

  // Convert voice-parser normalized format "1名学生睡觉（第 2 组倒数第 1 位）" into compact "2-倒1睡觉"
  const voicePattern = /^(\d+)\s*名学生\s*(.+?)\s*[（(]([^）)]+)[）)]$/;
  const vm = raw.match(voicePattern);
  if (vm) {
    const cnt = Number(vm[1]) || 1;
    const behavior = vm[2].trim();
    const compactSeat = compactSeatText(vm[3]);
    if (compactSeat) {
      return cnt === 1
        ? `${code}班${compactSeat}${behavior}`
        : `${code}班${compactSeat}等${cnt}名学生${behavior}`;
    }
  }

  if (!raw && entry.category === 'sleep') {
    const compactSeat = compactSeatText(entry.seat_location);
    const cnt = Number(entry.sleep_count) > 0 ? Number(entry.sleep_count) : 1;
    if (compactSeat) {
      return cnt === 1 ? `${code}班${compactSeat}睡觉` : `${code}班${compactSeat}等${cnt}名学生睡觉`;
    }
    return cnt === 1 ? `${code}班1名学生睡觉` : `${code}班${cnt}名学生睡觉`;
  }

  // Also tidy verbose seats if any appear inline
  raw = raw.replace(/第\s*(\d+)\s*大?[组排列]\s*倒数\s*第?\s*(\d+)\s*[位个排]?/g, '$1-倒$2');
  raw = raw.replace(/第\s*(\d+)\s*大?[组排列]\s*第\s*(\d+)\s*[位个排]?/g, '$1-$2');
  return `${code}班${raw}`;
}

function getSessionTitle(slot, periodNum) {
  if (slot === 'early' || Number(periodNum) === 0) {
    return '早自习巡查情况';
  }
  const n = Number(periodNum) || (slot === 'pm' ? 5 : 1);
  if (slot === 'pm') {
    return `下午第${n}节课课堂巡查情况`;
  }
  return `上午第${n}节课课堂巡查情况`;
}

function collectDailySessions(entries, dayInfo) {
  const sessionMap = new Map();
  const addSession = (slot, periodNum) => {
    const normSlot = slot === 'early' ? 'early' : (slot === 'pm' ? 'pm' : 'am');
    const normNum = normSlot === 'early' ? 0 : Number(periodNum || (normSlot === 'pm' ? 5 : 1));
    const key = `${normSlot}:${normNum}`;
    if (!sessionMap.has(key)) {
      sessionMap.set(key, { key, slot: normSlot, periodNum: normNum });
    }
  };

  const gradeSlots = dayInfo?.grade_slots || {};
  for (const gs of Object.values(gradeSlots)) {
    if (!gs) continue;
    if (gs.early) addSession('early', 0);
    if (gs.am) addSession('am', Number(gs.am));
    if (gs.pm) addSession('pm', Number(gs.pm));
  }

  for (const e of entries) {
    if (!e || !e.slot) continue;
    addSession(e.slot, e.slot === 'early' ? 0 : Number(e.period_num || (e.slot === 'pm' ? 5 : 1)));
  }

  return [...sessionMap.values()].sort((a, b) => {
    const sa = SLOT_ORDER[a.slot] ?? 9;
    const sb = SLOT_ORDER[b.slot] ?? 9;
    if (sa !== sb) return sa - sb;
    return a.periodNum - b.periodNum;
  });
}

function isViolationEntry(e) {
  if (!e) return false;
  if (e.category === 'sleep') return true;
  if (e.category === 'other' && (e.content || e.issue_detail || '').trim()) return true;
  return false;
}

const BEHAVIOR_DETECTORS = [
  { key: 'sleep', label: '睡觉', re: /睡觉|打瞌睡|瞌睡|趴睡|趴桌|睡着|伏案睡|打盹/ },
  { key: 'talk', label: '讲话', re: /讲话|说话|聊天|交头接耳|吵闹|喧哗|插嘴/ },
  { key: 'roughhouse', label: '嬉闹', re: /嬉闹|打闹|推搡|起哄/ },
  { key: 'toy', label: '玩玩具', re: /玩具|魔方|玩卡片|折纸/ },
  { key: 'electronics', label: '玩电子产品', re: /手机|电子手表|电话手表|小天才|耳机|平板|游戏机/ },
  { key: 'ball', label: '玩球', re: /排球|篮球|足球|乒乓球|羽毛球|玩球|弄球|拍球/ },
  { key: 'snack', label: '吃零食', re: /零食|吃东西|饮料|奶茶|早餐|口香糖/ },
  { key: 'extBook', label: '看课外书', re: /课外书|小说|漫画/ },
  { key: 'fidget', label: '做小动作', re: /小动作|转笔|画画|涂鸦|照镜子|梳头|化妆|传纸条|丢纸团|扔东西/ },
  { key: 'move', label: '串座走动', re: /串座|离座|乱走|走动|站立/ },
  { key: 'offTask', label: '走神发呆', re: /发呆|走神|开小差|东张西望|不听讲|没听讲|赶作业|抄作业/ }
];

function detectBehaviorKeys(entries) {
  const combined = entries.map(e => `${e.content || ''} ${e.issue_detail || ''} ${e.seat_location || ''}`).join(' ');
  const found = [];
  for (const d of BEHAVIOR_DETECTORS) {
    if (d.key === 'sleep') {
      if (entries.some(e => e.category === 'sleep') || d.re.test(combined)) {
        found.push(d);
      }
    } else if (d.re.test(combined)) {
      found.push(d);
    }
  }
  return found;
}

function joinWithHuo(labels) {
  if (labels.length === 0) return '';
  if (labels.length === 1) return labels[0];
  if (labels.length === 2) return `${labels[0]}或${labels[1]}`;
  return `${labels.slice(0, -1).join('、')}或${labels[labels.length - 1]}`;
}

function buildSessionLeadIn(slot, violations) {
  const scopeWord = violations.length >= 6 ? '部分' : '少数';
  if (slot === 'early') {
    return `${scopeWord}班级自习纪律有待加强`;
  }
  const detected = detectBehaviorKeys(violations);
  const hasSleep = detected.some(d => d.key === 'sleep');
  const labels = detected.map(d => d.label);

  // Mixed sleep + other discipline issues or >3 distinct types -> concise "出现违纪"
  if ((hasSleep && labels.length > 1) || labels.length === 0 || labels.length > 3) {
    return `大部分班级课堂纪律良好，${scopeWord}班级出现违纪`;
  }
  return `大部分班级课堂纪律良好，${scopeWord}班级有学生${joinWithHuo(labels)}`;
}

/**
 * Dynamically generates actionable improvement suggestions tailored strictly to the day's actual findings.
 */
function buildDynamicImprovementAdvice({ allViolations, earlyViolations, sleepViolations, sessions }) {
  if (allViolations.length === 0) {
    const hasEarlySession = sessions.some(s => s.slot === 'early');
    return [
      '1. 本次巡查各班整体状态良好，未发现明显违纪现象，望全体任课教师与班主任继续保持良好的课堂管理与育人节奏。',
      hasEarlySession
        ? '2. 建议持续巩固早自习及日常课堂常规，引导学生保持安静专注的学习习惯，营造积极向上的班风学风。'
        : '2. 建议持续巩固日常课堂常规管理，引导学生保持专注听讲的学习习惯，营造积极向上的班风学风。'
    ];
  }

  const combinedAll = allViolations.map(e => `${e.content || ''} ${e.issue_detail || ''} ${e.seat_location || ''}`).join(' ');
  const detected = detectBehaviorKeys(allViolations);
  const keySet = new Set(detected.map(d => d.key));

  const hasSleep = sleepViolations.length > 0 || keySet.has('sleep');
  const hasAmSleep = sleepViolations.some(e => e.slot === 'early' || e.slot === 'am');
  const hasPmSleep = sleepViolations.some(e => e.slot === 'pm');
  const hasEarlyIssue = earlyViolations.length > 0;
  const hasBackRow = /倒\s*[1-3一二三]|倒数|后排|最后/.test(combinedAll);

  // Check prohibited items observed today
  const prohibitedItems = [];
  if (/手机|电子手表|电话手表|小天才|耳机|平板|游戏机/.test(combinedAll)) prohibitedItems.push('手机、电子手表等电子产品');
  if (/排球|篮球|足球|乒乓球|羽毛球|玩球|弄球|拍球/.test(combinedAll)) prohibitedItems.push('球类');
  if (/玩具|魔方|玩卡片/.test(combinedAll)) prohibitedItems.push('玩具');
  if (/零食|吃东西|饮料|奶茶|早餐|口香糖/.test(combinedAll)) prohibitedItems.push('零食饮品');
  if (/课外书|小说|漫画/.test(combinedAll)) prohibitedItems.push('课外读物');

  // Check if any class had violations across multiple sessions today
  const classSessionCount = new Map();
  for (const e of allViolations) {
    const code = `${e.class_code}班`;
    if (!classSessionCount.has(code)) classSessionCount.set(code, new Set());
    classSessionCount.get(code).add(`${e.slot}:${e.period_num || 0}`);
  }
  const repeatClasses = [...classSessionCount.entries()]
    .filter(([, set]) => set.size >= 2)
    .map(([code]) => code);

  const adviceList = [];

  // Point 1: Subject teacher classroom discipline control tailored to exact behaviors + seating
  const teacherBehaviors = [];
  if (hasSleep) teacherBehaviors.push('睡觉');
  if (keySet.has('talk')) teacherBehaviors.push('讲话');
  if (keySet.has('roughhouse')) teacherBehaviors.push('嬉闹');
  if (keySet.has('toy')) teacherBehaviors.push('玩玩具');
  if (keySet.has('electronics')) teacherBehaviors.push('玩电子产品');
  if (keySet.has('ball')) teacherBehaviors.push('玩球');
  if (keySet.has('snack')) teacherBehaviors.push('吃零食');
  if (keySet.has('extBook')) teacherBehaviors.push('看课外书');
  if (keySet.has('fidget') || keySet.has('toy')) {
    if (!teacherBehaviors.includes('做小动作')) teacherBehaviors.push('做小动作');
  }
  if (keySet.has('move') && teacherBehaviors.length < 4) teacherBehaviors.push('离座走动');
  if (keySet.has('offTask') && teacherBehaviors.length < 4) teacherBehaviors.push('走神发呆');

  const seatTail = hasBackRow ? '，兼顾前后排学生听课状态' : '，引导学生保持专注听课状态';
  if (teacherBehaviors.length === 1 && teacherBehaviors[0] === '睡觉') {
    adviceList.push(`任课教师进一步强化课堂巡视与状态管控，发现学生睡觉、打瞌睡等情况及时提醒唤醒，必要时可安排站立听课保持清醒${seatTail}。`);
  } else if (teacherBehaviors.length > 0) {
    const shown = teacherBehaviors.slice(0, 4).join('、');
    adviceList.push(`任课教师进一步强化课堂纪律管控，发现${shown}等行为及时提醒纠正${seatTail}。`);
  } else {
    adviceList.push(`任课教师进一步强化课堂纪律管控，发现违纪行为及时提醒纠正${seatTail}。`);
  }

  // Point 2: Homeroom teacher targeted management (sleep schedule / early self-study / daily routine)
  const headTeacherClauses = [];
  if (hasSleep) {
    if (hasPmSleep && !hasAmSleep) {
      headTeacherClauses.push('督促学生做好午间休息并合理安排作息，保证下午课堂精力');
    } else {
      headTeacherClauses.push('督促学生合理安排作息，保证课堂精力');
    }
  }
  if (hasEarlyIssue) {
    headTeacherClauses.push('加强自习时段纪律引导，营造安静专注的早自习氛围');
  }

  const seriousItems = prohibitedItems.filter(x => x !== '玩具');
  if (headTeacherClauses.length === 0) {
    if (prohibitedItems.length > 0) {
      headTeacherClauses.push(`加强课堂违禁物品排查，严禁学生携带或使用${prohibitedItems.join('、')}`);
    }
    headTeacherClauses.push('加强班级日常纪律教育与常规引导，营造专注有序的课堂氛围');
    adviceList.push(`班主任${headTeacherClauses.join('；')}。`);
  } else {
    adviceList.push(`班主任${headTeacherClauses.join('；')}。`);
    if (seriousItems.length > 0) {
      adviceList.push(`各班加强课堂违禁物品排查，明确${seriousItems.join('、')}不得带入课堂使用，引导学生专注学习。`);
    }
  }

  // Point 3 (or 4): Follow-up with violating classes
  if (repeatClasses.length > 0) {
    adviceList.push(`对本次巡查记录的违纪班级（尤其是多次出现违纪的${repeatClasses.join('、')}），班主任与任课教师做好谈话引导，帮助学生明确课堂行为规范，养成良好听课习惯。`);
  } else {
    adviceList.push('对本次巡查记录的违纪班级，班主任与任课教师做好谈话引导，帮助学生明确课堂行为规范，养成良好听课习惯。');
  }

  return adviceList.map((text, idx) => `${idx + 1}. ${text}`);
}

/**
 * Generates Template 1 (session-by-session patrol summary + dynamic improvement advice)
 * and Template 2 (sleep special notice) from a day's entries.
 */
function generateFeedbackReports(dateStr, entries, settings, dayInfo = null) {
  const { year, month, day, weekday } = parseDateParts(dateStr);
  const dateLabel = `${year} 年 ${month} 月 ${day} 日`;
  const compactDateLabel = `${year}年${month}月${day}日`;
  const weekdayName = WEEKDAY_NAMES[weekday] || '';
  const weekNum = dayInfo?.week_num || getWeekNumber(dateStr, settings?.termStartMonday);
  const classesList = settings.classes;
  const tpl = settings.templateConfig;

  const sorted = sortEntries(entries, classesList);

  const praiseEntries = sorted.filter(e => e.category === 'praise' && (e.content || '').trim());
  const sleepEntries = sorted.filter(e => e.category === 'sleep');
  const otherEntries = sorted.filter(e => e.category === 'other' && (e.content || e.issue_detail || '').trim());
  const allViolations = sorted.filter(isViolationEntry);

  // ===== 模板一：按巡查节次汇总 + 动态改进建议 =====
  const t1Blocks = [];
  const headerLine = `第${weekNum}周 ${compactDateLabel} ${weekdayName}`.trim();

  const sessions = collectDailySessions(sorted, dayInfo);
  if (sessions.length === 0) {
    t1Blocks.push(`${headerLine}\n今日暂无巡查记录，请先在巡堂登记页选择查课节次并记录课堂情况。`);
  } else {
    const earlyViolations = [];
    const sleepViolations = [];

    sessions.forEach((sess, idx) => {
      const secNum = SECTION_CN[idx] || String(idx + 1);
      const secTitle = `${secNum}、${getSessionTitle(sess.slot, sess.periodNum)}`;
      const sessEntries = sorted.filter(e => {
        const eSlot = e.slot === 'early' ? 'early' : (e.slot === 'pm' ? 'pm' : 'am');
        const eNum = eSlot === 'early' ? 0 : Number(e.period_num || (eSlot === 'pm' ? 5 : 1));
        return eSlot === sess.slot && eNum === sess.periodNum;
      });
      const sessViolations = sessEntries
        .filter(isViolationEntry)
        .sort((a, b) => String(a.class_code).localeCompare(String(b.class_code), 'zh-CN', { numeric: true }));
      const sessPraises = sessEntries
        .filter(e => e.category === 'praise' && (e.content || '').trim())
        .sort((a, b) => String(a.class_code).localeCompare(String(b.class_code), 'zh-CN', { numeric: true }));

      if (sess.slot === 'early') earlyViolations.push(...sessViolations);
      sleepViolations.push(...sessViolations.filter(e => e.category === 'sleep'));

      const lines = [];
      if (idx === 0) lines.push(headerLine);
      lines.push(secTitle);

      if (sess.slot === 'early') {
        if (sessViolations.length === 0) {
          lines.push('各班早自习整体状态平稳，大部分班级学生能进入自习状态，纪律良好，未发现违纪情况。');
        } else {
          lines.push('各班早自习整体状态平稳，大部分班级学生能进入自习状态，纪律良好。');
          const items = sessViolations.map(formatCompactViolation);
          lines.push(`${buildSessionLeadIn('early', sessViolations)}：${items.join('；')}。`);
        }
      } else if (sessViolations.length === 0) {
        lines.push('各班课堂纪律良好，学生听课状态专注，未发现违纪情况。');
      } else {
        const items = sessViolations.map(formatCompactViolation);
        lines.push(`${buildSessionLeadIn(sess.slot, sessViolations)}：${items.join('；')}。`);
      }

      if (sessPraises.length > 0) {
        const praiseItems = sessPraises.map(e => `${e.class_code}班${String(e.content || '').trim().replace(/[。；;，,]+$/g, '')}`);
        lines.push(`表现突出班级：${praiseItems.join('；')}。`);
      }

      t1Blocks.push(lines.join('\n'));
    });

    const adviceSecNum = SECTION_CN[sessions.length] || String(sessions.length + 1);
    const adviceLines = buildDynamicImprovementAdvice({
      allViolations,
      earlyViolations,
      sleepViolations,
      sessions
    });
    t1Blocks.push([`${adviceSecNum}、改进建议`, ...adviceLines].join('\n'));
  }

  // ===== 模板二：巡堂通报（睡觉专项） =====
  const sleepClassSet = new Set(sleepEntries.map(e => e.class_code));
  const totalSleepClasses = sleepClassSet.size;
  const totalSleepStudents = sleepEntries.reduce((sum, e) => sum + (Number(e.sleep_count) > 0 ? Number(e.sleep_count) : 1), 0);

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
    template1: t1Blocks.join('\n\n'),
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
