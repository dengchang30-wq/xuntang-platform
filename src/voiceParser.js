const {
  getClassMeta,
  slotKeyFromSlotAndPeriod,
  parseDateParts,
  getWeekNumber
} = require('./constants');
const { resolveLessonForWeek } = require('./timetableParser');
const { matchSchoolTeacher, findRosterTeacherInText } = require('./teacherMatcher');

const CN_DIGIT = {
  '零': 0, '〇': 0, '洞': 0, '一': 1, '幺': 1, '二': 2, '两': 2, '三': 3, '四': 4,
  '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10
};

function cnToInt(str) {
  if (!str) return null;
  if (/^\d+$/.test(str)) return parseInt(str, 10);
  if (str === '十') return 10;
  if (str.startsWith('十')) {
    const ones = CN_DIGIT[str[1]] || 0;
    return 10 + ones;
  }
  if (str.endsWith('十')) {
    const tens = CN_DIGIT[str[0]] || 1;
    return tens * 10;
  }
  if (str.includes('十')) {
    const [a, b] = str.split('十');
    return (CN_DIGIT[a] || 1) * 10 + (CN_DIGIT[b] || 0);
  }
  if ([...str].every(ch => CN_DIGIT[ch] !== undefined)) {
    return parseInt([...str].map(ch => CN_DIGIT[ch]).join(''), 10);
  }
  return CN_DIGIT[str] ?? null;
}

/**
 * Patrol-domain phonetic post-correction for common ASR homophone slips
 * (class codes, periods, teacher swaps, seats, praise & discipline keywords).
 */
function correctPatrolTranscript(text) {
  let s = String(text || '');
  // Spoken 4-digit class codes including 幺/洞/山 slips + 版/办/般 -> 班
  s = s.replace(/([二两][二三四五六七八九][零〇洞一幺二三四五六七八九][零〇洞一幺二三四五六七八九山])([班版办般])?/g, (m, digits, ban) => {
    const map = { ...CN_DIGIT, '山': 3 };
    const num = [...digits].map(ch => map[ch]).join('');
    return `${num}${ban ? '班' : ''}`;
  });
  s = s.replace(/(2\d{3})\s*[版办般]/g, '$1班');
  // Periods & slots
  s = s.replace(/早自息|早子习|早字习|早自信|早自习课/g, '早自习');
  s = s.replace(/地\s*([1-7一二三四五六七])\s*节/g, '第$1节');
  // Swap / substitution verbs
  s = s.replace(/换乘|换称|换层|换成呢/g, '换成');
  s = s.replace(/改喂|改味/g, '改为');
  s = s.replace(/带课|戴课/g, '代课');
  s = s.replace(/体课/g, '替课');
  // Seats
  s = s.replace(/第\s*([0-9一二三四五六七八九十]+)\s*[足租]/g, '第$1组');
  s = s.replace(/到数|倒树|道数|导数/g, '倒数');
  s = s.replace(/(倒数\s*第?|第)\s*([0-9一二三四五六七八九十]+)\s*[为味]/g, '$1$2位');
  // Common classroom behaviors (sleep / praise / other)
  s = s.replace(/水觉|睡叫|睡着觉|趴着水/g, '睡觉');
  s = s.replace(/打科睡|打克睡|打壳睡/g, '打瞌睡');
  s = s.replace(/大声送读|大声宋读/g, '大声诵读');
  s = s.replace(/认真听将|认真听江/g, '认真听讲');
  s = s.replace(/认真停写|认真听鞋/g, '认真听写');
  s = s.replace(/认真作题|认真坐题/g, '认真做题');
  s = s.replace(/电子手标/g, '电子手表');
  s = s.replace(/弄牌球/g, '弄排球');
  s = s.replace(/玩手基/g, '玩手机');
  return s;
}

function normalizeSpokenNumbers(text) {
  return correctPatrolTranscript(text);
}

