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
    patrolledDatesMap: new Map(),
    calYear: 0,
    calMonth: 0,
    activeTab: 'patrol',
    activeGrade: '七年级',
    mobileSlot: 'early',
    voicePreviewItems: [],
    voiceAutoParseTimer: null,
    voiceParseSeq: 0,
    qrMode: 'http',
    ttFilter: {
      weekday: 1,
      slotKey: 'am1',
      grade: '七年级',
      parity: 'auto',
      q: ''
    },
    ws: null,
    patrolRecorder: null
  };

  // ==================== HIGH-QUALITY 16kHz PCM WAV RECORDER ====================
  class WavRecorder {
    constructor() {
      this.stream = null;
      this.ctx = null;
      this.source = null;
      this.analyser = null;
      this.freqData = null;
      this.timeData = null;
      this.processor = null;
      this.muteGain = null;
      this.chunks = [];
      this.sampleRate = 16000;
      this.startedAt = 0;
      this.timer = null;
      this.recording = false;
      this.currentLevel = 0;
      this.peakLevel = 0;
    }

    async start(onTick, preCreatedCtx = null) {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        const err = new Error('NO_MEDIA_DEVICES');
        err.code = 'NO_MEDIA_DEVICES';
        throw err;
      }
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: false,
            noiseSuppression: true,
            autoGainControl: true
          }
        });
      } catch (constraintErr) {
        if (constraintErr && (constraintErr.name === 'OverconstrainedError' || constraintErr.name === 'NotFoundError')) {
          this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } else {
          throw constraintErr;
        }
      }

      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = preCreatedCtx && preCreatedCtx.state !== 'closed' ? preCreatedCtx : new AudioCtx();
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      this.sampleRate = this.ctx.sampleRate;
      this.source = this.ctx.createMediaStreamSource(this.stream);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 64;
      this.analyser.smoothingTimeConstant = 0.72;
      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
      this.timeData = new Uint8Array(this.analyser.fftSize);
      this.processor = this.ctx.createScriptProcessor(4096, 1, 1);
      this.muteGain = this.ctx.createGain();
      this.muteGain.gain.value = 0;
      this.chunks = [];
      this.currentLevel = 0;
      this.peakLevel = 0;

      this.processor.onaudioprocess = ev => {
        if (!this.recording) return;
        const input = ev.inputBuffer.getChannelData(0);
        const copy = new Float32Array(input);
        this.chunks.push(copy);
        let sumSq = 0;
        let maxAbs = 0;
        for (let i = 0; i < copy.length; i++) {
          const v = copy[i];
          const av = Math.abs(v);
          if (av > maxAbs) maxAbs = av;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / copy.length);
        this.currentLevel = Math.min(100, Math.round(rms * 420));
        if (maxAbs > this.peakLevel) this.peakLevel = maxAbs;
      };

      this.source.connect(this.analyser);
      this.source.connect(this.processor);
      this.processor.connect(this.muteGain);
      this.muteGain.connect(this.ctx.destination);
      this.recording = true;
      this.startedAt = Date.now();

      if (onTick) {
        onTick(0, 0);
        this.timer = setInterval(() => {
          const sec = Math.floor((Date.now() - this.startedAt) / 1000);
          onTick(sec, this.currentLevel);
        }, 200);
      }
    }

    getWaveformLevels(barCount = 25) {
      const levels = new Array(barCount).fill(0.16);
      if (!this.recording || !this.analyser || !this.freqData || !this.timeData) return levels;
      this.analyser.getByteFrequencyData(this.freqData);
      this.analyser.getByteTimeDomainData(this.timeData);

      let sumSq = 0;
      for (let i = 0; i < this.timeData.length; i++) {
        const v = (this.timeData[i] - 128) / 128;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / this.timeData.length);
      const energy = Math.min(1, rms * 5.2);
      const t = performance.now() * 0.0065;
      const half = (barCount - 1) / 2;

      for (let i = 0; i < barCount; i++) {
        const dist = Math.abs(i - half) / Math.max(1, half);
        const bell = Math.cos(dist * Math.PI * 0.46); // taller in center, tapered at edges
        const binIdx = Math.min(this.freqData.length - 1, Math.floor(dist * (this.freqData.length * 0.65)) + 1);
        const freqVal = (this.freqData[binIdx] || 0) / 255;
        const ripple = 0.07 * Math.sin(t + i * 0.62) + 0.05 * Math.cos(t * 1.4 - i * 0.45);
        const raw = 0.14 + (energy * 0.72 + freqVal * 0.48) * bell + Math.abs(ripple) * (0.35 + energy * 0.8);
        levels[i] = Math.max(0.14, Math.min(1, raw));
      }
      return levels;
    }

    cleanup() {
      this.recording = false;
      if (this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
      if (this.processor) {
        this.processor.disconnect();
        this.processor.onaudioprocess = null;
      }
      if (this.analyser) {
        try { this.analyser.disconnect(); } catch {}
      }
      if (this.muteGain) {
        try { this.muteGain.disconnect(); } catch {}
      }
      if (this.source) {
        try { this.source.disconnect(); } catch {}
      }
      if (this.stream) {
        this.stream.getTracks().forEach(t => t.stop());
        this.stream = null;
      }
      if (this.ctx) {
        this.ctx.close().catch(() => {});
        this.ctx = null;
      }
    }

    cancel() {
      this.cleanup();
      this.chunks = [];
    }

    async stop() {
      const sampleRate = this.sampleRate;
      const peakLevel = this.peakLevel;
      const chunks = this.chunks;
      this.cleanup();
      this.chunks = [];

      const totalLen = chunks.reduce((sum, c) => sum + c.length, 0);
      if (totalLen === 0) {
        return { blob: null, durationSec: 0, peakLevel: 0 };
      }
      const merged = new Float32Array(totalLen);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.length;
      }

      const samples16k = await resampleFloat32AntiAliased(merged, sampleRate, 16000);
      const wavBlob = encodeWav16k(samples16k, 16000);
      const durationSec = Number((samples16k.length / 16000).toFixed(1));
      return { blob: wavBlob, durationSec, peakLevel };
    }
  }

  async function resampleFloat32AntiAliased(buffer, srcRate, dstRate) {
    if (srcRate === dstRate || srcRate <= 0 || buffer.length === 0) return buffer;
    // Prefer native browser OfflineAudioContext polyphase anti-aliased resampler
    const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (OfflineCtx) {
      try {
        const targetLen = Math.max(1, Math.ceil((buffer.length * dstRate) / srcRate));
        const off = new OfflineCtx(1, targetLen, dstRate);
        const audioBuf = off.createBuffer(1, buffer.length, srcRate);
        audioBuf.copyToChannel(buffer, 0);
        const src = off.createBufferSource();
        src.buffer = audioBuf;
        src.connect(off.destination);
        src.start(0);
        const rendered = await off.startRendering();
        return rendered.getChannelData(0);
      } catch {
        // Fallback below
      }
    }
    // Boxcar-averaged fallback downsampling (avoids aliasing distortion)
    const ratio = srcRate / dstRate;
    const newLen = Math.max(1, Math.round(buffer.length / ratio));
    const result = new Float32Array(newLen);
    if (ratio > 1) {
      for (let i = 0; i < newLen; i++) {
        const start = Math.floor(i * ratio);
        const end = Math.min(buffer.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
        let sum = 0;
        for (let j = start; j < end; j++) sum += buffer[j];
        result[i] = sum / (end - start);
      }
    } else {
      for (let i = 0; i < newLen; i++) {
        const idx = i * ratio;
        const i0 = Math.floor(idx);
        const i1 = Math.min(buffer.length - 1, i0 + 1);
        const frac = idx - i0;
        result[i] = buffer[i0] * (1 - frac) + buffer[i1] * frac;
      }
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

  async function decodeAudioFileToWav16k(file) {
    const rawBuf = await file.arrayBuffer();
    // Fast-path: already standard RIFF WAVE PCM file -> send directly if small/clean or still decode/resample
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      return { blob: file, durationSec: 1.0 };
    }
    const ctx = new AudioCtx();
    try {
      const decoded = await ctx.decodeAudioData(rawBuf.slice(0));
      const len = decoded.length;
      const chCount = decoded.numberOfChannels || 1;
      const mono = new Float32Array(len);
      for (let ch = 0; ch < chCount; ch++) {
        const data = decoded.getChannelData(ch);
        for (let i = 0; i < len; i++) mono[i] += data[i] / chCount;
      }
      const samples16k = await resampleFloat32AntiAliased(mono, decoded.sampleRate, 16000);
      const wavBlob = encodeWav16k(samples16k, 16000);
      const durationSec = Number((samples16k.length / 16000).toFixed(1));
      return { blob: wavBlob, durationSec };
    } finally {
      try { await ctx.close(); } catch {}
    }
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
    const { timeoutMs = 0, ...rest } = options;
    const opts = { ...rest };
    if (opts.body && !(opts.body instanceof FormData) && typeof opts.body !== 'string') {
      opts.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
      opts.body = JSON.stringify(opts.body);
    }
    let ctrl = null;
    let timer = null;
    if (timeoutMs > 0 && typeof AbortController !== 'undefined' && !opts.signal) {
      ctrl = new AbortController();
      opts.signal = ctrl.signal;
      timer = setTimeout(() => ctrl.abort(), timeoutMs);
    }
    try {
      const res = await fetch(url, opts);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(data.error || `请求失败 (${res.status})`);
        err.data = data;
        err.status = res.status;
        throw err;
      }
      return data;
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error('网络超时，请重新长按说话重试');
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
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

  function isInsecureHttpOrigin() {
    if (window.isSecureContext || location.protocol === 'https:') return false;
    if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') return false;
    return true;
  }

  function getHttpsVoiceUrl() {
    if (location.protocol === 'https:') return location.href;
    if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') return null;
    if (state.network?.publicUrl && state.network.publicUrl.startsWith('https://')) {
      return state.network.publicUrl;
    }
    const httpsPort = state.network?.httpsPort || 3443;
    return `https://${location.hostname}:${httpsPort}${location.pathname}${location.search}`;
  }

  function triggerHttpAudioCapture() {
    if (!ensureUserSelected()) return;
    if (voiceHold.isTranscribing) {
      toast('正在识别上一段语音，请稍候...');
      return;
    }
    const input = $('#httpAudioCaptureInput');
    if (!input) return;
    input.value = '';
    input.click();
  }

  function showMicSecurityTip({ openDrawer = true } = {}) {
    const tipEl = $('#micHttpsTip');
    if (!tipEl) return;
    if (openDrawer) openVoiceDrawer({ focusInput: false });
    const httpsUrl = getHttpsVoiceUrl();
    const hasHttpsPort = Boolean(state.network?.httpsPort || (state.network?.publicUrl && state.network.publicUrl.startsWith('https://')));
    const originStr = location.origin;
    const httpsErrNote = state.network?.httpsError
      ? `<div style="color:#9a3412">服务端 HTTPS 提示：${escapeHtml(state.network.httpsError)}</div>`
      : '';

    if (httpsUrl && hasHttpsPort) {
      tipEl.innerHTML = `
        <span>当前为普通 <strong>HTTP</strong> 地址（${escapeHtml(originStr)}），浏览器安全策略禁止网页直接长按调用麦克风。请任选以下方式：</span>
        <div class="mic-https-actions">
          <a class="mic-https-btn" href="${escapeHtml(httpsUrl)}">一键切换 HTTPS 语音版</a>
          <button type="button" class="mic-https-btn secondary" data-action="http-audio-capture">🎙️ 本页直接录音（HTTP/微信可用）</button>
        </div>
        <span>① 点「HTTPS 语音版」支持长按悬浮话筒说话（首次若提示证书风险，手机请用系统浏览器点「高级 → 继续前往」一次即可；需确保 3443 端口已放行）。</span>
        <details class="mic-flag-details">
          <summary>② 电脑 Chrome/Edge 永久放行本 HTTP 地址（零证书警告）</summary>
          <div style="margin-top:4px">
            地址栏打开 <code>chrome://flags/#unsafely-treat-insecure-origin-as-secure</code>（Edge 用 <code>edge://flags/...</code>），设为 <strong>Enabled</strong>，填入 <code>${escapeHtml(originStr)}</code> 并重启浏览器，以后此 HTTP 地址永久支持直接语音！
            <button type="button" class="btn-chip" data-action="copy-insecure-origin" style="margin-left:4px;padding:1px 6px;font-size:11px">复制本地址</button>
          </div>
        </details>
        <span>③ 也可直接点上方输入框，用手机键盘语音键或电脑 <strong>Win+H</strong>，说完自动识别。</span>
      `;
    } else if (httpsUrl) {
      tipEl.innerHTML = `
        <span>当前为普通 <strong>HTTP</strong> 地址，浏览器会拦截网页麦克风（服务端 HTTPS 端口暂未开启）。</span>
        ${httpsErrNote}
        <div class="mic-https-actions">
          <button type="button" class="mic-https-btn" data-action="http-audio-capture">🎙️ 本页直接录音识别（HTTP/微信可用）</button>
        </div>
        <details class="mic-flag-details">
          <summary>电脑 Chrome/Edge 永久放行本 HTTP 地址（免 HTTPS）</summary>
          <div style="margin-top:4px">
            打开 <code>chrome://flags/#unsafely-treat-insecure-origin-as-secure</code>，启用并填入 <code>${escapeHtml(originStr)}</code> 重启浏览器即可。
            <button type="button" class="btn-chip" data-action="copy-insecure-origin" style="margin-left:4px;padding:1px 6px;font-size:11px">复制本地址</button>
          </div>
        </details>
        <span>或确认服务端 3443 端口放行后访问 <strong>${escapeHtml(httpsUrl)}</strong>，也可点上方输入框使用键盘语音 / <strong>Win+H</strong>。</span>
      `;
    } else {
      tipEl.innerHTML = `
        <span>浏览器未授权麦克风（请在地址栏左侧允许麦克风权限）。您也可以点下方按钮直接录音识别，或使用键盘语音键：</span>
        <div class="mic-https-actions">
          <button type="button" class="mic-https-btn secondary" data-action="http-audio-capture">🎙️ 选择/录制语音文件识别</button>
        </div>
      `;
    }
    tipEl.classList.remove('hidden');
  }

  function maybeShowHttpVoiceBanner() {
    if (!isInsecureHttpOrigin()) return;
    if ($('#httpVoiceNoticeBanner')) return;
    const httpsUrl = getHttpsVoiceUrl();
    const hasHttps = Boolean(state.network?.httpsPort || (state.network?.publicUrl && state.network.publicUrl.startsWith('https://')));
    const bar = document.createElement('div');
    bar.id = 'httpVoiceNoticeBanner';
    bar.style.cssText = 'background:#145c75;color:#fff;padding:7px 14px;font-size:12.5px;display:flex;align-items:center;justify-content:center;gap:10px;flex-wrap:wrap;';
    bar.innerHTML = `
      <span>🎤 当前为普通 HTTP 网页，浏览器默认禁止长按麦克风；可切 HTTPS 语音版或直接点右侧录音</span>
      ${hasHttps && httpsUrl ? `<a href="${escapeHtml(httpsUrl)}" style="background:#fff;color:#145c75;text-decoration:none;border-radius:6px;padding:3px 10px;font-weight:700;font-size:12px">一键切换 HTTPS 语音版</a>` : ''}
      <button type="button" id="btnBannerHttpCapture" style="background:rgba(255,255,255,.18);color:#fff;border:1px solid rgba(255,255,255,.55);border-radius:6px;padding:3px 10px;font-weight:600;cursor:pointer;font-size:12px">本页直接录音</button>
      <button type="button" id="btnDismissHttpVoiceBanner" aria-label="关闭提示" style="background:transparent;border:none;color:rgba(255,255,255,.82);cursor:pointer;font-size:14px;padding:0 4px">✕</button>
    `;
    document.body.prepend(bar);
    $('#btnBannerHttpCapture')?.addEventListener('click', () => triggerHttpAudioCapture());
    $('#btnDismissHttpVoiceBanner')?.addEventListener('click', () => bar.remove());
  }

  function updateAsrStatusDot(asrInfo) {
    const dot = $('#asrStatusPill');
    if (!dot || !asrInfo) return;
    const isHealthy = Boolean(asrInfo.modelExists && asrInfo.nativeBinExists !== false && !asrInfo.error);
    if (isHealthy) {
      dot.classList.add('done');
      dot.title = `${asrInfo.engine || '本地离线语音已就绪'}${asrInfo.ready ? '（已预热）' : '（就绪，点击可预热）'}`;
    } else {
      dot.classList.remove('done');
      if (asrInfo.error) {
        dot.title = `语音引擎异常：${asrInfo.error}（点击重试加载）`;
      } else if (asrInfo.nativeBinExists === false) {
        dot.title = `离线语音组件 (${asrInfo.nativePkgName || 'sherpa-onnx'}) 安装中，请稍候（点击重试）`;
      } else {
        dot.title = '本地离线语音模型后台下载中（稍候自动就绪，点击可刷新状态）';
      }
    }
  }

  async function checkAndWarmupAsrStatus() {
    try {
      const st = await api('/api/asr/status');
      state.asr = st;
      updateAsrStatusDot(st);
      if (st.ready) {
        toast(`离线语音引擎已就绪：${st.engine}`, 'success');
        return;
      }
      if (!st.modelExists) {
        toast('离线语音模型仍在后台下载中，完成后会自动启用（也可先用键盘语音或打字）', 'info');
        return;
      }
      toast('正在加载离线语音引擎，请稍候...', 'info');
      const warm = await api('/api/asr/warmup', { method: 'POST', timeoutMs: 25000 });
      state.asr = warm;
      updateAsrStatusDot(warm);
      toast(`离线语音引擎加载成功：${warm.engine}`, 'success');
    } catch (err) {
      toast(`语音引擎自检：${err.message}`, 'error');
    }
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
    if (Array.isArray(payload.patrolledDates)) {
      setPatrolledDates(payload.patrolledDates);
    } else {
      renderDateSwitcherState();
      renderHistoryDateGuard();
    }
    renderTopbarMeta();
    renderPatrolView(flashClassCode);
    renderFeedbackView();
    if ($('#voiceInput')?.value.trim() && !state.voicePreviewItems.length && getCurrentVoiceTargetSession()) {
      runVoiceParse({ silent: true });
    }
  }

  function handleWsMessage(msg) {
    if (msg.type === 'presence') {
      state.online = msg.online || [];
      renderPresence();
    } else if (msg.type === 'day_synced') {
      if (Array.isArray(msg.patrolledDates)) {
        setPatrolledDates(msg.patrolledDates);
      }
      if (msg.date === state.currentDate) {
        applyDayPayload(msg, msg.flashClassCode || null);
        if (msg.actor && msg.actor !== state.currentUser) {
          toast(`${msg.actor} 更新了今日巡堂记录`);
        }
      }
    } else if (msg.type === 'feedback_updated') {
      if (Array.isArray(msg.patrolledDates)) {
        setPatrolledDates(msg.patrolledDates);
      }
      if (msg.date === state.currentDate) {
        state.dayInfo = msg.day;
        renderFeedbackView();
        renderDateSwitcherState();
        renderHistoryDateGuard();
      }
      loadHistory();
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
      if (Array.isArray(msg.patrolledDates)) {
        setPatrolledDates(msg.patrolledDates);
      }
      if (msg.schoolTeachers) {
        state.schoolTeachers = msg.schoolTeachers;
        renderSchoolTeacherDatalist();
      }
      renderTermControls();
      renderGradeTabLabels();
      renderSettingsForm();
      state.fullTimetable = null;
      if (state.activeTab === 'timetable') {
        if (state.ttSubView === 'full') loadFullTimetable(true);
        else loadTimetable();
      }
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
      state.fullTimetable = null;
      if (state.activeTab === 'timetable') {
        if (state.ttSubView === 'full') loadFullTimetable(true);
        else loadTimetable();
      }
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
              ${!t.isActive ? `<button type="button" class="btn-outline btn-sm btn-switch-term" data-term-id="${escapeHtml(t.id)}">切换</button>` : ''}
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
  function openPasscodeModal() {
    const modal = $('#passcodeModal');
    const errEl = $('#passcodeError');
    if (errEl) errEl.classList.add('hidden');
    if (modal) modal.classList.remove('hidden');
    setTimeout(() => $('#passcodeInput')?.focus(), 50);
  }

  async function bootstrapApp() {
    try {
      const boot = await api('/api/bootstrap');
      $('#passcodeModal')?.classList.add('hidden');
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
      if (Array.isArray(boot.patrolledDates)) {
        setPatrolledDates(boot.patrolledDates);
      }

      $('#datePicker').value = state.currentDate;
      renderDateSwitcherState();
      $('#schoolTitle').textContent = `${state.settings.schoolName} · 课堂巡查协作平台`;

      updateAsrStatusDot(state.asr);
      maybeShowHttpVoiceBanner();
      if (state.asr && (!state.asr.modelExists || state.asr.nativeBinExists === false || !state.asr.ready)) {
        let pollAttempts = 0;
        const asrPollTimer = setInterval(async () => {
          pollAttempts += 1;
          try {
            const st = await api('/api/asr/status');
            state.asr = st;
            updateAsrStatusDot(st);
            if ((st.modelExists && st.nativeBinExists !== false && st.ready) || pollAttempts >= 36) {
              clearInterval(asrPollTimer);
            }
          } catch {
            if (pollAttempts >= 36) clearInterval(asrPollTimer);
          }
        }, 8000);
      }

      const cp = boot.currentPeriod;
      if (cp) {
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
      if (err.status === 401 || err.data?.code === 'AUTH_REQUIRED') {
        openPasscodeModal();
        return;
      }
      toast(`初始化失败：${err.message}`, 'error');
    }
  }

  async function init() {
    bindEvents();
    $('#passcodeForm')?.addEventListener('submit', async ev => {
      ev.preventDefault();
      const input = $('#passcodeInput');
      const errEl = $('#passcodeError');
      const btn = $('#btnSubmitPasscode');
      const passcode = (input?.value || '').trim();
      if (!passcode) return;
      if (btn) btn.disabled = true;
      if (errEl) errEl.classList.add('hidden');
      try {
        await api('/api/auth/login', { method: 'POST', body: { passcode } });
        if (input) input.value = '';
        await bootstrapApp();
      } catch (e) {
        if (errEl) {
          errEl.textContent = e.message || '口令不正确';
          errEl.classList.remove('hidden');
        }
      } finally {
        if (btn) btn.disabled = false;
      }
    });
    await bootstrapApp();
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
        <button type="button" id="btnBannerSyncNow" style="background:#fff;color:#167956;border:none;border-radius:6px;padding:4px 12px;font-weight:700;cursor:pointer;font-size:12.5px">立即更新</button>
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
    renderDateSwitcherState();
    renderHistoryDateGuard();

    const patrolData = await api(`/api/patrol/${dateStr}`);
    const wd = parseDateWeekday(dateStr);
    if (wd >= 1 && wd <= 5) {
      state.ttFilter.weekday = wd;
    }

    applyDayPayload(patrolData);
    renderHistory();
    if (state.activeTab === 'timetable') {
      loadTimetable();
    }
  }

  async function loadHistory() {
    try {
      const data = await api('/api/history?limit=20');
      state.history = data.days || [];
      if (Array.isArray(data.patrolledDates)) {
        setPatrolledDates(data.patrolledDates);
      }
      renderHistory();
    } catch {
      // ignore
    }
  }

  // ==================== MARKED PATROL CALENDAR & ANTI-MISTAKE GUARD ====================
  function setPatrolledDates(list) {
    const map = new Map();
    for (const item of list || []) {
      if (item && item.date) {
        map.set(item.date, {
          date: item.date,
          sessionCount: Number(item.sessionCount || 0),
          entryCount: Number(item.entryCount || 0),
          feedbackDone: Boolean(item.feedbackDone)
        });
      }
    }
    state.patrolledDatesMap = map;
    renderDateSwitcherState();
    renderHistoryDateGuard();
    const backdrop = $('#calendarBackdrop');
    if (backdrop && !backdrop.classList.contains('hidden')) {
      renderCalendarGrid();
    }
  }

  function renderDateSwitcherState() {
    const dateStr = state.currentDate || state.today || '';
    const hiddenInput = $('#datePicker');
    if (hiddenInput && dateStr) hiddenInput.value = dateStr;
    const labelEl = $('#datePickerLabel');
    if (labelEl) labelEl.textContent = dateStr || '----';

    const btn = $('#btnOpenCalendar');
    const badge = $('#datePatrolledBadge');
    const mark = dateStr ? state.patrolledDatesMap.get(dateStr) : null;
    if (btn) {
      btn.classList.toggle('is-patrolled', Boolean(mark));
      if (mark) {
        const detail = `${mark.sessionCount}节次/${mark.entryCount}条${mark.feedbackDone ? '·反馈已完成' : ''}`;
        btn.title = `${dateStr} 已巡课（${detail}），点击打开巡堂日历`;
      } else {
        btn.title = '打开巡堂日历（绿色标记为已巡课日期）';
      }
    }
    if (badge) {
      if (mark) {
        badge.textContent = mark.feedbackDone ? '已巡✓' : '已巡';
        badge.classList.toggle('is-done', Boolean(mark.feedbackDone));
        badge.classList.remove('hidden');
      } else {
        badge.classList.add('hidden');
      }
    }
  }

  function renderHistoryDateGuard() {
    const box = $('#historyDateGuard');
    if (!box) return;
    if (!state.currentDate || !state.today || state.currentDate === state.today) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    const mark = state.patrolledDatesMap.get(state.currentDate);
    if (mark) {
      const parts = [];
      if (mark.sessionCount > 0) parts.push(`已巡 ${mark.sessionCount} 节次`);
      if (mark.entryCount > 0) parts.push(`${mark.entryCount} 条记录`);
      if (mark.feedbackDone) parts.push('反馈已完成');
      const detail = parts.length ? `（${parts.join(' · ')}）` : '';
      box.classList.remove('is-unpatrolled-past', 'hidden');
      box.innerHTML = `
        <span class="history-date-guard-text">⚠️ 当前正在查看已巡日期 <strong>${escapeHtml(state.currentDate)}</strong>${escapeHtml(detail)}，请注意防误触修改历史巡堂记录</span>
        <button type="button" class="history-date-guard-btn" id="btnReturnTodayFromGuard">返回今天</button>
      `;
    } else {
      box.classList.add('is-unpatrolled-past');
      box.classList.remove('hidden');
      box.innerHTML = `
        <span class="history-date-guard-text">📅 当前正在查看非今日日期 <strong>${escapeHtml(state.currentDate)}</strong>（尚未巡课）</span>
        <button type="button" class="history-date-guard-btn" id="btnReturnTodayFromGuard">返回今天</button>
      `;
    }
  }

  function formatYmd(year, month1, day) {
    return `${year}-${String(month1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  function openCalendarPopover() {
    const baseDate = state.currentDate || state.today || '2026-01-01';
    const [y, m] = baseDate.split('-').map(Number);
    state.calYear = y || new Date().getFullYear();
    state.calMonth = m || (new Date().getMonth() + 1);
    renderCalendarGrid();
    const backdrop = $('#calendarBackdrop');
    if (backdrop) backdrop.classList.remove('hidden');
    $('#btnOpenCalendar')?.setAttribute('aria-expanded', 'true');
    api('/api/calendar-marks')
      .then(data => {
        if (Array.isArray(data?.patrolledDates)) {
          setPatrolledDates(data.patrolledDates);
        }
      })
      .catch(() => {});
  }

  function closeCalendarPopover() {
    const backdrop = $('#calendarBackdrop');
    if (backdrop) backdrop.classList.add('hidden');
    $('#btnOpenCalendar')?.setAttribute('aria-expanded', 'false');
  }

  function shiftCalendarMonth(delta) {
    const dt = new Date(state.calYear, (state.calMonth - 1) + delta, 1);
    state.calYear = dt.getFullYear();
    state.calMonth = dt.getMonth() + 1;
    renderCalendarGrid();
  }

  function renderCalendarGrid() {
    const grid = $('#calendarGrid');
    if (!grid) return;
    const year = state.calYear || new Date().getFullYear();
    const month = state.calMonth || (new Date().getMonth() + 1);

    const titleEl = $('#calMonthTitle');
    if (titleEl) titleEl.textContent = `${year}年${month}月`;

    const firstDay = new Date(year, month - 1, 1);
    const firstDow = firstDay.getDay() === 0 ? 7 : firstDay.getDay(); // 1=Mon..7=Sun
    const daysInMonth = new Date(year, month, 0).getDate();
    const prevMonthLastDate = new Date(year, month - 1, 0).getDate();

    const prefix = `${year}-${String(month).padStart(2, '0')}-`;
    let monthPatrolledCount = 0;
    for (const key of state.patrolledDatesMap.keys()) {
      if (key.startsWith(prefix)) monthPatrolledCount += 1;
    }
    const statEl = $('#calMonthStat');
    if (statEl) statEl.textContent = `本月已巡 ${monthPatrolledCount} 天`;

    const cells = [];
    const totalCells = 42;
    for (let i = 0; i < totalCells; i++) {
      const offset = i - (firstDow - 1);
      let cellYear = year;
      let cellMonth = month;
      let cellDay = offset + 1;
      let isOtherMonth = false;

      if (offset < 0) {
        isOtherMonth = true;
        const prevDt = new Date(year, month - 2, 1);
        cellYear = prevDt.getFullYear();
        cellMonth = prevDt.getMonth() + 1;
        cellDay = prevMonthLastDate + offset + 1;
      } else if (cellDay > daysInMonth) {
        isOtherMonth = true;
        const nextDt = new Date(year, month, 1);
        cellYear = nextDt.getFullYear();
        cellMonth = nextDt.getMonth() + 1;
        cellDay = cellDay - daysInMonth;
      }

      const ymd = formatYmd(cellYear, cellMonth, cellDay);
      const mark = state.patrolledDatesMap.get(ymd);
      const isToday = ymd === state.today;
      const isSelected = ymd === state.currentDate;

      const classes = ['cal-day'];
      if (isOtherMonth) classes.push('is-other-month');
      if (mark) classes.push('is-patrolled');
      if (mark && mark.feedbackDone) classes.push('is-feedback-done');
      if (isToday) classes.push('is-today');
      if (isSelected) classes.push('is-selected');

      let tagHtml = '';
      if (mark) {
        tagHtml = `<span class="cal-day-tag">${mark.feedbackDone ? '已巡✓' : '已巡'}</span>`;
      } else if (isToday) {
        tagHtml = `<span class="cal-day-tag">今天</span>`;
      }

      let tip = `${ymd}（未巡课）`;
      if (mark) {
        const parts = [];
        if (mark.sessionCount > 0) parts.push(`已巡 ${mark.sessionCount} 节次`);
        if (mark.entryCount > 0) parts.push(`${mark.entryCount} 条记录`);
        if (mark.feedbackDone) parts.push('反馈已完成');
        tip = `${ymd}（${parts.join('，') || '已巡课'}）`;
      }

      cells.push(`
        <button type="button" class="${classes.join(' ')}" data-cal-date="${ymd}" title="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}"${isSelected ? ' aria-current="date"' : ''}>
          <span class="cal-day-num">${cellDay}</span>
          ${tagHtml}
        </button>
      `);
    }

    grid.innerHTML = cells.join('');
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
  }

  // ==================== RENDERING: PATROL SHEET (SELECTED SESSIONS ONLY) ====================
  function getGradeActiveSlots(grade) {
    const gs = state.dayInfo?.grade_slots?.[grade] || { early: false, am: null, pm: null };
    const list = [];
    if (gs.early) {
      list.push({ grade, slot: 'early', periodNum: 0, label: '早自习', shortLabel: '早自习' });
    }
    if (gs.am) {
      list.push({ grade, slot: 'am', periodNum: Number(gs.am), label: `上午第 ${gs.am} 节`, shortLabel: `上午${gs.am}` });
    }
    if (gs.pm) {
      list.push({ grade, slot: 'pm', periodNum: Number(gs.pm), label: `下午第 ${gs.pm} 节`, shortLabel: `下午${gs.pm}` });
    }
    return list;
  }

  function getAllSelectedSessions() {
    const all = [];
    for (const g of ['七年级', '八年级', '九年级']) {
      all.push(...getGradeActiveSlots(g));
    }
    return all;
  }

  function renderTodaySessionsBar() {
    const bar = $('#todaySessionsBar');
    const sessions = getAllSelectedSessions();
    const gc = state.settings?.gradesConfig || [];

    // Sync grade tab labels with compact selected-session indicators
    $$('#patrolGradeTabs .grade-tab').forEach(btn => {
      const g = btn.dataset.grade;
      if (g === 'all') {
        btn.textContent = sessions.length > 0 ? `今日已选汇总 (${sessions.length})` : '今日已选汇总';
        return;
      }
      const gSlots = getGradeActiveSlots(g);
      const cfg = gc.find(x => x.grade === g);
      const rangeText = cfg ? `${cfg.prefix}01-${cfg.prefix}${String(cfg.count).padStart(2, '0')}` : '';
      if (gSlots.length > 0) {
        btn.innerHTML = `${escapeHtml(g)} <span class="tab-picked-badge">${escapeHtml(gSlots.map(s => s.shortLabel).join(' · '))}</span>`;
      } else {
        btn.textContent = rangeText ? `${g} (${rangeText})` : g;
      }
    });

    if (!bar) return;
    if (sessions.length === 0) {
      bar.innerHTML = `
        <span class="tsb-title">今日已选查课 <strong>0 / 3</strong> 次</span>
        <span class="tsb-empty">尚未选课 — 请在下方点选您今天要查的那一节课，选中后才会出现对应登记表</span>
      `;
    } else {
      bar.innerHTML = `
        <span class="tsb-title">今日已选查课 <strong>${sessions.length} / 3</strong> 次：</span>
        <div class="tsb-pills">
          ${sessions.map(s => `
            <span class="session-pill" data-grade="${escapeHtml(s.grade)}" data-slot="${s.slot}" title="点击查看 ${escapeHtml(s.grade)} ${escapeHtml(s.label)}">
              <span class="session-pill-main">✓ ${escapeHtml(s.grade)} · ${escapeHtml(s.label)}</span>
              <button type="button" class="session-pill-x" data-grade="${escapeHtml(s.grade)}" data-slot="${s.slot}" title="取消此节巡查">✕</button>
            </span>
          `).join('')}
        </div>
      `;
    }
  }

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

    renderTodaySessionsBar();

    const entryMap = new Map();
    for (const e of state.entries) {
      entryMap.set(`${e.class_code}:${e.slot}`, e);
    }

    const gradesToShow = state.activeGrade === 'all' ? ['七年级', '八年级', '九年级'] : [state.activeGrade];
    const container = $('#patrolTableContainer');

    if (isMobileView()) {
      renderMobileSlotTabsForSelection(gradesToShow);
      container.innerHTML = renderMobilePatrolView(gradesToShow, entryMap);
    } else {
      container.innerHTML = renderDesktopPatrolTables(gradesToShow, entryMap, flashClassCode);
    }
    updateVoiceTargetHint();
  }

  function renderDesktopPatrolTables(grades, entryMap, flashClassCode) {
    const [y, m, d] = state.currentDate.split('-').map(Number);
    const wdChar = WEEKDAY_SHORT[parseDateWeekday(state.currentDate)] || '';
    const actualAll = getActualPatrollersText();
    const isAllView = state.activeGrade === 'all';

    if (isAllView) {
      const selectedGrades = grades.filter(g => getGradeActiveSlots(g).length > 0);
      if (selectedGrades.length === 0) {
        return `
          <div class="patrol-empty-prompt">
            <div class="pep-title">今日尚未选择任何查课节次</div>
            <p class="pep-desc">每天通常只查 3 次课（如早自习、上午某 1 节、下午某 1 节）。请先点选对应年级并选择要查的那一节课，系统才会生成当次巡堂登记表。</p>
            <div class="pep-actions">
              <button type="button" class="btn-outline btn-sm btn-jump-grade" data-grade="七年级">去选七年级</button>
              <button type="button" class="btn-outline btn-sm btn-jump-grade" data-grade="八年级">去选八年级</button>
              <button type="button" class="btn-outline btn-sm btn-jump-grade" data-grade="九年级">去选九年级</button>
            </div>
          </div>
        `;
      }
      grades = selectedGrades;
    }

    return grades.map(grade => {
      const activeSlots = getGradeActiveSlots(grade);
      const selectorHtml = renderGradeSlotSelectorBar(grade);

      // Do NOT show any empty table until the user selects at least 1 period for this grade!
      if (activeSlots.length === 0) {
        return `
          ${selectorHtml}
          <div class="patrol-empty-prompt">
            <div class="pep-title">【${escapeHtml(grade)}】尚未选择今日巡查节次</div>
            <p class="pep-desc">请在上方点击您今天要查的那一节课（<strong>早自习</strong> / <strong>上午第 1–4 节</strong> / <strong>下午第 5–7 节</strong>），选中后立即出现该节次的登记表格，并自动填入任课教师与默认 <strong>A</strong> 等第。</p>
          </div>
        `;
      }

      const classes = state.settings.classes.filter(c => c.grade === grade);
      const gradeRecorders = [...new Set(
        state.entries.filter(e => classes.some(c => c.classCode === e.class_code) && e.recorder).map(e => e.recorder)
      )];
      const recText = gradeRecorders.join('、') || actualAll || '待巡查';

      const teacherCellHtml = (clsCode, slot, e) => {
        return `<td class="teacher-cell" data-class="${clsCode}" data-slot="${slot}" data-period="${e.period_num || 0}" data-teacher="${escapeHtml(e.teacher || '')}" title="点击修改临时换课/代课教师">${escapeHtml(e.teacher)}</td>`;
      };

      const ratingHtml = r => r ? `<span class="rating-badge">${escapeHtml(r)}</span>` : '';

      // Build ONLY headers & cells for selected activeSlots!
      const topHeaderHtml = activeSlots.map(s => {
        const colSpan = s.slot === 'early' ? 3 : 4;
        return `<th colspan="${colSpan}">${escapeHtml(s.label)}</th>`;
      }).join('');

      const subHeaderHtml = activeSlots.map(s => {
        if (s.slot === 'early') {
          return '<th>教师（点名可换课）</th><th>课堂情况记载</th><th>等第</th>';
        }
        return '<th>节次</th><th>教师（点名可换课）</th><th>课堂情况记载</th><th>等第</th>';
      }).join('');

      const rowsHtml = classes.map(cls => {
        const flashCls = flashClassCode === cls.classCode ? 'flash-row' : '';
        const cellsHtml = activeSlots.map(s => {
          const e = entryMap.get(`${cls.classCode}:${s.slot}`) || {};
          if (s.slot === 'early') {
            return `
              ${teacherCellHtml(cls.classCode, 'early', e)}
              <td class="slot-cell cell-content" data-class="${cls.classCode}" data-slot="early">${escapeHtml(e.content)}</td>
              <td class="slot-cell" data-class="${cls.classCode}" data-slot="early">${ratingHtml(e.rating)}</td>
            `;
          }
          return `
            <td class="slot-cell" data-class="${cls.classCode}" data-slot="${s.slot}">${e.period_num || s.periodNum || ''}</td>
            ${teacherCellHtml(cls.classCode, s.slot, e)}
            <td class="slot-cell cell-content" data-class="${cls.classCode}" data-slot="${s.slot}">${escapeHtml(e.content)}</td>
            <td class="slot-cell" data-class="${cls.classCode}" data-slot="${s.slot}">${ratingHtml(e.rating)}</td>
          `;
        }).join('');

        return `
          <tr class="${flashCls}" data-class="${cls.classCode}">
            <td class="col-class" title="${escapeHtml(cls.displayName)}">${cls.classCode}</td>
            ${cellsHtml}
          </tr>
        `;
      }).join('');

      const slotSummary = activeSlots.map(s => s.label).join(' · ');

      return `
        ${selectorHtml}
        <div class="patrol-section-head">
          <h3>课堂巡查记载表（${escapeHtml(grade)} · ${escapeHtml(slotSummary)}）</h3>
          <div class="patrol-section-meta">
            <span>第 ${state.weekNum} 周</span>
            <span>${y} 年 ${m} 月 ${d} 日</span>
            <span>星期 ${wdChar}</span>
            <span>巡查记载：${escapeHtml(recText)}</span>
          </div>
        </div>
        <div class="table-scroll">
          <table class="patrol-table patrol-table-focused">
            <thead>
              <tr>
                <th rowspan="2">班级</th>
                ${topHeaderHtml}
              </tr>
              <tr>
                ${subHeaderHtml}
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      `;
    }).join('');
  }

  function renderMobileSlotTabsForSelection(grades) {
    const tabWrap = $('#mobileSlotTabs');
    if (!tabWrap) return;
    const activeSlotMap = new Map();
    for (const g of grades) {
      for (const s of getGradeActiveSlots(g)) {
        if (!activeSlotMap.has(s.slot)) activeSlotMap.set(s.slot, s.label);
      }
    }
    const keys = [...activeSlotMap.keys()];
    if (keys.length === 0) {
      tabWrap.classList.add('hidden');
      return;
    }
    tabWrap.classList.remove('hidden');
    if (state.mobileSlot !== 'logged' && !activeSlotMap.has(state.mobileSlot)) {
      state.mobileSlot = keys[0];
    }
    tabWrap.innerHTML = [
      ...keys.map(k => `<button class="slot-pill ${state.mobileSlot === k ? 'active' : ''}" data-slot="${k}">${escapeHtml(activeSlotMap.get(k))}</button>`),
      `<button class="slot-pill ${state.mobileSlot === 'logged' ? 'active' : ''}" data-slot="logged">问题/表扬</button>`
    ].join('');
  }

  function renderMobilePatrolView(grades, entryMap) {
    const isAllView = state.activeGrade === 'all';
    if (isAllView) {
      const selectedGrades = grades.filter(g => getGradeActiveSlots(g).length > 0);
      if (selectedGrades.length === 0) {
        return `
          <div class="patrol-empty-prompt">
            <div class="pep-title">今日尚未选择任何查课节次</div>
            <p class="pep-desc">请先点击对应年级并选择要查的那一节课，选中后才会显示当次登记卡片。</p>
            <div class="pep-actions">
              <button type="button" class="btn-outline btn-sm btn-jump-grade" data-grade="七年级">去选七年级</button>
              <button type="button" class="btn-outline btn-sm btn-jump-grade" data-grade="八年级">去选八年级</button>
              <button type="button" class="btn-outline btn-sm btn-jump-grade" data-grade="九年级">去选九年级</button>
            </div>
          </div>
        `;
      }
      grades = selectedGrades;
    }

    return grades.map(grade => {
      const activeSlots = getGradeActiveSlots(grade);
      const selectorHtml = renderGradeSlotSelectorBar(grade);
      if (activeSlots.length === 0) {
        return `
          ${selectorHtml}
          <div class="patrol-empty-prompt">
            <div class="pep-title">【${escapeHtml(grade)}】尚未选择今日巡查节次</div>
            <p class="pep-desc">请在上方点选您要查的那一节课，选中后才会出现对应班级卡片并自动标 <strong>A</strong>。</p>
          </div>
        `;
      }
      return selectorHtml + renderMobilePatrolCards([grade], entryMap, activeSlots);
    }).join('');
  }

  function renderMobilePatrolCards(grades, entryMap, activeSlots = []) {
    const classes = state.settings.classes.filter(c => grades.includes(c.grade));

    if (state.mobileSlot === 'logged') {
      const flagged = state.entries.filter(e =>
        classes.some(c => c.classCode === e.class_code) && (e.category !== 'normal' || (e.content || '').trim())
      );
      if (flagged.length === 0) {
        return `<div class="chat-empty" style="padding:20px 0">暂无问题或表扬记录（未登记问题的班级在选中节次后已自动标记为 A）</div>`;
      }
      return `<div class="mobile-patrol-list" style="margin-top:8px">${flagged.map(e => {
        return `
          <div class="m-patrol-card" data-class="${e.class_code}" data-slot="${e.slot}">
            <div class="m-patrol-main">
              <div class="m-patrol-head">
                <span class="m-class-code">${e.class_code}班</span>
                <span class="m-teacher">${periodLabelFromSlot(e.slot, e.period_num)}</span>
                ${e.teacher ? `<span class="m-teacher m-teacher-edit" data-class="${e.class_code}" data-slot="${e.slot}" data-period="${e.period_num || 0}" data-teacher="${escapeHtml(e.teacher)}">${escapeHtml(e.teacher)}</span>` : ''}
              </div>
              <div class="m-content">${escapeHtml(e.content || '正常上课')}${e.recorder ? ` · 记:${escapeHtml(e.recorder)}` : ''}</div>
            </div>
            <div>${e.rating ? `<span class="rating-badge">${escapeHtml(e.rating)}</span>` : ''}</div>
          </div>
        `;
      }).join('')}</div>`;
    }

    const activeSlot = activeSlots.find(s => s.slot === state.mobileSlot) || activeSlots[0];
    if (!activeSlot) return '';
    const slot = activeSlot.slot;

    return `<div class="mobile-patrol-list" style="margin-top:8px">${classes.map(cls => {
      const e = entryMap.get(`${cls.classCode}:${slot}`) || {};
      const pText = slot === 'early' ? '早自习' : (e.period_num ? `第${e.period_num}节` : activeSlot.label);
      return `
        <div class="m-patrol-card" data-class="${cls.classCode}" data-slot="${slot}">
          <div class="m-patrol-main">
            <div class="m-patrol-head">
              <span class="m-class-code">${cls.classCode}班</span>
              <span class="m-teacher">${pText}</span>
              ${e.teacher
                ? `<span class="m-teacher m-teacher-edit" data-class="${cls.classCode}" data-slot="${slot}" data-period="${e.period_num || 0}" data-teacher="${escapeHtml(e.teacher)}">${escapeHtml(e.teacher)} ✎</span>`
                : '<span class="m-teacher" style="opacity:.6">暂无排课</span>'}
            </div>
            ${e.content ? `<div class="m-content">${escapeHtml(e.content)}</div>` : ''}
          </div>
          <div>${e.rating ? `<span class="rating-badge">${escapeHtml(e.rating)}</span>` : '<span style="color:#94a3b8;font-size:16px">›</span>'}</div>
        </div>
      `;
    }).join('')}</div>`;
  }

  // ==================== FLOATING RIGHT-SIDE VOICE DRAWER ====================
  function openVoiceDrawer({ focusInput = true } = {}) {
    const drawer = $('#voiceFloatingDrawer');
    const fab = $('#voiceFabToggle');
    if (!drawer) return;
    drawer.classList.remove('hidden');
    fab?.classList.add('is-open');
    updateVoiceTargetHint();
    if (isInsecureHttpOrigin()) {
      showMicSecurityTip({ openDrawer: false });
    }
    if (focusInput) {
      setTimeout(() => $('#voiceInput')?.focus(), 40);
    }
  }

  function closeVoiceDrawer() {
    const drawer = $('#voiceFloatingDrawer');
    const fab = $('#voiceFabToggle');
    if (!drawer) return;
    drawer.classList.add('hidden');
    fab?.classList.remove('is-open');
  }

  function toggleVoiceDrawer() {
    const drawer = $('#voiceFloatingDrawer');
    if (!drawer) return;
    if (drawer.classList.contains('hidden')) {
      openVoiceDrawer({ focusInput: true });
    } else {
      closeVoiceDrawer();
    }
  }

  function getCurrentVoiceTargetSession() {
    const all = getAllSelectedSessions();
    if (!all.length) return null;

    if (state.activeGrade !== 'all') {
      const gradeSlots = getGradeActiveSlots(state.activeGrade);
      if (gradeSlots.length > 0) {
        if (isMobileView()) {
          const mob = gradeSlots.find(s => s.slot === state.mobileSlot);
          if (mob) return mob;
        }
        if (state.lastSelectedSession && state.lastSelectedSession.grade === state.activeGrade) {
          const hit = gradeSlots.find(s => s.slot === state.lastSelectedSession.slot && s.periodNum === state.lastSelectedSession.periodNum);
          if (hit) return hit;
        }
        return gradeSlots[gradeSlots.length - 1];
      }
    }

    if (state.lastSelectedSession) {
      const hit = all.find(s =>
        s.grade === state.lastSelectedSession.grade &&
        s.slot === state.lastSelectedSession.slot &&
        s.periodNum === state.lastSelectedSession.periodNum
      );
      if (hit) return hit;
    }
    return all[all.length - 1];
  }

  function updateVoiceTargetHint() {
    const hint = $('#voiceTargetHint');
    if (!hint) return;
    const target = getCurrentVoiceTargetSession();
    if (!target) {
      hint.innerHTML = `<span style="color:var(--sleep);font-weight:600">请先在上方选好今天要查的节次</span>（仅可填写已选当堂课）`;
      return;
    }
    const pLabel = periodLabelFromSlot(target.slot, target.periodNum);
    hint.innerHTML = `当堂课：<strong>${escapeHtml(target.grade)}·${escapeHtml(pLabel)}</strong>`;
  }

  function setVoiceAutoStatus(text, tone = '') {
    const el = $('#voiceAutoStatus');
    if (!el) return;
    el.textContent = text;
    el.classList.remove('ok', 'warn');
    if (tone) el.classList.add(tone);
  }

  // ==================== BOTTOM VOICE WAVEFORM OVERLAY ====================
  const WAVE_BAR_COUNT = 25;
  let waveBarEls = [];
  let waveRafId = null;

  function ensureVoiceWaveBars() {
    if (waveBarEls.length === WAVE_BAR_COUNT) return waveBarEls;
    const container = $('#voiceWaveBars');
    if (!container) return [];
    container.innerHTML = Array.from({ length: WAVE_BAR_COUNT }, (_, idx) =>
      `<span class="voice-wave-bar" style="--bar-idx:${idx}"></span>`
    ).join('');
    waveBarEls = Array.from(container.querySelectorAll('.voice-wave-bar'));
    return waveBarEls;
  }

  function formatDurationMMSS(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const mm = String(Math.floor(s / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  }

  function showVoiceWaveOverlay(mode = 'recording') {
    ensureVoiceWaveBars();
    const overlay = $('#voiceWaveOverlay');
    const panel = $('#voiceWavePanel');
    const statusEl = $('#voiceWaveStatus');
    const subEl = $('#voiceWaveSub');
    const timerEl = $('#voiceWaveTimer');
    if (!overlay || !panel) return;
    overlay.classList.remove('hidden');
    panel.classList.remove('is-cancelling', 'is-processing');
    if (mode === 'cancelling') {
      panel.classList.add('is-cancelling');
      if (statusEl) statusEl.textContent = '松开手指 · 取消录音';
      if (subEl) subEl.textContent = '松开即取消，不保存本次录音';
    } else if (mode === 'processing') {
      panel.classList.add('is-processing');
      if (statusEl) statusEl.textContent = '正在识别并自动解析...';
      if (subEl) subEl.textContent = '请稍候，即将生成巡堂记录';
      waveBarEls.forEach(b => { b.style.transform = ''; });
    } else {
      if (statusEl) statusEl.textContent = '正在聆听 · 松开自动识别';
      if (subEl) subEl.textContent = '上滑取消录音';
      if (timerEl && !state.patrolRecorder?.recording) timerEl.textContent = '00:00';
    }
  }

  function hideVoiceWaveOverlay() {
    stopWaveAnimationLoop();
    const overlay = $('#voiceWaveOverlay');
    const panel = $('#voiceWavePanel');
    if (overlay) overlay.classList.add('hidden');
    if (panel) panel.classList.remove('is-cancelling', 'is-processing');
  }

  function startWaveAnimationLoop() {
    stopWaveAnimationLoop();
    const bars = ensureVoiceWaveBars();
    const tick = () => {
      if (!state.patrolRecorder || !state.patrolRecorder.recording) {
        waveRafId = null;
        return;
      }
      const levels = state.patrolRecorder.getWaveformLevels(WAVE_BAR_COUNT);
      for (let i = 0; i < bars.length; i++) {
        bars[i].style.transform = `scaleY(${levels[i].toFixed(3)})`;
      }
      const sec = Math.floor((Date.now() - state.patrolRecorder.startedAt) / 1000);
      const timerEl = $('#voiceWaveTimer');
      if (timerEl) timerEl.textContent = formatDurationMMSS(sec);
      waveRafId = requestAnimationFrame(tick);
    };
    waveRafId = requestAnimationFrame(tick);
  }

  function stopWaveAnimationLoop() {
    if (waveRafId !== null) {
      cancelAnimationFrame(waveRafId);
      waveRafId = null;
    }
  }

  // ==================== HOLD-TO-TALK & FREE-DRAG FLOATING VOICE BUTTON ====================
  const VOICE_FAB_POS_KEY = 'xuntang_voice_fab_pos';
  const voiceHold = {
    HOLD_DELAY_MS: 220,
    DRAG_THRESHOLD_PX: 10,
    CANCEL_SLIDE_PX: 64,
    MAX_RECORD_MS: 60000,
    pressActive: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    fabOriginLeft: 0,
    fabOriginTop: 0,
    isDragging: false,
    holdTimer: null,
    maxDurationTimer: null,
    isStarting: false,
    isRecording: false,
    cancelPendingStart: false,
    isSlidingToCancel: false,
    isTranscribing: false,
    preCreatedCtx: null
  };

  function clampVoiceFabPosition(left, top, fab) {
    const w = (fab && fab.offsetWidth) || 50;
    const h = (fab && fab.offsetHeight) || 50;
    const margin = 8;
    const maxX = Math.max(margin, window.innerWidth - w - margin);
    const maxY = Math.max(margin, window.innerHeight - h - margin);
    return {
      left: Math.round(Math.min(maxX, Math.max(margin, left))),
      top: Math.round(Math.min(maxY, Math.max(margin, top)))
    };
  }

  function applyVoiceFabPosition(fab, left, top, save = false) {
    if (!fab) return;
    const pos = clampVoiceFabPosition(left, top, fab);
    fab.classList.add('is-positioned');
    fab.style.left = `${pos.left}px`;
    fab.style.top = `${pos.top}px`;
    fab.style.right = 'auto';
    fab.style.bottom = 'auto';
    if (save) {
      try {
        localStorage.setItem(VOICE_FAB_POS_KEY, JSON.stringify(pos));
      } catch {}
    }
  }

  function restoreVoiceFabPosition(fab) {
    if (!fab) return;
    try {
      const raw = localStorage.getItem(VOICE_FAB_POS_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
        applyVoiceFabPosition(fab, saved.left, saved.top, false);
      }
    } catch {}
  }

  function clearVoiceHoldTimers() {
    if (voiceHold.holdTimer) {
      clearTimeout(voiceHold.holdTimer);
      voiceHold.holdTimer = null;
    }
    if (voiceHold.maxDurationTimer) {
      clearTimeout(voiceHold.maxDurationTimer);
      voiceHold.maxDurationTimer = null;
    }
  }

  function closePreCreatedCtx() {
    if (voiceHold.preCreatedCtx) {
      try { voiceHold.preCreatedCtx.close().catch(() => {}); } catch {}
      voiceHold.preCreatedCtx = null;
    }
  }

  function abortActiveHoldIfInterrupted() {
    clearVoiceHoldTimers();
    closePreCreatedCtx();
    const fab = $('#voiceFabToggle');
    voiceHold.pressActive = false;
    voiceHold.pointerId = null;
    voiceHold.isDragging = false;
    fab?.classList.remove('is-pressing', 'is-dragging');
    if (voiceHold.isStarting) {
      voiceHold.cancelPendingStart = true;
    }
    if (voiceHold.isRecording) {
      cancelHoldVoiceRecording(true);
    }
  }

  async function startHoldVoiceRecording() {
    if (!voiceHold.pressActive || voiceHold.isStarting || voiceHold.isRecording || voiceHold.isTranscribing) return;
    if (!ensureUserSelected()) {
      voiceHold.pressActive = false;
      $('#voiceFabToggle')?.classList.remove('is-pressing');
      closePreCreatedCtx();
      return;
    }

    const fab = $('#voiceFabToggle');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      voiceHold.pressActive = false;
      fab?.classList.remove('is-pressing');
      closePreCreatedCtx();
      showMicSecurityTip();
      toast('当前为 HTTP 地址，浏览器拦截了麦克风，请点弹窗按钮切换 HTTPS 语音版', 'error');
      return;
    }

    voiceHold.isStarting = true;
    voiceHold.cancelPendingStart = false;
    $('#micHttpsTip')?.classList.add('hidden');
    if (navigator.vibrate) {
      try { navigator.vibrate(25); } catch {}
    }

    const rec = new WavRecorder();
    const ctxToUse = voiceHold.preCreatedCtx;
    voiceHold.preCreatedCtx = null;

    try {
      await rec.start(null, ctxToUse);

      // User released while getUserMedia was initializing or waiting for permission prompt
      if (voiceHold.cancelPendingStart || !voiceHold.pressActive) {
        rec.cancel();
        voiceHold.isStarting = false;
        fab?.classList.remove('recording', 'is-cancelling', 'is-pressing');
        hideVoiceWaveOverlay();
        toast('麦克风已就绪，长按右侧悬浮话筒即可直接说话', 'info');
        return;
      }

      // Guard against OS/phone call interrupting the audio track mid-recording
      const audioTrack = rec.stream?.getAudioTracks?.()[0];
      if (audioTrack) {
        audioTrack.addEventListener('ended', () => {
          if (state.patrolRecorder === rec && voiceHold.isRecording) {
            finishHoldVoiceRecording();
          }
        }, { once: true });
      }

      state.patrolRecorder = rec;
      voiceHold.isStarting = false;
      voiceHold.isRecording = true;
      fab?.classList.remove('is-pressing');
      fab?.classList.add('recording');
      showVoiceWaveOverlay(voiceHold.isSlidingToCancel ? 'cancelling' : 'recording');
      startWaveAnimationLoop();

      // Safety cap at 60s so recording never runs away indefinitely
      if (voiceHold.maxDurationTimer) clearTimeout(voiceHold.maxDurationTimer);
      voiceHold.maxDurationTimer = setTimeout(() => {
        voiceHold.maxDurationTimer = null;
        if (voiceHold.isRecording) {
          voiceHold.pressActive = false;
          toast('单次录音已达 60 秒，正在自动识别...', 'info');
          finishHoldVoiceRecording();
        }
      }, voiceHold.MAX_RECORD_MS);
    } catch (err) {
      voiceHold.isStarting = false;
      voiceHold.isRecording = false;
      voiceHold.pressActive = false;
      try { if (ctxToUse && ctxToUse.state !== 'closed') ctxToUse.close().catch(() => {}); } catch {}
      fab?.classList.remove('recording', 'is-cancelling', 'is-pressing');
      hideVoiceWaveOverlay();
      if (err.code === 'NO_MEDIA_DEVICES' || err.name === 'SecurityError' || !window.isSecureContext) {
        showMicSecurityTip();
      } else if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        showMicSecurityTip();
        toast('麦克风权限被拒绝，请在浏览器地址栏允许麦克风权限后重试', 'error');
      } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
        toast('未检测到麦克风设备，请确认耳机/话筒已连接（也可点输入框直接打字或键盘语音）', 'error');
      } else if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
        toast('麦克风正被其他软件（如微信语音/腾讯会议）占用，请关闭后重试', 'error');
      } else {
        toast(`无法打开麦克风：${err.message}`, 'error');
      }
    }
  }

  function cancelHoldVoiceRecording(silent = false) {
    clearVoiceHoldTimers();
    const fab = $('#voiceFabToggle');
    voiceHold.isRecording = false;
    voiceHold.isSlidingToCancel = false;
    fab?.classList.remove('recording', 'is-cancelling', 'is-pressing');
    if (state.patrolRecorder) {
      state.patrolRecorder.cancel();
      state.patrolRecorder = null;
    }
    hideVoiceWaveOverlay();
    if (!silent) toast('已取消本次录音');
  }

  async function transcribeWavBlob(blob, durationSec) {
    if (!blob || durationSec < 0.35) {
      hideVoiceWaveOverlay();
      setVoiceAutoStatus('长按话筒说话 · 自动识别');
      toast('说话时间太短，请重新说话（至少 0.5 秒）');
      return;
    }

    const fd = new FormData();
    fd.append('audio', blob, 'patrol.wav');
    const res = await api('/api/asr', { method: 'POST', body: fd, timeoutMs: 20000 });
    hideVoiceWaveOverlay();

    if (res.tooQuiet) {
      setVoiceAutoStatus('未收到清晰声音，请靠近重试', 'warn');
      toast('麦克风几乎没收到声音，请靠近话筒重新说话', 'error');
    } else if (res.text) {
      const ta = $('#voiceInput');
      ta.value = ta.value ? `${ta.value}\n${res.text}` : res.text;
      openVoiceDrawer({ focusInput: false });
      toast(`已识别（${res.elapsedMs}ms）：${res.text}`, 'success');
      await runVoiceParse({ silent: false });
    } else {
      setVoiceAutoStatus('未听清内容，请重试', 'warn');
      toast('没有听清说话内容，请靠近话筒再说一次', 'error');
    }
  }

  async function handleHttpAudioCaptureFile(file) {
    if (!file) return;
    if (voiceHold.isTranscribing) {
      toast('正在识别上一段语音，请稍候...');
      return;
    }
    voiceHold.isTranscribing = true;
    showVoiceWaveOverlay('processing');
    setVoiceAutoStatus('正在解码并识别录音...', '');
    try {
      const { blob, durationSec } = await decodeAudioFileToWav16k(file);
      await transcribeWavBlob(blob, durationSec);
    } catch (err) {
      hideVoiceWaveOverlay();
      setVoiceAutoStatus('识别失败，请重试', 'warn');
      toast(err.message || '录音识别失败，请重试', 'error');
    } finally {
      voiceHold.isTranscribing = false;
    }
  }

  async function finishHoldVoiceRecording() {
    clearVoiceHoldTimers();
    const fab = $('#voiceFabToggle');
    voiceHold.isRecording = false;
    voiceHold.isSlidingToCancel = false;
    fab?.classList.remove('recording', 'is-cancelling', 'is-pressing');
    stopWaveAnimationLoop();

    const rec = state.patrolRecorder;
    state.patrolRecorder = null;
    if (!rec) {
      hideVoiceWaveOverlay();
      return;
    }

    voiceHold.isTranscribing = true;
    showVoiceWaveOverlay('processing');
    setVoiceAutoStatus('语音识别中...', '');

    try {
      const { blob, durationSec } = await rec.stop();
      await transcribeWavBlob(blob, durationSec);
    } catch (err) {
      hideVoiceWaveOverlay();
      setVoiceAutoStatus('识别失败，请重试', 'warn');
      toast(err.message, 'error');
    } finally {
      voiceHold.isTranscribing = false;
    }
  }

  function bindVoiceFabGestures() {
    const fab = $('#voiceFabToggle');
    if (!fab) return;

    restoreVoiceFabPosition(fab);
    const keepFabInViewport = () => {
      if (!fab.classList.contains('is-positioned')) return;
      const rect = fab.getBoundingClientRect();
      applyVoiceFabPosition(fab, rect.left, rect.top, false);
    };
    window.addEventListener('resize', keepFabInViewport);
    window.addEventListener('orientationchange', keepFabInViewport);

    // Bind HTTP/WeChat fallback native audio capture & rescue buttons
    $('#httpAudioCaptureInput')?.addEventListener('change', e => {
      const file = e.target?.files?.[0];
      if (file) handleHttpAudioCaptureFile(file);
      if (e.target) e.target.value = '';
    });

    $('#micHttpsTip')?.addEventListener('click', e => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      if (btn.dataset.action === 'http-audio-capture') {
        triggerHttpAudioCapture();
      } else if (btn.dataset.action === 'copy-insecure-origin') {
        copyTextSafe(location.origin).then(ok => {
          toast(ok ? `已复制 ${location.origin}，粘贴到 Chrome/Edge flags 即可` : `请手动复制：${location.origin}`, ok ? 'success' : 'info');
        });
      }
    });

    $('#asrStatusPill')?.addEventListener('click', () => checkAndWarmupAsrStatus());
    $('#asrStatusPill')?.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        checkAndWarmupAsrStatus();
      }
    });

    fab.addEventListener('contextmenu', e => e.preventDefault());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) abortActiveHoldIfInterrupted();
    });
    window.addEventListener('pagehide', abortActiveHoldIfInterrupted);
    window.addEventListener('blur', abortActiveHoldIfInterrupted);

    fab.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (voiceHold.isTranscribing) {
        toast('正在识别上一段语音，请稍候...');
        return;
      }
      e.preventDefault();
      try { fab.setPointerCapture(e.pointerId); } catch {}

      const rect = fab.getBoundingClientRect();
      voiceHold.pressActive = true;
      voiceHold.pointerId = e.pointerId;
      voiceHold.startX = e.clientX;
      voiceHold.startY = e.clientY;
      voiceHold.fabOriginLeft = rect.left;
      voiceHold.fabOriginTop = rect.top;
      voiceHold.isDragging = false;
      voiceHold.isSlidingToCancel = false;
      voiceHold.cancelPendingStart = false;
      fab.classList.add('is-pressing');

      // Unlock AudioContext synchronously during user gesture for iOS Safari / mobile browsers
      if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) {
          try {
            closePreCreatedCtx();
            voiceHold.preCreatedCtx = new AudioCtx();
            if (voiceHold.preCreatedCtx.state === 'suspended') {
              voiceHold.preCreatedCtx.resume().catch(() => {});
            }
          } catch {
            voiceHold.preCreatedCtx = null;
          }
        }
      }

      if (voiceHold.holdTimer) clearTimeout(voiceHold.holdTimer);
      voiceHold.holdTimer = setTimeout(() => {
        voiceHold.holdTimer = null;
        if (!voiceHold.isDragging) {
          startHoldVoiceRecording();
        }
      }, voiceHold.HOLD_DELAY_MS);
    });

    fab.addEventListener('pointermove', e => {
      if (!voiceHold.pressActive || e.pointerId !== voiceHold.pointerId) return;

      if (voiceHold.isRecording) {
        const deltaY = voiceHold.startY - e.clientY;
        const shouldCancel = deltaY > voiceHold.CANCEL_SLIDE_PX;
        if (shouldCancel !== voiceHold.isSlidingToCancel) {
          voiceHold.isSlidingToCancel = shouldCancel;
          fab.classList.toggle('is-cancelling', shouldCancel);
          showVoiceWaveOverlay(shouldCancel ? 'cancelling' : 'recording');
        }
        return;
      }

      if (voiceHold.isStarting) return;

      const dx = e.clientX - voiceHold.startX;
      const dy = e.clientY - voiceHold.startY;
      if (!voiceHold.isDragging && Math.hypot(dx, dy) > voiceHold.DRAG_THRESHOLD_PX) {
        clearVoiceHoldTimers();
        closePreCreatedCtx();
        voiceHold.isDragging = true;
        fab.classList.remove('is-pressing');
        fab.classList.add('is-dragging');
      }

      if (voiceHold.isDragging) {
        applyVoiceFabPosition(fab, voiceHold.fabOriginLeft + dx, voiceHold.fabOriginTop + dy, false);
      }
    });

    const handleRelease = (e, isCancelledEvent = false) => {
      if (!voiceHold.pressActive || e.pointerId !== voiceHold.pointerId) return;
      try { fab.releasePointerCapture(e.pointerId); } catch {}
      clearVoiceHoldTimers();
      voiceHold.pressActive = false;
      voiceHold.pointerId = null;
      fab.classList.remove('is-pressing');

      if (voiceHold.isDragging) {
        voiceHold.isDragging = false;
        fab.classList.remove('is-dragging');
        const rect = fab.getBoundingClientRect();
        applyVoiceFabPosition(fab, rect.left, rect.top, true);
        return;
      }

      if (voiceHold.isStarting) {
        voiceHold.cancelPendingStart = true;
        closePreCreatedCtx();
        return;
      }

      if (voiceHold.isRecording) {
        if (isCancelledEvent || voiceHold.isSlidingToCancel) {
          cancelHoldVoiceRecording();
        } else {
          finishHoldVoiceRecording();
        }
        return;
      }

      // Short tap (< HOLD_DELAY_MS): toggle floating drawer
      closePreCreatedCtx();
      if (!isCancelledEvent) {
        toggleVoiceDrawer();
      }
    };

    fab.addEventListener('pointerup', e => handleRelease(e, false));
    fab.addEventListener('pointercancel', e => handleRelease(e, true));
  }

  // ==================== VOICE PARSER FLOW (自动识别) ====================
  async function runVoiceParse({ silent = false } = {}) {
    const text = $('#voiceInput').value.trim();
    const seq = ++state.voiceParseSeq;
    if (!text) {
      state.voicePreviewItems = [];
      renderVoicePreview();
      setVoiceAutoStatus('长按话筒说话 · 自动识别');
      return;
    }
    const target = getCurrentVoiceTargetSession();
    if (!target) {
      setVoiceAutoStatus('请先在上方选好查课节次', 'warn');
      if (!silent) {
        toast('请先在页面上方选择今天要查的那一节课，语音速记只能填写已选择的当堂课', 'error');
      }
      return;
    }
    setVoiceAutoStatus('自动识别中...');
    try {
      const data = await api(`/api/patrol/${state.currentDate}/voice-parse`, {
        method: 'POST',
        body: {
          text,
          defaultSlot: target.slot,
          defaultPeriodNum: target.periodNum,
          defaultGrade: target.grade
        }
      });
      if (seq !== state.voiceParseSeq) return;
      if (!data.items || data.items.length === 0) {
        state.voicePreviewItems = [];
        renderVoicePreview();
        setVoiceAutoStatus('未匹配到班号（如：一班认真听写）', 'warn');
        if (!silent) {
          toast('未识别到班号（支持直接说“一班/1班”或完整班号）', 'error');
        }
        return;
      }
      state.voicePreviewItems = data.items;
      setVoiceAutoStatus(`已自动识别 ${data.items.length} 条`, 'ok');
      renderVoicePreview();
    } catch (err) {
      if (seq !== state.voiceParseSeq) return;
      setVoiceAutoStatus('自动识别出错，请重试', 'warn');
      if (!silent) toast(err.message, 'error');
    }
  }

  function renderVoicePreview() {
    const area = $('#voicePreviewArea');
    if (!state.voicePreviewItems.length) {
      area.classList.add('hidden');
      return;
    }
    openVoiceDrawer({ focusInput: false });
    area.classList.remove('hidden');
    $('#voicePreviewTitle').textContent = `已自动识别 ${state.voicePreviewItems.length} 条（写入当前当堂课）`;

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
        ${item.teacherWarning ? `
          <div style="font-size:12px;color:var(--sleep);font-weight:600;display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span>⚠ ${escapeHtml(item.teacherWarning)}</span>
            ${item.unmatchedTeacherRaw ? `<button type="button" class="chip vp-add-new-teacher" data-idx="${idx}" data-teacher="${escapeHtml(item.unmatchedTeacherRaw)}" style="border-color:var(--primary);color:var(--primary);font-weight:600">+ “${escapeHtml(item.unmatchedTeacherRaw)}”加入名单</button>` : ''}
          </div>` : ''}
        ${item.teacherCandidates && item.teacherCandidates.length > 1 ? `
          <div class="quick-chips" style="margin:2px 0">
            <span style="font-size:11.5px;color:var(--ink-muted)">本校同音候选：</span>
            ${item.teacherCandidates.map(c => `<button type="button" class="chip vp-pick-teacher" data-idx="${idx}" data-teacher="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join('')}
          </div>` : ''}
        <div class="vp-item-edit">
          <input type="text" class="vp-teacher" list="schoolTeacherRosterList" value="${escapeHtml(item.teacher)}" placeholder="仅限本校教师（新进老师可一键加入）" />
          <input type="text" class="vp-content" value="${escapeHtml(item.content)}" placeholder="课堂情况记载（纯换课可留空）" />
          <select class="vp-rating">
            <option value="A" ${item.rating === 'A' ? 'selected' : ''}>A</option>
            <option value="B" ${item.rating === 'B' ? 'selected' : ''}>B</option>
            <option value="" ${!item.rating ? 'selected' : ''}>空白</option>
          </select>
        </div>
      </div>
    `).join('');
  }

  async function commitVoiceItems(allowAddNewTeacher = false) {
    if (!ensureUserSelected()) return;
    const allowAdd = allowAddNewTeacher === true;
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
          shareToChat: false,
          allowAddNewTeacher: allowAdd
        }
      });
      state.voicePreviewItems = [];
      $('#voiceInput').value = '';
      setVoiceAutoStatus('长按话筒说话 · 自动识别');
      renderVoicePreview();
      applyDayPayload(res);
      toast(`已写入 ${res.saved.length} 条记录到当前当堂课巡堂表！`, 'success');
    } catch (err) {
      if (!allowAdd && err.data?.code === 'TEACHER_NOT_IN_ROSTER') {
        const raw = err.data.rawTeacher || '';
        const ok = confirm(`“${raw}”暂不在本学期课表名单中。\n\n如果是新进/休完产假返岗的本校老师，点【确定】一键加入本校名单并保存；\n如果只是识别错了名字，请点【取消】修改。`);
        if (ok) return commitVoiceItems(true);
        return;
      }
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
                data-oddteacher="${escapeHtml(l.oddTeacher || '')}"
                data-eventeacher="${escapeHtml(l.evenTeacher || '')}"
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
            <button type="button" class="btn-chip btn-hist-export" data-date="${d.date}">导出 Excel</button>
          </div>
        </div>
      `;
    }).join('');
  }

  // ==================== FULL SCHOOL TIMETABLE (全校课表 · 长期调课) ====================
  const FULL_TT_PERIODS = [
    { key: 'early', label: '早自习' },
    { key: 'am1', label: '上午第1节' },
    { key: 'am2', label: '上午第2节' },
    { key: 'am3', label: '上午第3节' },
    { key: 'am4', label: '上午第4节' },
    { key: 'pm1', label: '下午第5节' },
    { key: 'pm2', label: '下午第6节' },
    { key: 'pm3', label: '下午第7节' }
  ];

  async function loadFullTimetable(forceReload = false) {
    if (!state.fullTtFilter) {
      state.fullTtFilter = { mode: 'class', grade: '七年级', classCode: '', q: '' };
    }
    try {
      if (forceReload || !state.fullTimetable) {
        const data = await api('/api/timetable/full');
        state.fullTimetable = data;
      }
      renderFullTimetable();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function openTtCellEditorFromLesson(lesson) {
    $('#tteClassCode').value = lesson.classCode;
    $('#tteWeekday').value = String(lesson.weekday);
    $('#tteSlotKey').value = lesson.slotKey;
    const pObj = FULL_TT_PERIODS.find(p => p.key === lesson.slotKey);
    $('#ttEditTitle').textContent = `长期课表调整 · ${lesson.classCode} 班`;
    $('#ttEditSub').textContent = `${WEEKDAY_NAMES[Number(lesson.weekday)]} · ${pObj ? pObj.label : lesson.slotKey}（保存后永久同步至本学期全校课表）`;
    $('#tteSubject').value = lesson.subject || '';
    $('#tteTeacher').value = (lesson.oddTeacher || lesson.evenTeacher) ? '' : (lesson.teacher || '');
    $('#tteRoom').value = lesson.room || '';
    $('#tteOddTeacher').value = lesson.oddTeacher || '';
    $('#tteEvenTeacher').value = lesson.evenTeacher || '';
    $('#ttCellModal').classList.remove('hidden');
  }

  function renderFullTimetable() {
    const data = state.fullTimetable;
    if (!data || !$('#fullTtTableWrap')) return;
    const f = state.fullTtFilter || { mode: 'class', grade: '七年级', classCode: '', q: '' };
    const classes = data.classes || state.settings?.classes || [];
    const lessons = data.lessons || [];

    $$('#fullTtModePills .pill').forEach(p => p.classList.toggle('active', p.dataset.val === f.mode));
    $$('#fullTtGradePills .pill').forEach(p => p.classList.toggle('active', p.dataset.val === f.grade));
    $('#fullTtGradePills')?.classList.toggle('hidden', f.mode === 'teacher');

    const gradeClasses = classes.filter(c => c.grade === f.grade);
    if (f.mode === 'class') {
      if (!f.classCode || !gradeClasses.some(c => c.classCode === f.classCode)) {
        f.classCode = gradeClasses[0]?.classCode || '';
      }
      $('#fullTtClassStrip').classList.remove('hidden');
      $('#fullTtClassStrip').innerHTML = gradeClasses.map(c => `
        <button type="button" class="full-tt-class-btn ${c.classCode === f.classCode ? 'active' : ''}" data-class="${c.classCode}">${c.classCode}班</button>
      `).join('');

      const clsLessons = lessons.filter(l => l.classCode === f.classCode);
      const cellMap = new Map();
      for (const l of clsLessons) cellMap.set(`${l.weekday}:${l.slotKey}`, l);
      const q = (f.q || '').trim().toLowerCase();

      $('#fullTtMetaBar').innerHTML = `
        <span><strong>${escapeHtml(data.termName || '当前学期')} · ${escapeHtml(f.classCode)} 班周一至周五总课表</strong></span>
        <span>点击任意课格可长期换课/修改任课老师（永久生效）</span>
      `;

      const bodyRows = FULL_TT_PERIODS.map(p => {
        const tds = [1, 2, 3, 4, 5].map(wd => {
          const l = cellMap.get(`${wd}:${p.key}`);
          if (!l || (!l.subject && !l.teacher && !l.oddTeacher && !l.evenTeacher)) {
            return `<td class="ftt-cell" data-class="${escapeHtml(f.classCode)}" data-wd="${wd}" data-slot="${p.key}"><span class="ftt-empty">—</span></td>`;
          }
          const isSplit = Boolean(l.oddTeacher || l.evenTeacher);
          const teacherDisplay = isSplit ? `单:${l.oddTeacher || '-'} / 双:${l.evenTeacher || '-'}` : (l.teacher || '');
          const hit = q && (`${l.subject} ${teacherDisplay} ${l.room}`).toLowerCase().includes(q);
          return `
            <td class="ftt-cell" style="${hit ? 'outline:2px solid var(--primary);outline-offset:-2px' : ''}" data-class="${escapeHtml(f.classCode)}" data-wd="${wd}" data-slot="${p.key}">
              <div class="ftt-subject">${escapeHtml(l.subject || (p.key === 'early' ? '早自习' : ''))}</div>
              <div class="ftt-teacher">${escapeHtml(isSplit ? (l.oddTeacher || l.evenTeacher) : l.teacher)}</div>
              ${isSplit ? `<div class="ftt-split">${escapeHtml(teacherDisplay)}</div>` : ''}
              ${l.room ? `<span class="ftt-room">${escapeHtml(l.room)}</span>` : ''}
            </td>
          `;
        }).join('');
        return `<tr><td class="full-tt-period-col">${escapeHtml(p.label)}</td>${tds}</tr>`;
      }).join('');

      $('#fullTtTableWrap').innerHTML = `
        <table class="full-tt-table">
          <thead>
            <tr>
              <th>节次</th><th>星期一</th><th>星期二</th><th>星期三</th><th>星期四</th><th>星期五</th>
            </tr>
          </thead>
          <tbody>${bodyRows}</tbody>
        </table>
      `;
      return;
    }

    // Teacher full-week schedule mode
    $('#fullTtClassStrip').classList.add('hidden');
    const q = (f.q || '').trim();
    if (!q) {
      $('#fullTtMetaBar').innerHTML = `<span>请在上方搜索框输入或选择<strong>老师姓名</strong>，即可查看该老师周一至周五全校任课表并点击调课</span>`;
      $('#fullTtTableWrap').innerHTML = `<div class="chat-empty" style="padding:28px 0">输入老师姓名（例如：田水怡、罗予成、阳天姿）即可展示该老师全周课表</div>`;
      return;
    }

    const ql = q.toLowerCase();
    const matched = lessons.filter(l =>
      (l.teacher || '').toLowerCase().includes(ql) ||
      (l.oddTeacher || '').toLowerCase().includes(ql) ||
      (l.evenTeacher || '').toLowerCase().includes(ql)
    );
    $('#fullTtMetaBar').innerHTML = `
      <span><strong>${escapeHtml(q)}</strong> 全校周一至周五任课表（共 <strong>${matched.length}</strong> 节）</span>
      <span>点击任意课格可直接修改该班该节长期任课老师</span>
    `;

    const gridMap = new Map();
    for (const l of matched) {
      const k = `${l.weekday}:${l.slotKey}`;
      if (!gridMap.has(k)) gridMap.set(k, []);
      gridMap.get(k).push(l);
    }

    const bodyRows = FULL_TT_PERIODS.map(p => {
      const tds = [1, 2, 3, 4, 5].map(wd => {
        const list = gridMap.get(`${wd}:${p.key}`) || [];
        if (!list.length) return `<td><span class="ftt-empty">—</span></td>`;
        return `<td>${list.map(l => {
          const isSplit = Boolean(l.oddTeacher || l.evenTeacher);
          return `
            <div class="ftt-teacher-entry" data-class="${escapeHtml(l.classCode)}" data-wd="${wd}" data-slot="${p.key}">
              <div class="ftt-subject">${escapeHtml(l.classCode)}班 · ${escapeHtml(l.subject || '早自习')}</div>
              <div class="ftt-teacher">${escapeHtml(isSplit ? `单:${l.oddTeacher || '-'}/双:${l.evenTeacher || '-'}` : l.teacher)}</div>
            </div>
          `;
        }).join('')}</td>`;
      }).join('');
      return `<tr><td class="full-tt-period-col">${escapeHtml(p.label)}</td>${tds}</tr>`;
    }).join('');

    $('#fullTtTableWrap').innerHTML = `
      <table class="full-tt-table">
        <thead>
          <tr>
            <th>节次</th><th>星期一</th><th>星期二</th><th>星期三</th><th>星期四</th><th>星期五</th>
          </tr>
        </thead>
        <tbody>${bodyRows}</tbody>
      </table>
    `;
  }

  // ==================== ADD NEW TEACHER ROSTER HELPERS ====================
  function openAddTeacherModal(prefillName = '') {
    const extra = state.settings?.extraTeachers || [];
    $('#addTeacherRosterInfo').textContent = `当前本校教师名单共 ${state.schoolTeachers.length} 位（加入后巡堂登记、换课、语音识别立即生效）`;
    $('#addTeacherExistingExtra').textContent = extra.length
      ? `本学期已手动添加的新进/返岗老师：${extra.join('、')}`
      : '本学期尚未手动添加新进/返岗老师';
    $('#addTeacherNameInput').value = prefillName || '';
    $('#addTeacherModal').classList.remove('hidden');
    setTimeout(() => $('#addTeacherNameInput')?.focus(), 40);
  }

  async function quickAddNewTeacher(rawName, targetInputSelector = null) {
    let name = String(rawName || '').trim();
    if (!name) {
      openAddTeacherModal();
      return;
    }
    try {
      const res = await api('/api/teachers/roster', { method: 'POST', body: { name } });
      if (res.settings) state.settings = res.settings;
      if (res.schoolTeachers) {
        state.schoolTeachers = res.schoolTeachers;
        renderSchoolTeacherDatalist();
        renderSettingsForm();
      }
      if (targetInputSelector && $(targetInputSelector)) {
        $(targetInputSelector).value = res.teacher;
      }
      const addedText = (res.added && res.added.length > 1) ? res.added.join('、') : res.teacher;
      toast(`已将新老师“${addedText}”保存到本校教师名单！`, 'success');
      return res;
    } catch (err) {
      toast(err.message, 'error');
      return null;
    }
  }

  // ==================== QUICK SUBSTITUTE TEACHER MODAL (一次性换课) ====================
  function openSubTeacherModal(classCode, slot, periodNum, currentTeacher) {
    if (!ensureUserSelected()) return;
    $('#subClassCode').value = classCode;
    $('#subSlot').value = slot;
    $('#subPeriodNum').value = periodNum || 0;
    $('#subModalTitle').textContent = `${classCode} 班临时换课/代课（仅本次）`;
    $('#subModalSub').textContent = `${periodLabelFromSlot(slot, periodNum)} · 仅改今天这一节，不影响下周课表；长期换课请到【课表 → 全校总课表】`;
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

    $('#efTeacher').value = preset.teacher ?? existing?.teacher ?? '';
    $('#efContent').value = existing?.content || '';
    const initRating = existing
      ? (existing.rating === 'A' || existing.rating === 'B' ? existing.rating : '')
      : 'A';
    $('#efRating').value = initRating;
    state.entryInitialRating = initRating;
    state.entryRatingManual = false;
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
    const content = $('#efContent').value.trim();

    const submitEntry = async (allowAddNewTeacher = false) => {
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
            category: 'auto',
            recorder: state.currentUser,
            allowAddNewTeacher
          }
        });
        if (res.schoolTeachers) {
          state.schoolTeachers = res.schoolTeachers;
          renderSchoolTeacherDatalist();
        }
        $('#entryModal').classList.add('hidden');
        applyDayPayload(res, classCode);
        toast(
          res.addedToRoster
            ? `已将“${res.entry.teacher}”加入本校教师名单并保存 ${classCode} 班登记！`
            : `已保存 ${classCode} 班登记`,
          'success'
        );
      } catch (err) {
        if (!allowAddNewTeacher && err.data?.code === 'TEACHER_NOT_IN_ROSTER') {
          const raw = err.data.rawTeacher || $('#efTeacher').value.trim();
          const ok = confirm(`“${raw}”暂不在本学期课表名单中。\n\n如果是新进/休完产假返岗的本校老师，点【确定】即可一键加入本校教师名单并立即保存；\n如果只是打错字，请点【取消】重新选择。`);
          if (ok) return submitEntry(true);
          return;
        }
        toast(err.message, 'error');
      }
    };
    await submitEntry(false);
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

  function renderQrMode(mode = 'http') {
    const net = state.network;
    if (!net) return;
    if (net.publicUrl) {
      $('#qrCodeImg').src = net.qrDataUrl;
      const tip = $('#qrTipText');
      if (tip) {
        tip.innerHTML = `当前已部署为 <strong>24 小时云服务器版</strong>，手机微信 / 浏览器扫码随时打开，4G/5G 与校园网通用，直接长按右侧悬浮话筒说话识别！`;
      }
      return;
    }
    const useHttps = mode === 'https' && Boolean(net.httpsQrDataUrl);
    state.qrMode = useHttps ? 'https' : 'http';
    $('#qrCodeImg').src = useHttps ? net.httpsQrDataUrl : net.qrDataUrl;
    $$('#qrModeTabs .pill').forEach(b => b.classList.toggle('active', b.dataset.qrMode === state.qrMode));
    const tip = $('#qrTipText');
    if (tip) {
      tip.innerHTML = useHttps
        ? `当前二维码为 <strong>HTTPS 语音版</strong>，支持手机<strong>长按右侧悬浮按钮直接说话识别</strong>。首次打开若浏览器提示隐私/证书风险，点「高级 → 继续前往」一次即可。`
        : `四位老师连接同一个校园网 / Wi-Fi 扫码即可打开（无警告）。如需在手机上<strong>长按悬浮按钮直接语音识别</strong>，请切换到上方 <strong>HTTPS 语音版</strong>。`;
    }
  }

  async function openQrModal() {
    try {
      const net = await api('/api/network-info');
      state.network = net;
      const modeTabs = $('#qrModeTabs');
      if (modeTabs) {
        modeTabs.classList.toggle('hidden', Boolean(net.publicUrl) || !net.httpsQrDataUrl);
      }
      renderQrMode(net.httpsQrDataUrl ? 'https' : 'http');
      const rows = [];
      if (net.publicUrl) {
        rows.push({ label: '24 小时云服务器访问地址（全网免 VPN · 推荐收藏）', url: net.publicUrl });
      } else if (net.lanAddresses.length > 0) {
        net.lanAddresses.forEach(i => {
          if (i.httpsUrl) {
            rows.push({ label: 'HTTPS 语音版（支持长按悬浮话筒直接说话）', url: i.httpsUrl });
          }
          if (i.url) {
            rows.push({ label: '普通 HTTP 局域网直连（无安全警告）', url: i.url });
          }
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
  function switchTimetableSubView(viewName = 'period', forceReload = false) {
    const view = viewName === 'full' ? 'full' : 'period';
    state.ttSubView = view;
    $$('#ttSubViewTabs .pill').forEach(b => b.classList.toggle('active', b.dataset.ttView === view));
    $('#ttViewPeriod')?.classList.toggle('hidden', view !== 'period');
    $('#ttViewFull')?.classList.toggle('hidden', view !== 'full');
    if (view === 'full') {
      loadFullTimetable(forceReload);
    } else {
      loadTimetable();
    }
  }

  function switchTab(tabName) {
    let targetTab = tabName;
    if (targetTab === 'school-timetable') {
      targetTab = 'timetable';
      state.ttSubView = 'full';
    }
    state.activeTab = targetTab;
    $$('.tab-panel').forEach(p => p.classList.toggle('active', p.id === `panel-${targetTab}`));
    $$('.nav-tab, .mobile-nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === targetTab));

    if (targetTab === 'timetable') {
      switchTimetableSubView(state.ttSubView || 'period');
    } else if (targetTab === 'feedback') {
      loadHistory();
    }
  }

  // ==================== EVENT BINDINGS ====================
  function bindEvents() {
    $$('.nav-tab, .mobile-nav-btn').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
    $('#ttSubViewTabs')?.addEventListener('click', e => {
      const btn = e.target.closest('.pill');
      if (btn && btn.dataset.ttView) {
        switchTimetableSubView(btn.dataset.ttView);
      }
    });

    $('#datePicker').addEventListener('change', e => {
      if (e.target.value) loadDay(e.target.value);
    });
    $('#btnOpenCalendar')?.addEventListener('click', () => {
      const backdrop = $('#calendarBackdrop');
      if (backdrop && !backdrop.classList.contains('hidden')) {
        closeCalendarPopover();
      } else {
        openCalendarPopover();
      }
    });
    $('#btnCalPrevMonth')?.addEventListener('click', () => shiftCalendarMonth(-1));
    $('#btnCalNextMonth')?.addEventListener('click', () => shiftCalendarMonth(1));
    $('#btnCalClose')?.addEventListener('click', closeCalendarPopover);
    $('#btnCalJumpToday')?.addEventListener('click', () => {
      closeCalendarPopover();
      if (state.today) loadDay(state.today);
    });
    $('#calendarBackdrop')?.addEventListener('click', e => {
      if (e.target === $('#calendarBackdrop')) closeCalendarPopover();
    });
    $('#calendarGrid')?.addEventListener('click', e => {
      const cell = e.target.closest('.cal-day');
      if (!cell || !cell.dataset.calDate) return;
      const pickedDate = cell.dataset.calDate;
      const mark = state.patrolledDatesMap.get(pickedDate);
      closeCalendarPopover();
      loadDay(pickedDate);
      if (mark && pickedDate !== state.today) {
        toast(`已切换到已巡日期 ${pickedDate}（已巡 ${mark.sessionCount} 节次），请注意防误改`);
      }
    });
    $('#historyDateGuard')?.addEventListener('click', e => {
      const btn = e.target.closest('#btnReturnTodayFromGuard');
      if (btn && state.today) loadDay(state.today);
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
    $('#qrModeTabs')?.addEventListener('click', e => {
      const btn = e.target.closest('.pill');
      if (btn && btn.dataset.qrMode) renderQrMode(btn.dataset.qrMode);
    });
    $('#lanUrlList').addEventListener('click', async e => {
      const btn = e.target.closest('.btn-copy-url');
      if (btn) {
        await copyTextSafe(btn.dataset.url);
        toast('已复制访问链接', 'success');
      }
    });

    // Floating right-side voice hold-to-talk FAB & drawer
    ensureVoiceWaveBars();
    bindVoiceFabGestures();
    $('#btnCloseVoiceDrawer')?.addEventListener('click', closeVoiceDrawer);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        if ($('#calendarBackdrop') && !$('#calendarBackdrop').classList.contains('hidden')) {
          closeCalendarPopover();
        }
        if ($('#voiceFloatingDrawer') && !$('#voiceFloatingDrawer').classList.contains('hidden')) {
          closeVoiceDrawer();
        }
      }
    });

    // Voice quick-log (pure auto-recognition; no speak/replay/parse buttons)
    $('#btnClearVoice').addEventListener('click', () => {
      if (state.voiceAutoParseTimer) clearTimeout(state.voiceAutoParseTimer);
      state.voiceParseSeq += 1;
      $('#voiceInput').value = '';
      state.voicePreviewItems = [];
      renderVoicePreview();
      setVoiceAutoStatus('长按话筒说话 · 自动识别');
    });
    $('#btnCancelVoicePreview').addEventListener('click', () => {
      state.voicePreviewItems = [];
      renderVoicePreview();
      setVoiceAutoStatus('已取消预览，修改内容将自动识别');
    });
    $('#btnCommitVoice').addEventListener('click', () => commitVoiceItems(false));
    // Auto-parse smoothly whenever text is typed or dictated into #voiceInput
    $('#voiceInput').addEventListener('input', () => {
      if (state.voiceAutoParseTimer) clearTimeout(state.voiceAutoParseTimer);
      const val = $('#voiceInput').value.trim();
      if (!val) {
        state.voiceParseSeq += 1;
        state.voicePreviewItems = [];
        renderVoicePreview();
        setVoiceAutoStatus('长按话筒说话 · 自动识别');
        return;
      }
      if (val.length < 2) return;
      setVoiceAutoStatus('自动识别中...');
      state.voiceAutoParseTimer = setTimeout(() => {
        if ($('#voiceInput').value.trim() === val) {
          runVoiceParse({ silent: true });
        }
      }, 600);
    });
    $('#voiceInput').addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (state.voiceAutoParseTimer) clearTimeout(state.voiceAutoParseTimer);
        runVoiceParse({ silent: false });
      }
    });
    $('#voicePreviewList').addEventListener('click', async e => {
      const addBtn = e.target.closest('.vp-add-new-teacher');
      if (addBtn) {
        const idx = Number(addBtn.dataset.idx);
        const name = addBtn.dataset.teacher;
        addBtn.disabled = true;
        try {
          const res = await api('/api/teachers/roster', { method: 'POST', body: { name } });
          if (res.settings) state.settings = res.settings;
          if (res.schoolTeachers) {
            state.schoolTeachers = res.schoolTeachers;
            renderSchoolTeacherDatalist();
            renderSettingsForm();
          }
          if (state.voicePreviewItems[idx]) {
            state.voicePreviewItems[idx].teacher = res.teacher;
            state.voicePreviewItems[idx].teacherWarning = '';
            state.voicePreviewItems[idx].unmatchedTeacherRaw = '';
            state.voicePreviewItems[idx].teacherMatchNote = `已将新进/返岗教师“${res.teacher}”加入本校名单`;
          }
          renderVoicePreview();
          toast(`已将“${res.teacher}”加入本学期本校教师名单！`, 'success');
        } catch (err) {
          toast(err.message, 'error');
          addBtn.disabled = false;
        }
        return;
      }

      const btn = e.target.closest('.vp-pick-teacher');
      if (!btn) return;
      const idx = Number(btn.dataset.idx);
      const card = btn.closest('.vp-item');
      if (card) card.querySelector('.vp-teacher').value = btn.dataset.teacher;
      if (state.voicePreviewItems[idx]) state.voicePreviewItems[idx].teacher = btn.dataset.teacher;
    });

    function switchPatrolGrade(grade) {
      state.activeGrade = grade;
      $$('#patrolGradeTabs .grade-tab').forEach(b => b.classList.toggle('active', b.dataset.grade === grade));
      renderPatrolView();
    }

    async function selectGradeSlotAction(grade, slot, periodNum) {
      if (!ensureUserSelected()) return;
      const gs = state.dayInfo?.grade_slots?.[grade] || { early: false, am: null, pm: null };
      const wasActive = Boolean(gs[slot]);
      let forceClear = false;

      if (periodNum > 0 && !wasActive) {
        const currentSessions = getAllSelectedSessions();
        if (currentSessions.length >= 3) {
          const summary = currentSessions.map(s => `${s.grade}${s.label}`).join('、');
          const ok = confirm(`今日已选满 3 次查课（${summary}）。\n确定额外增加第 ${currentSessions.length + 1} 次巡堂吗？\n（超过 3 次的这一列表格等第将默认留空，等待您语音或手动登记）`);
          if (!ok) return;
        }
      }

      if (periodNum === 0 && wasActive) {
        const gradeClassCodes = new Set(state.settings.classes.filter(c => c.grade === grade).map(c => c.classCode));
        const flagged = state.entries.filter(e =>
          gradeClassCodes.has(e.class_code) && e.slot === slot && (e.category !== 'normal' || (e.content || '').trim())
        );
        if (flagged.length > 0) {
          const ok = confirm(`【${grade}】该节次已有 ${flagged.length} 条表扬/问题登记，取消为【未巡】将清空本节次记录，确定吗？`);
          if (!ok) return;
        }
        forceClear = true;
      }

      try {
        const payload = await api(`/api/patrol/${state.currentDate}/grade-slot`, {
          method: 'POST',
          body: { grade, slot, periodNum, actor: state.currentUser, forceClear }
        });
        applyDayPayload(payload);
        if (periodNum > 0) {
          if (isMobileView()) state.mobileSlot = slot;
          state.lastSelectedSession = { grade, slot, periodNum: slot === 'early' ? 0 : periodNum };
          renderPatrolView();
          const label = slot === 'early' ? '早自习' : `第${periodNum}节`;
          toast(
            payload.defaultRatingBlank
              ? `已展开额外巡堂【${grade} · ${label}】，因超过当日 3 次，等第已默认留空等待语音或手动登记`
              : `已展开【${grade} · ${label}】巡堂表，自动填入全班任课教师与默认 A 等第`,
            'success'
          );
        } else {
          if (state.lastSelectedSession && state.lastSelectedSession.grade === grade && state.lastSelectedSession.slot === slot) {
            state.lastSelectedSession = null;
          }
          renderPatrolView();
          toast(`已取消【${grade}】该节次巡查`);
        }
      } catch (err) {
        toast(err.message, 'error');
      }
    }

    // Today's selected sessions bar clicks (jump to grade or cancel session)
    $('#todaySessionsBar')?.addEventListener('click', e => {
      const cancelBtn = e.target.closest('.session-pill-x');
      if (cancelBtn) {
        e.stopPropagation();
        selectGradeSlotAction(cancelBtn.dataset.grade, cancelBtn.dataset.slot, 0);
        return;
      }
      const pill = e.target.closest('.session-pill');
      if (pill) {
        if (isMobileView()) state.mobileSlot = pill.dataset.slot;
        const matched = getGradeActiveSlots(pill.dataset.grade).find(s => s.slot === pill.dataset.slot);
        if (matched) state.lastSelectedSession = { grade: matched.grade, slot: matched.slot, periodNum: matched.periodNum };
        switchPatrolGrade(pill.dataset.grade);
      }
    });

    // Patrol grade tabs & mobile slot tabs
    $('#patrolGradeTabs').addEventListener('click', e => {
      const btn = e.target.closest('.grade-tab');
      if (!btn) return;
      switchPatrolGrade(btn.dataset.grade);
    });

    $('#mobileSlotTabs').addEventListener('click', e => {
      const btn = e.target.closest('.slot-pill');
      if (!btn) return;
      state.mobileSlot = btn.dataset.slot;
      renderPatrolView();
    });

    // Patrol table interactions:
    // 1) Click per-grade slot selector button -> open that session's table & auto-fill teachers + auto-A
    // 2) Click teacher name -> quick substitute teacher edit modal
    // 3) Click content/rating cell or mobile card -> full entry modal
    $('#patrolTableContainer').addEventListener('click', async e => {
      const jumpBtn = e.target.closest('.btn-jump-grade');
      if (jumpBtn) {
        switchPatrolGrade(jumpBtn.dataset.grade);
        return;
      }

      const slotBtn = e.target.closest('.gslot-btn');
      if (slotBtn) {
        await selectGradeSlotAction(slotBtn.dataset.grade, slotBtn.dataset.slot, Number(slotBtn.dataset.period));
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

      const submitSub = async (allowAddNewTeacher = false) => {
        try {
          const payload = await api(`/api/patrol/${state.currentDate}/teacher`, {
            method: 'PATCH',
            body: { classCode, slot, periodNum, teacher, recorder: state.currentUser, allowAddNewTeacher }
          });
          if (payload.schoolTeachers) {
            state.schoolTeachers = payload.schoolTeachers;
            renderSchoolTeacherDatalist();
          }
          $('#subTeacherModal').classList.add('hidden');
          applyDayPayload(payload, classCode);
          toast(
            payload.addedToRoster
              ? `已将新进/返岗教师“${payload.resolvedTeacher}”加入本校名单，并更新 ${classCode} 班任课教师！`
              : `已将 ${classCode} 班任课教师更新为：${payload.resolvedTeacher || teacher}`,
            'success'
          );
        } catch (err) {
          if (!allowAddNewTeacher && err.data?.code === 'TEACHER_NOT_IN_ROSTER') {
            const raw = err.data.rawTeacher || teacher;
            const ok = confirm(`“${raw}”暂不在本学期课表名单中。\n\n如果是新进/休完产假返岗的本校老师，点【确定】即可一键加入本校教师名单并立即保存；\n如果只是打错字，请点【取消】重新选择。`);
            if (ok) return submitSub(true);
            return;
          }
          toast(err.message, 'error');
        }
      };
      await submitSub(false);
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
    $('#efRating').addEventListener('change', () => {
      state.entryRatingManual = true;
    });
    $('#efContent').addEventListener('input', () => {
      if (state.entryRatingManual) return;
      const val = $('#efContent').value.trim();
      const violationRe = /睡觉|打瞌睡|趴睡|玩手机|看手机|电子手表|电话手表|玩手表|耳机|排球|篮球|足球|玩球|弄球|玩具|打闹|讲话|说话|聊天|吵闹|喧哗|乱走|违纪|违规|走神|不听讲|看课外书|看小说|吃零食|吃东西|迟到|早退|旷课|玩|弄|吃|吵|闹|趴着/;
      if (val && violationRe.test(val)) {
        $('#efRating').value = 'B';
      } else if (!val) {
        $('#efRating').value = state.entryInitialRating === 'B' ? 'A' : state.entryInitialRating;
      }
    });
    $('#entryForm').addEventListener('submit', saveEntryModal);

    $('#btnDeleteEntry').addEventListener('click', async () => {
      if (!ensureUserSelected()) return;
      const classCode = $('#efClassCode').value;
      const slot = $('#efSlot').value;
      const periodNum = slot === 'early' ? 0 : Number($('#efPeriodNum').value);
      const existing = state.entries.find(e => e.class_code === classCode && e.slot === slot);
      const cls = state.settings.classes.find(c => c.classCode === classCode);
      // Infer clean default rating for this session (blank if majority of other clean rows are blank, else 'A')
      let cleanRating = 'A';
      if (cls) {
        const gradeCodes = new Set(state.settings.classes.filter(c => c.grade === cls.grade).map(c => c.classCode));
        const peers = state.entries.filter(e => gradeCodes.has(e.class_code) && e.slot === slot && e.class_code !== classCode && !(e.content || '').trim());
        const blankPeers = peers.filter(e => !e.rating).length;
        if (peers.length > 0 && blankPeers > peers.length / 2) cleanRating = '';
      }
      // If content was already empty, also allow clearing rating to blank
      const alreadyEmptyContent = !(existing?.content || '').trim() && !$('#efContent').value.trim();
      const targetRating = alreadyEmptyContent ? '' : cleanRating;

      try {
        const res = await api(`/api/patrol/${state.currentDate}/entry`, {
          method: 'POST',
          body: {
            classCode,
            slot,
            periodNum,
            teacher: $('#efTeacher').value.trim() || existing?.teacher || '',
            content: '',
            rating: targetRating,
            category: 'normal',
            sleepCount: 0,
            seatLocation: '',
            issueDetail: '',
            recorder: state.currentUser
          }
        });
        $('#entryModal').classList.add('hidden');
        applyDayPayload(res);
        toast(`已清空 ${classCode} 班登记内容`, 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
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
        const oddTeacher = editBtn.dataset.oddteacher || '';
        const evenTeacher = editBtn.dataset.eventeacher || '';
        $('#tteClassCode').value = editBtn.dataset.class;
        $('#tteWeekday').value = editBtn.dataset.weekday;
        $('#tteSlotKey').value = editBtn.dataset.slotkey;
        $('#ttEditTitle').textContent = `微调 ${editBtn.dataset.class} 班课表`;
        $('#ttEditSub').textContent = `${WEEKDAY_NAMES[Number(editBtn.dataset.weekday)]} · ${editBtn.dataset.slotkey}`;
        $('#tteSubject').value = editBtn.dataset.subject || '';
        $('#tteTeacher').value = (oddTeacher || evenTeacher) ? '' : (editBtn.dataset.teacher || '');
        $('#tteRoom').value = editBtn.dataset.room || '';
        $('#tteOddTeacher').value = oddTeacher;
        $('#tteEvenTeacher').value = evenTeacher;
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
        state.fullTimetable = null;
        toast('长期课表已保存，下周及以后自动按新任课老师生效！', 'success');
        if (state.activeTab === 'timetable') {
          if (state.ttSubView === 'full') loadFullTimetable(true);
          else loadTimetable();
        }
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    // Add New Teacher buttons (from 课表, 全校课表, 班级登记卡片, 换课弹窗)
    $('#btnAddTeacherFromTt')?.addEventListener('click', () => openAddTeacherModal());
    $('#btnAddTeacherFromFullTt')?.addEventListener('click', () => openAddTeacherModal());
    $('#btnImportFullTimetable')?.addEventListener('click', () => $('#timetableFileInput')?.click());
    $('#btnSaveNewTeacherFromEntry')?.addEventListener('click', () => quickAddNewTeacher($('#efTeacher').value, '#efTeacher'));
    $('#btnSaveNewTeacherFromSub')?.addEventListener('click', () => quickAddNewTeacher($('#subTeacherInput').value, '#subTeacherInput'));

    $('#btnCloseAddTeacherModal')?.addEventListener('click', () => $('#addTeacherModal').classList.add('hidden'));
    $('#btnCancelAddTeacher')?.addEventListener('click', () => $('#addTeacherModal').classList.add('hidden'));
    $('#addTeacherForm')?.addEventListener('submit', async ev => {
      ev.preventDefault();
      const raw = $('#addTeacherNameInput').value.trim();
      if (!raw) return;
      const res = await quickAddNewTeacher(raw);
      if (res) {
        $('#addTeacherModal').classList.add('hidden');
      }
    });

    // Full School Timetable (全校课表) interactive filters & cell click -> long-term swap editor
    $('#fullTtModePills')?.addEventListener('click', e => {
      const p = e.target.closest('.pill');
      if (!p) return;
      if (!state.fullTtFilter) state.fullTtFilter = { mode: 'class', grade: '七年级', classCode: '', q: '' };
      state.fullTtFilter.mode = p.dataset.val;
      renderFullTimetable();
      if (state.fullTtFilter.mode === 'teacher') {
        setTimeout(() => $('#fullTtSearchInput')?.focus(), 30);
      }
    });

    $('#fullTtGradePills')?.addEventListener('click', e => {
      const p = e.target.closest('.pill');
      if (!p) return;
      if (!state.fullTtFilter) state.fullTtFilter = { mode: 'class', grade: '七年级', classCode: '', q: '' };
      state.fullTtFilter.grade = p.dataset.val;
      state.fullTtFilter.classCode = '';
      renderFullTimetable();
    });

    $('#fullTtClassStrip')?.addEventListener('click', e => {
      const b = e.target.closest('.full-tt-class-btn');
      if (!b) return;
      if (!state.fullTtFilter) state.fullTtFilter = { mode: 'class', grade: '七年级', classCode: '', q: '' };
      state.fullTtFilter.classCode = b.dataset.class;
      renderFullTimetable();
    });

    $('#fullTtSearchInput')?.addEventListener('input', e => {
      if (!state.fullTtFilter) state.fullTtFilter = { mode: 'class', grade: '七年级', classCode: '', q: '' };
      state.fullTtFilter.q = e.target.value.trim();
      renderFullTimetable();
    });

    $('#fullTtTableWrap')?.addEventListener('click', e => {
      const target = e.target.closest('.ftt-cell, .ftt-teacher-entry');
      if (!target) return;
      const classCode = target.dataset.class;
      const weekday = Number(target.dataset.wd);
      const slotKey = target.dataset.slot;
      const existing = (state.fullTimetable?.lessons || []).find(
        l => l.classCode === classCode && Number(l.weekday) === weekday && l.slotKey === slotKey
      );
      openTtCellEditorFromLesson(existing || { classCode, weekday, slotKey, subject: '', teacher: '', room: '', oddTeacher: '', evenTeacher: '' });
    });

    // Multi-term switcher & creator
    async function activateTerm(termId) {
      try {
        const res = await api(`/api/terms/${termId}/activate`, { method: 'POST' });
        state.activeTerm = res.activeTerm;
        state.terms = res.terms;
        state.settings = res.settings;
        state.schoolTeachers = res.schoolTeachers || [];
        state.fullTimetable = null;
        if (Array.isArray(res.patrolledDates)) {
          setPatrolledDates(res.patrolledDates);
        }
        renderSchoolTeacherDatalist();
        renderTermControls();
        renderGradeTabLabels();
        renderSettingsForm();
        await loadDay(state.currentDate);
        await loadHistory();
        if (state.activeTab === 'timetable') {
          if (state.ttSubView === 'full') loadFullTimetable(true);
          else loadTimetable();
        }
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
        state.fullTimetable = null;
        renderSchoolTeacherDatalist();
        renderTermControls();
        renderGradeTabLabels();
        renderSettingsForm();
        $('#newTermModal').classList.add('hidden');
        await loadDay(state.currentDate);
        await loadHistory();
        toast(`已开启新学期【${res.activeTerm.name}】，现在请到“课表”或“全校课表”上传新学期课表 Excel！`, 'success');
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
      if (state.ttFilter.grade === 'all') {
        const ok = confirm('当前选择了全部年级，确定要同时展开七、八、九三个年级的巡堂表吗？');
        if (!ok) return;
      }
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

    // Timetable Excel import (exclusively triggered from 全校总课表 #btnImportFullTimetable)
    $('#timetableFileInput')?.addEventListener('change', async e => {
      const file = e.target.files[0];
      if (!file) return;
      const fd = new FormData();
      fd.append('file', file);
      try {
        const res = await api('/api/timetable/import', { method: 'POST', body: fd });
        state.fullTimetable = null;
        if (res.schoolTeachers) {
          state.schoolTeachers = res.schoolTeachers;
          renderSchoolTeacherDatalist();
        }
        toast(`课表导入成功：${res.classCount} 个班，共 ${res.entryCount} 条课时（全校课表已同步更新）`, 'success');
        if (state.activeTab === 'timetable') {
          if (state.ttSubView === 'full') loadFullTimetable(true);
          else loadTimetable();
        }
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        e.target.value = '';
      }
    });

    // High-DPI PNG Image Exporter for ALL selected patrol tables of the day (100% local, zero CDN)
    function wrapCanvasText(ctx, text, maxW) {
      const str = String(text || '').trim();
      if (!str) return [''];
      const lines = [];
      let cur = '';
      for (const ch of str) {
        if (ch === '\n') {
          lines.push(cur);
          cur = '';
          continue;
        }
        const test = cur + ch;
        if (ctx.measureText(test).width > maxW && cur) {
          lines.push(cur);
          cur = ch;
        } else {
          cur = test;
        }
      }
      if (cur) lines.push(cur);
      return lines.length ? lines : [''];
    }

    function exportTodayTablesAsImage() {
      const selectedGrades = ['七年级', '八年级', '九年级']
        .map(grade => ({ grade, activeSlots: getGradeActiveSlots(grade) }))
        .filter(g => g.activeSlots.length > 0);

      if (selectedGrades.length === 0) {
        toast('今日尚未选择任何查课节次，请先选课登记后再导出表格图片', 'error');
        return;
      }

      const entryMap = new Map();
      for (const e of state.entries) {
        entryMap.set(`${e.class_code}:${e.slot}`, e);
      }

      const [y, m, d] = state.currentDate.split('-').map(Number);
      const wdChar = WEEKDAY_SHORT[parseDateWeekday(state.currentDate)] || '';
      const parity = state.isOddWeek ? '单周' : '双周';
      const schoolName = state.settings?.schoolName || '株洲市二中莲花中学';
      const actualAll = getActualPatrollersText() || getScheduledTeacherText() || '待巡查';

      const FONT_FAMILY = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif';
      const padX = 34;
      const padY = 30;
      const headerBlockH = 74;
      const footerH = 34;
      const secHeadH = 34;
      const thRowH = 30;
      const baseRowH = 30;
      const lineH = 18;
      const secGap = 24;

      // First pass: measure columns and row heights using a scratch context
      const scratch = document.createElement('canvas').getContext('2d');
      scratch.font = `13px ${FONT_FAMILY}`;

      // Determine uniform outer table width across all selected grade sections
      let maxNaturalW = 760;
      for (const sec of selectedGrades) {
        let w = 78; // 班级
        for (const s of sec.activeSlots) {
          w += (s.slot === 'early' ? 0 : 54) + 114 + 270 + 60;
        }
        if (w > maxNaturalW) maxNaturalW = w;
      }
      const tableW = maxNaturalW;
      const canvasW = tableW + padX * 2;

      const layoutSections = selectedGrades.map(({ grade, activeSlots }) => {
        const classes = state.settings.classes.filter(c => c.grade === grade);
        const gradeRecorders = [...new Set(
          state.entries.filter(e => classes.some(c => c.classCode === e.class_code) && e.recorder).map(e => e.recorder)
        )];
        const recText = gradeRecorders.join('、') || actualAll;

        // Compute columns stretched cleanly to exact tableW
        const cols = [{ key: 'class', label: '班级', w: 78, align: 'center' }];
        const fixedW = 78 + activeSlots.reduce((sum, s) => sum + (s.slot === 'early' ? 0 : 54) + 114 + 60, 0);
        const contentW = Math.max(200, Math.floor((tableW - fixedW) / activeSlots.length));
        const groups = [];

        for (const s of activeSlots) {
          const startIdx = cols.length;
          if (s.slot !== 'early') {
            cols.push({ key: `${s.slot}:period`, label: '节次', w: 54, align: 'center', slot: s.slot, periodNum: s.periodNum });
          }
          cols.push({ key: `${s.slot}:teacher`, label: '教师', w: 114, align: 'center', slot: s.slot });
          cols.push({ key: `${s.slot}:content`, label: '课堂情况记载', w: contentW, align: 'left', slot: s.slot });
          cols.push({ key: `${s.slot}:rating`, label: '等第', w: 60, align: 'center', slot: s.slot });
          groups.push({ label: s.label, startIdx, span: cols.length - startIdx });
        }
        // Absorb any rounding remainder into the last content column
        const sumW = cols.reduce((a, c) => a + c.w, 0);
        const lastContentCol = [...cols].reverse().find(c => c.key.endsWith(':content'));
        if (lastContentCol) lastContentCol.w += (tableW - sumW);

        const rows = classes.map(cls => {
          let maxLines = 1;
          const cellLines = {};
          for (const s of activeSlots) {
            const e = entryMap.get(`${cls.classCode}:${s.slot}`) || {};
            const colDef = cols.find(c => c.key === `${s.slot}:content`);
            const lines = wrapCanvasText(scratch, e.content || '', Math.max(80, colDef.w - 16));
            cellLines[s.slot] = lines;
            if (lines.length > maxLines) maxLines = lines.length;
          }
          const h = Math.max(baseRowH, maxLines * lineH + 12);
          return { cls, h, cellLines };
        });

        const totalH = secHeadH + thRowH * 2 + rows.reduce((a, r) => a + r.h, 0);
        return { grade, activeSlots, recText, cols, groups, rows, totalH };
      });

      const canvasH = padY * 2 + headerBlockH + footerH
        + layoutSections.reduce((sum, s, i) => sum + s.totalH + (i > 0 ? secGap : 0), 0);

      const scale = 2;
      const canvas = document.createElement('canvas');
      canvas.width = canvasW * scale;
      canvas.height = canvasH * scale;
      const ctx = canvas.getContext('2d');
      ctx.scale(scale, scale);

      // Crisp white paper background
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvasW, canvasH);

      // Top title banner
      ctx.fillStyle = '#0f172a';
      ctx.font = `700 22px ${FONT_FAMILY}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${schoolName} · 课堂巡查记载表`, canvasW / 2, padY + 18);

      ctx.fillStyle = '#475569';
      ctx.font = `13.5px ${FONT_FAMILY}`;
      ctx.fillText(
        `第 ${state.weekNum} 周（${parity}）  ·  ${y} 年 ${m} 月 ${d} 日（星期${wdChar}）  ·  巡查记载：${actualAll}`,
        canvasW / 2,
        padY + 48
      );

      let cursorY = padY + headerBlockH;

      const drawCellBorder = (x, yPos, w, h) => {
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, yPos + 0.5, w, h);
      };

      for (let sIdx = 0; sIdx < layoutSections.length; sIdx++) {
        const sec = layoutSections[sIdx];
        if (sIdx > 0) cursorY += secGap;

        // Section heading bar
        ctx.fillStyle = '#e8f2f6';
        ctx.fillRect(padX, cursorY, tableW, secHeadH);
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 1;
        ctx.strokeRect(padX + 0.5, cursorY + 0.5, tableW, secHeadH);

        ctx.fillStyle = '#145c75';
        ctx.font = `700 14.5px ${FONT_FAMILY}`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          `${sec.grade} · ${sec.activeSlots.map(s => s.label).join(' / ')}`,
          padX + 12,
          cursorY + secHeadH / 2
        );
        ctx.fillStyle = '#475569';
        ctx.font = `12.5px ${FONT_FAMILY}`;
        ctx.textAlign = 'right';
        ctx.fillText(`巡查记载：${sec.recText}`, padX + tableW - 12, cursorY + secHeadH / 2);

        cursorY += secHeadH;

        // Table Header Row 1 + Row 2
        ctx.fillStyle = '#f1f5f9';
        ctx.fillRect(padX, cursorY, tableW, thRowH * 2);

        // Class merged header cell (rowspan 2)
        drawCellBorder(padX, cursorY, sec.cols[0].w, thRowH * 2);
        ctx.fillStyle = '#0f172a';
        ctx.font = `700 13px ${FONT_FAMILY}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('班级', padX + sec.cols[0].w / 2, cursorY + thRowH);

        // Precompute column X positions
        const colX = [];
        let accX = padX;
        for (const c of sec.cols) {
          colX.push(accX);
          accX += c.w;
        }

        // Group headers (Row 1)
        for (const grp of sec.groups) {
          const gx = colX[grp.startIdx];
          let gw = 0;
          for (let k = grp.startIdx; k < grp.startIdx + grp.span; k++) gw += sec.cols[k].w;
          drawCellBorder(gx, cursorY, gw, thRowH);
          ctx.fillStyle = '#0f172a';
          ctx.font = `700 13px ${FONT_FAMILY}`;
          ctx.textAlign = 'center';
          ctx.fillText(grp.label, gx + gw / 2, cursorY + thRowH / 2);
        }

        // Sub headers (Row 2)
        for (let ci = 1; ci < sec.cols.length; ci++) {
          const c = sec.cols[ci];
          drawCellBorder(colX[ci], cursorY + thRowH, c.w, thRowH);
          ctx.fillStyle = '#334155';
          ctx.font = `600 12.5px ${FONT_FAMILY}`;
          ctx.textAlign = 'center';
          ctx.fillText(c.label, colX[ci] + c.w / 2, cursorY + thRowH + thRowH / 2);
        }

        cursorY += thRowH * 2;

        // Data rows
        for (let ri = 0; ri < sec.rows.length; ri++) {
          const { cls, h, cellLines } = sec.rows[ri];
          const baseBg = ri % 2 === 1 ? '#fafcfd' : '#ffffff';

          // Class code cell
          ctx.fillStyle = baseBg;
          ctx.fillRect(colX[0], cursorY, sec.cols[0].w, h);
          drawCellBorder(colX[0], cursorY, sec.cols[0].w, h);
          ctx.fillStyle = '#0f172a';
          ctx.font = `700 13px ${FONT_FAMILY}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(cls.classCode), colX[0] + sec.cols[0].w / 2, cursorY + h / 2);

          // Session cells
          for (let ci = 1; ci < sec.cols.length; ci++) {
            const c = sec.cols[ci];
            const e = entryMap.get(`${cls.classCode}:${c.slot}`) || {};

            ctx.fillStyle = baseBg;
            ctx.fillRect(colX[ci], cursorY, c.w, h);
            drawCellBorder(colX[ci], cursorY, c.w, h);

            if (c.key.endsWith(':period')) {
              ctx.fillStyle = '#334155';
              ctx.font = `13px ${FONT_FAMILY}`;
              ctx.textAlign = 'center';
              ctx.fillText(String(e.period_num || c.periodNum || ''), colX[ci] + c.w / 2, cursorY + h / 2);
            } else if (c.key.endsWith(':teacher')) {
              const tName = e.teacher || '';
              ctx.fillStyle = '#0f172a';
              ctx.font = `400 13px ${FONT_FAMILY}`;
              ctx.textAlign = 'center';
              ctx.fillText(tName, colX[ci] + c.w / 2, cursorY + h / 2);
            } else if (c.key.endsWith(':content')) {
              const lines = cellLines[c.slot] || [''];
              ctx.fillStyle = '#1e293b';
              ctx.font = `13px ${FONT_FAMILY}`;
              ctx.textAlign = 'left';
              const textBlockH = lines.length * lineH;
              const startY = cursorY + (h - textBlockH) / 2 + lineH / 2;
              for (let li = 0; li < lines.length; li++) {
                ctx.fillText(lines[li], colX[ci] + 8, startY + li * lineH);
              }
            } else if (c.key.endsWith(':rating')) {
              const r = e.rating || '';
              if (r) {
                ctx.fillStyle = '#0f172a';
                ctx.font = `700 13.5px ${FONT_FAMILY}`;
                ctx.textAlign = 'center';
                ctx.fillText(r, colX[ci] + c.w / 2, cursorY + h / 2);
              }
            }
          }

          cursorY += h;
        }
      }

      // Footer
      const now = new Date();
      const ts = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      ctx.fillStyle = '#94a3b8';
      ctx.font = `11.5px ${FONT_FAMILY}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(`导出时间：${ts}  ·  ${schoolName}课堂巡查协作平台`, padX + tableW, cursorY + 22);

      const dataUrl = canvas.toDataURL('image/png');
      const fileName = `课堂巡查记载表_${state.currentDate}.png`;

      // Show crisp preview modal (great for mobile long-press save & desktop verification)
      $('#imgExportTitle').textContent = `${state.currentDate} 当日巡堂表格图片（共 ${selectedGrades.length} 个年级）`;
      $('#imgExportPreview').src = dataUrl;
      const dlLink = $('#btnDownloadImageLink');
      dlLink.href = dataUrl;
      dlLink.download = fileName;
      $('#imageExportModal').classList.remove('hidden');

      // Also auto-trigger download on desktop browsers
      if (!isMobileView()) {
        const a = document.createElement('a');
        a.href = dataUrl;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      toast(`已生成当日全部巡堂表格高清图片（${fileName}）`, 'success');
    }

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
    if ($('#btnExportTermExcel')) $('#btnExportTermExcel').addEventListener('click', exportTermExcel);
    if ($('#btnExportTodayImage')) $('#btnExportTodayImage').addEventListener('click', exportTodayTablesAsImage);
    if ($('#btnFeedbackExportImage')) $('#btnFeedbackExportImage').addEventListener('click', exportTodayTablesAsImage);
    $('#btnCloseImageExport')?.addEventListener('click', () => $('#imageExportModal').classList.add('hidden'));
    $('#btnCancelImageExport')?.addEventListener('click', () => $('#imageExportModal').classList.add('hidden'));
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
