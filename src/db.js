const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');
const {
  DEFAULT_SCHOOL_NAME,
  DEFAULT_TEACHERS,
  DEFAULT_DUTY_SCHEDULE,
  DEFAULT_TERM_START_MONDAY,
  GRADES_CONFIG,
  DEFAULT_PERIODS,
  DEFAULT_TEMPLATE_CONFIG,
  buildDefaultClasses,
  getTodayDateStr,
  parseDateParts,
  getWeekNumber,
  slotKeyFromSlotAndPeriod,
  getClassMeta
} = require('./constants');
const { parseTimetableExcel, resolveLessonForWeek } = require('./timetableParser');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'xuntang.sqlite');
const SEED_TIMETABLE_PATH = path.join(__dirname, '..', 'seed', 'timetable.xlsx');
const DEFAULT_TERM_ID = 'term_2026_spring';

let SQL = null;
let db = null;

function sleepSyncMs(ms) {
  if (ms <= 0) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // fallback wait
    }
  }
}

function persistDb() {
  if (!db) return;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const buf = Buffer.from(db.export());
  const tmpPath = `${DB_PATH}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, buf);

  const retryDelays = [40, 100, 200];
  let lastErr = null;
  try {
    for (let i = 0; i <= retryDelays.length; i++) {
      try {
        fs.renameSync(tmpPath, DB_PATH);
        lastErr = null;
        return;
      } catch (err) {
        lastErr = err;
        const transient = err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES');
        if (!transient || i === retryDelays.length) break;
        sleepSyncMs(retryDelays[i]);
      }
    }

    // Fallback on Windows when rename is temporarily blocked by AV/file indexer: copyFileSync overwrite
    if (lastErr && (lastErr.code === 'EPERM' || lastErr.code === 'EBUSY' || lastErr.code === 'EACCES')) {
      for (let i = 0; i < 3; i++) {
        try {
          fs.copyFileSync(tmpPath, DB_PATH);
          return;
        } catch (copyErr) {
          lastErr = copyErr;
          if (i < 2) sleepSyncMs(80 * (i + 1));
        }
      }
    }
    throw lastErr;
  } finally {
    if (fs.existsSync(tmpPath)) {
      try { fs.unlinkSync(tmpPath); } catch {}
    }
  }
}

function queryAll(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

function queryOne(sql, params = []) {
  const rows = queryAll(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

function runSql(sql, params = [], save = true) {
  db.run(sql, params);
  if (save) persistDb();
}

function ensureColumn(table, column, defSql) {
  const cols = queryAll(`PRAGMA table_info(${table})`);
  if (!cols.some(c => c.name === column)) {
    db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${defSql}`);
  }
}

function safeJsonParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

