const http = require('http');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const express = require('express');
const multer = require('multer');
const QRCode = require('qrcode');
const { WebSocketServer } = require('ws');

const db = require('./db');
const asr = require('./asr');
const updater = require('./updater');
const { getOrCreateLocalCert, ensureHostInLocalCert, getCertInfo } = require('./httpsHelper');
const {
  getTodayDateStr,
  parseDateParts,
  getWeekNumber,
  detectCurrentPeriod,
  getPeriodMeta,
  getClassMeta,
  slotKeyFromSlotAndPeriod
} = require('./constants');
const { parseTimetableExcel, resolveLessonForWeek } = require('./timetableParser');
const { parseVoiceText, correctPatrolTranscript, classifyAndBuildContent } = require('./voiceParser');
const { matchSchoolTeacher } = require('./teacherMatcher');
const { generateFeedbackReports } = require('./feedbackGenerator');
const { exportPatrolExcelBuffer, exportWeekExcelBuffer, exportTermExcelBuffer } = require('./excelExporter');

function validateSchoolTeacherOrError(teacherInput, { allowAddNewTeacher = false } = {}) {
  const raw = String(teacherInput || '').trim();
  if (!raw) return { ok: true, teacher: '' };
  const roster = db.getSchoolTeacherRoster();
  const match = matchSchoolTeacher(raw, roster);
  if (!match.matched) {
    if (allowAddNewTeacher) {
      const added = db.addExtraTeacher(raw);
      return {
        ok: true,
        teacher: added.teacher,
        matchType: 'added',
        addedToRoster: true,
        settings: added.settings,
        schoolTeachers: added.schoolTeachers
      };
    }
    return {
      ok: false,
      code: 'TEACHER_NOT_IN_ROSTER',
      rawTeacher: raw,
      error: `“${raw}”暂不在本学期课表名单中（共 ${roster.length} 位）。如是新进/休完产假返岗老师，可一键加入本校名单；否则请检查是否打错字。`
    };
  }
  return { ok: true, teacher: match.teacher, matchType: match.matchType };
}

const BASE_PORT = Number(process.env.PORT || 3000);
const BASE_HTTPS_PORT = Number(process.env.HTTPS_PORT || 3443);
const DISABLE_LOCAL_HTTPS = process.env.DISABLE_LOCAL_HTTPS === '1' || process.env.DISABLE_LOCAL_HTTPS === 'true';
const PUBLIC_URL = String(process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
const ACCESS_PASSCODE = String(process.env.ACCESS_PASSCODE || '').trim();
let activePort = BASE_PORT;
let activeHttpsPort = null;
let httpsInitError = null;
const HOST = process.env.HOST || '0.0.0.0';

const VOICES_DIR = path.join(__dirname, '..', 'data', 'voices');
fs.mkdirSync(VOICES_DIR, { recursive: true });

// Optional cloud access passcode protection (disabled when ACCESS_PASSCODE is empty)
function getOrCreateAuthSecret() {
  const secretPath = path.join(__dirname, '..', 'data', '.auth-secret');
  try {
    if (fs.existsSync(secretPath)) {
      const saved = fs.readFileSync(secretPath, 'utf8').trim();
      if (saved.length >= 32) return saved;
    }
  } catch {}
  const fresh = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(path.dirname(secretPath), { recursive: true });
    fs.writeFileSync(secretPath, fresh, { mode: 0o600 });
  } catch {}
  return fresh;
}

const AUTH_SECRET = ACCESS_PASSCODE ? getOrCreateAuthSecret() : '';
const AUTH_COOKIE_NAME = 'xt_auth';
const AUTH_COOKIE_MAX_AGE_SEC = 90 * 24 * 60 * 60; // 90 days

function computeAuthToken() {
  return crypto.createHmac('sha256', AUTH_SECRET).update(`v1:${ACCESS_PASSCODE}`).digest('hex');
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

function safeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function isRequestAuthenticated(req) {
  if (!ACCESS_PASSCODE) return true;
  const cookies = parseCookies(req.headers?.cookie);
  const token = cookies[AUTH_COOKIE_NAME];
  if (!token) return false;
  return safeEqualStr(token, computeAuthToken());
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/api/health', (req, res) => {
  const asrStatus = asr.getAsrStatus();
  res.json({
    ok: true,
    version: updater.readUpdateConfig().currentVersion || '1.0.0',
    asrModelExists: asrStatus.modelExists,
    asrReady: asrStatus.ready,
    asrNativeBinExists: asrStatus.nativeBinExists,
    asrError: asrStatus.error,
    httpsPort: activeHttpsPort,
    httpsError: httpsInitError,
    passcodeEnabled: Boolean(ACCESS_PASSCODE),
    uptimeSec: Math.round(process.uptime())
  });
});

app.get('/api/auth/status', (req, res) => {
  res.json({
    required: Boolean(ACCESS_PASSCODE),
    authenticated: isRequestAuthenticated(req)
  });
});

app.post('/api/auth/login', (req, res) => {
  if (!ACCESS_PASSCODE) return res.json({ ok: true, required: false });
  const input = String(req.body?.passcode || '').trim();
  if (!safeEqualStr(input, ACCESS_PASSCODE)) {
    return res.status(401).json({ error: '访问口令不正确，请重新输入' });
  }
  const token = computeAuthToken();
  const isSecure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${AUTH_COOKIE_MAX_AGE_SEC}`
  ];
  if (isSecure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
  res.json({ ok: true, authenticated: true });
});

app.post('/api/auth/logout', (req, res) => {
  res.setHeader('Set-Cookie', `${AUTH_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  res.json({ ok: true });
});

app.use((req, res, next) => {
  if (!ACCESS_PASSCODE) return next();
  if (req.path.startsWith('/api/') || req.path.startsWith('/voices/')) {
    if (isRequestAuthenticated(req)) return next();
    return res.status(401).json({ code: 'AUTH_REQUIRED', error: '请先输入本校巡堂访问口令' });
  }
  return next();
});

app.use('/voices', express.static(VOICES_DIR));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 }
});