function extractClassCode(segment, classesList = [], defaultGrade = '') {
  const s = normalizeSpokenNumbers(segment);
  const codeMatch = s.match(/(2\d{3})\s*班?/);
  if (codeMatch) {
    return { classCode: codeMatch[1], matchedText: codeMatch[0], explicitGrade: false };
  }

  const gradeMatch = s.match(/(七年级|八年级|九年级|初一|初二|初三|7年级|8年级|9年级)\s*[（(]?\s*([0-9一二三四五六七八九十两]{1,3})\s*[）)]?\s*班?/);
  if (gradeMatch) {
    const gRaw = gradeMatch[1];
    const gradeName = (gRaw === '七年级' || gRaw === '初一' || gRaw === '7年级') ? '七年级'
      : (gRaw === '八年级' || gRaw === '初二' || gRaw === '8年级') ? '八年级' : '九年级';
    const num = cnToInt(gradeMatch[2]);
    if (num && num >= 1 && num <= 30) {
      const found = (classesList || []).find(c => c.grade === gradeName && c.classNum === num);
      if (found) return { classCode: found.classCode, matchedText: gradeMatch[0], explicitGrade: true, grade: gradeName };
      const sameGrade = (classesList || []).find(c => c.grade === gradeName);
      const prefix = sameGrade ? sameGrade.classCode.slice(0, 2) : (gradeName === '七年级' ? '26' : gradeName === '八年级' ? '25' : '24');
      return {
        classCode: `${prefix}${String(num).padStart(2, '0')}`,
        matchedText: gradeMatch[0],
        explicitGrade: true,
        grade: gradeName
      };
    }
  }

  // Short class reference when grade is already chosen (e.g. "一班", "1班", "03班", "十三班", "（6）班")
  if (defaultGrade) {
    const shortMatch = s.match(/(?<![0-9一二三四五六七八九十两年级初个全本各换值上下加排])\s*[（(]?\s*([0-9]{1,2}|[一二三四五六七八九十两]{1,3})\s*[）)]?\s*班/);
    if (shortMatch) {
      const num = cnToInt(shortMatch[1]);
      if (num && num >= 1 && num <= 30) {
        const found = (classesList || []).find(c => c.grade === defaultGrade && c.classNum === num);
        if (found) {
          return { classCode: found.classCode, matchedText: shortMatch[0].trim(), explicitGrade: false, grade: defaultGrade };
        }
        const sameGrade = (classesList || []).find(c => c.grade === defaultGrade);
        const prefix = sameGrade ? sameGrade.classCode.slice(0, 2) : (defaultGrade === '七年级' ? '26' : defaultGrade === '八年级' ? '25' : '24');
        return {
          classCode: `${prefix}${String(num).padStart(2, '0')}`,
          matchedText: shortMatch[0].trim(),
          explicitGrade: false,
          grade: defaultGrade
        };
      }
    }
  }

  return null;
}

function extractSlotAndPeriod(segment, defaults = {}) {
  const s = segment;
  if (/早自习|早读/.test(s)) {
    return { slot: 'early', periodNum: 0, matchedText: s.match(/早自习|早读/)[0] };
  }

  const amMatch = s.match(/上午\s*第?\s*([1-4一二三四])\s*节?课?/);
  if (amMatch) {
    return { slot: 'am', periodNum: cnToInt(amMatch[1]), matchedText: amMatch[0] };
  }

  const pmMatch = s.match(/下午\s*第?\s*([1-7一二三四五六七])\s*节?课?/);
  if (pmMatch) {
    let n = cnToInt(pmMatch[1]);
    if (n >= 1 && n <= 3) n += 4;
    return { slot: 'pm', periodNum: n, matchedText: pmMatch[0] };
  }

  const genMatch = s.match(/第\s*([1-7一二三四五六七])\s*节课?/);
  if (genMatch) {
    const n = cnToInt(genMatch[1]);
    if (n >= 1 && n <= 4) return { slot: 'am', periodNum: n, matchedText: genMatch[0] };
    if (n >= 5 && n <= 7) return { slot: 'pm', periodNum: n, matchedText: genMatch[0] };
  }

  if (/上午/.test(s)) {
    return { slot: 'am', periodNum: defaults.slot === 'am' ? (defaults.periodNum || 1) : 1, matchedText: '上午' };
  }
  if (/下午/.test(s)) {
    return { slot: 'pm', periodNum: defaults.slot === 'pm' ? (defaults.periodNum || 5) : 5, matchedText: '下午' };
  }

  return {
    slot: defaults.slot || 'am',
    periodNum: defaults.slot === 'early' ? 0 : (defaults.periodNum || 1),
    matchedText: ''
  };
}

