const { pinyin } = require('pinyin-pro');

function stripParens(name) {
  return String(name || '').replace(/[（(][^）)]*[）)]/g, '').trim();
}

function toPinyinTokens(text) {
  const clean = stripParens(text).replace(/\s+/g, '');
  if (!clean) return [];
  const arr = pinyin(clean, { toneType: 'none', type: 'array' });
  return arr.map(s => String(s || '').toLowerCase().replace(/[^a-z]/g, '')).filter(Boolean);
}

/**
 * Normalize common Mandarin / Hunan accent confusions for phonetic matching:
 * l/n, z/zh, c/ch, s/sh, f/h, in/ing, en/eng, an/ang
 */
function fuzzySyllable(syl) {
  let s = String(syl || '').toLowerCase();
  if (s.startsWith('zh')) s = 'z' + s.slice(2);
  else if (s.startsWith('ch')) s = 'c' + s.slice(2);
  else if (s.startsWith('sh')) s = 's' + s.slice(2);
  else if (s.startsWith('n')) s = 'l' + s.slice(1);
  else if (s.startsWith('h') && !s.startsWith('hu')) s = 'f' + s.slice(1);

  if (s.endsWith('ing')) s = s.slice(0, -1);
  else if (s.endsWith('eng')) s = s.slice(0, -1);
  else if (s.endsWith('ang')) s = s.slice(0, -1);
  return s;
}

function levenshtein(a, b) {
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function buildRosterIndex(rosterNames) {
  const unique = [...new Set((rosterNames || []).map(s => String(s || '').trim()).filter(Boolean))];
  return unique.map(name => {
    const base = stripParens(name);
    const pyTokens = toPinyinTokens(base);
    const fuzzyTokens = pyTokens.map(fuzzySyllable);
    return {
      name,
      base,
      len: base.length,
      pyTokens,
      pyJoined: pyTokens.join(' '),
      fuzzyTokens,
      fuzzyJoined: fuzzyTokens.join(' ')
    };
  });
}

/**
 * Strictly match a spoken/typed teacher name against the school's official roster.
 * Supports exact match, exact pinyin homophone match, and Mandarin/Hunan fuzzy phonetic match.
 * NEVER invents or accepts names outside the school roster!
 */
function matchSchoolTeacher(rawInput, rosterNames) {
  const raw = String(rawInput || '').trim().replace(/老师$/g, '').trim();
  if (!raw) {
    return { matched: false, teacher: '', matchType: 'empty', raw: '', candidates: [] };
  }

  const index = buildRosterIndex(rosterNames);

  // 1. Exact full name match (including e.g. 尹芳（地理）)
  const exactFull = index.find(item => item.name === raw);
  if (exactFull) {
    return { matched: true, teacher: exactFull.name, matchType: 'exact', raw, candidates: [exactFull.name] };
  }

  // 2. Exact base name match (e.g. 尹芳 matches 尹芳 or 尹芳（地理）)
  const exactBase = index.filter(item => item.base === raw);
  if (exactBase.length > 0) {
    return {
      matched: true,
      teacher: exactBase[0].name,
      matchType: 'exact',
      raw,
      candidates: exactBase.map(x => x.name)
    };
  }

  // Only attempt phonetic matching for realistic Chinese names (2-4 chars)
  const cleanRaw = stripParens(raw);
  if (cleanRaw.length < 2 || cleanRaw.length > 4) {
    return { matched: false, teacher: '', matchType: 'none', raw, candidates: [] };
  }

  const inPy = toPinyinTokens(cleanRaw);
  const inPyJoined = inPy.join(' ');
  const inFuzzy = inPy.map(fuzzySyllable);
  const inFuzzyJoined = inFuzzy.join(' ');

  // 3. Exact tone-less pinyin match (e.g. 罗与成 -> 罗予成, 田水仪 -> 田水怡, 刘子燕 -> 刘子艳)
  const pyExact = index.filter(item => item.len === cleanRaw.length && item.pyJoined === inPyJoined);
  if (pyExact.length > 0) {
    return {
      matched: true,
      teacher: pyExact[0].name,
      matchType: 'pinyin',
      raw,
      candidates: pyExact.map(x => x.name)
    };
  }

  // 4. Fuzzy accent-normalized pinyin match (l/n, z/zh, c/ch, s/sh, in/ing, en/eng, an/ang)
  const fuzzyExact = index.filter(item => item.len === cleanRaw.length && item.fuzzyJoined === inFuzzyJoined);
  if (fuzzyExact.length > 0) {
    return {
      matched: true,
      teacher: fuzzyExact[0].name,
      matchType: 'fuzzy',
      raw,
      candidates: fuzzyExact.map(x => x.name)
    };
  }

  // 5. High-confidence near-phonetic match (same character count, >= (len-1) syllables match or total edit dist <= 2 & surname matches)
  const scored = [];
  for (const item of index) {
    if (item.len !== cleanRaw.length) continue;
    let matchedSyllables = 0;
    let totalDist = 0;
    for (let i = 0; i < item.len; i++) {
      const d = levenshtein(inFuzzy[i] || '', item.fuzzyTokens[i] || '');
      totalDist += d;
      if (d === 0) matchedSyllables++;
    }
    const surnameExact = (inFuzzy[0] || '') === (item.fuzzyTokens[0] || '');
    const sameCharCount = [...cleanRaw].filter((ch, i) => item.base[i] === ch).length;

    // Require strong similarity + surname alignment so non-school names (e.g. 张伟 / 张三 / 李四) are strictly rejected!
    const isStrong =
      (item.len >= 3 && surnameExact && matchedSyllables >= 2 && totalDist <= 2) ||
      (item.len === 3 && sameCharCount >= 2 && totalDist <= 2) ||
      (item.len === 2 && surnameExact && totalDist <= 1);

    if (isStrong) {
      scored.push({ name: item.name, score: totalDist - sameCharCount * 0.5 });
    }
  }

  scored.sort((a, b) => a.score - b.score);
  if (scored.length > 0) {
    return {
      matched: true,
      teacher: scored[0].name,
      matchType: 'near',
      raw,
      candidates: scored.slice(0, 4).map(s => s.name)
    };
  }

  return {
    matched: false,
    teacher: '',
    matchType: 'none',
    raw,
    candidates: []
  };
}

/**
 * Scan a sentence for any exact or homophone mention of an official school teacher
 * when explicit swap phrasing is used.
 */
function findRosterTeacherInText(phrase, rosterNames) {
  const clean = String(phrase || '').replace(/[^\u4e00-\u9fa5]/g, '');
  if (clean.length < 2) return null;

  // Try full phrase first if 2-4 chars
  if (clean.length <= 4) {
    const direct = matchSchoolTeacher(clean, rosterNames);
    if (direct.matched) return direct;
  }

  // Sliding window of 3-char then 2-char substrings
  for (const winLen of [3, 2]) {
    for (let i = 0; i <= clean.length - winLen; i++) {
      const sub = clean.slice(i, i + winLen);
      const m = matchSchoolTeacher(sub, rosterNames);
      if (m.matched && (m.matchType === 'exact' || m.matchType === 'pinyin' || m.matchType === 'fuzzy')) {
        return m;
      }
    }
  }
  return null;
}

module.exports = {
  matchSchoolTeacher,
  findRosterTeacherInText
};