const httpServer = http.createServer(app);
let httpsServer = null;

// Single WebSocketServer handling upgrades from both HTTP and HTTPS servers
const wss = new WebSocketServer({ noServer: true });
const clients = new Map(); // ws -> { teacher, device, connectedAt }

function attachWsUpgrade(srv) {
  srv.on('upgrade', (request, socket, head) => {
    if (request.url && request.url.startsWith('/ws')) {
      if (!isRequestAuthenticated(request)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, ws => {
        wss.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });
}

attachWsUpgrade(httpServer);

function getOnlineTeachers() {
  const map = new Map();
  for (const info of clients.values()) {
    if (info.teacher) {
      map.set(info.teacher, (map.get(info.teacher) || 0) + 1);
    }
  }
  return [...map.entries()].map(([name, count]) => ({ name, connections: count }));
}

function broadcast(payload) {
  const str = JSON.stringify(payload);
  for (const ws of clients.keys()) {
    if (ws.readyState === 1) {
      ws.send(str);
    }
  }
}

wss.on('connection', ws => {
  clients.set(ws, { teacher: '', device: '', connectedAt: Date.now() });

  ws.send(JSON.stringify({
    type: 'presence',
    online: getOnlineTeachers()
  }));

  ws.on('message', raw => {
    try {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'identify') {
        const prev = clients.get(ws) || {};
        clients.set(ws, {
          ...prev,
          teacher: String(msg.teacher || '').trim(),
          device: String(msg.device || '')
        });
        broadcast({ type: 'presence', online: getOnlineTeachers() });
      } else if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong' }));
      }
    } catch {
      // ignore
    }
  });

  ws.on('close', () => {
    clients.delete(ws);
    broadcast({ type: 'presence', online: getOnlineTeachers() });
  });
});

function getLanIps() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const [name, list] of Object.entries(nets)) {
    if (!list) continue;
    for (const net of list) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push({
          iface: name,
          ip: net.address,
          url: `http://${net.address}:${activePort}`,
          httpsUrl: activeHttpsPort ? `https://${net.address}:${activeHttpsPort}` : null
        });
      }
    }
  }
  ips.sort((a, b) => {
    const score = ip => ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : ip.startsWith('172.') ? 2 : 3;
    return score(a.ip) - score(b.ip);
  });
  return ips;
}

async function syncHttpsCertForRequest(req) {
  if (!httpsServer || !activeHttpsPort || DISABLE_LOCAL_HTTPS) return;
  try {
    const rawHost = String(req.hostname || '').trim();
    if (!rawHost) return;
    const res = await ensureHostInLocalCert(rawHost);
    if (res.updated && res.creds && typeof httpsServer.setSecureContext === 'function') {
      httpsServer.setSecureContext(res.creds);
      console.log(`[HTTPS] 已动态将访问地址 ${rawHost} 加入本地 HTTPS 证书 SAN 并热重载生效`);
    }
  } catch (err) {
    console.warn('[HTTPS] 动态更新证书 SAN 失败：', err.message);
  }
}

async function getNetworkInfo(requestHost = '') {
  if (PUBLIC_URL) {
    const qrDataUrl = await QRCode.toDataURL(PUBLIC_URL, {
      width: 240,
      margin: 2,
      color: { dark: '#145c75', light: '#ffffff' }
    });
    const isHttpsPublic = PUBLIC_URL.startsWith('https://');
    return {
      port: activePort,
      httpsPort: activeHttpsPort,
      httpsError: httpsInitError,
      certInfo: getCertInfo(),
      publicUrl: PUBLIC_URL,
      localhostUrl: `http://localhost:${activePort}`,
      primaryUrl: PUBLIC_URL,
      primaryHttpsUrl: isHttpsPublic ? PUBLIC_URL : null,
      qrTarget: PUBLIC_URL,
      lanAddresses: [{
        iface: 'cloud',
        ip: PUBLIC_URL,
        url: isHttpsPublic ? '' : PUBLIC_URL,
        httpsUrl: isHttpsPublic ? PUBLIC_URL : null
      }],
      qrDataUrl,
      httpsQrDataUrl: isHttpsPublic ? qrDataUrl : null
    };
  }
  const ips = getLanIps();
  const cleanReqHost = String(requestHost || '').trim();
  if (
    cleanReqHost &&
    cleanReqHost !== 'localhost' &&
    cleanReqHost !== '127.0.0.1' &&
    !ips.some(i => i.ip === cleanReqHost)
  ) {
    ips.unshift({
      iface: 'external',
      ip: cleanReqHost,
      url: `http://${cleanReqHost}:${activePort}`,
      httpsUrl: activeHttpsPort ? `https://${cleanReqHost}:${activeHttpsPort}` : null
    });
  }
  const primaryHttpUrl = ips.length > 0 ? ips[0].url : `http://localhost:${activePort}`;
  const primaryHttpsUrl = (ips.length > 0 && ips[0].httpsUrl) ? ips[0].httpsUrl : null;
  const qrTarget = primaryHttpUrl;
  const qrDataUrl = await QRCode.toDataURL(qrTarget, {
    width: 240,
    margin: 2,
    color: { dark: '#14213d', light: '#ffffff' }
  });
  const httpsQrDataUrl = primaryHttpsUrl
    ? await QRCode.toDataURL(primaryHttpsUrl, {
        width: 240,
        margin: 2,
        color: { dark: '#145c75', light: '#ffffff' }
      })
    : null;
  return {
    port: activePort,
    httpsPort: activeHttpsPort,
    httpsError: httpsInitError,
    certInfo: getCertInfo(),
    localhostUrl: `http://localhost:${activePort}`,
    primaryUrl: primaryHttpUrl,
    primaryHttpsUrl,
    qrTarget,
    lanAddresses: ips,
    qrDataUrl,
    httpsQrDataUrl
  };
}