function formatSeatLocation(rawSeat) {
  if (!rawSeat) return '';
  let s = rawSeat.trim();
  s = s.replace(/第\s*([0-9一二三四五六七八九十]+)\s*(大?组|排|列)/g, (_, n, unit) => `第 ${cnToInt(n)} ${unit}`);
  s = s.replace(/倒数\s*第?\s*([0-9一二三四五六七八九十]+)\s*(位|个|排|名)?/g, (_, n, unit) => `倒数第 ${cnToInt(n)} ${unit || '位'}`);
  s = s.replace(/(?<!倒数)第\s*([0-9一二三四五六七八九十]+)\s*(位|个)/g, (_, n, unit) => `第 ${cnToInt(n)} ${unit === '个' ? '位' : unit}`);
  s = s.replace(/最后一个/g, '倒数第 1 位');
  return s.replace(/\s+/g, ' ').replace(/\s+([组排列位个])/g, ' $1').trim();
}

function extractSeatLocation(text) {
  const paren = text.match(/[（(]([^（）()]*?(?:组|排|列|倒数|最后|前排|后排)[^（）()]*?)[）)]/);
  if (paren) {
    return { raw: paren[0], formatted: formatSeatLocation(paren[1]) };
  }
  const patterns = [
    /第?\s*[0-9一二三四五六七八九十]+\s*大?[组排列]\s*(?:倒数\s*第?\s*[0-9一二三四五六七八九十]+\s*[位个排]?|第\s*[0-9一二三四五六七八九十]+\s*[位个]|最后一个)/,
    /倒数\s*第?\s*[0-9一二三四五六七八九十]+\s*[位个排]/,
    /(?:前排|后排|靠窗|靠门)[^，,。；;]{0,8}/
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) return { raw: m[0], formatted: formatSeatLocation(m[0]) };
  }
  return { raw: '', formatted: '' };
}

function extractSleepCount(text, seatRaw = '') {
  const withoutSeat = seatRaw ? text.replace(seatRaw, ' ') : text;
  const m = withoutSeat.match(/(?<!第)([0-9一二两三四五六七八九十]+)\s*(?:名|个|位|人)\s*(?:同学|学生)?\s*(?:在)?(?:上课)?(?:睡觉|打瞌睡|趴睡|趴着睡|睡着)/);
  if (m) return cnToInt(m[1]) || 1;
  const m2 = withoutSeat.match(/(?:睡觉|打瞌睡|趴睡)\s*([0-9一二两三四五六七八九十]+)\s*(?:名|个|位|人)/);
  if (m2) return cnToInt(m2[1]) || 1;
  return 1;
}

const NON_TEACHER_PREFIX = /^(任课|班主任|上课|这个|那个|各位|换课|代课|老师|修改|改|换|调|正常|今天|现在|我们|他们|没有|不是)$/;

/**
 * Extract voice teacher substitution or explicit teacher mention,
 * strictly matched against the official school teacher roster (with pinyin homophone correction).
 */
