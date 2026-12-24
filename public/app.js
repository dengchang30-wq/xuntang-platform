(() => {
  'use strict';

  const WEEKDAY_NAMES = ['', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日'];
  const WEEKDAY_SHORT = ['', '一', '二', '三', '四', '五', '六', '日'];
  const SLOT_LABELS = { early: '早自习', am: '上午', pm: '下午' };

  const state = {
    today: '',
    currentDate: '',
    weekNum: 1,
    isOddWeek: true,
    settings: null,
    terms: [],
    activeTerm: null,
    updateConfig: null,
    schoolTeachers: [],
    asr: null,
    currentUser: localStorage.getItem('xuntang_current_teacher') || '',
    online: [],
    network: null,
    dayInfo: null,
    entries: [],
    feedback: null,
    history: [],
    chatMessages: [],
    unreadChat: 0,
    activeTab: 'patrol',
    activeGrade: '七年级',
    mobileSlot: 'early',
    voicePreviewItems: [],
    ttFilter: {
      weekday: 1,
      slotKey: 'am1',
      grade: '七年级',
      parity: 'auto',
      q: ''
    },
    ws: null,
    patrolRecorder: null,
    chatRecorder: null
  };

  // ==================== PURE-JS 16kHz PCM WAV RECORDER ====================
  class WavRecorder {
    constructor() {
      this.stream = null;
      this.ctx = null;
      this.source = null;
      this.processor = null;
      this.chunks = [];
      this.sampleRate = 16000;
      this.startedAt = 0;
      this.timer = null;
      this.recording = false;
    }

    async start(onTick) {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        const err = new Error('NO_MEDIA_DEVICES');
        err.code = 'NO_MEDIA_DEVICES';
        throw err;
      }
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();
      this.sampleRate = this.ctx.sampleRate;
      this.source = this.ctx.createMediaStreamSource(this.stream);
      this.processor = this.ctx.createScriptProcessor(4096, 1, 1);
      this.chunks = [];

      this.processor.onaudioprocess = ev => {
        if (!this.recording) return;
        const input = ev.inputBuffer.getChannelData(0);
        this.chunks.push(new Float32Array(input));
      };

      this.source.connect(this.processor);
      this.processor.connect(this.ctx.destination);
      this.recording = true;
      this.startedAt = Date.now();

      if (onTick) {
        onTick(0);
        this.timer = setInterval(() => {
          const sec = Math.floor((Date.now() - this.startedAt) / 1000);
          onTick(sec);
        }, 300);
      }
    }

    stop() {
      this.recording = false;
      if (this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
      if (this.processor) {
        this.processor.disconnect();
        this.processor.onaudioprocess = null;
      }
      if (this.source) this.source.disconnect();
      if (this.stream) {
        this.stream.getTracks().forEach(t => t.stop());
      }
      if (this.ctx) {
        this.ctx.close().catch(() => {});
      }

      const totalLen = this.chunks.reduce((sum, c) => sum + c.length, 0);
      const merged = new Float32Array(totalLen);
      let offset = 0;
      for (const c of this.chunks) {
        merged.set(c, offset);
        offset += c.length;
      }

      const samples16k = downsampleFloat32(merged, this.sampleRate, 16000);
      const wavBlob = encodeWav16k(samples16k, 16000);
      const durationSec = Number((samples16k.length / 16000).toFixed(1));
      return { blob: wavBlob, durationSec };
    }
  }

  function downsampleFloat32(buffer, srcRate, dstRate) {
    if (srcRate === dstRate || srcRate <= 0) return buffer;
    const ratio = srcRate / dstRate;
    const newLen = Math.max(1, Math.round(buffer.length / ratio));
    const result = new Float32Array(newLen);
    for (let i = 0; i < newLen; i++) {
      const idx = i * ratio;
      const i0 = Math.floor(idx);
      const i1 = Math.min(buffer.length - 1, i0 + 1);
      const frac = idx - i0;
      result[i] = buffer[i0] * (1 - frac) + buffer[i1] * frac;
    }
    return result;
  }

  function encodeWav16k(samples, sampleRate) {
    const dataSize = samples.length * 2;
    const buf = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buf);
    const writeStr = (off, s) => {
      for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // Mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, dataSize, true);

    let pos = 44;
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(pos, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      pos += 2;
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  // ==================== HELPERS ====================
  const $ = sel => document.querySelector(sel);
  const $$ = sel => Array.from(document.querySelectorAll(sel));

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toast(msg, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    $('#toastContainer').appendChild(el);
    setTimeout(() => el.remove(), 3400);
  }

  async function api(url, options = {}) {
    const opts = { ...options };
    if (opts.body && !(opts.body instanceof FormData) && typeof opts.body !== 'string') {
      opts.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
    return data;
  }

  function parseDateWeekday(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const wd = dt.getDay();
    return wd === 0 ? 7 : wd;
  }

  function shiftDate(dateStr, deltaDays) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d + deltaDays);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  }

  function formatTimeHHMM(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function copyTextSafe(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopy(text));
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  function periodLabelFromSlot(slot, pNum) {
    if (slot === 'early' || !pNum) return '早自习';
    const cn = ['', '一', '二', '三', '四', '五', '六', '七'][Number(pNum)] || pNum;
    return slot === 'pm' ? `下午第${cn}节` : `上午第${cn}节`;
  }

  function slotKeyFrom(slot, pNum) {
    if (slot === 'early' || !pNum) return 'early';
    const n = Number(pNum);
    if (n >= 1 && n <= 4) return `am${n}`;
    return `pm${Math.max(1, n - 4)}`;
  }

  function isMobileView() {
    return window.innerWidth <= 768;
  }

  function getActualPatrollersText() {
    const actual = state.dayInfo?.actual_patrollers || [];
    if (actual.length > 0) return actual.join('、');
    return '';
  }

  function getScheduledTeacherText() {
    const wd = parseDateWeekday(state.currentDate);
    return state.settings?.dutySchedule?.[String(wd)] || state.dayInfo?.scheduled_teacher || state.dayInfo?.duty_teacher || '未排班';
  }

  function showMicSecurityTip() {
    const tipEl = $('#micHttpsTip');
    const httpsUrl = state.network?.primaryHttpsUrl;
    if (httpsUrl) {
      tipEl.innerHTML = `
        <span>当前为普通 HTTP 局域网地址，手机浏览器会拦截麦克风。请切换到 HTTPS 语音专用地址，或直接点输入框用手机输入法语音键。</span>
        <a class="btn-chip" href="${escapeHtml(httpsUrl)}">切换 HTTPS 语音版</a>
      `;
    } else {
      tipEl.innerHTML = `<span>浏览器未授权麦克风（请在地址栏允许麦克风权限，或直接使用手机键盘自带语音按钮）。</span>`;
    }
    tipEl.classList.remove('hidden');
  }

  // ==================== WEBSOCKET REALTIME ====================
  function connectWebSocket() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    state.ws = ws;

    ws.onopen = () => {
      if (state.currentUser) {
        ws.send(JSON.stringify({ type: 'identify', teacher: state.currentUser, device: isMobileView() ? 'mobile' : 'desktop' }));
      }
    };

    ws.onmessage = ev => {
      try {
        handleWsMessage(JSON.parse(ev.data));
      } catch {
        // ignore
      }
    };

    ws.onclose = () => {
      setTimeout(connectWebSocket, 2500);
    };
  }

  function notifyIdentityToWs() {
    if (state.ws && state.ws.readyState === 1 && state.currentUser) {
      state.ws.send(JSON.stringify({ type: 'identify', teacher: state.currentUser, device: isMobileView() ? 'mobile' : 'desktop' }));
    }
  }

  function applyDayPayload(payload, flashClassCode = null) {
    state.dayInfo = payload.day;
    state.weekNum = payload.weekNum;
    state.isOddWeek = payload.isOddWeek;
    state.entries = payload.entries || [];
    state.feedback = payload.feedback;
    renderTopbarMeta();
    renderPatrolView(flashClassCode);
    renderFeedbackView();
  }

  function handleWsMessage(msg) {
    if (msg.type === 'presence') {
      state.online = msg.online || [];
      renderPresence();
    } else if (msg.type === 'day_synced' && msg.date === state.currentDate) {
      applyDayPayload(msg, msg.flashClassCode || null);
      if (msg.actor && msg.actor !== state.currentUser) {
        toast(`${msg.actor} 更新了今日巡堂记录`);
      }
    } else if (msg.type === 'feedback_updated' && msg.date === state.currentDate) {
      state.dayInfo = msg.day;
      renderFeedbackView();
      loadHistory();
    } else if (msg.type === 'chat_message' && msg.date === state.currentDate) {
      if (!state.chatMessages.some(m => m.id === msg.message.id)) {
        state.chatMessages.push(msg.message);
        renderChatMessages();
        if (state.activeTab !== 'chat' && msg.message.sender !== state.currentUser) {
          state.unreadChat++;
          renderUnreadBadge();
          toast(`${msg.message.sender}: ${msg.message.content.slice(0, 28)}`);
        }
      }
    } else if (msg.type === 'settings_updated') {
      state.settings = msg.settings;
      if (msg.schoolTeachers) {
        state.schoolTeachers = msg.schoolTeachers;
        renderSchoolTeacherDatalist();
      }
      if (msg.todayPayload && msg.todayPayload.date === state.currentDate) {
        applyDayPayload(msg.todayPayload);
      } else {
        renderTopbarMeta();
      }
      renderSettingsForm();
      loadHistory();
    } else if (msg.type === 'term_switched') {
      state.activeTerm = msg.activeTerm;
      state.terms = msg.terms || state.terms;
      state.settings = msg.settings || state.settings;
      if (msg.schoolTeachers) {
        state.schoolTeachers = msg.schoolTeachers;
        renderSchoolTeacherDatalist();
      }
      renderTermControls();
      renderGradeTabLabels();
      renderSettingsForm();
      loadDay(state.currentDate);
      loadHistory();
      toast(`已切换到学期：${msg.activeTerm?.name || ''}`, 'success');
    } else if (msg.type === 'system_updating') {
      toast(`正在同步最新代码 v${msg.version} 并自动重启，2 秒后自动刷新...`, 'success');
      setTimeout(() => location.reload(), 2500);
    } else if (msg.type === 'timetable_updated') {
      if (msg.schoolTeachers) {
        state.schoolTeachers = msg.schoolTeachers;
        renderSchoolTeacherDatalist();
      } else {
        api('/api/teachers/roster').then(r => {
          state.schoolTeachers = r.teachers || [];
          renderSchoolTeacherDatalist();
        }).catch(() => {});
      }
      if (state.activeTab === 'timetable') loadTimetable();
      toast('课表与本校教师名单已更新', 'success');
    } else if (msg.type === 'new_day_ready') {
      state.today = msg.date;
      toast(`新的一天（${msg.date}）空白巡堂表已自动生成！`, 'success');
      loadHistory();
    }
  }

  function renderSchoolTeacherDatalist() {
    const dl = $('#schoolTeacherRosterList');
    if (!dl) return;
    dl.innerHTML = (state.schoolTeachers || []).map(name => `<option value="${escapeHtml(name)}"></option>`).join('');
  }

  function renderGradeTabLabels() {
    const gc = state.settings?.gradesConfig || [];
    $$('#patrolGradeTabs .grade-tab').forEach(btn => {
      const g = btn.dataset.grade;
      const cfg = gc.find(x => x.grade === g);
      if (cfg) {
        const endNum = String(cfg.count).padStart(2, '0');
        btn.textContent = `${g} (${cfg.prefix}01-${cfg.prefix}${endNum})`;
      }
    });
  }

  function renderTermControls() {
    const sel = $('#termSelect');
    if (sel && state.terms.length) {
      sel.innerHTML = state.terms.map(t =>
        `<option value="${escapeHtml(t.id)}" ${t.isActive ? 'selected' : ''}>${escapeHtml(t.name)}${t.isActive ? ' (当前)' : ''}</option>`
      ).join('');
    }
    const listBox = $('#termsListBox');
    if (listBox) {
      listBox.innerHTML = state.terms.map(t => {
        const prefixHint = (t.gradesConfig || []).map(g => `${g.grade.slice(0, 1)}${g.prefix}届(${g.count}班)`).join(' · ');
        return `
          <div class="term-item ${t.isActive ? 'active-term' : ''}">
            <div>
              <div class="term-item-title">${escapeHtml(t.name)} ${t.isActive ? '<span class="badge-dot done">当前学期</span>' : ''}</div>
              <div class="term-item-meta">开学周一：${escapeHtml(t.termStartMonday)} · ${escapeHtml(prefixHint)} · 课表:${t.timetableClassCount || 0}班 · 已巡:${t.patrolDayCount || 0}天</div>
            </div>
            <div style="display:flex;gap:6px">
              ${!t.isActive ? `<button type="button" class="btn-outline btn-sm btn-switch-term" data-term-id="${escapeHtml(t.id)}">切换到此学期</button>` : ''}
            </div>
          </div>
        `;
      }).join('');
    }
    if ($('#appVersionBadge') && state.updateConfig) {
      $('#appVersionBadge').textContent = `v${state.updateConfig.currentVersion || '1.0.0'}`;
    }
  }

  // ==================== BOOTSTRAP & LOADERS ====================
  async function init() {
    bindEvents();
    try {
      const boot = await api('/api/bootstrap');
      state.today = boot.today;
      state.currentDate = boot.today;
      state.weekNum = boot.weekNum;
      state.isOddWeek = boot.isOddWeek;
      state.settings = boot.settings;
      state.terms = boot.terms || [];
      state.activeTerm = boot.activeTerm || null;
      state.updateConfig = boot.updateConfig || null;
      state.schoolTeachers = boot.schoolTeachers || [];
      renderSchoolTeacherDatalist();
      renderTermControls();
      renderGradeTabLabels();
      state.asr = boot.asr;
      state.online = boot.online || [];
      state.network = boot.network;
      state.history = boot.history || [];

      $('#datePicker').value = state.currentDate;
      $('#schoolTitle').textContent = `${state.settings.schoolName} · 课堂巡查协作平台`;

      if (state.asr && !state.asr.modelExists) {
        $('#asrStatusPill').textContent = '语音模型未加载';
        $('#asrStatusPill').classList.remove('done');
      }

      const cp = boot.currentPeriod;
      if (cp) {
        const val = `${cp.slot}:${cp.periodNum}`;
        $('#voiceDefaultPeriod').value = val;
        state.mobileSlot = cp.slot;
        state.ttFilter.slotKey = cp.slotKey;
      }
      state.ttFilter.weekday = boot.weekday <= 5 ? boot.weekday : 1;

      renderCurrentUserPill();
      renderPresence();
      renderSettingsForm();
      renderHistory();
      await loadDay(state.currentDate);
      connectWebSocket();

      if (!state.currentUser || !state.settings.teachers.includes(state.currentUser)) {
        openUserModal();
      }

      // Silently check for newer code updates in background (no VPN) so running PCs see a 1-click update bar
      if (state.updateConfig?.repo) {
        setTimeout(() => silentCheckUpdateBanner(), 1800);
      }
    } catch (err) {
      toast(`初始化失败：${err.message}`, 'error');
    }
  }

  async function silentCheckUpdateBanner() {
    try {
      const info = await api('/api/updater/check');
      if (!info.hasUpdate) return;
      if ($('#autoUpdateBanner')) return;
      const bar = document.createElement('div');
      bar.id = 'autoUpdateBanner';
      bar.style.cssText = 'background:#167956;color:#fff;padding:8px 16px;font-size:13px;display:flex;align-items:center;justify-content:center;gap:12px;flex-wrap:wrap;';
      bar.innerHTML = `
        <span>✨ 检测到新版本 <strong>v${escapeHtml(info.latestVersion)}</strong>：${escapeHtml(info.releaseNotes || '功能已更新')}</span>
        <button type="button" id="btnBannerSyncNow" style="background:#fff;color:#167956;border:none;border-radius:6px;padding:4px 12px;font-weight:700;cursor:pointer;font-size:12.5px">立即 2 秒同步并刷新</button>
      `;
      document.body.prepend(bar);
      $('#btnBannerSyncNow').addEventListener('click', async () => {
        const b = $('#btnBannerSyncNow');
        b.disabled = true;
        b.textContent = '同步中...';
        try {
          const res = await api('/api/updater/apply', { method: 'POST' });
          toast(`已同步到 v${res.version}，正在自动刷新...`, 'success');
          setTimeout(() => location.reload(), 2200);
        } catch (e) {
          toast(e.message, 'error');
          b.disabled = false;
          b.textContent = '重试同步';
        }
      });
    } catch {
      // Offline — ignore silently
    }
  }

  async function loadDay(dateStr) {
    state.currentDate = dateStr;
    $('#datePicker').value = dateStr;

    const [patrolData, chatData] = await Promise.all([
      api(`/api/patrol/${dateStr}`),
      api(`/api/chat/${dateStr}`)
    ]);

    state.chatMessages = chatData.messages || [];
    const wd = parseDateWeekday(dateStr);
    if (wd >= 1 && wd <= 5) {
      state.ttFilter.weekday = wd;
    }

    applyDayPayload(patrolData);
    renderChatMessages();
    renderHistory();
    if (state.activeTab === 'timetable') {
      loadTimetable();
    }
  }

  async function loadHistory() {
    try {
      const data = await api('/api/history?limit=20');
      state.history = data.days || [];
      renderHistory();
    } catch {
      // ignore
    }
  }

  // ==================== RENDERING: HEADER & PRESENCE ====================
  function renderTopbarMeta() {
    const wd = parseDateWeekday(state.currentDate);
    const parity = state.isOddWeek ? '单周' : '双周';
    const actual = getActualPatrollersText();
    const scheduled = getScheduledTeacherText();

    if (actual) {
      $('#dateMetaLine').textContent = `${state.currentDate} ${WEEKDAY_NAMES[wd]} · 第 ${state.weekNum} 周（${parity}）· 实际巡课：${actual}（排班：${scheduled}）`;
      $('#kpiPatrollerLabel').textContent = '当日巡课（实巡自动识别）';
      $('#kpiDutyTeacher').innerHTML = `${escapeHtml(actual)}<span class="kpi-sub-hint">排班:${escapeHtml(scheduled)}</span>`;
    } else {
      $('#dateMetaLine').textContent = `${state.currentDate} ${WEEKDAY_NAMES[wd]} · 第 ${state.weekNum} 周（${parity}）· 待巡查（排班参考：${scheduled}）`;
      $('#kpiPatrollerLabel').textContent = '当日巡课（待登记识别）';
      $('#kpiDutyTeacher').innerHTML = `待巡查<span class="kpi-sub-hint">排班:${escapeHtml(scheduled)}</span>`;
    }
  }

  function renderCurrentUserPill() {
    const name = state.currentUser || '选老师';
    $('#currentUserName').textContent = name;
    $('#currentUserAvatar').textContent = state.currentUser ? state.currentUser.slice(-1) : '?';
  }

  function renderPresence() {
    if (!state.settings) return;
    const onlineSet = new Set(state.online.map(o => o.name));
    $('#presenceStrip').innerHTML = state.settings.teachers.map(t => {
      const isOn = onlineSet.has(t);
      return `<span title="${t}${isOn ? '（在线）' : '（离线）'}"><i class="presence-dot ${isOn ? '' : 'offline'}"></i> ${escapeHtml(t)}</span>`;
    }).join('');

    const onlineNames = state.settings.teachers.filter(t => onlineSet.has(t));
    $('#chatOnlineSummary').textContent = onlineNames.length > 0
      ? `当前在线（${onlineNames.length}/4）：${onlineNames.join('、')}`
      : '四位巡堂老师实时协作频道';
  }

  function renderUnreadBadge() {
    const badges = [$('#desktopUnreadBadge'), $('#mobileUnreadBadge')];
    for (const b of badges) {
      if (state.unreadChat > 0) {
        b.textContent = state.unreadChat > 99 ? '99+' : String(state.unreadChat);
        b.classList.remove('hidden');
      } else {
        b.classList.add('hidden');
      }
    }
  }

  // ==================== RENDERING: PATROL SHEET ====================
  function renderGradeSlotSelectorBar(grade) {
    const gs = state.dayInfo?.grade_slots?.[grade] || { early: false, am: null, pm: null };
    return `
      <div class="grade-slot-bar" data-grade="${grade}">
        <div class="grade-slot-group">
          <span class="grade-slot-label">${grade} · 早自习</span>
          <button type="button" class="gslot-btn ${!gs.early ? 'active' : ''}" data-grade="${grade}" data-slot="early" data-period="0">未巡</button>
          <button type="button" class="gslot-btn ${gs.early ? 'active' : ''}" data-grade="${grade}" data-slot="early" data-period="1">✓ 巡早自习</button>
        </div>
        <div class="grade-slot-group">
          <span class="grade-slot-label">上午</span>
          <button type="button" class="gslot-btn ${!gs.am ? 'active' : ''}" data-grade="${grade}" data-slot="am" data-period="0">未巡</button>
          ${[1, 2, 3, 4].map(n => `
            <button type="button" class="gslot-btn ${gs.am === n ? 'active' : ''}" data-grade="${grade}" data-slot="am" data-period="${n}">第${n}节</button>
          `).join('')}
        </div>
        <div class="grade-slot-group">
          <span class="grade-slot-label">下午</span>
          <button type="button" class="gslot-btn ${!gs.pm ? 'active' : ''}" data-grade="${grade}" data-slot="pm" data-period="0">未巡</button>
          ${[5, 6, 7].map(n => `
            <button type="button" class="gslot-btn ${gs.pm === n ? 'active' : ''}" data-grade="${grade}" data-slot="pm" data-period="${n}">第${n}节</button>
          `).join('')}
        </div>
      </div>
    `;
  }

  function renderPatrolView(flashClassCode = null) {
    const stats = state.feedback?.stats || { totalLogged: 0, praiseCount: 0, sleepClassCount: 0, sleepStudentCount: 0, otherCount: 0 };
    $('#kpiTotalLogged').textContent = String(stats.totalLogged);
    $('#kpiPraise').textContent = String(stats.praiseCount);
    $('#kpiSleep').textContent = `${stats.sleepClassCount}班 / ${stats.sleepStudentCount}人`;
    $('#kpiOther').textContent = String(stats.otherCount);

    $$('#mobileSlotTabs .slot-pill').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.slot === state.mobileSlot);
    });

    const entryMap = new Map();
    for (const e of state.entries) {
      entryMap.set(`${e.class_code}:${e.slot}`, e);
    }

    const gradesToShow = state.activeGrade === 'all' ? ['七年级', '八年级', '九年级'] : [state.activeGrade];
    const container = $('#patrolTableContainer');

    if (isMobileView()) {
      container.innerHTML = gradesToShow.map(g => renderGradeSlotSelectorBar(g) + renderMobilePatrolCards([g], entryMap)).join('');
    } else {
      container.innerHTML = renderDesktopPatrolTables(gradesToShow, entryMap, flashClassCode);
    }
  }

  function renderDesktopPatrolTables(grades, entryMap, flashClassCode) {
    const [y, m, d] = state.currentDate.split('-').map(Number);
    const wdChar = WEEKDAY_SHORT[parseDateWeekday(state.currentDate)] || '';
    const actualAll = getActualPatrollersText();

    return grades.map(grade => {
      const classes = state.settings.classes.filter(c => c.grade === grade);
      const gradeRecorders = [...new Set(
        state.entries.filter(e => classes.some(c => c.classCode === e.class_code) && e.recorder).map(e => e.recorder)
      )];
      const recText = gradeRecorders.join('、') || actualAll || '待巡查';

      const teacherCellHtml = (clsCode, slot, e) => {
        const subTag = Number(e.is_substitute) === 1 ? '<span class="sub-tag" title="已换课/代课">调</span>' : '';
        const catCls = e.category === 'praise' ? 'cat-praise' : e.category === 'sleep' ? 'cat-sleep' : e.category === 'other' ? 'cat-other' : '';
        return `<td class="teacher-cell ${catCls}" data-class="${clsCode}" data-slot="${slot}" data-period="${e.period_num || 0}" data-teacher="${escapeHtml(e.teacher || '')}" title="点击修改换课/代课教师">${escapeHtml(e.teacher)}${subTag}</td>`;
      };

      const rowsHtml = classes.map(cls => {
        const early = entryMap.get(`${cls.classCode}:early`) || {};
        const am = entryMap.get(`${cls.classCode}:am`) || {};
        const pm = entryMap.get(`${cls.classCode}:pm`) || {};

        const catCls = e => e.category === 'praise' ? 'cat-praise' : e.category === 'sleep' ? 'cat-sleep' : e.category === 'other' ? 'cat-other' : '';
        const ratingHtml = r => r ? `<span class="rating-badge rating-${escapeHtml(r)}">${escapeHtml(r)}</span>` : '';
        const flashCls = flashClassCode === cls.classCode ? 'flash-row' : '';

        return `
          <tr class="${flashCls}" data-class="${cls.classCode}">
            <td class="col-class" title="${escapeHtml(cls.displayName)}">${cls.classCode}</td>

            ${teacherCellHtml(cls.classCode, 'early', early)}
            <td class="slot-cell cell-content ${catCls(early)}" data-class="${cls.classCode}" data-slot="early">${escapeHtml(early.content)}</td>
            <td class="slot-cell ${catCls(early)}" data-class="${cls.classCode}" data-slot="early">${ratingHtml(early.rating)}</td>

            <td class="slot-cell ${catCls(am)}" data-class="${cls.classCode}" data-slot="am">${am.period_num || ''}</td>
            ${teacherCellHtml(cls.classCode, 'am', am)}
            <td class="slot-cell cell-content ${catCls(am)}" data-class="${cls.classCode}" data-slot="am">${escapeHtml(am.content)}</td>
            <td class="slot-cell ${catCls(am)}" data-class="${cls.classCode}" data-slot="am">${ratingHtml(am.rating)}</td>

            <td class="slot-cell ${catCls(pm)}" data-class="${cls.classCode}" data-slot="pm">${pm.period_num || ''}</td>
            ${teacherCellHtml(cls.classCode, 'pm', pm)}
            <td class="slot-cell cell-content ${catCls(pm)}" data-class="${cls.classCode}" data-slot="pm">${escapeHtml(pm.content)}</td>
            <td class="slot-cell ${catCls(pm)}" data-class="${cls.classCode}" data-slot="pm">${ratingHtml(pm.rating)}</td>
          </tr>
        `;
      }).join('');

      return `
        ${renderGradeSlotSelectorBar(grade)}
        <div class="patrol-section-head">
          <h3>课堂巡查记载表（${grade}）</h3>
          <div class="patrol-section-meta">
            <span>第 ${state.weekNum} 周</span>
            <span>${y} 年 ${m} 月 ${d} 日</span>
            <span>星期 ${wdChar}</span>
            <span>巡查记载：${escapeHtml(recText)}</span>
          </div>
        </div>
        <div class="table-scroll">
          <table class="patrol-table">
            <thead>
              <tr>
                <th rowspan="2">班级</th>
                <th colspan="3">早自习</th>
                <th colspan="4">上午</th>
                <th colspan="4">下午</th>
              </tr>
              <tr>
                <th>教师（点名可换课）</th><th>课堂情况记载</th><th>等第</th>
                <th>节次</th><th>教师（点名可换课）</th><th>课堂情况记载</th><th>等第</th>
                <th>节次</th><th>教师（点名可换课）</th><th>课堂情况记载</th><th>等第</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      `;
    }).join('');
  }

  function renderMobilePatrolCards(grades, entryMap) {
    const classes = state.settings.classes.filter(c => grades.includes(c.grade));

    if (state.mobileSlot === 'logged') {
      const flagged = state.entries.filter(e =>
        classes.some(c => c.classCode === e.class_code) && (e.category !== 'normal' || (e.content || '').trim())
      );
      if (flagged.length === 0) {
        return `<div class="chat-empty" style="padding:20px 0">暂无问题或表扬记录（未登记问题的班级在选中节次后已自动标记为 A）</div>`;
      }
      return `<div class="mobile-patrol-list" style="margin-top:8px">${flagged.map(e => {
        const catCls = e.category === 'praise' ? 'cat-praise' : e.category === 'sleep' ? 'cat-sleep' : e.category === 'other' ? 'cat-other' : '';
        return `
          <div class="m-patrol-card ${catCls}" data-class="${e.class_code}" data-slot="${e.slot}">
            <div class="m-patrol-main">
              <div class="m-patrol-head">
                <span class="m-class-code">${e.class_code}班</span>
                <span class="m-teacher">${periodLabelFromSlot(e.slot, e.period_num)}</span>
                ${e.teacher ? `<span class="m-teacher m-teacher-edit" data-class="${e.class_code}" data-slot="${e.slot}" data-period="${e.period_num || 0}" data-teacher="${escapeHtml(e.teacher)}">${escapeHtml(e.teacher)}${Number(e.is_substitute) === 1 ? ' [调]' : ''}</span>` : ''}
              </div>
              <div class="m-content">${escapeHtml(e.content || '正常上课')}${e.recorder ? ` · 记:${escapeHtml(e.recorder)}` : ''}</div>
            </div>
            <div>${e.rating ? `<span class="rating-badge rating-${escapeHtml(e.rating)}">${escapeHtml(e.rating)}</span>` : ''}</div>
          </div>
        `;
      }).join('')}</div>`;
    }

    const slot = state.mobileSlot;
    return `<div class="mobile-patrol-list" style="margin-top:8px">${classes.map(cls => {
      const e = entryMap.get(`${cls.classCode}:${slot}`) || {};
      const catCls = e.category === 'praise' ? 'cat-praise' : e.category === 'sleep' ? 'cat-sleep' : e.category === 'other' ? 'cat-other' : '';
      const pText = slot === 'early' ? '早自习' : (e.period_num ? `第${e.period_num}节` : SLOT_LABELS[slot]);
      return `
        <div class="m-patrol-card ${catCls}" data-class="${cls.classCode}" data-slot="${slot}">
          <div class="m-patrol-main">
            <div class="m-patrol-head">
              <span class="m-class-code">${cls.classCode}班</span>
              <span class="m-teacher">${pText}</span>
              ${e.teacher
                ? `<span class="m-teacher m-teacher-edit" data-class="${cls.classCode}" data-slot="${slot}" data-period="${e.period_num || 0}" data-teacher="${escapeHtml(e.teacher)}">${escapeHtml(e.teacher)}${Number(e.is_substitute) === 1 ? ' [调]' : ''} ✎</span>`
                : '<span class="m-teacher" style="opacity:.6">请先在上方选节次</span>'}
            </div>
            ${e.content ? `<div class="m-content">${escapeHtml(e.content)}</div>` : ''}
          </div>
          <div>${e.rating ? `<span class="rating-badge rating-${escapeHtml(e.rating)}">${escapeHtml(e.rating)}</span>` : '<span style="color:#94a3b8;font-size:16px">›</span>'}</div>
        </div>
      `;
    }).join('')}</div>`;
  }

  // ==================== OFFLINE VOICE RECORDING (PATROL + CHAT) ====================
  async function togglePatrolVoiceRecording() {
    if (!ensureUserSelected()) return;
    const btn = $('#btnBrowserMic');
    const label = $('#micBtnLabel');

    // Stop and transcribe
    if (state.patrolRecorder && state.patrolRecorder.recording) {
      btn.classList.remove('recording');
      label.textContent = '离线识别中...';
      btn.disabled = true;
      try {
        const { blob } = state.patrolRecorder.stop();
        state.patrolRecorder = null;
        const fd = new FormData();
        fd.append('audio', blob, 'patrol.wav');
        const res = await api('/api/asr', { method: 'POST', body: fd });
        if (res.text) {
          const ta = $('#voiceInput');
          ta.value = ta.value ? `${ta.value}\n${res.text}` : res.text;
          toast(`识别成功（${res.elapsedMs}ms）：${res.text}`, 'success');
          await runVoiceParse();
        } else {
          toast('没有听清说话内容，请靠近麦克风再试一次', 'error');
        }
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
        label.textContent = '开始语音说话';
      }
      return;
    }

    // Start recording
    try {
      $('#micHttpsTip').classList.add('hidden');
      const rec = new WavRecorder();
      await rec.start(sec => {
        label.textContent = `录音中 ${sec}s · 点击结束`;
      });
      state.patrolRecorder = rec;
      btn.classList.add('recording');
    } catch (err) {
      if (err.code === 'NO_MEDIA_DEVICES' || !window.isSecureContext) {
        showMicSecurityTip();
      } else {
        toast(`无法打开麦克风：${err.message}`, 'error');
      }
    }
  }

  async function toggleChatVoiceRecording() {
    if (!ensureUserSelected()) return;
    const btn = $('#btnChatVoice');
    const label = $('#chatVoiceLabel');

    if (state.chatRecorder && state.chatRecorder.recording) {
      btn.classList.remove('recording');
      label.textContent = '发送中...';
      btn.disabled = true;
      try {
        const { blob } = state.chatRecorder.stop();
        state.chatRecorder = null;
        const fd = new FormData();
        fd.append('audio', blob, 'chat.wav');
        fd.append('sender', state.currentUser);
        const res = await api(`/api/chat/${state.currentDate}/voice`, { method: 'POST', body: fd });
        if (res.message && !state.chatMessages.some(m => m.id === res.message.id)) {
          state.chatMessages.push(res.message);
          renderChatMessages();
        }
        toast('语音消息已发送并自动转文字', 'success');
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
        label.textContent = '发语音';
      }
      return;
    }

    try {
      const rec = new WavRecorder();
      await rec.start(sec => {
        label.textContent = `录音 ${sec}s · 点击发送`;
      });
      state.chatRecorder = rec;
      btn.classList.add('recording');
    } catch (err) {
      if (err.code === 'NO_MEDIA_DEVICES' || !window.isSecureContext) {
        toast('手机局域网录音请使用右上角“手机扫码”里的 https:// 链接，或直接用键盘语音输入', 'info');
      } else {
        toast(`无法打开麦克风：${err.message}`, 'error');
      }
    }
  }

  // ==================== VOICE PARSER FLOW ====================
  async function runVoiceParse() {
    const text = $('#voiceInput').value.trim();
    if (!text) {
      toast('请先说话或输入巡堂内容', 'error');
      return;
    }
    const [defaultSlot, defaultPeriodNum] = $('#voiceDefaultPeriod').value.split(':');
    try {
      const data = await api(`/api/patrol/${state.currentDate}/voice-parse`, {
        method: 'POST',
        body: { text, defaultSlot, defaultPeriodNum: Number(defaultPeriodNum) }
      });
      if (!data.items || data.items.length === 0) {
        toast('未识别到班号（如 2503班 或 八年级3班），请补充班级后再点智能识别', 'error');
        return;
      }
      state.voicePreviewItems = data.items;
      renderVoicePreview();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function renderVoicePreview() {
    const area = $('#voicePreviewArea');
    if (!state.voicePreviewItems.length) {
      area.classList.add('hidden');
      return;
    }
    area.classList.remove('hidden');
    $('#voicePreviewTitle').textContent = `已识别 ${state.voicePreviewItems.length} 条记录（写入后同年级其余未登记班将自动填老师并标 A）`;

    const catTag = c => c === 'praise' ? '表扬' : c === 'sleep' ? '上课睡觉' : c === 'other' ? '其他问题' : '正常/换课';
    $('#voicePreviewList').innerHTML = state.voicePreviewItems.map((item, idx) => `
      <div class="vp-item" data-idx="${idx}">
        <div class="vp-item-top">
          <span class="vp-item-class">${item.classCode} 班 · ${periodLabelFromSlot(item.slot, item.periodNum)}</span>
          <span class="badge-dot ${item.category === 'praise' || item.category === 'normal' ? 'done' : ''}">${catTag(item.category)}</span>
        </div>
        <div class="vp-item-meta">
          <span>${escapeHtml(item.displayName)}</span>
          ${item.subject ? `<span>科目：${escapeHtml(item.subject)}</span>` : ''}
          ${item.seatLocation ? `<span>位置：${escapeHtml(item.seatLocation)}</span>` : ''}
        </div>
        ${item.teacherMatchNote ? `<div style="font-size:12px;color:var(--praise);font-weight:600">✓ ${escapeHtml(item.teacherMatchNote)}</div>` : ''}
        ${item.teacherWarning ? `<div style="font-size:12px;color:var(--sleep);font-weight:600">⚠ ${escapeHtml(item.teacherWarning)}</div>` : ''}
        ${item.teacherCandidates && item.teacherCandidates.length > 1 ? `
          <div class="quick-chips" style="margin:2px 0">
            <span style="font-size:11.5px;color:var(--ink-muted)">本校同音候选：</span>
            ${item.teacherCandidates.map(c => `<button type="button" class="chip vp-pick-teacher" data-idx="${idx}" data-teacher="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join('')}
          </div>` : ''}
        <div class="vp-item-edit">
          <input type="text" class="vp-teacher" list="schoolTeacherRosterList" value="${escapeHtml(item.teacher)}" placeholder="仅限本校教师" />
          <input type="text" class="vp-content" value="${escapeHtml(item.content)}" placeholder="课堂情况记载（纯换课可留空）" />
          <select class="vp-rating">
            <option value="A" ${item.rating === 'A' ? 'selected' : ''}>A</option>
            <option value="B" ${item.rating === 'B' ? 'selected' : ''}>B</option>
            <option value="C" ${item.rating === 'C' ? 'selected' : ''}>C</option>
          </select>
        </div>
      </div>
    `).join('');
  }

  async function commitVoiceItems() {
    if (!ensureUserSelected()) return;
    $$('#voicePreviewList .vp-item').forEach(card => {
      const idx = Number(card.dataset.idx);
      if (state.voicePreviewItems[idx]) {
        state.voicePreviewItems[idx].teacher = card.querySelector('.vp-teacher').value.trim();
        state.voicePreviewItems[idx].content = card.querySelector('.vp-content').value.trim();
        state.voicePreviewItems[idx].rating = card.querySelector('.vp-rating').value;
      }
    });

    try {
      const res = await api(`/api/patrol/${state.currentDate}/voice-commit`, {
        method: 'POST',
        body: {
          items: state.voicePreviewItems,
          recorder: state.currentUser,
          shareToChat: $('#chkShareVoiceToChat').checked
        }
      });
      state.voicePreviewItems = [];
      $('#voiceInput').value = '';
      renderVoicePreview();
      applyDayPayload(res);
      toast(`已写入 ${res.saved.length} 条记录，同年级其余正常班已自动补齐教师与 A 等第！`, 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // ==================== TIMETABLE LOOKUP ====================
  async function loadTimetable() {
    $$('#ttWeekdayPills .pill').forEach(p => p.classList.toggle('active', Number(p.dataset.val) === state.ttFilter.weekday));
    $$('#ttPeriodPills .pill').forEach(p => p.classList.toggle('active', p.dataset.val === state.ttFilter.slotKey));
    $$('#ttGradePills .pill').forEach(p => p.classList.toggle('active', p.dataset.val === state.ttFilter.grade));
    $$('#ttParityPills .pill').forEach(p => p.classList.toggle('active', p.dataset.val === state.ttFilter.parity));

    const params = new URLSearchParams({
      date: state.currentDate,
      weekday: String(state.ttFilter.weekday),
      slotKey: state.ttFilter.slotKey,
      grade: state.ttFilter.grade,
      parity: state.ttFilter.parity,
      q: state.ttFilter.q
    });

    try {
      const data = await api(`/api/timetable?${params.toString()}`);
      const pMeta = state.settings.periods.find(p => p.slotKey === state.ttFilter.slotKey);
      const parityText = data.isOddWeek ? '单周课表' : '双周课表';
      $('#ttMetaBar').innerHTML = `
        <span><strong>${WEEKDAY_NAMES[data.weekday]} · ${pMeta ? pMeta.label : ''}</strong>（当前第 ${data.weekNum} 周 · ${parityText}）</span>
        <span>共检索到 <strong>${data.lessons.length}</strong> 个班级的上课老师</span>
      `;

      if (data.lessons.length === 0) {
        $('#timetableGrid').innerHTML = `<div class="chat-empty" style="grid-column:1/-1;padding:30px 0">未找到匹配的课程记录</div>`;
        return;
      }

      $('#timetableGrid').innerHTML = data.lessons.map(l => `
        <div class="tt-card">
          <div class="tt-card-top">
            <span class="tt-class">${l.classCode} 班</span>
            <span class="tt-subject">${escapeHtml(l.subject || '早自习')}</span>
          </div>
          <div class="tt-teacher-row">
            <span class="tt-teacher">${escapeHtml(l.teacher || '未安排')}</span>
            ${l.room ? `<span class="tt-room">${escapeHtml(l.room)}</span>` : ''}
          </div>
          ${l.isSplitWeek ? `<div class="tt-split-hint">${escapeHtml(l.splitHint)}</div>` : ''}
          <div class="tt-card-foot">
            <span style="font-size:12px;color:var(--ink-muted)">${l.grade}（${l.classNum}）班</span>
            <div style="display:flex;gap:5px">
              <button type="button" class="btn-chip btn-tt-edit" style="background:var(--surface-subtle);color:var(--ink-secondary)"
                data-class="${l.classCode}"
                data-weekday="${l.weekday}"
                data-slotkey="${l.slotKey}"
                data-subject="${escapeHtml(l.subject)}"
                data-teacher="${escapeHtml(l.teacher)}"
                data-room="${escapeHtml(l.room || '')}">改课表</button>
              <button type="button" class="btn-chip btn-tt-log"
                data-class="${l.classCode}"
                data-slotkey="${l.slotKey}"
                data-period="${l.periodNum}"
                data-teacher="${escapeHtml(l.teacher)}">去登记</button>
            </div>
          </div>
        </div>
      `).join('');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // ==================== FEEDBACK & HISTORY ====================
  function renderFeedbackView() {
    if (!state.feedback || !state.dayInfo) return;
    const isDone = state.dayInfo.feedback_status === 'completed';

    const badge = $('#feedbackStatusBadge');
    badge.textContent = isDone ? '已完成' : '待完成';
    badge.classList.toggle('done', isDone);

    const banner = $('#feedbackBanner');
    banner.classList.toggle('completed', isDone);

    if (isDone) {
      $('#feedbackBannerTitle').textContent = `${state.currentDate} 巡堂反馈任务已完成`;
      $('#feedbackBannerSub').textContent = `完成人：${state.dayInfo.feedback_completed_by || '值班老师'} · 归档时间：${formatTimeHHMM(state.dayInfo.feedback_completed_at)}`;
      $('#btnCompleteFeedback').classList.add('hidden');
      $('#btnReopenFeedback').classList.remove('hidden');
      $('#feedbackT1Text').value = state.dayInfo.feedback_t1 || state.feedback.template1;
      $('#feedbackT2Text').value = state.dayInfo.feedback_t2 || state.feedback.template2;
    } else {
      $('#feedbackBannerTitle').textContent = `${state.currentDate} 巡堂反馈任务（实时自动生成）`;
      $('#feedbackBannerSub').textContent = `当前已登记 ${state.feedback.stats.totalLogged} 条 · 表扬 ${state.feedback.stats.praiseCount} · 睡觉 ${state.feedback.stats.sleepClassCount}班/${state.feedback.stats.sleepStudentCount}人 · 其他 ${state.feedback.stats.otherCount}`;
      $('#btnCompleteFeedback').classList.remove('hidden');
      $('#btnReopenFeedback').classList.add('hidden');
      $('#feedbackT1Text').value = state.feedback.template1;
      $('#feedbackT2Text').value = state.feedback.template2;
    }
  }

  function renderHistory() {
    const list = $('#historyList');
    if (!state.history.length) {
      list.innerHTML = '<div class="chat-empty">暂无历史记录</div>';
      return;
    }
    list.innerHTML = state.history.map(d => {
      const wd = WEEKDAY_SHORT[d.weekday] || '';
      const done = d.feedback_status === 'completed';
      const patrollerText = (d.actual_patrollers && d.actual_patrollers.length > 0)
        ? `实巡:${d.actual_patrollers.join('、')}`
        : `排班:${d.scheduled_teacher || d.duty_teacher || '-'}`;
      return `
        <div class="history-item ${d.date === state.currentDate ? 'active-day' : ''}" data-date="${d.date}">
          <div class="history-top">
            <span class="history-date">${d.date}（周${wd} · 第${d.week_num}周）</span>
            <span class="badge-dot ${done ? 'done' : ''}">${done ? '已反馈' : '进行中'}</span>
          </div>
          <div class="history-stats">
            <span>${escapeHtml(patrollerText)}</span>
            <span>记录:${d.entry_count || 0}</span>
            <span>表扬:${d.praise_count || 0}</span>
            <span style="color:var(--sleep)">睡觉:${d.sleep_class_count || 0}班/${d.sleep_student_count || 0}人</span>
          </div>
          <div style="margin-top:8px;display:flex;justify-content:flex-end">
            <button type="button" class="btn-chip btn-hist-export" data-date="${d.date}">⬇ 下载当天 Excel</button>
          </div>
        </div>
      `;
    }).join('');
  }

  // ==================== CHAT ====================
  let activeAudioEl = null;

  function renderChatMessages() {
    const box = $('#chatMessages');
    if (!state.chatMessages.length) {
      box.innerHTML = `<div class="chat-empty">今天还没有对话消息，点下方【发语音】直接说一句话或打字同步巡堂进度吧～</div>`;
      return;
    }
    box.innerHTML = state.chatMessages.map(m => {
      const isSys = m.msg_type === 'system';
      const isMine = !isSys && m.sender === state.currentUser;
      const cls = isSys ? 'system' : isMine ? 'mine' : '';

      const audioHtml = m.audio_url ? `
        <div class="voice-bubble-audio">
          <button type="button" class="voice-play-btn" data-audio="${escapeHtml(m.audio_url)}">
            ▶ 播放语音 ${m.audio_duration ? `${m.audio_duration}"` : ''}
          </button>
        </div>` : '';

      const bodyHtml = m.audio_url
        ? `<div class="voice-transcript">${escapeHtml(m.content)}</div>`
        : escapeHtml(m.content);

      const refHtml = m.refEntry ? `
        <div class="chat-ref-card" data-class="${m.refEntry.class_code}" data-slot="${m.refEntry.slot}">
          查看记录：${m.refEntry.class_code}班 ${periodLabelFromSlot(m.refEntry.slot, m.refEntry.period_num)} · ${escapeHtml(m.refEntry.teacher || '')}（点击编辑）
        </div>` : '';

      return `
        <div class="chat-row ${cls}">
          ${!isSys ? `<div class="chat-meta">${escapeHtml(m.sender)} · ${formatTimeHHMM(m.created_at)}</div>` : ''}
          <div class="chat-bubble">${audioHtml}${bodyHtml}${refHtml}</div>
        </div>
      `;
    }).join('');
    box.scrollTop = box.scrollHeight;
  }

  async function sendChatMessage(text, refEntry = null) {
    if (!ensureUserSelected()) return;
    const content = String(text || '').trim();
    if (!content) return;
    try {
      await api(`/api/chat/${state.currentDate}`, {
        method: 'POST',
        body: { sender: state.currentUser, content, refEntry }
      });
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // ==================== QUICK SUBSTITUTE TEACHER MODAL ====================
  function openSubTeacherModal(classCode, slot, periodNum, currentTeacher) {
    if (!ensureUserSelected()) return;
    $('#subClassCode').value = classCode;
    $('#subSlot').value = slot;
    $('#subPeriodNum').value = periodNum || 0;
    $('#subModalTitle').textContent = `${classCode} 班换课/代课修改`;
    $('#subModalSub').textContent = `${periodLabelFromSlot(slot, periodNum)} · 修改后将标记为【调】并保留此老师`;
    $('#subTeacherInput').value = currentTeacher || '';
    $('#subTeacherModal').classList.remove('hidden');
    setTimeout(() => {
      $('#subTeacherInput').focus();
      $('#subTeacherInput').select();
    }, 30);
  }

  // ==================== ENTRY EDIT MODAL ====================
  function openEntryModal(classCode, slot, preset = {}) {
    if (!ensureUserSelected()) return;
    const cls = state.settings.classes.find(c => c.classCode === classCode) || { classCode, displayName: `${classCode}班` };
    const existing = state.entries.find(e => e.class_code === classCode && e.slot === slot);
    const gs = state.dayInfo?.grade_slots?.[cls.grade] || {};
    const defaultPeriodForSlot = slot === 'am' ? (gs.am || 1) : slot === 'pm' ? (gs.pm || 6) : 0;

    $('#efClassCode').value = classCode;
    $('#entryModalTitle').textContent = `${classCode} 班巡堂登记`;
    $('#entryModalSub').textContent = `${cls.displayName} · ${state.currentDate}（第 ${state.weekNum} 周 · ${state.isOddWeek ? '单周' : '双周'}）`;

    $('#efSlot').value = slot;
    updatePeriodOptionsForSlot(slot, preset.periodNum || existing?.period_num || defaultPeriodForSlot);

    const cat = existing?.category || preset.category || 'normal';
    setEntryModalCategory(cat, false);

    $('#efTeacher').value = preset.teacher ?? existing?.teacher ?? '';
    $('#efContent').value = existing?.content || '';
    $('#efRating').value = existing?.rating || (cat === 'sleep' || cat === 'other' ? 'B' : 'A');
    $('#efSleepCount').value = existing?.sleep_count || 1;
    $('#efSeatLocation').value = existing?.seat_location || '';
    $('#efOtherSeat').value = existing?.seat_location || '';
    $('#efRecorder').value = state.currentUser;
    $('#efLessonHint').textContent = '';

    $('#entryModal').classList.remove('hidden');

    if (!$('#efTeacher').value) {
      autoLookupTeacherForModal();
    }
  }

  function updatePeriodOptionsForSlot(slot, selectedNum) {
    const wrap = $('#efPeriodWrap');
    const sel = $('#efPeriodNum');
    if (slot === 'early') {
      wrap.classList.add('hidden');
      return;
    }
    wrap.classList.remove('hidden');
    if (slot === 'am') {
      sel.innerHTML = [1, 2, 3, 4].map(n => `<option value="${n}">第 ${n} 节（上午${n}）</option>`).join('');
      sel.value = (selectedNum >= 1 && selectedNum <= 4) ? String(selectedNum) : '1';
    } else {
      sel.innerHTML = [5, 6, 7].map(n => `<option value="${n}">第 ${n} 节（下午${n - 4}）</option>`).join('');
      sel.value = (selectedNum >= 5 && selectedNum <= 7) ? String(selectedNum) : '6';
    }
  }

  function setEntryModalCategory(cat, autoAdjustRating = true) {
    $$('#efCategoryPills .cat-pill').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.cat === cat);
    });
    $('#efSleepRow').classList.toggle('hidden', cat !== 'sleep');
    $('#efOtherSeatRow').classList.toggle('hidden', cat !== 'other');
    if (autoAdjustRating) {
      $('#efRating').value = (cat === 'sleep' || cat === 'other') ? 'B' : 'A';
    }
  }

  async function autoLookupTeacherForModal() {
    const classCode = $('#efClassCode').value;
    const slot = $('#efSlot').value;
    const pNum = slot === 'early' ? 0 : Number($('#efPeriodNum').value);
    const slotKey = slotKeyFrom(slot, pNum);
    const wd = parseDateWeekday(state.currentDate);
    const lookupWd = wd >= 1 && wd <= 5 ? wd : 1;

    try {
      const data = await api(`/api/timetable?date=${state.currentDate}&weekday=${lookupWd}&slotKey=${slotKey}&q=${classCode}`);
      const exact = data.lessons.find(l => l.classCode === classCode);
      if (exact) {
        $('#efTeacher').value = exact.teacher;
        $('#efLessonHint').textContent = `课表匹配：${exact.subject}${exact.room ? `（${exact.room}）` : ''}${exact.isSplitWeek ? ` · ${exact.splitHint}` : ''}`;
      } else {
        $('#efLessonHint').textContent = '该节次未查到课表记录，可手动填写任课教师';
      }
    } catch {
      // ignore
    }
  }

  async function saveEntryModal(ev) {
    ev.preventDefault();
    if (!ensureUserSelected()) return;
    const classCode = $('#efClassCode').value;
    const slot = $('#efSlot').value;
    const periodNum = slot === 'early' ? 0 : Number($('#efPeriodNum').value);
    const activeCatBtn = $('#efCategoryPills .cat-pill.active');
    const category = activeCatBtn ? activeCatBtn.dataset.cat : 'normal';
    const sleepCount = category === 'sleep' ? Math.max(1, Number($('#efSleepCount').value || 1)) : 0;
    const seatLocation = category === 'sleep'
      ? $('#efSeatLocation').value.trim()
      : category === 'other'
        ? $('#efOtherSeat').value.trim()
        : '';

    let content = $('#efContent').value.trim();
    let issueDetail = content;

    if (category === 'sleep' && !content) {
      content = seatLocation ? `${sleepCount}名学生睡觉（${seatLocation}）` : `${sleepCount}名学生睡觉`;
      issueDetail = `${sleepCount} 名学生睡觉`;
    } else if (category === 'other' && seatLocation && content && !content.includes(seatLocation)) {
      issueDetail = content;
      content = `${content}（${seatLocation}）`;
    }

    try {
      const res = await api(`/api/patrol/${state.currentDate}/entry`, {
        method: 'POST',
        body: {
          classCode,
          slot,
          periodNum,
          teacher: $('#efTeacher').value.trim(),
          content,
          rating: $('#efRating').value,
          category,
          sleepCount,
          seatLocation,
          issueDetail,
          recorder: state.currentUser
        }
      });
      $('#entryModal').classList.add('hidden');
      applyDayPayload(res, classCode);
      toast(`已保存 ${classCode} 班登记（同年级正常班已自动保持 A 等第）`, 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // ==================== USER PICKER & QR & SETTINGS ====================
  function ensureUserSelected() {
    if (state.currentUser) return true;
    openUserModal();
    toast('请先选择您的姓名再进行登记', 'info');
    return false;
  }

  function openUserModal() {
    const scheduled = getScheduledTeacherText();
    $('#teacherPickerGrid').innerHTML = state.settings.teachers.map(t => `
      <button type="button" class="teacher-pick-btn ${t === state.currentUser ? 'selected' : ''}" data-teacher="${escapeHtml(t)}">
        <span class="teacher-pick-avatar">${escapeHtml(t.slice(-1))}</span>
        <span class="teacher-pick-name">${escapeHtml(t)}</span>
        ${t === scheduled ? '<span class="teacher-pick-tag">今日排班参考</span>' : '<span class="teacher-pick-tag" style="color:var(--ink-muted)">巡堂小组成员</span>'}
      </button>
    `).join('');
    $('#userModal').classList.remove('hidden');
  }

  function selectUser(name) {
    state.currentUser = name;
    localStorage.setItem('xuntang_current_teacher', name);
    renderCurrentUserPill();
    $('#userModal').classList.add('hidden');
    notifyIdentityToWs();
    toast(`当前巡课身份：${name}（所有登记将自动记录您的姓名）`, 'success');
  }

  async function openQrModal() {
    try {
      const net = await api('/api/network-info');
      state.network = net;
      $('#qrCodeImg').src = net.qrDataUrl;
      const rows = [];
      if (net.lanAddresses.length > 0) {
        net.lanAddresses.forEach(i => {
          if (i.httpsUrl) {
            rows.push({ label: '手机语音推荐 (HTTPS)', url: i.httpsUrl });
          }
          rows.push({ label: '普通访问 (HTTP)', url: i.url });
        });
      } else {
        rows.push({ label: '本机访问', url: net.localhostUrl });
      }
      $('#lanUrlList').innerHTML = rows.map(r => `
        <div class="lan-url-item">
          <div style="text-align:left;min-width:0;overflow:hidden;text-overflow:ellipsis">
            <div style="font-size:11px;color:var(--ink-muted)">${escapeHtml(r.label)}</div>
            <div>${escapeHtml(r.url)}</div>
          </div>
          <button type="button" class="btn-chip btn-copy-url" data-url="${escapeHtml(r.url)}">复制</button>
        </div>
      `).join('');
      $('#qrModal').classList.remove('hidden');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function renderSettingsForm() {
    if (!state.settings) return;
    const s = state.settings;
    $('#setSchoolName').value = s.schoolName || '';
    $('#setTeachers').value = (s.teachers || []).join('/');
    if ($('#setExtraTeachers')) {
      $('#setExtraTeachers').value = (s.extraTeachers || []).join('/');
    }
    $('#setTermStart').value = s.termStartMonday || '';

    const days = [1, 2, 3, 4, 5];
    $('#dutyScheduleGrid').innerHTML = days.map(d => {
      const assigned = s.dutySchedule?.[String(d)] || s.dutySchedule?.[d] || '';
      const opts = s.teachers.map(t => `<option value="${escapeHtml(t)}" ${t === assigned ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('');
      return `
        <div class="duty-day-box">
          <span>星期${WEEKDAY_SHORT[d]}</span>
          <select data-duty-day="${d}">${opts}</select>
        </div>
      `;
    }).join('');

    const tpl = s.templateConfig || {};
    $('#setSleepAdvice').value = tpl.sleepAdvice || '';
    $('#setOtherAdvice').value = tpl.otherDefaultAdvice || '';
    $('#setT2WarmTips').value = tpl.t2WarmTips || '';
    $('#setT2Closing').value = tpl.t2Closing || '';
  }

  // ==================== TAB SWITCHING ====================
  function switchTab(tabName) {
    state.activeTab = tabName;
    $$('.tab-panel').forEach(p => p.classList.toggle('active', p.id === `panel-${tabName}`));
    $$('.nav-tab, .mobile-nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tabName));

    if (tabName === 'timetable') {
      loadTimetable();
    } else if (tabName === 'chat') {
      state.unreadChat = 0;
      renderUnreadBadge();
      const box = $('#chatMessages');
      box.scrollTop = box.scrollHeight;
    } else if (tabName === 'feedback') {
      loadHistory();
    }
  }

  // ==================== EVENT BINDINGS ====================
  function bindEvents() {
    $$('.nav-tab, .mobile-nav-btn').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    $('#datePicker').addEventListener('change', e => {
      if (e.target.value) loadDay(e.target.value);
    });
    $('#btnPrevDay').addEventListener('click', () => loadDay(shiftDate(state.currentDate, -1)));
    $('#btnNextDay').addEventListener('click', () => loadDay(shiftDate(state.currentDate, 1)));
    $('#btnToday').addEventListener('click', () => loadDay(state.today));

    $('#btnSwitchUser').addEventListener('click', openUserModal);
    $('#btnCloseUserModal').addEventListener('click', () => $('#userModal').classList.add('hidden'));
    $('#teacherPickerGrid').addEventListener('click', e => {
      const btn = e.target.closest('.teacher-pick-btn');
      if (btn) selectUser(btn.dataset.teacher);
    });

    $('#btnShowQr').addEventListener('click', openQrModal);
    $('#btnCloseQrModal').addEventListener('click', () => $('#qrModal').classList.add('hidden'));
    $('#lanUrlList').addEventListener('click', async e => {
      const btn = e.target.closest('.btn-copy-url');
      if (btn) {
        await copyTextSafe(btn.dataset.url);
        toast('已复制访问链接', 'success');
      }
    });

    // Voice quick-log
    $('#voiceQuickChips').addEventListener('click', e => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      const ta = $('#voiceInput');
      const insert = chip.dataset.insert;
      ta.value = ta.value ? `${ta.value}${insert}` : insert;
      ta.focus();
    });
    $('#btnParseVoice').addEventListener('click', runVoiceParse);
    $('#btnClearVoice').addEventListener('click', () => {
      $('#voiceInput').value = '';
      state.voicePreviewItems = [];
      renderVoicePreview();
    });
    $('#btnCancelVoicePreview').addEventListener('click', () => {
      state.voicePreviewItems = [];
      renderVoicePreview();
    });
    $('#btnCommitVoice').addEventListener('click', commitVoiceItems);
    $('#btnBrowserMic').addEventListener('click', togglePatrolVoiceRecording);
    $('#voicePreviewList').addEventListener('click', e => {
      const btn = e.target.closest('.vp-pick-teacher');
      if (!btn) return;
      const idx = Number(btn.dataset.idx);
      const card = btn.closest('.vp-item');
      if (card) card.querySelector('.vp-teacher').value = btn.dataset.teacher;
      if (state.voicePreviewItems[idx]) state.voicePreviewItems[idx].teacher = btn.dataset.teacher;
    });

    // Patrol grade tabs & mobile slot tabs
    $('#patrolGradeTabs').addEventListener('click', e => {
      const btn = e.target.closest('.grade-tab');
      if (!btn) return;
      state.activeGrade = btn.dataset.grade;
      $$('#patrolGradeTabs .grade-tab').forEach(b => b.classList.toggle('active', b === btn));
      renderPatrolView();
    });

    $('#mobileSlotTabs').addEventListener('click', e => {
      const btn = e.target.closest('.slot-pill');
      if (!btn) return;
      state.mobileSlot = btn.dataset.slot;
      renderPatrolView();
    });

    // Patrol table interactions:
    // 1) Click per-grade slot selector button -> auto-fill all teachers + auto-A
    // 2) Click teacher name -> quick substitute teacher edit modal
    // 3) Click content/rating cell or mobile card -> full entry modal
    $('#patrolTableContainer').addEventListener('click', async e => {
      const slotBtn = e.target.closest('.gslot-btn');
      if (slotBtn) {
        if (!ensureUserSelected()) return;
        const grade = slotBtn.dataset.grade;
        const slot = slotBtn.dataset.slot;
        const periodNum = Number(slotBtn.dataset.period);
        try {
          const payload = await api(`/api/patrol/${state.currentDate}/grade-slot`, {
            method: 'POST',
            body: { grade, slot, periodNum, actor: state.currentUser }
          });
          applyDayPayload(payload);
          if (periodNum > 0) {
            if (isMobileView()) state.mobileSlot = slot;
            renderPatrolView();
            const label = slot === 'early' ? '早自习' : `第${periodNum}节`;
            toast(`已自动生成【${grade} · ${label}】全班任课教师与默认 A 等第`, 'success');
          } else {
            toast(`已取消【${grade}】该时段未登记空白行`);
          }
        } catch (err) {
          toast(err.message, 'error');
        }
        return;
      }

      const teacherCell = e.target.closest('.teacher-cell, .m-teacher-edit');
      if (teacherCell) {
        e.stopPropagation();
        openSubTeacherModal(
          teacherCell.dataset.class,
          teacherCell.dataset.slot,
          Number(teacherCell.dataset.period || 0),
          teacherCell.dataset.teacher || ''
        );
        return;
      }

      const target = e.target.closest('.slot-cell, .m-patrol-card');
      if (target) {
        openEntryModal(target.dataset.class, target.dataset.slot);
      }
    });

    // Substitute teacher modal
    $('#btnCloseSubModal').addEventListener('click', () => $('#subTeacherModal').classList.add('hidden'));
    $('#btnCancelSubModal').addEventListener('click', () => $('#subTeacherModal').classList.add('hidden'));
    $('#subTeacherForm').addEventListener('submit', async ev => {
      ev.preventDefault();
      if (!ensureUserSelected()) return;
      const classCode = $('#subClassCode').value;
      const slot = $('#subSlot').value;
      const periodNum = Number($('#subPeriodNum').value || 0);
      const teacher = $('#subTeacherInput').value.trim();
      if (!teacher) return;
      try {
        const payload = await api(`/api/patrol/${state.currentDate}/teacher`, {
          method: 'PATCH',
          body: { classCode, slot, periodNum, teacher, recorder: state.currentUser }
        });
        $('#subTeacherModal').classList.add('hidden');
        applyDayPayload(payload, classCode);
        toast(`已将 ${classCode} 班任课教师更新为：${teacher}`, 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    // Entry modal controls
    $('#btnCloseEntryModal').addEventListener('click', () => $('#entryModal').classList.add('hidden'));
    $('#btnCancelEntry').addEventListener('click', () => $('#entryModal').classList.add('hidden'));
    $('#efSlot').addEventListener('change', e => {
      updatePeriodOptionsForSlot(e.target.value);
      autoLookupTeacherForModal();
    });
    $('#efPeriodNum').addEventListener('change', autoLookupTeacherForModal);
    $('#btnLookupTeacher').addEventListener('click', autoLookupTeacherForModal);
    $('#efCategoryPills').addEventListener('click', e => {
      const btn = e.target.closest('.cat-pill');
      if (btn) setEntryModalCategory(btn.dataset.cat, true);
    });
    $('#efQuickChips').addEventListener('click', e => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      setEntryModalCategory(chip.dataset.cat, true);
      $('#efContent').value = chip.dataset.text;
    });
    $('#entryForm').addEventListener('submit', saveEntryModal);

    $('#btnDeleteEntry').addEventListener('click', async () => {
      const classCode = $('#efClassCode').value;
      const slot = $('#efSlot').value;
      try {
        const res = await api(`/api/patrol/${state.currentDate}/entry`, {
          method: 'DELETE',
          body: { classCode, slot, recorder: state.currentUser }
        });
        $('#entryModal').classList.add('hidden');
        applyDayPayload(res);
        toast('已清空该格记录');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    $('#btnDiscussEntry').addEventListener('click', async () => {
      const classCode = $('#efClassCode').value;
      const slot = $('#efSlot').value;
      const pNum = slot === 'early' ? 0 : Number($('#efPeriodNum').value);
      const teacher = $('#efTeacher').value.trim();
      const content = $('#efContent').value.trim() || '请关注本班情况';
      await sendChatMessage(
        `【查课同步】${classCode}班 ${periodLabelFromSlot(slot, pNum)}（${teacher || '任课老师'}）：${content}`,
        { class_code: classCode, slot, period_num: pNum, teacher }
      );
      $('#entryModal').classList.add('hidden');
      switchTab('chat');
    });

    // Timetable filters
    $('#ttWeekdayPills').addEventListener('click', e => {
      const p = e.target.closest('.pill');
      if (!p) return;
      state.ttFilter.weekday = Number(p.dataset.val);
      loadTimetable();
    });
    $('#ttPeriodPills').addEventListener('click', e => {
      const p = e.target.closest('.pill');
      if (!p) return;
      state.ttFilter.slotKey = p.dataset.val;
      loadTimetable();
    });
    $('#ttGradePills').addEventListener('click', e => {
      const p = e.target.closest('.pill');
      if (!p) return;
      state.ttFilter.grade = p.dataset.val;
      loadTimetable();
    });
    $('#ttParityPills').addEventListener('click', e => {
      const p = e.target.closest('.pill');
      if (!p) return;
      state.ttFilter.parity = p.dataset.val;
      loadTimetable();
    });
    let searchTimer = null;
    $('#ttSearchInput').addEventListener('input', e => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.ttFilter.q = e.target.value.trim();
        loadTimetable();
      }, 220);
    });

    $('#timetableGrid').addEventListener('click', e => {
      const editBtn = e.target.closest('.btn-tt-edit');
      if (editBtn) {
        $('#tteClassCode').value = editBtn.dataset.class;
        $('#tteWeekday').value = editBtn.dataset.weekday;
        $('#tteSlotKey').value = editBtn.dataset.slotkey;
        $('#ttEditTitle').textContent = `微调 ${editBtn.dataset.class} 班课表`;
        $('#ttEditSub').textContent = `${WEEKDAY_NAMES[Number(editBtn.dataset.weekday)]} · ${editBtn.dataset.slotkey}`;
        $('#tteSubject').value = editBtn.dataset.subject || '';
        $('#tteTeacher').value = editBtn.dataset.teacher || '';
        $('#tteRoom').value = editBtn.dataset.room || '';
        $('#tteOddTeacher').value = '';
        $('#tteEvenTeacher').value = '';
        $('#ttCellModal').classList.remove('hidden');
        return;
      }

      const btn = e.target.closest('.btn-tt-log');
      if (!btn) return;
      const slotKey = btn.dataset.slotkey;
      const slot = slotKey === 'early' ? 'early' : slotKey.startsWith('pm') ? 'pm' : 'am';
      openEntryModal(btn.dataset.class, slot, {
        periodNum: Number(btn.dataset.period),
        teacher: btn.dataset.teacher
      });
    });

    $('#btnCloseTtEdit')?.addEventListener('click', () => $('#ttCellModal').classList.add('hidden'));
    $('#btnCancelTtEdit')?.addEventListener('click', () => $('#ttCellModal').classList.add('hidden'));
    $('#ttEditForm')?.addEventListener('submit', async ev => {
      ev.preventDefault();
      try {
        const res = await api('/api/timetable/cell', {
          method: 'PUT',
          body: {
            classCode: $('#tteClassCode').value,
            weekday: Number($('#tteWeekday').value),
            slotKey: $('#tteSlotKey').value,
            subject: $('#tteSubject').value.trim(),
            teacher: $('#tteTeacher').value.trim(),
            room: $('#tteRoom').value.trim(),
            oddTeacher: $('#tteOddTeacher').value.trim(),
            evenTeacher: $('#tteEvenTeacher').value.trim()
          }
        });
        if (res.schoolTeachers) {
          state.schoolTeachers = res.schoolTeachers;
          renderSchoolTeacherDatalist();
        }
        $('#ttCellModal').classList.add('hidden');
        toast('单节课表已保存并更新本校教师名单', 'success');
        loadTimetable();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    // Multi-term switcher & creator
    async function activateTerm(termId) {
      try {
        const res = await api(`/api/terms/${termId}/activate`, { method: 'POST' });
        state.activeTerm = res.activeTerm;
        state.terms = res.terms;
        state.settings = res.settings;
        state.schoolTeachers = res.schoolTeachers || [];
        renderSchoolTeacherDatalist();
        renderTermControls();
        renderGradeTabLabels();
        renderSettingsForm();
        await loadDay(state.currentDate);
        await loadHistory();
        toast(`已切换到：${res.activeTerm.name}`, 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    }

    $('#termSelect')?.addEventListener('change', e => {
      if (e.target.value) activateTerm(e.target.value);
    });

    $('#termsListBox')?.addEventListener('click', e => {
      const btn = e.target.closest('.btn-switch-term');
      if (btn) activateTerm(btn.dataset.termId);
    });

    $('#btnOpenNewTerm')?.addEventListener('click', () => {
      const gc = state.settings?.gradesConfig || [
        { grade: '七年级', prefix: '26', count: 16 },
        { grade: '八年级', prefix: '25', count: 16 },
        { grade: '九年级', prefix: '24', count: 17 }
      ];
      $('#ntName').value = '';
      $('#ntStartMonday').value = state.today;
      $('#ntG7Prefix').value = gc[0]?.prefix || '26';
      $('#ntG7Count').value = gc[0]?.count || 16;
      $('#ntG8Prefix').value = gc[1]?.prefix || '25';
      $('#ntG8Count').value = gc[1]?.count || 16;
      $('#ntG9Prefix').value = gc[2]?.prefix || '24';
      $('#ntG9Count').value = gc[2]?.count || 17;
      $('#ntTeachers').value = (state.settings?.teachers || []).join('/');
      $('#newTermModal').classList.remove('hidden');
    });

    $('#btnCloseNewTerm')?.addEventListener('click', () => $('#newTermModal').classList.add('hidden'));
    $('#btnCancelNewTerm')?.addEventListener('click', () => $('#newTermModal').classList.add('hidden'));

    $('#btnUpgradeGradePrefixes')?.addEventListener('click', () => {
      const p7 = Number($('#ntG7Prefix').value || 26);
      const p8 = Number($('#ntG8Prefix').value || 25);
      const p9 = Number($('#ntG9Prefix').value || 24);
      const c7 = Number($('#ntG7Count').value || 16);
      const c8 = Number($('#ntG8Count').value || 16);
      $('#ntG7Prefix').value = String(p7 + 1);
      $('#ntG8Prefix').value = String(p8 + 1);
      $('#ntG8Count').value = String(c7);
      $('#ntG9Prefix').value = String(p9 + 1);
      $('#ntG9Count').value = String(c8);
      toast('已按新学年自动升年级（七/八/九届别各 +1，请核对新七年级班数）', 'success');
    });

    $('#newTermForm')?.addEventListener('submit', async ev => {
      ev.preventDefault();
      const teachers = $('#ntTeachers').value.split(/[/、,，\s]+/).map(x => x.trim()).filter(Boolean);
      const gradesConfig = [
        { grade: '七年级', prefix: $('#ntG7Prefix').value.trim(), count: Number($('#ntG7Count').value) },
        { grade: '八年级', prefix: $('#ntG8Prefix').value.trim(), count: Number($('#ntG8Count').value) },
        { grade: '九年级', prefix: $('#ntG9Prefix').value.trim(), count: Number($('#ntG9Count').value) }
      ];
      try {
        const res = await api('/api/terms', {
          method: 'POST',
          body: {
            name: $('#ntName').value.trim(),
            termStartMonday: $('#ntStartMonday').value,
            gradesConfig,
            teachers
          }
        });
        state.activeTerm = res.activeTerm;
        state.terms = res.terms;
        state.settings = res.settings;
        state.schoolTeachers = res.schoolTeachers || [];
        renderSchoolTeacherDatalist();
        renderTermControls();
        renderGradeTabLabels();
        renderSettingsForm();
        $('#newTermModal').classList.add('hidden');
        await loadDay(state.currentDate);
        await loadHistory();
        toast(`已开启新学期【${res.activeTerm.name}】，现在请到“查上课老师”导入新学期课表 Excel！`, 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    // 1-Click No-VPN Online Updater
    $('#btnCheckUpdate')?.addEventListener('click', async () => {
      const box = $('#updaterStatusBox');
      const applyBtn = $('#btnApplyUpdate');
      box.classList.remove('has-update');
      box.textContent = '正在通过国内免 VPN 加速节点检查更新，请稍候...';
      try {
        const info = await api('/api/updater/check');
        if (!info.configured) {
          box.textContent = info.message || '尚未绑定同步代码仓库';
          applyBtn.classList.add('hidden');
          return;
        }
        if (info.hasUpdate) {
          box.classList.add('has-update');
          box.innerHTML = `<strong>发现新版本 v${escapeHtml(info.latestVersion)}</strong>（当前 v${escapeHtml(info.currentVersion)} · 节点：${escapeHtml(info.mirrorName)}，耗时 ${info.elapsedMs}ms）<br/>更新内容：${escapeHtml(info.releaseNotes || '功能与体验优化')}`;
          applyBtn.classList.remove('hidden');
        } else {
          box.textContent = `已是最新版本 v${info.currentVersion}（通过 ${info.mirrorName} 检查完成，耗时 ${info.elapsedMs}ms）`;
          applyBtn.classList.add('hidden');
        }
      } catch (err) {
        box.textContent = `检查失败：${err.message}`;
      }
    });

    $('#btnApplyUpdate')?.addEventListener('click', async () => {
      const btn = $('#btnApplyUpdate');
      btn.disabled = true;
      btn.textContent = '正在免 VPN 同步最新代码...';
      try {
        const res = await api('/api/updater/apply', { method: 'POST' });
        $('#updaterStatusBox').innerHTML = `<strong>同步成功！已更新到 v${escapeHtml(res.version)}</strong>（共更新 ${res.updatedFiles.length} 个代码文件，本地课表与巡堂记录完好无损）。${res.willRestart ? '正在自动重启，2 秒后自动刷新页面...' : '请重启启动脚本后刷新页面。'}`;
        if (res.willRestart) {
          setTimeout(() => location.reload(), 2500);
        }
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
        btn.textContent = '立即一键同步更新并重启';
      }
    });

    $('#btnApplyTimetableToPatrol').addEventListener('click', async () => {
      if (!ensureUserSelected()) return;
      const sk = state.ttFilter.slotKey;
      const slot = sk === 'early' ? 'early' : sk.startsWith('pm') ? 'pm' : 'am';
      const pMeta = state.settings.periods.find(p => p.slotKey === sk);
      const pNum = slot === 'early' ? 1 : (pMeta ? pMeta.periodNum : 1);
      try {
        const res = await api(`/api/patrol/${state.currentDate}/grade-slot`, {
          method: 'POST',
          body: { grade: state.ttFilter.grade, slot, periodNum: pNum, actor: state.currentUser }
        });
        state.activeGrade = state.ttFilter.grade;
        $$('#patrolGradeTabs .grade-tab').forEach(b => b.classList.toggle('active', b.dataset.grade === state.activeGrade));
        applyDayPayload(res);
        toast('已按课表填入本年级全部任课教师并自动标 A', 'success');
        switchTab('patrol');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    // Timetable Excel import
    $('#btnImportTimetable').addEventListener('click', () => $('#timetableFileInput').click());
    $('#timetableFileInput').addEventListener('change', async e => {
      const file = e.target.files[0];
      if (!file) return;
      const fd = new FormData();
      fd.append('file', file);
      try {
        const res = await api('/api/timetable/import', { method: 'POST', body: fd });
        toast(`课表导入成功：${res.classCount} 个班，共 ${res.entryCount} 条课时`, 'success');
        loadTimetable();
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        e.target.value = '';
      }
    });

    // Feedback & Export
    const exportTermExcel = () => {
      window.location.href = `/api/patrol/export-term?upto=${state.currentDate}`;
    };
    const exportExcel = () => {
      window.location.href = `/api/patrol/${state.currentDate}/export`;
    };
    const exportWeekExcel = () => {
      window.location.href = `/api/patrol/export-week?date=${state.currentDate}`;
    };
    if ($('#btnTopExportTerm')) $('#btnTopExportTerm').addEventListener('click', exportTermExcel);
    if ($('#btnExportTermExcel')) $('#btnExportTermExcel').addEventListener('click', exportTermExcel);
    if ($('#btnQuickExportTerm')) $('#btnQuickExportTerm').addEventListener('click', exportTermExcel);
    $('#btnExportExcel').addEventListener('click', exportExcel);
    $('#btnQuickExport').addEventListener('click', exportExcel);
    if ($('#btnExportWeekExcel')) $('#btnExportWeekExcel').addEventListener('click', exportWeekExcel);

    $('#btnCopyT1').addEventListener('click', async () => {
      const ok = await copyTextSafe($('#feedbackT1Text').value);
      toast(ok ? '已复制【模板一：巡堂反馈】，可直接粘贴发微信群' : '复制失败，请手动全选复制', ok ? 'success' : 'error');
    });
    $('#btnCopyT2').addEventListener('click', async () => {
      const ok = await copyTextSafe($('#feedbackT2Text').value);
      toast(ok ? '已复制【模板二：巡堂通报】，可直接粘贴发微信群' : '复制失败，请手动全选复制', ok ? 'success' : 'error');
    });

    $('#btnCompleteFeedback').addEventListener('click', async () => {
      if (!ensureUserSelected()) return;
      try {
        const res = await api(`/api/patrol/${state.currentDate}/feedback/complete`, {
          method: 'POST',
          body: {
            completedBy: state.currentUser,
            feedbackT1: $('#feedbackT1Text').value,
            feedbackT2: $('#feedbackT2Text').value
          }
        });
        state.dayInfo = res.day;
        renderFeedbackView();
        loadHistory();
        toast('今日巡堂反馈任务已完成并归档！', 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    $('#btnReopenFeedback').addEventListener('click', async () => {
      try {
        const res = await api(`/api/patrol/${state.currentDate}/feedback/reopen`, { method: 'POST' });
        state.dayInfo = res.day;
        renderFeedbackView();
        loadHistory();
        toast('已重新开启今日反馈编辑');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    $('#historyList').addEventListener('click', e => {
      const expBtn = e.target.closest('.btn-hist-export');
      if (expBtn) {
        e.stopPropagation();
        window.location.href = `/api/patrol/${expBtn.dataset.date}/export`;
        return;
      }
      const item = e.target.closest('.history-item');
      if (!item) return;
      loadDay(item.dataset.date);
      toast(`已切换到 ${item.dataset.date} 巡堂记录`);
    });

    // Chat
    $('#chatForm').addEventListener('submit', async e => {
      e.preventDefault();
      const input = $('#chatInput');
      const val = input.value.trim();
      if (!val) return;
      input.value = '';
      await sendChatMessage(val);
    });

    $('#btnChatVoice').addEventListener('click', toggleChatVoiceRecording);

    $$('.chat-quick-pings .chip').forEach(btn => {
      btn.addEventListener('click', () => sendChatMessage(btn.dataset.ping));
    });

    $('#chatMessages').addEventListener('click', e => {
      const playBtn = e.target.closest('.voice-play-btn');
      if (playBtn) {
        if (activeAudioEl) {
          activeAudioEl.pause();
          activeAudioEl = null;
        }
        const audio = new Audio(playBtn.dataset.audio);
        activeAudioEl = audio;
        const origText = playBtn.textContent;
        playBtn.textContent = '🔊 播放中...';
        audio.onended = () => { playBtn.textContent = origText; };
        audio.onerror = () => { playBtn.textContent = origText; toast('音频播放失败', 'error'); };
        audio.play().catch(() => { playBtn.textContent = origText; });
        return;
      }

      const card = e.target.closest('.chat-ref-card');
      if (card) {
        openEntryModal(card.dataset.class, card.dataset.slot);
      }
    });

    // Settings save (syncs duty schedule live to header, KPI & history!)
    $('#btnSaveBasicSettings').addEventListener('click', async () => {
      const teachers = $('#setTeachers').value.split(/[/、,，\s]+/).map(x => x.trim()).filter(Boolean);
      if (teachers.length === 0) {
        toast('请至少填写一位巡堂老师姓名', 'error');
        return;
      }
      const extraTeachers = ($('#setExtraTeachers')?.value || '').split(/[/、,，\s]+/).map(x => x.trim()).filter(Boolean);
      const dutySchedule = {};
      $$('[data-duty-day]').forEach(sel => {
        dutySchedule[sel.dataset.dutyDay] = sel.value;
      });
      try {
        const res = await api('/api/settings', {
          method: 'PUT',
          body: {
            schoolName: $('#setSchoolName').value.trim(),
            teachers,
            extraTeachers,
            dutySchedule,
            termStartMonday: $('#setTermStart').value
          }
        });
        state.settings = res.settings;
        if (res.schoolTeachers) {
          state.schoolTeachers = res.schoolTeachers;
          renderSchoolTeacherDatalist();
        }
        $('#schoolTitle').textContent = `${state.settings.schoolName} · 课堂巡查协作平台`;
        renderSettingsForm();
        await loadDay(state.currentDate);
        await loadHistory();
        toast('团队与排班设置已保存并立即生效！', 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    $('#btnSaveTemplateSettings').addEventListener('click', async () => {
      try {
        const res = await api('/api/settings', {
          method: 'PUT',
          body: {
            templateConfig: {
              sleepAdvice: $('#setSleepAdvice').value.trim(),
              otherDefaultAdvice: $('#setOtherAdvice').value.trim(),
              t2WarmTips: $('#setT2WarmTips').value.trim(),
              t2Closing: $('#setT2Closing').value.trim()
            }
          }
        });
        state.settings = res.settings;
        await loadDay(state.currentDate);
        toast('反馈模板提示语已保存', 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    let lastMobile = isMobileView();
    window.addEventListener('resize', () => {
      const curMobile = isMobileView();
      if (curMobile !== lastMobile) {
        lastMobile = curMobile;
        renderPatrolView();
      }
    });
  }

  init();
})();