async function initDatabase() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const sqlDistDir = path.dirname(require.resolve('sql.js'));
  SQL = await initSqlJs({
    locateFile: file => path.join(sqlDistDir, file)
  });

  if (fs.existsSync(DB_PATH)) {
    const fileBuf = fs.readFileSync(DB_PATH);
    db = new SQL.Database(fileBuf);
  } else {
    db = new SQL.Database();
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS terms (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      term_start_monday TEXT NOT NULL,
      grades_config_json TEXT NOT NULL,
      teachers_json TEXT NOT NULL,
      extra_teachers_json TEXT DEFAULT '[]',
      duty_schedule_json TEXT NOT NULL,
      is_active INTEGER DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS term_timetables (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      term_id TEXT NOT NULL,
      class_code TEXT NOT NULL,
      grade TEXT NOT NULL,
      class_num INTEGER NOT NULL,
      weekday INTEGER NOT NULL,
      slot_key TEXT NOT NULL,
      period_num INTEGER NOT NULL,
      subject TEXT DEFAULT '',
      teacher TEXT DEFAULT '',
      room TEXT DEFAULT '',
      odd_subject TEXT,
      odd_teacher TEXT,
      even_subject TEXT,
      even_teacher TEXT,
      raw_text TEXT DEFAULT '',
      UNIQUE(term_id, class_code, weekday, slot_key)
    );

    CREATE TABLE IF NOT EXISTS patrol_days (
      date TEXT PRIMARY KEY,
      term_id TEXT DEFAULT '${DEFAULT_TERM_ID}',
      week_num INTEGER NOT NULL,
      weekday INTEGER NOT NULL,
      duty_teacher TEXT DEFAULT '',
      grade_slots_json TEXT DEFAULT '{}',
      feedback_status TEXT DEFAULT 'pending',
      feedback_completed_by TEXT DEFAULT '',
      feedback_completed_at TEXT DEFAULT '',
      feedback_t1 TEXT DEFAULT '',
      feedback_t2 TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS patrol_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      term_id TEXT DEFAULT '${DEFAULT_TERM_ID}',
      class_code TEXT NOT NULL,
      slot TEXT NOT NULL,
      period_num INTEGER DEFAULT 0,
      teacher TEXT DEFAULT '',
      content TEXT DEFAULT '',
      rating TEXT DEFAULT '',
      category TEXT DEFAULT 'normal',
      sleep_count INTEGER DEFAULT 0,
      seat_location TEXT DEFAULT '',
      issue_detail TEXT DEFAULT '',
      recorder TEXT DEFAULT '',
      is_substitute INTEGER DEFAULT 0,
      updated_at TEXT NOT NULL,
      UNIQUE(date, class_code, slot)
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      sender TEXT NOT NULL,
      content TEXT NOT NULL,
      ref_entry_json TEXT,
      msg_type TEXT DEFAULT 'text',
      audio_url TEXT DEFAULT '',
      audio_duration REAL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_term_tt_lookup ON term_timetables(term_id, weekday, slot_key, grade);
    CREATE INDEX IF NOT EXISTS idx_entries_date ON patrol_entries(date);
    CREATE INDEX IF NOT EXISTS idx_chat_date ON chat_messages(date);
  `);

  // Safe migrations for existing SQLite files
  ensureColumn('patrol_days', 'grade_slots_json', "TEXT DEFAULT '{}'");
  ensureColumn('patrol_days', 'term_id', `TEXT DEFAULT '${DEFAULT_TERM_ID}'`);
  ensureColumn('patrol_entries', 'is_substitute', 'INTEGER DEFAULT 0');
  ensureColumn('patrol_entries', 'term_id', `TEXT DEFAULT '${DEFAULT_TERM_ID}'`);
  ensureColumn('chat_messages', 'audio_url', "TEXT DEFAULT ''");
  ensureColumn('chat_messages', 'audio_duration', 'REAL DEFAULT 0');

  db.run('CREATE INDEX IF NOT EXISTS idx_days_term ON patrol_days(term_id, date)');

  // Initialize global defaults
  const defaults = {
    schoolName: DEFAULT_SCHOOL_NAME,
    teachers: DEFAULT_TEACHERS,
    extraTeachers: [],
    dutySchedule: DEFAULT_DUTY_SCHEDULE,
    termStartMonday: DEFAULT_TERM_START_MONDAY,
    periods: DEFAULT_PERIODS,
    templateConfig: DEFAULT_TEMPLATE_CONFIG,
    classes: buildDefaultClasses()
  };

  for (const [key, val] of Object.entries(defaults)) {
    const existing = queryOne('SELECT key FROM settings WHERE key = ?', [key]);
    if (!existing) {
      db.run('INSERT INTO settings (key, value) VALUES (?, ?)', [key, JSON.stringify(val)]);
    }
  }

  // Ensure at least one active term exists (migrating existing settings into it)
  const termCount = queryOne('SELECT COUNT(*) AS cnt FROM terms');
  if (!termCount || termCount.cnt === 0) {
    const initTeachers = getSetting('teachers', DEFAULT_TEACHERS);
    const initExtra = getSetting('extraTeachers', []);
    const initDuty = getSetting('dutySchedule', DEFAULT_DUTY_SCHEDULE);
    const initStart = getSetting('termStartMonday', DEFAULT_TERM_START_MONDAY);
    db.run(`
      INSERT INTO terms (
        id, name, term_start_monday, grades_config_json, teachers_json,
        extra_teachers_json, duty_schedule_json, is_active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
    `, [
      DEFAULT_TERM_ID,
      '2026学年下学期',
      initStart,
      JSON.stringify(GRADES_CONFIG),
      JSON.stringify(initTeachers),
      JSON.stringify(initExtra),
      JSON.stringify(initDuty),
      new Date().toISOString()
    ]);
  }

  // Migrate legacy `timetable` table rows into `term_timetables` if present
  const legacyTbl = queryOne("SELECT name FROM sqlite_master WHERE type='table' AND name='timetable'");
  const activeTerm = getActiveTerm();
  const curTtCount = queryOne('SELECT COUNT(*) AS cnt FROM term_timetables WHERE term_id = ?', [activeTerm.id]);

  if (legacyTbl && (!curTtCount || curTtCount.cnt === 0)) {
    const legacyRows = queryAll('SELECT * FROM timetable');
    if (legacyRows.length > 0) {
      const stmt = db.prepare(`
        INSERT OR REPLACE INTO term_timetables (
          term_id, class_code, grade, class_num, weekday, slot_key, period_num,
          subject, teacher, room, odd_subject, odd_teacher, even_subject, even_teacher, raw_text
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const r of legacyRows) {
        stmt.run([
          activeTerm.id, r.class_code, r.grade, r.class_num, r.weekday, r.slot_key, r.period_num,
          r.subject || '', r.teacher || '', r.room || '',
          r.odd_subject || null, r.odd_teacher || null, r.even_subject || null, r.even_teacher || null, r.raw_text || ''
        ]);
      }
      stmt.free();
    }
  }

  // Seed timetable from bundled Excel if still empty
  const ttCountAfter = queryOne('SELECT COUNT(*) AS cnt FROM term_timetables WHERE term_id = ?', [activeTerm.id]);
  if ((!ttCountAfter || ttCountAfter.cnt === 0) && fs.existsSync(SEED_TIMETABLE_PATH)) {
    const parsed = await parseTimetableExcel(SEED_TIMETABLE_PATH, activeTerm.classes);
    replaceTimetableEntries(parsed.entries, false, activeTerm.id);
    console.log(`[DB] 已自动导入学校课表（${activeTerm.name}）：${parsed.classCount} 个班，共 ${parsed.entryCount} 条课时记录`);
  }

  // Tag any untagged historical patrol_days with default term
  db.run(`UPDATE patrol_days SET term_id = ? WHERE term_id IS NULL OR term_id = ''`, [activeTerm.id]);
  db.run(`UPDATE patrol_entries SET term_id = ? WHERE term_id IS NULL OR term_id = ''`, [activeTerm.id]);

  ensurePatrolDay(getTodayDateStr(), false);
  persistDb();
}

function getSetting(key, fallback = null) {
  const row = queryOne('SELECT value FROM settings WHERE key = ?', [key]);
  if (!row) return fallback;
  return safeJsonParse(row.value, fallback);
}

function hydrateTermRow(row) {
  if (!row) return null;
  const gradesConfig = safeJsonParse(row.grades_config_json, GRADES_CONFIG);
  const teachers = safeJsonParse(row.teachers_json, DEFAULT_TEACHERS);
  const extraTeachers = safeJsonParse(row.extra_teachers_json, []);
  const dutySchedule = safeJsonParse(row.duty_schedule_json, DEFAULT_DUTY_SCHEDULE);
  return {
    id: row.id,
    name: row.name,
    termStartMonday: row.term_start_monday,
    gradesConfig,
    classes: buildDefaultClasses(gradesConfig),
    teachers,
    extraTeachers,
    dutySchedule,
    isActive: Number(row.is_active) === 1,
    createdAt: row.created_at
  };
}

function listTerms() {
  const rows = queryAll(`
    SELECT t.*,
      (SELECT COUNT(DISTINCT class_code) FROM term_timetables tt WHERE tt.term_id = t.id) AS timetable_class_count,
      (SELECT COUNT(*) FROM term_timetables tt WHERE tt.term_id = t.id) AS timetable_entry_count,
      (SELECT COUNT(DISTINCT e.date) FROM patrol_entries e WHERE e.term_id = t.id) AS patrol_day_count
    FROM terms t
    ORDER BY t.is_active DESC, t.term_start_monday DESC, t.created_at DESC
  `);
  return rows.map(r => ({
    ...hydrateTermRow(r),
    timetableClassCount: r.timetable_class_count || 0,
    timetableEntryCount: r.timetable_entry_count || 0,
    patrolDayCount: r.patrol_day_count || 0
  }));
}

function getActiveTerm() {
  let row = queryOne('SELECT * FROM terms WHERE is_active = 1 LIMIT 1');
  if (!row) {
    row = queryOne('SELECT * FROM terms ORDER BY created_at DESC LIMIT 1');
  }
  return hydrateTermRow(row);
}

function getTermById(termId) {
  const row = queryOne('SELECT * FROM terms WHERE id = ?', [termId]);
  return hydrateTermRow(row) || getActiveTerm();
}

function syncBlankTodayPatrolDayToActiveTerm() {
  const today = getTodayDateStr();
  const day = queryOne('SELECT * FROM patrol_days WHERE date = ?', [today]);
  if (!day || day.feedback_status === 'completed') return;
  const entryRow = queryOne('SELECT COUNT(*) AS cnt FROM patrol_entries WHERE date = ?', [today]);
  if (Number(entryRow?.cnt || 0) > 0) return;

  const term = getActiveTerm();
  const { weekday } = parseDateParts(today);
  const weekNum = getWeekNumber(today, term.termStartMonday);
  const dutyTeacher = term.dutySchedule[String(weekday)] || term.dutySchedule[weekday] || '';
  db.run(
    "UPDATE patrol_days SET term_id = ?, week_num = ?, duty_teacher = ?, grade_slots_json = '{}' WHERE date = ?",
    [term.id, weekNum, dutyTeacher, today]
  );
}

function createTerm({ name, termStartMonday, gradesConfig, teachers, extraTeachers = [], dutySchedule, upgradeGrades = false, activate = true }) {
  const current = getActiveTerm();
  const baseGrades = Array.isArray(gradesConfig) && gradesConfig.length === 3
    ? gradesConfig
    : (upgradeGrades
      ? current.gradesConfig.map(g => ({
        grade: g.grade,
        prefix: String(Number(g.prefix) + 1),
        count: Number(g.count)
      }))
      : current.gradesConfig);

  const cleanGrades = baseGrades.map(g => ({
    grade: g.grade,
    prefix: String(g.prefix).trim(),
    count: Math.max(1, Math.min(30, Number(g.count) || 16))
  }));

  const finalTeachers = Array.isArray(teachers) && teachers.length > 0 ? teachers : current.teachers;
  const finalDuty = dutySchedule && Object.keys(dutySchedule).length > 0 ? dutySchedule : current.dutySchedule;
  const id = `term_${Date.now()}`;
  const nowIso = new Date().toISOString();

  if (activate) {
    db.run('UPDATE terms SET is_active = 0');
  }

  db.run(`
    INSERT INTO terms (
      id, name, term_start_monday, grades_config_json, teachers_json,
      extra_teachers_json, duty_schedule_json, is_active, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    id,
    String(name || '新学期').trim(),
    termStartMonday || getTodayDateStr(),
    JSON.stringify(cleanGrades),
    JSON.stringify(finalTeachers),
    JSON.stringify(extraTeachers || []),
    JSON.stringify(finalDuty),
    activate ? 1 : 0,
    nowIso
  ]);

  if (activate) {
    syncBlankTodayPatrolDayToActiveTerm();
  }

  persistDb();
  return getTermById(id);
}

function switchActiveTerm(termId) {
  const exists = queryOne('SELECT id FROM terms WHERE id = ?', [termId]);
  if (!exists) throw new Error('未找到指定的学期');
  db.run('UPDATE terms SET is_active = 0');
  db.run('UPDATE terms SET is_active = 1 WHERE id = ?', [termId]);
  syncBlankTodayPatrolDayToActiveTerm();
  persistDb();
  return getActiveTerm();
}

function getSettings(termId = null) {
  const term = termId ? getTermById(termId) : getActiveTerm();
  return {
    schoolName: getSetting('schoolName', DEFAULT_SCHOOL_NAME),
    activeTermId: term.id,
    activeTermName: term.name,
    gradesConfig: term.gradesConfig,
    teachers: term.teachers,
    extraTeachers: term.extraTeachers,
    dutySchedule: term.dutySchedule,
    termStartMonday: term.termStartMonday,
    classes: term.classes,
    periods: getSetting('periods', DEFAULT_PERIODS),
    templateConfig: getSetting('templateConfig', DEFAULT_TEMPLATE_CONFIG)
  };
}

function getSchoolTeacherRoster(termId = null) {
  const term = termId ? getTermById(termId) : getActiveTerm();
  const set = new Set();
  for (const t of (term.teachers || [])) {
    if (t && String(t).trim()) set.add(String(t).trim());
  }
  for (const t of (term.extraTeachers || [])) {
    if (t && String(t).trim()) set.add(String(t).trim());
  }
  const rows = queryAll('SELECT DISTINCT teacher, odd_teacher, even_teacher FROM term_timetables WHERE term_id = ?', [term.id]);
  for (const r of rows) {
    if (r.teacher && !String(r.teacher).includes('/')) set.add(String(r.teacher).trim());
    if (r.odd_teacher) set.add(String(r.odd_teacher).trim());
    if (r.even_teacher) set.add(String(r.even_teacher).trim());
  }
  return [...set].filter(Boolean).sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

function updateSettings(partial) {
  const activeTerm = getActiveTerm();

  // Global settings
  for (const k of ['schoolName', 'periods', 'templateConfig']) {
    if (partial[k] !== undefined) {
      db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [k, JSON.stringify(partial[k])]);
    }
  }

  // Active-term scoped settings
  const nextName = partial.activeTermName !== undefined ? String(partial.activeTermName).trim() : activeTerm.name;
  const nextStart = partial.termStartMonday !== undefined ? partial.termStartMonday : activeTerm.termStartMonday;
  const nextGrades = Array.isArray(partial.gradesConfig) && partial.gradesConfig.length === 3 ? partial.gradesConfig : activeTerm.gradesConfig;
  const nextTeachers = Array.isArray(partial.teachers) && partial.teachers.length > 0 ? partial.teachers : activeTerm.teachers;
  const nextExtra = Array.isArray(partial.extraTeachers) ? partial.extraTeachers : activeTerm.extraTeachers;
  const nextDuty = partial.dutySchedule !== undefined ? partial.dutySchedule : activeTerm.dutySchedule;

  db.run(`
    UPDATE terms
    SET name = ?, term_start_monday = ?, grades_config_json = ?,
        teachers_json = ?, extra_teachers_json = ?, duty_schedule_json = ?
    WHERE id = ?
  `, [
    nextName,
    nextStart,
    JSON.stringify(nextGrades),
    JSON.stringify(nextTeachers),
    JSON.stringify(nextExtra),
    JSON.stringify(nextDuty),
    activeTerm.id
  ]);

  // Sync updated dutySchedule & week_num onto active term's patrol_days
  const termDays = queryAll('SELECT date, weekday, feedback_status FROM patrol_days WHERE term_id = ?', [activeTerm.id]);
  for (const d of termDays) {
    const newWeekNum = getWeekNumber(d.date, nextStart);
    const scheduled = nextDuty[String(d.weekday)] || nextDuty[d.weekday] || '';
    if (d.feedback_status !== 'completed') {
      db.run('UPDATE patrol_days SET week_num = ?, duty_teacher = ? WHERE date = ?', [newWeekNum, scheduled, d.date]);
    } else {
      db.run('UPDATE patrol_days SET week_num = ? WHERE date = ?', [newWeekNum, d.date]);
    }
  }

  persistDb();
  return getSettings();
}

function replaceTimetableEntries(entries, save = true, termId = null) {
  const tid = termId || getActiveTerm().id;
  db.run('DELETE FROM term_timetables WHERE term_id = ?', [tid]);
  const stmt = db.prepare(`
    INSERT OR REPLACE INTO term_timetables (
      term_id, class_code, grade, class_num, weekday, slot_key, period_num,
      subject, teacher, room, odd_subject, odd_teacher, even_subject, even_teacher, raw_text
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const e of entries) {
    stmt.run([
      tid,
      e.classCode,
      e.grade,
      e.classNum,
      e.weekday,
      e.slotKey,
      e.periodNum,
      e.subject || '',
      e.teacher || '',
      e.room || '',
      e.oddSubject || null,
      e.oddTeacher || null,
      e.evenSubject || null,
      e.evenTeacher || null,
      e.rawText || ''
    ]);
  }
  stmt.free();
  if (save) persistDb();
}

function upsertTimetableCell(cell, termId = null) {
  const tid = termId || getActiveTerm().id;
  const term = getTermById(tid);
  const clsMeta = getClassMeta(cell.classCode, term.classes);
  const periodNum = cell.slotKey === 'early' ? 0
    : cell.slotKey.startsWith('am') ? Number(cell.slotKey.slice(2))
      : (Number(cell.slotKey.slice(2)) + 4);

  const oddTeacher = (cell.oddTeacher || '').trim() || null;
  const evenTeacher = (cell.evenTeacher || '').trim() || null;
  const oddSubject = oddTeacher ? ((cell.oddSubject || cell.subject || '').trim() || null) : null;
  const evenSubject = evenTeacher ? ((cell.evenSubject || cell.subject || '').trim() || null) : null;

  const mainTeacher = oddTeacher && evenTeacher ? `${oddTeacher}/${evenTeacher}` : String(cell.teacher || '').trim();
  const mainSubject = oddSubject && evenSubject ? `${oddSubject}/${evenSubject}` : String(cell.subject || (cell.slotKey === 'early' ? '早自习' : '')).trim();

  runSql(`
    INSERT OR REPLACE INTO term_timetables (
      term_id, class_code, grade, class_num, weekday, slot_key, period_num,
      subject, teacher, room, odd_subject, odd_teacher, even_subject, even_teacher, raw_text
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    tid,
    String(cell.classCode),
    cell.grade || clsMeta.grade,
    cell.classNum || clsMeta.classNum,
    Number(cell.weekday),
    cell.slotKey,
    Number(cell.periodNum ?? periodNum),
    mainSubject,
    mainTeacher,
    String(cell.room || '').trim(),
    oddSubject,
    oddTeacher,
    evenSubject,
    evenTeacher,
    `${mainSubject}\n${mainTeacher}`
  ]);
}

function getTimetableLessons({ weekday, slotKey, grade, query, termId = null }) {
  const tid = termId || getActiveTerm().id;
  const conditions = ['term_id = ?'];
  const params = [tid];
  if (weekday) {
    conditions.push('weekday = ?');
    params.push(Number(weekday));
  }
  if (slotKey && slotKey !== 'all') {
    conditions.push('slot_key = ?');
    params.push(slotKey);
  }
  if (grade && grade !== 'all') {
    conditions.push('grade = ?');
    params.push(grade);
  }
  if (query && query.trim()) {
    const q = `%${query.trim()}%`;
    conditions.push('(class_code LIKE ? OR teacher LIKE ? OR odd_teacher LIKE ? OR even_teacher LIKE ? OR subject LIKE ? OR room LIKE ?)');
    params.push(q, q, q, q, q, q);
  }
  const where = `WHERE ${conditions.join(' AND ')}`;
  return queryAll(`SELECT * FROM term_timetables ${where} ORDER BY CASE grade WHEN '七年级' THEN 1 WHEN '八年级' THEN 2 WHEN '九年级' THEN 3 ELSE 4 END, class_num ASC, weekday ASC, period_num ASC`, params);
}

function lookupLesson(classCode, weekday, slotKey, termId = null) {
  const tid = termId || getActiveTerm().id;
  return queryOne(
    'SELECT * FROM term_timetables WHERE term_id = ? AND class_code = ? AND weekday = ? AND slot_key = ?',
    [tid, String(classCode), Number(weekday), slotKey]
  );
}

function parseGradeSlots(rawJson) {
  const base = {
    '七年级': { early: false, am: null, pm: null },
    '八年级': { early: false, am: null, pm: null },
    '九年级': { early: false, am: null, pm: null }
  };
  if (!rawJson) return base;
  const obj = safeJsonParse(rawJson, null);
  if (obj) {
    for (const g of ['七年级', '八年级', '九年级']) {
      if (obj[g]) {
        base[g] = {
          early: Boolean(obj[g].early),
          am: obj[g].am ? Number(obj[g].am) : null,
          pm: obj[g].pm ? Number(obj[g].pm) : null
        };
      }
    }
  }
  return base;
}

function computeActualPatrollers(entries) {
  const seen = new Set();
  for (const e of entries) {
    if (e.recorder && String(e.recorder).trim()) {
      seen.add(String(e.recorder).trim());
    }
  }
  return [...seen];
}

function ensurePatrolDay(dateStr, save = true, termId = null) {
  let day = queryOne('SELECT * FROM patrol_days WHERE date = ?', [dateStr]);
  if (!day) {
    const term = termId ? getTermById(termId) : getActiveTerm();
    const { weekday } = parseDateParts(dateStr);
    const weekNum = getWeekNumber(dateStr, term.termStartMonday);
    const dutyTeacher = term.dutySchedule[String(weekday)] || term.dutySchedule[weekday] || '';
    const nowIso = new Date().toISOString();
    db.run(`
      INSERT INTO patrol_days (date, term_id, week_num, weekday, duty_teacher, grade_slots_json, feedback_status, created_at)
      VALUES (?, ?, ?, ?, ?, '{}', 'pending', ?)
    `, [dateStr, term.id, weekNum, weekday, dutyTeacher, nowIso]);
    if (save) persistDb();
    day = queryOne('SELECT * FROM patrol_days WHERE date = ?', [dateStr]);
  }
  return day;
}

function getPatrolDayWithEntries(dateStr) {
  const day = ensurePatrolDay(dateStr);
  const term = getTermById(day.term_id);
  const { weekday } = parseDateParts(dateStr);
  const liveWeekNum = getWeekNumber(dateStr, term.termStartMonday);
  const scheduledTeacher = term.dutySchedule[String(weekday)] || term.dutySchedule[weekday] || '';

  if (day.week_num !== liveWeekNum || (day.feedback_status !== 'completed' && day.duty_teacher !== scheduledTeacher)) {
    runSql('UPDATE patrol_days SET week_num = ?, duty_teacher = ? WHERE date = ?', [liveWeekNum, scheduledTeacher, dateStr]);
    day.week_num = liveWeekNum;
    day.duty_teacher = scheduledTeacher;
  }

  const entries = queryAll(
    'SELECT * FROM patrol_entries WHERE date = ? ORDER BY class_code ASC, slot ASC',
    [dateStr]
  );

  const gradeSlots = parseGradeSlots(day.grade_slots_json);
  for (const e of entries) {
    const meta = getClassMeta(e.class_code, term.classes);
    if (!gradeSlots[meta.grade]) continue;
    if (e.slot === 'early' && (e.teacher || e.content || e.rating)) {
      gradeSlots[meta.grade].early = true;
    } else if (e.slot === 'am' && e.period_num && !gradeSlots[meta.grade].am) {
      gradeSlots[meta.grade].am = Number(e.period_num);
    } else if (e.slot === 'pm' && e.period_num && !gradeSlots[meta.grade].pm) {
      gradeSlots[meta.grade].pm = Number(e.period_num);
    }
  }

  return {
    day: {
      ...day,
      term_name: term.name,
      scheduled_teacher: scheduledTeacher,
      actual_patrollers: computeActualPatrollers(entries),
      grade_slots: gradeSlots
    },
    entries
  };
}

function countActiveGradeSlots(gradeSlots) {
  let cnt = 0;
  for (const g of ['七年级', '八年级', '九年级']) {
    const gs = gradeSlots?.[g];
    if (!gs) continue;
    if (gs.early) cnt++;
    if (gs.am) cnt++;
    if (gs.pm) cnt++;
  }
  return cnt;
}

function setGradeSlotAndAutofill(dateStr, { grade, slot, periodNum, actor = '', forceClear = false }) {
  const { day, entries } = getPatrolDayWithEntries(dateStr);
  const term = getTermById(day.term_id);
  const gradeSlots = day.grade_slots;
  const targetGrades = grade === 'all' ? ['七年级', '八年级', '九年级'] : [grade];
  const { weekday } = parseDateParts(dateStr);
  const weekNum = getWeekNumber(dateStr, term.termStartMonday);
  const isOddWeek = weekNum % 2 === 1;
  const lookupWeekday = weekday >= 1 && weekday <= 5 ? weekday : 1;
  const nowIso = new Date().toISOString();

  const existingMap = new Map();
  for (const e of entries) {
    existingMap.set(`${e.class_code}:${e.slot}`, e);
  }

  const isTurningOff = (slot === 'early' && !periodNum) || (slot !== 'early' && (!periodNum || Number(periodNum) === 0));
  let defaultRatingBlank = false;

  for (const g of targetGrades) {
    if (!gradeSlots[g]) continue;
    const classes = term.classes.filter(c => c.grade === g);

    if (isTurningOff) {
      gradeSlots[g][slot] = slot === 'early' ? false : null;
      for (const cls of classes) {
        const cur = existingMap.get(`${cls.classCode}:${slot}`);
        if (cur && (forceClear || (cur.category === 'normal' && !(cur.content || '').trim()))) {
          db.run('DELETE FROM patrol_entries WHERE date = ? AND class_code = ? AND slot = ?', [dateStr, cls.classCode, slot]);
        }
      }
    } else {
      const pNum = slot === 'early' ? 0 : Number(periodNum);
      const wasAlreadyActive = Boolean(gradeSlots[g][slot]);
      const activeBefore = countActiveGradeSlots(gradeSlots);
      const isExtraBeyondThree = !wasAlreadyActive && activeBefore >= 3;
      const defaultRating = isExtraBeyondThree ? '' : 'A';
      if (isExtraBeyondThree) defaultRatingBlank = true;

      gradeSlots[g][slot] = slot === 'early' ? true : pNum;
      const slotKey = slotKeyFromSlotAndPeriod(slot, pNum);

      for (const cls of classes) {
        const lessonRaw = lookupLesson(cls.classCode, lookupWeekday, slotKey, term.id);
        const lesson = resolveLessonForWeek(lessonRaw, isOddWeek);
        const timetableTeacher = lesson ? lesson.teacher : '';
        const cur = existingMap.get(`${cls.classCode}:${slot}`);

        if (!cur) {
          db.run(`
            INSERT INTO patrol_entries (
              date, term_id, class_code, slot, period_num, teacher, content, rating,
              category, sleep_count, seat_location, issue_detail, recorder, is_substitute, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, '', ?, 'normal', 0, '', '', ?, 0, ?)
          `, [dateStr, term.id, cls.classCode, slot, pNum, timetableTeacher, defaultRating, actor, nowIso]);
        } else {
          const periodChanged = slot !== 'early' && Number(cur.period_num) !== pNum;
          const keepSubstitute = !periodChanged && Number(cur.is_substitute) === 1 && cur.teacher;
          const nextTeacher = keepSubstitute ? cur.teacher : (timetableTeacher || cur.teacher);
          const nextRating = !periodChanged
            ? (cur.rating !== undefined && cur.rating !== null ? cur.rating : defaultRating)
            : (cur.category === 'sleep' || cur.category === 'other'
              ? 'B'
              : (cur.rating === '' ? '' : defaultRating));
          const nextRecorder = cur.recorder || actor;
          const nextSubFlag = keepSubstitute ? 1 : 0;

          db.run(`
            UPDATE patrol_entries
            SET period_num = ?, teacher = ?, rating = ?, recorder = ?, is_substitute = ?, updated_at = ?
            WHERE date = ? AND class_code = ? AND slot = ?
          `, [pNum, nextTeacher, nextRating, nextRecorder, nextSubFlag, nowIso, dateStr, cls.classCode, slot]);
        }
      }
    }
  }

  db.run('UPDATE patrol_days SET grade_slots_json = ? WHERE date = ?', [JSON.stringify(gradeSlots), dateStr]);
  persistDb();
  const result = getPatrolDayWithEntries(dateStr);
  return { ...result, defaultRatingBlank };
}

function listPatrolDatesInRange(startDate, endDate, termId = null) {
  const tid = termId || getActiveTerm().id;
  const rows = queryAll(`
    SELECT DISTINCT d.date
    FROM patrol_days d
    LEFT JOIN patrol_entries e ON e.date = d.date
    WHERE d.term_id = ? AND d.date >= ? AND d.date <= ?
      AND (e.id IS NOT NULL OR d.feedback_status = 'completed')
    ORDER BY d.date ASC
  `, [tid, startDate, endDate]);
  return rows.map(r => r.date);
}

function listRecentPatrolDays(limit = 30, termId = null) {
  const term = termId ? getTermById(termId) : getActiveTerm();
  const days = queryAll(`
    SELECT d.*,
      (SELECT GROUP_CONCAT(DISTINCT e.recorder) FROM patrol_entries e WHERE e.date = d.date AND e.recorder != '') AS actual_recorders,
      (SELECT COUNT(*) FROM patrol_entries e WHERE e.date = d.date AND (e.teacher != '' OR e.content != '' OR e.rating != '')) AS entry_count,
      (SELECT COUNT(DISTINCT e.class_code) FROM patrol_entries e WHERE e.date = d.date AND e.category = 'sleep') AS sleep_class_count,
      (SELECT COALESCE(SUM(e.sleep_count), 0) FROM patrol_entries e WHERE e.date = d.date AND e.category = 'sleep') AS sleep_student_count,
      (SELECT COUNT(*) FROM patrol_entries e WHERE e.date = d.date AND e.category = 'praise') AS praise_count,
      (SELECT COUNT(*) FROM patrol_entries e WHERE e.date = d.date AND e.category = 'other') AS other_count
    FROM patrol_days d
    WHERE d.term_id = ?
    ORDER BY d.date DESC
    LIMIT ?
  `, [term.id, limit]);

  return days.map(d => {
    const scheduled = term.dutySchedule[String(d.weekday)] || term.dutySchedule[d.weekday] || d.duty_teacher || '';
    const actualList = d.actual_recorders ? d.actual_recorders.split(',').filter(Boolean) : [];
    return {
      ...d,
      term_name: term.name,
      scheduled_teacher: scheduled,
      actual_patrollers: actualList
    };
  });
}

function listPatrolledCalendarMarks(termId = null) {
  const term = termId ? getTermById(termId) : getActiveTerm();
  const rows = queryAll(`
    SELECT d.date, d.grade_slots_json, d.feedback_status,
      (SELECT COUNT(*) FROM patrol_entries e WHERE e.date = d.date AND (e.teacher != '' OR e.content != '' OR e.rating != '')) AS entry_count
    FROM patrol_days d
    WHERE d.term_id = ?
    ORDER BY d.date DESC
  `, [term.id]);

  const marks = [];
  for (const r of rows) {
    const gs = parseGradeSlots(r.grade_slots_json);
    let sessionCount = 0;
    for (const v of Object.values(gs)) {
      if (!v) continue;
      if (v.early) sessionCount += 1;
      if (v.am) sessionCount += 1;
      if (v.pm) sessionCount += 1;
    }
    const entryCount = Number(r.entry_count || 0);
    const feedbackDone = r.feedback_status === 'completed';
    if (sessionCount > 0 || entryCount > 0 || feedbackDone) {
      marks.push({
        date: r.date,
        sessionCount,
        entryCount,
        feedbackDone
      });
    }
  }
  return marks;
}

function upsertPatrolEntry(entry) {
  const day = ensurePatrolDay(entry.date, false);
  const term = getTermById(day.term_id);
  const { weekday } = parseDateParts(entry.date);
  const weekNum = getWeekNumber(entry.date, term.termStartMonday);
  const isOddWeek = weekNum % 2 === 1;
  const lookupWeekday = weekday >= 1 && weekday <= 5 ? weekday : 1;
  const pNum = entry.slot === 'early' ? 0 : Number(entry.periodNum || 1);
  const slotKey = slotKeyFromSlotAndPeriod(entry.slot, pNum);

  const lessonRaw = lookupLesson(entry.classCode, lookupWeekday, slotKey, term.id);
  const lesson = resolveLessonForWeek(lessonRaw, isOddWeek);
  const timetableTeacher = lesson ? lesson.teacher : '';
  const finalTeacher = (entry.teacher || '').trim() || timetableTeacher;
  const isSubstitute = entry.isSubstitute !== undefined
    ? (entry.isSubstitute ? 1 : 0)
    : (timetableTeacher && finalTeacher && finalTeacher !== timetableTeacher ? 1 : 0);

  const clsMeta = getClassMeta(entry.classCode, term.classes);
  const dayRow = queryOne('SELECT grade_slots_json FROM patrol_days WHERE date = ?', [entry.date]);
  const gradeSlots = parseGradeSlots(dayRow?.grade_slots_json);
  const gradeSlotState = gradeSlots[clsMeta.grade];
  const needsAutofill = gradeSlotState && (
    (entry.slot === 'early' && !gradeSlotState.early) ||
    (entry.slot === 'am' && gradeSlotState.am == null) ||
    (entry.slot === 'pm' && gradeSlotState.pm == null)
  );

  if (needsAutofill && clsMeta.grade !== '其他') {
    setGradeSlotAndAutofill(entry.date, {
      grade: clsMeta.grade,
      slot: entry.slot,
      periodNum: entry.slot === 'early' ? 1 : pNum,
      actor: entry.recorder || ''
    });
  }

  const nowIso = new Date().toISOString();
  let finalRating;
  if (entry.rating !== undefined && entry.rating !== null) {
    const r = String(entry.rating).trim().toUpperCase();
    finalRating = (r === 'A' || r === 'B') ? r : '';
  } else {
    finalRating = (entry.category === 'sleep' || entry.category === 'other') ? 'B' : 'A';
  }

  runSql(`
    INSERT INTO patrol_entries (
      date, term_id, class_code, slot, period_num, teacher, content, rating,
      category, sleep_count, seat_location, issue_detail, recorder, is_substitute, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(date, class_code, slot) DO UPDATE SET
      period_num = excluded.period_num,
      teacher = excluded.teacher,
      content = excluded.content,
      rating = excluded.rating,
      category = excluded.category,
      sleep_count = excluded.sleep_count,
      seat_location = excluded.seat_location,
      issue_detail = excluded.issue_detail,
      recorder = excluded.recorder,
      is_substitute = excluded.is_substitute,
      updated_at = excluded.updated_at
  `, [
    entry.date,
    term.id,
    String(entry.classCode),
    entry.slot,
    pNum,
    finalTeacher,
    entry.content || '',
    finalRating,
    entry.category || 'normal',
    Number(entry.sleepCount || 0),
    entry.seatLocation || '',
    entry.issueDetail || '',
    entry.recorder || '',
    isSubstitute,
    nowIso
  ]);

  return queryOne(
    'SELECT * FROM patrol_entries WHERE date = ? AND class_code = ? AND slot = ?',
    [entry.date, String(entry.classCode), entry.slot]
  );
}

function updateTeacherQuick(dateStr, { classCode, slot, periodNum, teacher, recorder }) {
  ensurePatrolDay(dateStr, false);
  const existing = queryOne(
    'SELECT * FROM patrol_entries WHERE date = ? AND class_code = ? AND slot = ?',
    [dateStr, String(classCode), slot]
  );
  if (existing) {
    return upsertPatrolEntry({
      date: dateStr,
      classCode,
      slot,
      periodNum: existing.period_num || periodNum || 0,
      teacher,
      content: existing.content,
      rating: existing.rating !== undefined && existing.rating !== null ? existing.rating : 'A',
      category: existing.category || 'normal',
      sleepCount: existing.sleep_count,
      seatLocation: existing.seat_location,
      issueDetail: existing.issue_detail,
      recorder: recorder || existing.recorder
    });
  }
  return upsertPatrolEntry({
    date: dateStr,
    classCode,
    slot,
    periodNum: slot === 'early' ? 0 : (periodNum || 1),
    teacher,
    content: '',
    rating: 'A',
    category: 'normal',
    recorder
  });
}

function deletePatrolEntry(dateStr, classCode, slot) {
  runSql('DELETE FROM patrol_entries WHERE date = ? AND class_code = ? AND slot = ?', [dateStr, String(classCode), slot]);
}

function completePatrolFeedback(dateStr, { completedBy, feedbackT1, feedbackT2 }) {
  ensurePatrolDay(dateStr, false);
  const nowIso = new Date().toISOString();
  runSql(`
    UPDATE patrol_days
    SET feedback_status = 'completed',
        feedback_completed_by = ?,
        feedback_completed_at = ?,
        feedback_t1 = ?,
        feedback_t2 = ?
    WHERE date = ?
  `, [completedBy || '', nowIso, feedbackT1 || '', feedbackT2 || '', dateStr]);
  return getPatrolDayWithEntries(dateStr).day;
}

function reopenPatrolFeedback(dateStr) {
  ensurePatrolDay(dateStr, false);
  runSql(`
    UPDATE patrol_days
    SET feedback_status = 'pending',
        feedback_completed_by = '',
        feedback_completed_at = ''
    WHERE date = ?
  `, [dateStr]);
  return getPatrolDayWithEntries(dateStr).day;
}

function getChatMessages(dateStr, limit = 150) {
  const rows = queryAll(
    'SELECT * FROM chat_messages WHERE date = ? ORDER BY id ASC LIMIT ?',
    [dateStr, limit]
  );
  return rows.map(r => ({
    ...r,
    refEntry: r.ref_entry_json ? safeJsonParse(r.ref_entry_json, null) : null
  }));
}

function addChatMessage({ date, sender, content, refEntry = null, msgType = 'text', audioUrl = '', audioDuration = 0 }) {
  const nowIso = new Date().toISOString();
  const refJson = refEntry ? JSON.stringify(refEntry) : null;
  runSql(
    'INSERT INTO chat_messages (date, sender, content, ref_entry_json, msg_type, audio_url, audio_duration, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [date, sender, content, refJson, msgType, audioUrl || '', Number(audioDuration || 0), nowIso]
  );
  const row = queryOne('SELECT * FROM chat_messages ORDER BY id DESC LIMIT 1');
  return {
    ...row,
    refEntry: row.ref_entry_json ? safeJsonParse(row.ref_entry_json, null) : null
  };
}

function addExtraTeacher(rawName) {
  const name = String(rawName || '').trim();
  if (!name || name.length < 2 || name.length > 16) {
    throw new Error('教师姓名长度应为 2-16 个字');
  }
  const activeTerm = getActiveTerm();
  const cur = Array.isArray(activeTerm.extraTeachers) ? activeTerm.extraTeachers : [];
  const next = [...new Set([...cur, name])];
  db.run('UPDATE terms SET extra_teachers_json = ? WHERE id = ?', [JSON.stringify(next), activeTerm.id]);
  persistDb();
  return {
    teacher: name,
    settings: getSettings(),
    schoolTeachers: getSchoolTeacherRoster()
  };
}

module.exports = {
  initDatabase,
  listTerms,
  getActiveTerm,
  getTermById,
  createTerm,
  switchActiveTerm,
  getSettings,
  getSchoolTeacherRoster,
  addExtraTeacher,
  updateSettings,
  replaceTimetableEntries,
  upsertTimetableCell,
  getTimetableLessons,
  lookupLesson,
  ensurePatrolDay,
  getPatrolDayWithEntries,
  setGradeSlotAndAutofill,
  listPatrolDatesInRange,
  listRecentPatrolDays,
  listPatrolledCalendarMarks,
  upsertPatrolEntry,
  updateTeacherQuick,
  deletePatrolEntry,
  completePatrolFeedback,
  reopenPatrolFeedback,
  getChatMessages,
  addChatMessage
};