function extractVoiceTeacherSwap(text, schoolRoster) {
  const s = String(text || '');

  // Pattern 1: Explicit swap / substitution clauses:
  // e.g. "田水怡换成了刘子燕老师上课" / "老师换成罗与成" / "改为夏锦林代课" / "代课老师陶雪周" / "调成阳天姿老师"
  const swapPatterns = [
    /(?:(?:任课)?老师|[\u4e00-\u9fa5]{2,4}(?:老师)?)?\s*(?:换成了|换成|换为|换作|改为|改成了|改成|改由|调成|调为|换课成|换课为|换课给|换了|修改为|修改成)\s*([\u4e00-\u9fa5]{2,4}?)(?=(?:老师|来?上课|来?代课|替课|[，,。；;\s]|$))(?:老师)?(?:来?上课|来?代课|替课|上)?/,
    /(?:代课(?:老师|教师)?(?:是|为)?|换课(?:老师|教师)?(?:是|为)?|上课(?:老师|教师)(?:是|为)|由)\s*([\u4e00-\u9fa5]{2,4}?)(?=(?:老师|来?上课|来?代课|替课|[，,。；;\s]|$))(?:老师)?(?:来?上课|来?代课|替课|上)?/,
    /([\u4e00-\u9fa5]{2,4}?)(?:老师)?\s*(?:来?代课|替课|顶课|换课上)/
  ];

  for (const re of swapPatterns) {
    const m = s.match(re);
    if (m && m[1] && !NON_TEACHER_PREFIX.test(m[1])) {
      const candidateRaw = m[1].replace(/老师$/, '').trim();
      const matched = matchSchoolTeacher(candidateRaw, schoolRoster);
      return {
        found: true,
        isExplicitSwap: true,
        rawName: candidateRaw,
        matchedClause: m[0],
        matchResult: matched
      };
    }
  }

  // Pattern 2: Direct "XXX老师" mention (e.g. "田甜老师，第1组倒数第2位玩电子手表")
  const directMatch = s.match(/([\u4e00-\u9fa5]{2,4}?)老师(?:上课|课堂上?)?/);
  if (directMatch && directMatch[1] && !NON_TEACHER_PREFIX.test(directMatch[1])) {
    const rawChunk = directMatch[1];
    let matched = matchSchoolTeacher(rawChunk, schoolRoster);
    let usedRaw = rawChunk;
    if (!matched.matched && rawChunk.length >= 3) {
      const fromRight = findRosterTeacherInText(rawChunk, schoolRoster);
      if (fromRight) {
        matched = fromRight;
        usedRaw = fromRight.raw;
      }
    }
    return {
      found: true,
      isExplicitSwap: false,
      rawName: usedRaw,
      matchedClause: directMatch[0],
      matchResult: matched
    };
  }

  return { found: false, isExplicitSwap: false, rawName: '', matchedClause: '', matchResult: null };
}

const DISCIPLINE_VIOLATION_RE = /玩手机|看手机|带手机|电子手表|电话手表|小天才|玩手表|戴耳机|耳机|听歌|游戏机|平板|充电宝|排球|篮球|足球|乒乓球|羽毛球|玩球|弄球|拍球|玩具|魔方|转笔|玩卡片|折纸|画画|涂鸦|照镜子|梳头|化妆|传纸条|丢纸团|扔东西|打闹|嬉闹|推搡|做小动作|小动作|讲话|说话|聊天|交头接耳|吵闹|喧哗|起哄|插嘴|乱走|走动|串座|离座|打架|骂人|顶撞|不听管教|违纪|违规|纪律差|秩序差|乱哄哄|东张西望|发呆|走神|开小差|不听讲|没听讲|不做笔记|没带书|没带课本|看课外书|看小说|看漫画|写其他作业|赶作业|抄作业|吃东西|吃零食|喝奶茶|喝饮料|嚼口香糖|迟到|早退|旷课|逃课|缺勤|未穿校服|没穿校服|染发|戴首饰|玩|弄|吃|吵|闹|扣分|批评|不良|混乱|趴着|躺/;

const SWAP_OR_NORMAL_ONLY_RE = /^(?:(?:这节课?|本节课?|今天|现在|该节|此节)?(?:老师)?(?:姓名|名字)?(?:已经|已)?(?:换课|调课|代课|替课|换老师|改老师|修改老师|换人|调整|正常|正常上课|无异常|无问题|没问题|没有问题|无违纪|很好|一切正常)了?|[把由让给的了呢啊呀,\s，。；;：:]+)+$/;

function cleanSwapFiller(text) {
  let s = String(text || '').trim();
  s = s.replace(/(?:这节课?|本节课?|该节|此节)?(?:老师)?(?:姓名|名字)?(?:已经|已)?(?:换课了|换课|调课了|调课|代课了|代课|替课了|替课|换了老师|换老师|改老师|修改老师|改名字|改姓名)/g, ' ');
  s = s.replace(/^(?:这节课?|本节课?|把|由|让|给|老师|姓名|名字|的|了|[，,。；;：:\s])+/g, '');
  s = s.replace(/(?:的|了|[，,。；;：:\s])+$/g, '');
  return s.replace(/\s+/g, ' ').trim();
}