function buildDayPayload(dateStr) {
  const settings = db.getSettings();
  const { day, entries } = db.getPatrolDayWithEntries(dateStr);
  const feedback = generateFeedbackReports(dateStr, entries, settings, day);
  return {
    date: dateStr,
    day,
    weekNum: day.week_num,
    isOddWeek: day.week_num % 2 === 1,
    entries,
    feedback,
    patrolledDates: db.listPatrolledCalendarMarks()
  };
}

// ===== API Routes =====

app.get('/api/bootstrap', async (req, res) => {
  try {
    await syncHttpsCertForRequest(req);
    const settings = db.getSettings();
    const today = getTodayDateStr();
    const todayData = db.getPatrolDayWithEntries(today);
    const currentPeriod = detectCurrentPeriod(settings.periods);
    const network = await getNetworkInfo(req.hostname);
    const history = db.listRecentPatrolDays(20);
    const patrolledDates = db.listPatrolledCalendarMarks();
    const weekNum = getWeekNumber(today, settings.termStartMonday);
    const { weekday } = parseDateParts(today);

    res.json({
      today,
      weekday,
      weekNum,
      isOddWeek: weekNum % 2 === 1,
      currentPeriod,
      settings,
      todayDay: todayData.day,
      online: getOnlineTeachers(),
      network,
      history,
      patrolledDates,
      asr: {
        ...asr.getAsrStatus(),
        httpsPort: activeHttpsPort,
        httpsError: httpsInitError
      },
      schoolTeachers: db.getSchoolTeacherRoster(),
      terms: db.listTerms(),
      activeTerm: db.getActiveTerm(),
      updateConfig: updater.readUpdateConfig()
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/teachers/roster', (req, res) => {
  res.json({ teachers: db.getSchoolTeacherRoster() });
});

// ===== Multi-Term Management APIs =====
app.get('/api/terms', (req, res) => {
  res.json({ terms: db.listTerms(), activeTerm: db.getActiveTerm() });
});

app.post('/api/terms', (req, res) => {
  try {
    const body = req.body || {};
    if (!body.name || !String(body.name).trim()) {
      return res.status(400).json({ error: '请填写新学期名称（如 2027学年上学期）' });
    }
    const created = db.createTerm(body);
    const settings = db.getSettings();
    const terms = db.listTerms();
    const schoolTeachers = db.getSchoolTeacherRoster();
    const patrolledDates = db.listPatrolledCalendarMarks();
    broadcast({ type: 'term_switched', activeTerm: created, terms, settings, schoolTeachers, patrolledDates });
    res.json({ activeTerm: created, terms, settings, schoolTeachers, patrolledDates });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/terms/:id/activate', (req, res) => {
  try {
    const activeTerm = db.switchActiveTerm(req.params.id);
    const settings = db.getSettings();
    const terms = db.listTerms();
    const schoolTeachers = db.getSchoolTeacherRoster();
    const patrolledDates = db.listPatrolledCalendarMarks();
    broadcast({ type: 'term_switched', activeTerm, terms, settings, schoolTeachers, patrolledDates });
    res.json({ activeTerm, terms, settings, schoolTeachers, patrolledDates });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===== Online No-VPN Updater APIs =====
app.get('/api/updater/check', async (req, res) => {
  try {
    res.json(await updater.checkForUpdates());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/updater/apply', async (req, res) => {
  try {
    const result = await updater.applyUpdates();
    broadcast({ type: 'system_updating', version: result.version });
    res.json({ ...result, willRestart: process.env.SUPERVISED === '1' });
    if (process.env.SUPERVISED === '1') {
      setTimeout(() => {
        try {
          for (const ws of wss.clients) { try { ws.terminate(); } catch {} }
          httpServer.close();
          if (httpsServer) httpsServer.close();
        } catch {}
        setTimeout(() => process.exit(42), 250);
      }, 450);
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/network-info', async (req, res) => {
  try {
    await syncHttpsCertForRequest(req);
    res.json(await getNetworkInfo(req.hostname));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/asr/status', (req, res) => {
  res.json({
    ...asr.getAsrStatus(),
    httpsPort: activeHttpsPort,
    httpsError: httpsInitError
  });
});

app.post('/api/asr/warmup', (req, res) => {
  try {
    asr.initRecognizer();
    res.json({
      ok: true,
      ...asr.getAsrStatus(),
      httpsPort: activeHttpsPort,
      httpsError: httpsInitError
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err.message,
      ...asr.getAsrStatus(),
      httpsPort: activeHttpsPort,
      httpsError: httpsInitError
    });
  }
});

app.post('/api/asr', upload.single('audio'), (req, res) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ error: '未收到录音数据' });
    }
    const result = asr.transcribeWavBuffer(req.file.buffer);
    const rawText = result.text || '';
    const corrected = rawText ? correctPatrolTranscript(rawText) : '';
    res.json({
      ...result,
      rawText,
      text: corrected
    });
  } catch (err) {
    res.status(500).json({ error: `离线语音识别失败：${err.message}` });
  }
});

app.get('/api/history', (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 30), 120);
    res.json({ days: db.listRecentPatrolDays(limit), patrolledDates: db.listPatrolledCalendarMarks() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/calendar-marks', (req, res) => {
  try {
    res.json({ patrolledDates: db.listPatrolledCalendarMarks() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/patrol/export-term', async (req, res) => {
  try {
    const uptoDate = req.query.upto && /^\d{4}-\d{2}-\d{2}$/.test(req.query.upto)
      ? req.query.upto
      : getTodayDateStr();
    const settings = db.getSettings();
    const termStart = settings.termStartMonday || '2026-08-31';

    let dates = db.listPatrolDatesInRange(termStart, uptoDate);
    if (dates.length === 0) {
      dates = [uptoDate];
    } else if (!dates.includes(uptoDate)) {
      const { entries } = db.getPatrolDayWithEntries(uptoDate);
      if (entries.length > 0) dates.push(uptoDate);
    }

    const payloads = dates.map(ds => {
      const { day, entries } = db.getPatrolDayWithEntries(ds);
      return { date: ds, day, entries };
    });

    const buffer = await exportTermExcelBuffer(payloads, settings, { termStart, uptoDate });
    const filename = encodeURIComponent(`本学期课堂巡查总台账_${termStart}至${uptoDate}.xlsx`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${filename}`);
    res.send(Buffer.from(buffer));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/patrol/export-week', async (req, res) => {
  try {
    const anchorStr = req.query.date && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
      ? req.query.date
      : getTodayDateStr();
    const settings = db.getSettings();
    const { year, month, day, weekday } = parseDateParts(anchorStr);
    const offsetToMon = weekday === 7 ? -6 : (1 - weekday);
    const monDate = new Date(year, month - 1, day + offsetToMon);

    const payloads = [];
    for (let i = 0; i < 5; i++) {
      const dt = new Date(monDate.getFullYear(), monDate.getMonth(), monDate.getDate() + i);
      const ds = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      const { day: dayInfo, entries } = db.getPatrolDayWithEntries(ds);
      payloads.push({ date: ds, day: dayInfo, entries });
    }

    const weekNum = payloads[0]?.day?.week_num || 1;
    const buffer = await exportWeekExcelBuffer(payloads, settings);
    const filename = encodeURIComponent(`第${weekNum}周_${payloads[0].date}至${payloads[4].date}_课堂巡查记载表合集.xlsx`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${filename}`);
    res.send(Buffer.from(buffer));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/patrol/:date', (req, res) => {
  try {
    const dateStr = req.params.date;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return res.status(400).json({ error: '日期格式应为 YYYY-MM-DD' });
    }
    res.json(buildDayPayload(dateStr));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Select or clear a grade's active patrol slot -> auto-populates teachers + auto-A ratings
app.post('/api/patrol/:date/grade-slot', (req, res) => {
  try {
    const dateStr = req.params.date;
    const { grade, slot, periodNum, actor = '', forceClear = false } = req.body || {};
    if (!grade || !slot) {
      return res.status(400).json({ error: '请选择年级和时段' });
    }
    const slotRes = db.setGradeSlotAndAutofill(dateStr, { grade, slot, periodNum, actor, forceClear: Boolean(forceClear) });
    const payload = buildDayPayload(dateStr);

    broadcast({
      type: 'day_synced',
      ...payload,
      actor
    });

    res.json({ ...payload, defaultRatingBlank: Boolean(slotRes.defaultRatingBlank) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Register 1 or more mid-semester new/returning school teachers (e.g. 新进/休完产假返岗) into active term roster
app.post('/api/teachers/roster', (req, res) => {
  try {
    const raw = String(req.body?.name || '').trim();
    const names = raw.split(/[/、,，\s\n]+/).map(s => s.trim()).filter(Boolean);
    if (names.length === 0) {
      return res.status(400).json({ error: '请输入要添加的老师姓名' });
    }
    let lastAdded = null;
    const addedList = [];
    for (const n of names) {
      lastAdded = db.addExtraTeacher(n);
      addedList.push(lastAdded.teacher);
    }
    broadcast({
      type: 'settings_updated',
      settings: lastAdded.settings,
      schoolTeachers: lastAdded.schoolTeachers
    });
    res.json({ ok: true, added: addedList, ...lastAdded });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Quick 1-click substitute teacher update (换课/代课 — school roster + 1-click add new/returning teacher)
app.patch('/api/patrol/:date/teacher', (req, res) => {
  try {
    const dateStr = req.params.date;
    const { classCode, slot, periodNum, teacher, recorder = '', allowAddNewTeacher = false } = req.body || {};
    if (!classCode || !slot) {
      return res.status(400).json({ error: '缺少班级或时段信息' });
    }
    const check = validateSchoolTeacherOrError(teacher, { allowAddNewTeacher: Boolean(allowAddNewTeacher) });
    if (!check.ok) {
      return res.status(400).json({ error: check.error, code: check.code, rawTeacher: check.rawTeacher });
    }
    if (check.addedToRoster) {
      broadcast({ type: 'settings_updated', settings: check.settings, schoolTeachers: check.schoolTeachers });
    }
    db.updateTeacherQuick(dateStr, { classCode, slot, periodNum, teacher: check.teacher, recorder });
    const payload = buildDayPayload(dateStr);

    broadcast({
      type: 'day_synced',
      ...payload,
      actor: recorder,
      flashClassCode: classCode
    });

    res.json({
      ...payload,
      resolvedTeacher: check.teacher,
      addedToRoster: Boolean(check.addedToRoster),
      schoolTeachers: check.schoolTeachers || undefined
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/patrol/:date/entry', (req, res) => {
  try {
    const dateStr = req.params.date;
    const body = req.body || {};
    if (!body.classCode || !body.slot) {
      return res.status(400).json({ error: '缺少班级或时段信息' });
    }
    const check = validateSchoolTeacherOrError(body.teacher, { allowAddNewTeacher: Boolean(body.allowAddNewTeacher) });
    if (!check.ok) {
      return res.status(400).json({ error: check.error, code: check.code, rawTeacher: check.rawTeacher });
    }
    if (check.addedToRoster) {
      broadcast({ type: 'settings_updated', settings: check.settings, schoolTeachers: check.schoolTeachers });
    }
    const rawContent = String(body.content || '').trim();
    let finalCategory = body.category;
    let finalSleepCount = Number(body.sleepCount || 0);
    let finalSeatLocation = body.seatLocation || '';
    let finalIssueDetail = body.issueDetail || '';

    if (!finalCategory || finalCategory === 'auto') {
      if (!rawContent) {
        finalCategory = 'normal';
        finalSleepCount = 0;
        finalSeatLocation = '';
        finalIssueDetail = '';
      } else {
        const auto = classifyAndBuildContent(rawContent);
        finalCategory = auto.category;
        finalSleepCount = auto.sleepCount;
        finalSeatLocation = auto.seatLocation;
        finalIssueDetail = auto.issueDetail || rawContent;
      }
    }

    const saved = db.upsertPatrolEntry({
      date: dateStr,
      classCode: body.classCode,
      slot: body.slot,
      periodNum: body.slot === 'early' ? 0 : Number(body.periodNum || 1),
      teacher: check.teacher,
      content: rawContent,
      rating: body.rating !== undefined && body.rating !== null ? String(body.rating) : undefined,
      category: finalCategory || 'normal',
      sleepCount: finalSleepCount,
      seatLocation: finalSeatLocation,
      issueDetail: finalIssueDetail,
      recorder: body.recorder || ''
    });

    const payload = buildDayPayload(dateStr);
    broadcast({
      type: 'day_synced',
      ...payload,
      actor: body.recorder || '',
      flashClassCode: saved.class_code
    });

    res.json({
      entry: saved,
      ...payload,
      addedToRoster: Boolean(check.addedToRoster),
      schoolTeachers: check.schoolTeachers || undefined
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/patrol/:date/entry', (req, res) => {
  try {
    const dateStr = req.params.date;
    const { classCode, slot, recorder = '' } = req.body || {};
    if (!classCode || !slot) {
      return res.status(400).json({ error: '缺少班级或时段信息' });
    }
    db.deletePatrolEntry(dateStr, classCode, slot);
    const payload = buildDayPayload(dateStr);

    broadcast({
      type: 'day_synced',
      ...payload,
      actor: recorder
    });

    res.json({ ok: true, ...payload });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Keep legacy bulk-fill endpoint mapped to grade-slot autofill
app.post('/api/patrol/:date/bulk-fill', (req, res) => {
  try {
    const dateStr = req.params.date;
    const { grade, slot, periodNum, recorder = '' } = req.body || {};
    if (!grade || !slot) {
      return res.status(400).json({ error: '请选择年级和时段' });
    }
    db.setGradeSlotAndAutofill(dateStr, {
      grade,
      slot,
      periodNum: slot === 'early' ? 1 : Number(periodNum || 1),
      actor: recorder
    });
    const payload = buildDayPayload(dateStr);

    broadcast({
      type: 'day_synced',
      ...payload,
      actor: recorder
    });

    res.json({ filledCount: payload.entries.length, ...payload });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function getActiveSessionsList(gradeSlots = {}) {
  const list = [];
  for (const grade of ['七年级', '八年级', '九年级']) {
    const gs = gradeSlots[grade] || {};
    if (gs.early) list.push({ grade, slot: 'early', periodNum: 0, label: '早自习' });
    if (gs.am) list.push({ grade, slot: 'am', periodNum: Number(gs.am), label: `上午第${gs.am}节` });
    if (gs.pm) list.push({ grade, slot: 'pm', periodNum: Number(gs.pm), label: `下午第${gs.pm}节` });
  }
  return list;
}

function isSessionSelected(gradeSlots, grade, slot, periodNum) {
  const gs = gradeSlots?.[grade];
  if (!gs) return false;
  if (slot === 'early') return Boolean(gs.early);
  if (slot === 'am') return Number(gs.am) === Number(periodNum);
  if (slot === 'pm') return Number(gs.pm) === Number(periodNum);
  return false;
}

app.post('/api/patrol/:date/voice-parse', (req, res) => {
  try {
    const dateStr = req.params.date;
    const { text, defaultSlot = '', defaultPeriodNum = 0, defaultGrade = '' } = req.body || {};
    const settings = db.getSettings();
    const schoolRoster = db.getSchoolTeacherRoster();
    const { day } = db.getPatrolDayWithEntries(dateStr);
    const gradeSlots = day.grade_slots || {};
    const activeSessions = getActiveSessionsList(gradeSlots);

    if (activeSessions.length === 0) {
      return res.status(400).json({
        error: '请先在页面上方选择今天要查的那一节课，语音速记只能填写已选择的当堂课'
      });
    }

    // Resolve default target strictly from already-selected active sessions
    const reqGrade = String(defaultGrade || '').trim();
    const reqSlot = String(defaultSlot || '').trim();
    const reqPeriodNum = Number(defaultPeriodNum || 0);
    let target = activeSessions.find(s => s.grade === reqGrade && s.slot === reqSlot && s.periodNum === reqPeriodNum)
      || activeSessions.filter(s => s.grade === reqGrade).slice(-1)[0]
      || activeSessions[activeSessions.length - 1];

    const parsed = parseVoiceText(text || '', {
      date: dateStr,
      defaultSlot: target.slot,
      defaultPeriodNum: target.periodNum,
      defaultGrade: target.grade,
      settings,
      lookupLessonFn: db.lookupLesson,
      schoolRoster
    });

    const { weekday } = parseDateParts(dateStr);
    const weekNum = getWeekNumber(dateStr, settings.termStartMonday);
    const isOddWeek = weekNum % 2 === 1;
    const lookupWeekday = weekday >= 1 && weekday <= 5 ? weekday : 1;

    const validated = [];
    for (const item of parsed) {
      if (isSessionSelected(gradeSlots, item.grade, item.slot, item.periodNum)) {
        validated.push(item);
        continue;
      }

      const gradeActive = activeSessions.filter(s => s.grade === item.grade);
      if (gradeActive.length === 0) {
        return res.status(400).json({
          error: `【${item.grade}】今日尚未选择查课节次，语音速记只能填写已选择的当堂课，请先选课再录`
        });
      }

      const spokeExplicitPeriod = /(早自习|早读|上午|下午|第\s*[1-7一二三四五六七]\s*节)/.test(item.rawSegment || '');
      if (!spokeExplicitPeriod && gradeActive.length === 1) {
        // Snap cross-grade full class code (e.g. 2503班) to that grade's single active session
        const snapped = gradeActive[0];
        const sk = slotKeyFromSlotAndPeriod(snapped.slot, snapped.periodNum);
        const lesson = resolveLessonForWeek(db.lookupLesson(item.classCode, lookupWeekday, sk), isOddWeek);
        const newTtTeacher = lesson ? lesson.teacher : '';
        validated.push({
          ...item,
          slot: snapped.slot,
          periodNum: snapped.periodNum,
          slotKey: sk,
          timetableTeacher: newTtTeacher,
          teacher: item.isSubstitute ? item.teacher : newTtTeacher,
          subject: lesson ? lesson.subject : '',
          room: lesson ? lesson.room : ''
        });
        continue;
      }

      return res.status(400).json({
        error: `【${item.grade}】未选择该节次，语音速记只能填写已选择的当堂课（当前已选：${gradeActive.map(s => s.label).join('、')}）`
      });
    }

    res.json({ items: validated, inferredGrade: target.grade, activeSession: target });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/patrol/:date/voice-commit', (req, res) => {
  try {
    const dateStr = req.params.date;
    const { items = [], recorder = '', shareToChat = false, allowAddNewTeacher = false } = req.body || {};
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: '没有可保存的语音解析记录' });
    }

    const settings = db.getSettings();
    const { day } = db.getPatrolDayWithEntries(dateStr);
    const gradeSlots = day.grade_slots || {};

    // Ensure every item targets an already-selected session (never auto-open unselected periods)
    for (const item of items) {
      const clsMeta = getClassMeta(item.classCode, settings.classes);
      const pNum = item.slot === 'early' ? 0 : Number(item.periodNum || 1);
      if (!isSessionSelected(gradeSlots, clsMeta.grade, item.slot, pNum)) {
        return res.status(400).json({
          error: `${item.classCode}班对应节次尚未选为当日巡查课，语音速记只能填写已选择的当堂课`
        });
      }
    }

    // School roster validation on every item before writing (supports 1-click add new/returning teacher)
    const validatedItems = [];
    let latestAddedSettings = null;
    let latestAddedRoster = null;
    for (const item of items) {
      const check = validateSchoolTeacherOrError(item.teacher, { allowAddNewTeacher: Boolean(allowAddNewTeacher) });
      if (!check.ok) {
        return res.status(400).json({
          error: `${item.classCode}班：${check.error}`,
          code: check.code,
          rawTeacher: check.rawTeacher
        });
      }
      if (check.addedToRoster) {
        latestAddedSettings = check.settings;
        latestAddedRoster = check.schoolTeachers;
      }
      validatedItems.push({ ...item, teacher: check.teacher });
    }
    if (latestAddedRoster) {
      broadcast({ type: 'settings_updated', settings: latestAddedSettings, schoolTeachers: latestAddedRoster });
    }

    const savedList = [];
    for (const item of validatedItems) {
      const saved = db.upsertPatrolEntry({
        date: dateStr,
        classCode: item.classCode,
        slot: item.slot,
        periodNum: item.slot === 'early' ? 0 : Number(item.periodNum || 1),
        teacher: item.teacher || '',
        content: item.content || '',
        rating: item.rating !== undefined && item.rating !== null ? String(item.rating) : (item.category === 'sleep' || item.category === 'other' ? 'B' : 'A'),
        category: item.category || 'normal',
        sleepCount: Number(item.sleepCount || 0),
        seatLocation: item.seatLocation || '',
        issueDetail: item.issueDetail || '',
        recorder
      });
      savedList.push(saved);
    }

    const payload = buildDayPayload(dateStr);
    broadcast({
      type: 'day_synced',
      ...payload,
      actor: recorder
    });

    if (shareToChat && recorder) {
      const summaryLines = savedList.map(e => {
        const pLabel = getPeriodMeta(e.slot, e.period_num).label;
        const t = e.teacher ? `(${e.teacher})` : '';
        return `${e.class_code}班 ${pLabel}${t}：${e.content || '正常'} [${e.rating || 'A'}]`;
      });
      const chatMsg = db.addChatMessage({
        date: dateStr,
        sender: recorder,
        content: `语音登记了 ${savedList.length} 条查课记录：\n${summaryLines.join('\n')}`,
        refEntry: savedList.length === 1 ? savedList[0] : null,
        msgType: 'patrol_log'
      });
      broadcast({ type: 'chat_message', date: dateStr, message: chatMsg });
    }

    res.json({ saved: savedList, ...payload });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/patrol/:date/feedback/complete', (req, res) => {
  try {
    const dateStr = req.params.date;
    const { completedBy = '', feedbackT1 = '', feedbackT2 = '' } = req.body || {};
    const day = db.completePatrolFeedback(dateStr, { completedBy, feedbackT1, feedbackT2 });

    const chatMsg = db.addChatMessage({
      date: dateStr,
      sender: completedBy || '系统',
      content: `已完成 ${dateStr} 巡堂反馈汇总任务（模板一、模板二均已归档）。`,
      msgType: 'system'
    });

    const patrolledDates = db.listPatrolledCalendarMarks();
    broadcast({ type: 'feedback_updated', date: dateStr, day, patrolledDates });
    broadcast({ type: 'chat_message', date: dateStr, message: chatMsg });

    res.json({ day, patrolledDates });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/patrol/:date/feedback/reopen', (req, res) => {
  try {
    const dateStr = req.params.date;
    const day = db.reopenPatrolFeedback(dateStr);
    const patrolledDates = db.listPatrolledCalendarMarks();
    broadcast({ type: 'feedback_updated', date: dateStr, day, patrolledDates });
    res.json({ day, patrolledDates });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/patrol/:date/export', async (req, res) => {
  try {
    const dateStr = req.params.date;
    const settings = db.getSettings();
    const { day, entries } = db.getPatrolDayWithEntries(dateStr);
    const buffer = await exportPatrolExcelBuffer(dateStr, day, entries, settings);
    const filename = encodeURIComponent(`${dateStr}_课堂巡查记载表.xlsx`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${filename}`);
    res.send(Buffer.from(buffer));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===== Timetable APIs =====

app.get('/api/timetable/full', (req, res) => {
  try {
    const activeTerm = db.getActiveTerm();
    const settings = db.getSettings();
    const grade = req.query.grade || 'all';
    const classCode = String(req.query.classCode || '').trim();
    const query = String(req.query.q || '').trim();

    let rows = db.getTimetableLessons({
      weekday: null,
      slotKey: 'all',
      grade,
      query
    });
    if (classCode) {
      rows = rows.filter(r => r.class_code === classCode);
    }

    const lessons = rows.map(l => ({
      classCode: l.class_code,
      grade: l.grade,
      classNum: l.class_num,
      weekday: l.weekday,
      slotKey: l.slot_key,
      periodNum: l.period_num,
      subject: l.subject || '',
      teacher: l.teacher || '',
      room: l.room || '',
      oddSubject: l.odd_subject || '',
      oddTeacher: l.odd_teacher || '',
      evenSubject: l.even_subject || '',
      evenTeacher: l.even_teacher || ''
    }));

    res.json({
      termId: activeTerm.id,
      termName: activeTerm.name,
      classes: settings.classes,
      schoolTeachers: db.getSchoolTeacherRoster(),
      lessons
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/timetable', (req, res) => {
  try {
    const settings = db.getSettings();
    const dateStr = req.query.date || getTodayDateStr();
    const weekNum = getWeekNumber(dateStr, settings.termStartMonday);
    const parityParam = req.query.parity;
    const isOddWeek = parityParam === 'odd' ? true : parityParam === 'even' ? false : (weekNum % 2 === 1);

    const { weekday: dateWeekday } = parseDateParts(dateStr);
    const weekday = req.query.weekday ? Number(req.query.weekday) : (dateWeekday <= 5 ? dateWeekday : 1);
    const slotKey = req.query.slotKey || 'all';
    const grade = req.query.grade || 'all';
    const query = req.query.q || '';

    const rawLessons = db.getTimetableLessons({
      weekday: req.query.weekday === 'all' ? null : weekday,
      slotKey,
      grade,
      query
    });

    const lessons = rawLessons.map(l => resolveLessonForWeek(l, isOddWeek));
    res.json({
      date: dateStr,
      weekNum,
      isOddWeek,
      weekday,
      slotKey,
      grade,
      lessons
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/timetable/cell', (req, res) => {
  try {
    const cell = req.body || {};
    if (!cell.classCode || !cell.weekday || !cell.slotKey) {
      return res.status(400).json({ error: '缺少必要字段' });
    }
    db.upsertTimetableCell(cell);
    const schoolTeachers = db.getSchoolTeacherRoster();
    broadcast({ type: 'timetable_updated', schoolTeachers });
    res.json({ ok: true, schoolTeachers });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/timetable/import', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: '请先选择要导入的 Excel (.xlsx) 课表文件' });
    }
    const settings = db.getSettings();
    const parsed = await parseTimetableExcel(req.file.buffer, settings.classes);
    if (parsed.entryCount === 0) {
      return res.status(400).json({ error: '未在表格中识别到课表数据，请确认文件为全校班级总课表格式' });
    }
    db.replaceTimetableEntries(parsed.entries, true);
    const schoolTeachers = db.getSchoolTeacherRoster();
    broadcast({ type: 'timetable_updated', schoolTeachers });
    res.json({
      ok: true,
      classCount: parsed.classCount,
      entryCount: parsed.entryCount,
      teacherCount: schoolTeachers.length,
      schoolTeachers
    });
  } catch (err) {
    res.status(500).json({ error: `课表导入失败：${err.message}` });
  }
});

// ===== Chat APIs (Text + Playable Voice Message with Auto Offline Transcription) =====

app.get('/api/chat/:date', (req, res) => {
  try {
    const messages = db.getChatMessages(req.params.date, 200);
    res.json({ messages });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/chat/:date', (req, res) => {
  try {
    const dateStr = req.params.date;
    const { sender, content, refEntry = null, msgType = 'text' } = req.body || {};
    if (!sender || !content || !String(content).trim()) {
      return res.status(400).json({ error: '消息内容不能为空' });
    }
    const message = db.addChatMessage({
      date: dateStr,
      sender: String(sender).trim(),
      content: String(content).trim(),
      refEntry,
      msgType
    });
    broadcast({ type: 'chat_message', date: dateStr, message });
    res.json({ message });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/chat/:date/voice', upload.single('audio'), (req, res) => {
  try {
    const dateStr = req.params.date;
    const sender = String(req.body?.sender || '').trim();
    if (!sender) return res.status(400).json({ error: '请先选择发言老师' });
    if (!req.file || !req.file.buffer) return res.status(400).json({ error: '未收到录音文件' });

    const fname = `v_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.wav`;
    fs.writeFileSync(path.join(VOICES_DIR, fname), req.file.buffer);
    const audioUrl = `/voices/${fname}`;

    let transcript = '';
    let durationSec = 0;
    try {
      const asrRes = asr.transcribeWavBuffer(req.file.buffer);
      transcript = asrRes.text || '';
      durationSec = asrRes.durationSec || 0;
    } catch (e) {
      console.warn('[Chat Voice] ASR warning:', e.message);
    }

    const message = db.addChatMessage({
      date: dateStr,
      sender,
      content: transcript || '（语音消息）',
      msgType: 'voice',
      audioUrl,
      audioDuration: durationSec
    });

    broadcast({ type: 'chat_message', date: dateStr, message });
    res.json({ message, transcript, durationSec });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===== Settings APIs =====

app.get('/api/settings', (req, res) => {
  res.json({ settings: db.getSettings() });
});

app.put('/api/settings', (req, res) => {
  try {
    const updated = db.updateSettings(req.body || {});
    const today = getTodayDateStr();
    const todayPayload = buildDayPayload(today);
    const schoolTeachers = db.getSchoolTeacherRoster();
    broadcast({ type: 'settings_updated', settings: updated, todayPayload, schoolTeachers });
    res.json({ settings: updated, todayPayload, schoolTeachers });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Auto-rollover daily blank table watcher (checks every 60s)
let lastKnownDate = getTodayDateStr();
setInterval(() => {
  const nowDate = getTodayDateStr();
  if (nowDate !== lastKnownDate) {
    lastKnownDate = nowDate;
    db.ensurePatrolDay(nowDate, true);
    console.log(`[AUTO] 新的一天已到来，已自动生成 ${nowDate} 空白巡堂记录表`);
    broadcast({ type: 'new_day_ready', date: nowDate });
  }
}, 60 * 1000);

function startHttpsServer(portToTry = BASE_HTTPS_PORT, maxPort = BASE_HTTPS_PORT + 5) {
  if (DISABLE_LOCAL_HTTPS) {
    activeHttpsPort = null;
    httpsInitError = null;
    return Promise.resolve();
  }
  return new Promise(async resolve => {
    try {
      const creds = await getOrCreateLocalCert();
      const tryListen = port => {
        httpsServer = https.createServer(creds, app);
        attachWsUpgrade(httpsServer);
        httpsServer.once('error', err => {
          if (err.code === 'EADDRINUSE' && port < maxPort) {
            tryListen(port + 1);
            return;
          }
          console.warn(`[HTTPS] 语音 HTTPS 端口 ${port} 启动失败：${err.message}`);
          activeHttpsPort = null;
          httpsInitError = `HTTPS 端口 ${port} 启动失败：${err.message}`;
          resolve();
        });
        httpsServer.listen(port, HOST, () => {
          activeHttpsPort = port;
          httpsInitError = null;
          resolve();
        });
      };
      tryListen(portToTry);
    } catch (err) {
      console.warn(`[HTTPS] 本地语音证书初始化失败：${err.message}`);
      activeHttpsPort = null;
      httpsInitError = `本地语音证书初始化失败：${err.message}`;
      resolve();
    }
  });
}

function startAsrAutoWarmupWatcher() {
  const attempt = () => {
    const st = asr.tryWarmup();
    if (st.ready && warmupTimer) {
      clearInterval(warmupTimer);
      warmupTimer = null;
    }
  };
  let warmupTimer = setInterval(attempt, 15 * 1000);
  if (typeof warmupTimer.unref === 'function') warmupTimer.unref();
  setTimeout(attempt, 300);
}

function listenWithFallback(portToTry, maxPort, retriedBase = false) {
  activePort = portToTry;
  const onError = err => {
    if (err.code === 'EADDRINUSE') {
      if (portToTry === BASE_PORT && !retriedBase) {
        console.log(`[提示] 端口 ${portToTry} 正在释放，1 秒后重试...`);
        setTimeout(() => listenWithFallback(portToTry, maxPort, true), 1000);
        return;
      }
      if (portToTry < maxPort) {
        console.log(`[提示] 端口 ${portToTry} 已被占用，自动切换到端口 ${portToTry + 1}...`);
        listenWithFallback(portToTry + 1, maxPort, true);
        return;
      }
    }
    console.error('[错误] 服务启动失败：', err.message);
    process.exit(1);
  };
  httpServer.once('error', onError);
  httpServer.listen(portToTry, HOST, async () => {
    httpServer.removeListener('error', onError);
    await startHttpsServer();
    const ips = getLanIps();
    const localUrl = `http://localhost:${activePort}`;
    console.log('\n======================================================');
    console.log('  株洲市二中莲花中学 · 课堂巡查协作平台 已启动！');
    console.log('======================================================');
    console.log(`  本机访问：${localUrl}`);
    if (ips.length > 0) {
      ips.forEach(item => {
        console.log(`  局域网访问 (${item.iface})：${item.url}`);
        if (item.httpsUrl) {
          console.log(`  局域网语音版 HTTPS (${item.iface})：${item.httpsUrl}  ← 长按悬浮语音请用此地址`);
        }
      });
    }
    console.log('  提示：请【最小化】此黑色窗口（不要点右上角 × 关闭），关闭窗口网页会停止运行！');
    console.log('======================================================\n');

    // Warm up offline Chinese ASR model in background (and auto-detect when start.js finishes downloading)
    startAsrAutoWarmupWatcher();

    if (process.env.AUTO_OPEN === '1' && process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', localUrl], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      }).unref();
    }
  });
}

// Start server
(async () => {
  try {
    await db.initDatabase();
    listenWithFallback(BASE_PORT, BASE_PORT + 10);
  } catch (err) {
    console.error('[错误] 数据库初始化失败：', err);
    process.exit(1);
  }
})();