function extractExplicitRating(text) {
  let s = String(text || '').trim();
  if (!s) return { hasExplicit: false, rating: null, cleaned: '' };

  // Standalone single-letter rating like "一班A" / "二班B"
  const soloA = s.match(/^[Aa](?:等第?)?$/);
  if (soloA) return { hasExplicit: true, rating: 'A', cleaned: '' };
  const soloB = s.match(/^[Bb](?:等第?)?$/);
  if (soloB) return { hasExplicit: true, rating: 'B', cleaned: '' };

  let explicit = null;
  let hasExplicit = false;

  const blankRe = /(?:等第)?(?:先)?(?:留空|空白)|不打等第|清空等第/;
  const explicitBRe = /(?:等第(?:为|是|改?为|调?为|给)?|评为?|打个?|给个?|记为?|设为?)\s*[Bb](?:等)?|(?<![A-Za-z])[Bb]\s*等第?/;
  const explicitARe = /(?:等第(?:为|是|改?为|调?为|给)?|评为?|打个?|给个?|记为?|设为?)\s*[Aa](?:等)?|正常\s*[Aa](?![A-Za-z])|(?<![A-Za-z])[Aa]\s*等第?/;

  if (blankRe.test(s)) {
    hasExplicit = true;
    explicit = '';
    s = s.replace(blankRe, ' ');
  } else if (explicitBRe.test(s)) {
    hasExplicit = true;
    explicit = 'B';
    s = s.replace(explicitBRe, ' ');
  } else if (explicitARe.test(s)) {
    hasExplicit = true;
    explicit = 'A';
    s = s.replace(explicitARe, ' ');
  }

  s = s.replace(/^[，,。；;：:\s]+|[，,。；;：:\s]+$/g, '').replace(/\s+/g, ' ').trim();
  return { hasExplicit, rating: explicit, cleaned: s };
}

function classifyAndBuildContent(cleanedText, { hasTeacherSwap = false } = {}) {
  const ratingDirective = extractExplicitRating(cleanedText);
  let s = ratingDirective.cleaned;
  if (hasTeacherSwap) {
    s = cleanSwapFiller(s);
  }
  const applyRating = defaultRating => (ratingDirective.hasExplicit ? ratingDirective.rating : defaultRating);

  if (!s || SWAP_OR_NORMAL_ONLY_RE.test(s)) {
    return {
      category: 'normal',
      rating: applyRating('A'),
      sleepCount: 0,
      seatLocation: '',
      issueDetail: '',
      content: ''
    };
  }

  const seat = extractSeatLocation(s);

  const isSleep = /睡觉|打瞌睡|瞌睡|趴睡|趴着睡|睡着|伏案睡|闭眼睡|趴桌/.test(s);
  const isPraise = !isSleep && /认真听写|认真默写|认真听讲|认真做题|大声朗读|大声诵读|专注|表扬|秩序好|纪律好|状态好|积极|非常认真|坐姿端正|整齐|安静|优秀|全神贯注|朗读声音洪亮/.test(s);

  if (isSleep) {
    const sleepCount = extractSleepCount(s, seat.raw);
    const content = seat.formatted
      ? `${sleepCount}名学生睡觉（${seat.formatted}）`
      : `${sleepCount}名学生睡觉`;
    return {
      category: 'sleep',
      rating: applyRating('B'),
      sleepCount,
      seatLocation: seat.formatted,
      issueDetail: `${sleepCount} 名学生睡觉`,
      content
    };
  }

  if (isPraise) {
    const praiseMatches = s.match(/(认真听写|认真默写|认真听讲|认真做题|大声朗读|大声诵读|课堂专注|纪律良好|状态极佳)/g);
    const label = praiseMatches ? [...new Set(praiseMatches)].join('、') : s.replace(/^表扬[：:，,]?/, '').trim();
    return {
      category: 'praise',
      rating: applyRating('A'),
      sleepCount: 0,
      seatLocation: '',
      issueDetail: label,
      content: label
    };
  }

  // ONLY mark as violation (other + rating B) if explicit school discipline violation is detected!
  const isViolation = DISCIPLINE_VIOLATION_RE.test(s);
  if (!isViolation) {
    const remark = cleanSwapFiller(s);
    return {
      category: 'normal',
      rating: applyRating('A'),
      sleepCount: 0,
      seatLocation: '',
      issueDetail: '',
      content: remark
    };
  }

  let issue = s;
  if (seat.raw) {
    issue = issue.replace(seat.raw, '').replace(/[（()）]/g, '').trim();
  }
  issue = issue.replace(/^[，,。；;：:\s]+|[，,。；;：:\s]+$/g, '');
  issue = issue.replace(/^课堂上有?\s*/, '').replace(/^有\s*/, '');
  if (!issue) issue = s;

  const countMatch = issue.match(/^([0-9一二两三四五六七八九十]+)\s*(名|个|位)\s*(同学|学生)?\s*(.+)$/);
  let issueDetail = issue;
  if (countMatch) {
    const cnt = cnToInt(countMatch[1]) || 1;
    issueDetail = `${cnt} 名学生${countMatch[4].trim()}`;
  } else if (/^(弄|玩|吃|看|拿|讲|说)/.test(issue)) {
    issueDetail = `1 名学生${issue}`;
  }

  const content = seat.formatted
    ? `${issueDetail.replace(/\s+/g, '')}（${seat.formatted}）`
    : issueDetail.replace(/\s+/g, '');

  return {
    category: 'other',
    rating: applyRating('B'),
    sleepCount: 0,
    seatLocation: seat.formatted,
    issueDetail,
    content
  };
}

function splitVoiceSegments(rawText, defaultGrade = '') {
  const normalized = normalizeSpokenNumbers(String(rawText || '').trim());
  if (!normalized) return [];

  const lines = normalized.split(/[\n；;]+/).map(x => x.trim()).filter(Boolean);
  const segments = [];
  const hasExplicitGrade = /(七年级|八年级|九年级|初一|初二|初三|7年级|8年级|9年级)/.test(normalized);
  const enableShortSplit = Boolean(defaultGrade || hasExplicitGrade);
  const classStartRegex = enableShortSplit
    ? /(?=(?:2\d{3}\s*班?|(?:七年级|八年级|九年级|初一|初二|初三|7年级|8年级|9年级)\s*[（(]?\s*[0-9一二三四五六七八九十两]{1,3}\s*[）)]?\s*班|(?<![0-9一二三四五六七八九十两年级初个全本各换值上下加排（(])[（(]?(?:[0-9]{1,2}|[一二三四五六七八九十两]{1,3})[）)]?班))/g
    : /(?=(?:2\d{3}\s*班?|(?:七年级|八年级|九年级|初一|初二|初三|7年级|8年级|9年级)\s*[（(]?\s*[0-9一二三四五六七八九十两]{1,3}\s*[）)]?\s*班))/g;

  for (const line of lines) {
    const parts = line.split(classStartRegex).map(p => p.replace(/^[，,。\s]+|[，,。\s]+$/g, '').trim()).filter(Boolean);
    if (parts.length > 1) {
      let prefix = '';
      for (const p of parts) {
        if (!extractClassCode(p, [], defaultGrade || (hasExplicitGrade ? '七年级' : ''))) {
          prefix = p;
        } else {
          segments.push(prefix ? `${prefix} ${p}` : p);
        }
      }
    } else if (parts.length === 1) {
      segments.push(parts[0]);
    }
  }
  return segments;
}

/**
 * Parse natural spoken Chinese into 1..N structured patrol entries.
 * Supports short class names ("一班", "1班", "十三班") via active grade context,
 * and voice teacher swap matched against the official school teacher roster.
 */
function parseVoiceText(rawText, { date, defaultSlot = 'am', defaultPeriodNum = 1, defaultGrade = '', settings, lookupLessonFn, schoolRoster = [] }) {
  const segments = splitVoiceSegments(rawText, defaultGrade);
  if (!segments.length) return [];

  const { weekday } = parseDateParts(date);
  const weekNum = getWeekNumber(date, settings.termStartMonday);
  const isOddWeek = weekNum % 2 === 1;
  const lookupWeekday = weekday >= 1 && weekday <= 5 ? weekday : 1;

  let rollingSlot = defaultSlot;
  let rollingPeriodNum = defaultPeriodNum;
  let rollingGrade = defaultGrade || '';

  const results = [];

  for (const seg of segments) {
    // Detect explicit grade prefix like "七年级早自习" before a short class name
    const gradeMention = seg.match(/(七年级|八年级|九年级|初一|初二|初三|7年级|8年级|9年级)/);
    if (gradeMention) {
      const gRaw = gradeMention[1];
      rollingGrade = (gRaw === '七年级' || gRaw === '初一' || gRaw === '7年级') ? '七年级'
        : (gRaw === '八年级' || gRaw === '初二' || gRaw === '8年级') ? '八年级' : '九年级';
    }

    const classFound = extractClassCode(seg, settings.classes, rollingGrade);
    if (!classFound) continue;

    const classMetaForRolling = getClassMeta(classFound.classCode, settings.classes);
    if (classMetaForRolling && classMetaForRolling.grade) {
      rollingGrade = classMetaForRolling.grade;
    }

    const slotFound = extractSlotAndPeriod(seg, { slot: rollingSlot, periodNum: rollingPeriodNum });
    if (slotFound.matchedText) {
      rollingSlot = slotFound.slot;
      rollingPeriodNum = slotFound.periodNum;
    }

    let remainder = normalizeSpokenNumbers(seg);
    remainder = remainder.replace(classFound.matchedText, ' ');
    if (slotFound.matchedText) {
      remainder = remainder.replace(slotFound.matchedText, ' ');
    }

    // Lookup scheduled teacher from timetable
    const slotKey = slotKeyFromSlotAndPeriod(slotFound.slot, slotFound.periodNum);
    const lessonRaw = lookupLessonFn ? lookupLessonFn(classFound.classCode, lookupWeekday, slotKey) : null;
    const lesson = resolveLessonForWeek(lessonRaw, isOddWeek);
    const timetableTeacher = lesson ? lesson.teacher : '';

    // Check for voice teacher swap / explicit teacher mention (STRICTLY school roster only!)
    const swap = extractVoiceTeacherSwap(remainder, schoolRoster);
    let finalTeacher = timetableTeacher;
    let isSubstitute = false;
    let teacherMatchNote = '';
    let teacherWarning = '';
    let unmatchedTeacherRaw = '';
    let teacherCandidates = [];

    if (swap.found) {
      remainder = remainder.replace(swap.matchedClause, ' ');
      const mr = swap.matchResult;
      if (mr && mr.matched) {
        finalTeacher = mr.teacher;
        isSubstitute = Boolean(timetableTeacher && finalTeacher !== timetableTeacher);
        teacherCandidates = mr.candidates || [mr.teacher];
        if (mr.matchType !== 'exact') {
          teacherMatchNote = `语音“${swap.rawName}”已自动校准为本校教师：${mr.teacher}${isSubstitute ? '（换课）' : ''}`;
        } else if (isSubstitute) {
          teacherMatchNote = `语音换课：${timetableTeacher} → ${mr.teacher}`;
        }
      } else {
        unmatchedTeacherRaw = swap.rawName;
        teacherWarning = `“${swap.rawName}”暂不在本校课表名单中：如为新进/休完产假返岗老师可点下方一键加入，否则请重说或下拉选择`;
      }
    }

    remainder = remainder
      .replace(/七年级|八年级|九年级|初一|初二|初三|7年级|8年级|9年级/g, ' ')
      .replace(/^[：:，,。\s]+|[，,。\s]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    const classified = classifyAndBuildContent(remainder, { hasTeacherSwap: swap.found });
    const classMeta = getClassMeta(classFound.classCode, settings.classes);

    results.push({
      date,
      classCode: classFound.classCode,
      grade: classMeta.grade,
      displayName: classMeta.displayName,
      slot: slotFound.slot,
      periodNum: slotFound.periodNum,
      slotKey,
      teacher: finalTeacher,
      timetableTeacher,
      isSubstitute,
      teacherMatchNote,
      teacherWarning,
      unmatchedTeacherRaw,
      teacherCandidates,
      subject: lesson ? lesson.subject : '',
      room: lesson ? lesson.room : '',
      content: classified.content,
      rating: classified.rating,
      category: classified.category,
      sleepCount: classified.sleepCount,
      seatLocation: classified.seatLocation,
      issueDetail: classified.issueDetail,
      rawSegment: seg
    });
  }

  return results;
}

module.exports = {
  parseVoiceText,
  classifyAndBuildContent,
  formatSeatLocation,
  correctPatrolTranscript
};
