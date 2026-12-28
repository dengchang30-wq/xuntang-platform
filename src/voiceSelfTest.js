const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function makeTestWavBuffer(freqHz = 440, durationSec = 0.8, amplitude = 0.4, sampleRate = 16000) {
  const numSamples = Math.floor(sampleRate * durationSec);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const val = amplitude * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(val * 32767))), 44 + i * 2);
  }
  return buf;
}

async function run() {
  const checks = [];
  const check = async (name, fn) => {
    await fn();
    checks.push(name);
    console.log(`  ✓ ${name}`);
  };

  console.log('=== 语音功能全链路回归自检 ===');

  await check('package.json 锁定 sherpa-onnx-node 精确版本防止二进制不匹配', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const ver = pkg.dependencies['sherpa-onnx-node'];
    assert.ok(ver && /^\d+\.\d+\.\d+$/.test(ver), `sherpa-onnx-node 必须锁定精确版本，当前为: ${ver}`);
    assert.ok(pkg.dependencies.selfsigned, '必须包含 selfsigned 依赖');
  });

  await check('start.js 包含必需依赖、版本对齐、模型完整性校验与持续后台重试机制', () => {
    const startSrc = fs.readFileSync(path.join(ROOT, 'start.js'), 'utf8');
    assert.ok(startSrc.includes("'selfsigned'"), 'start.js 必须检查 selfsigned');
    assert.ok(startSrc.includes("'sherpa-onnx-node'"), 'start.js 必须检查 sherpa-onnx-node');
    assert.ok(startSrc.includes('getExpectedSherpaVersion'), 'start.js 必须校验 sherpa-onnx-node 精确版本');
    assert.ok(startSrc.includes('scheduleVoicePackAutoHeal'), 'start.js 必须支持后台自动重试下载语音模型');
    assert.ok(startSrc.includes('isValidFile'), 'start.js 必须校验模型文件完整性');
  });

  await check('src/asr.js WAV 解析、静音防幻觉、原生组件状态与安全预热机制正常', () => {
    const asr = require('./asr');
    const speechWav = makeTestWavBuffer(440, 0.8, 0.35);
    const parsed = asr.parseWavBuffer(speechWav);
    assert.strictEqual(parsed.sampleRate, 16000);
    assert.ok(parsed.durationSec >= 0.7);
    const preSpeech = asr.preprocessSpeechSamples(parsed.samples);
    assert.strictEqual(preSpeech.tooQuiet, false);

    const silentWav = makeTestWavBuffer(440, 0.8, 0.0);
    const parsedSilent = asr.parseWavBuffer(silentWav);
    const preSilent = asr.preprocessSpeechSamples(parsedSilent.samples);
    assert.strictEqual(preSilent.tooQuiet, true);

    const status = asr.getAsrStatus();
    assert.strictEqual(typeof status.modelExists, 'boolean');
    assert.strictEqual(typeof status.ready, 'boolean');
    assert.strictEqual(typeof status.nativeBinExists, 'boolean');
    assert.strictEqual(typeof asr.tryWarmup, 'function');
  });

  await check('src/httpsHelper.js 签发 SHA-256 合规证书并支持动态加入公网 IP SAN', async () => {
    const crypto = require('crypto');
    const { getOrCreateLocalCert, ensureHostInLocalCert, getCertInfo } = require('./httpsHelper');
    const creds = await getOrCreateLocalCert();
    assert.ok(creds.key.includes('-----BEGIN'), '私钥 PEM 有效');
    assert.ok(creds.cert.includes('-----BEGIN CERTIFICATE-----'), '证书 PEM 有效');
    const x509 = new crypto.X509Certificate(creds.cert);
    const validDays = (new Date(x509.validTo).getTime() - new Date(x509.validFrom).getTime()) / (24 * 60 * 60 * 1000);
    assert.ok(validDays >= 360 && validDays <= 400, `证书有效期应合规（<=398天），实际 ${validDays.toFixed(1)} 天`);
    assert.ok((x509.keyUsage || []).some(u => /1\.3\.6\.1\.5\.5\.7\.3\.1/.test(u)), '证书必须包含 serverAuth EKU');

    await ensureHostInLocalCert('110.111.16.213');
    const updatedCreds = await getOrCreateLocalCert();
    const updatedX509 = new crypto.X509Certificate(updatedCreds.cert);
    assert.ok((updatedX509.subjectAltName || '').includes('IP Address:110.111.16.213'), '动态公网 IP 必须写入证书 SAN');

    const info = getCertInfo();
    assert.strictEqual(info.algorithm, 'sha256', '必须使用 SHA-256 签名算法');
    assert.ok(info.schemaVersion >= 2, '证书 schemaVersion 必须 >= 2');
    assert.ok(Number(info.createdAt) > 0, 'cert-ips.json 必须记录 createdAt 以便到期前自动续期');
  });

  await check('src/voiceParser.js 常用巡堂语音指令解析正常', () => {
    const { parseVoiceText } = require('./voiceParser');
    const items = parseVoiceText('一班认真听写；三班上课睡觉', {
      date: '2026-12-25',
      defaultSlot: 'am',
      defaultPeriodNum: 1,
      defaultGrade: '七年级',
      settings: {
        termStartMonday: '2026-08-31',
        gradesConfig: [
          { grade: '七年级', prefix: '26', count: 16 },
          { grade: '八年级', prefix: '25', count: 16 },
          { grade: '九年级', prefix: '24', count: 17 }
        ]
      },
      lookupLessonFn: () => null,
      schoolRoster: ['罗予成', '邓畅']
    });
    assert.ok(Array.isArray(items) && items.length >= 2, `期望至少解析出 2 条，实际 ${items?.length}`);
  });

  await check('public/index.html 满足悬浮长按、底部声浪、HTTP 录音兜底与无多余按钮约束', () => {
    const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
    assert.ok(html.includes('id="voiceFabToggle"'), '必须保留悬浮语音按钮');
    assert.ok(html.includes('id="voiceWaveOverlay"'), '必须包含页面底部声浪容器');
    assert.ok(html.includes('id="voiceWaveBars"'), '必须包含声浪柱容器');
    assert.ok(html.includes('id="voiceAutoStatus"'), '必须包含自动识别状态提示');
    assert.ok(html.includes('id="btnClearVoice"'), '必须保留清空按钮');
    assert.ok(html.includes('id="httpAudioCaptureInput"'), '必须包含 HTTP/微信兜底录音输入');
    assert.ok(!html.includes('id="btnBrowserMic"'), '弹出框不得包含说话按钮');
    assert.ok(!html.includes('id="btnReplayLastAudio"'), '弹出框不得包含播放按钮');
    assert.ok(!html.includes('id="btnParseVoice"'), '弹出框不得包含识别按钮');
  });

  await check('public/app.js 包含防卡死超时、HTTP 录音兜底、Chrome 永久放行引导与引擎自检', () => {
    const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
    assert.ok(appJs.includes('timeoutMs: 20000'), 'ASR 请求必须有 20 秒超时保护');
    assert.ok(appJs.includes('MAX_RECORD_MS: 60000'), '长按录音必须有 60 秒上限保护');
    assert.ok(appJs.includes('visibilitychange'), '必须监听切后台中断释放麦克风');
    assert.ok(appJs.includes('getWaveformLevels'), '必须包含实时声浪采样');
    assert.ok(appJs.includes('maybeShowHttpVoiceBanner'), '必须包含 HTTP 访问时一键切 HTTPS 语音版引导');
    assert.ok(appJs.includes('decodeAudioFileToWav16k'), '必须包含 HTTP/微信端音频解码转 16k WAV 兜底');
    assert.ok(appJs.includes('unsafely-treat-insecure-origin-as-secure'), '必须包含电脑 Chrome/Edge 永久放行 HTTP 指引');
    assert.ok(appJs.includes('checkAndWarmupAsrStatus'), '必须包含前端点击状态点自检/预热引擎能力');
    assert.ok(appJs.includes('/api/auth/login'), '必须包含云服务器访问口令解锁流程');
  });

  await check('云服务器部署与后端自愈配置完备（动态 SAN、ASR 自动预热、口令保护、Linux 支持）', () => {
    const serverSrc = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
    const startSrc = fs.readFileSync(path.join(ROOT, 'start.js'), 'utf8');
    assert.ok(serverSrc.includes('ACCESS_PASSCODE'), 'server.js 必须支持 ACCESS_PASSCODE 口令保护');
    assert.ok(serverSrc.includes("'/api/health'"), 'server.js 必须提供 /api/health 健康检查接口');
    assert.ok(serverSrc.includes("'/api/asr/warmup'"), 'server.js 必须提供 /api/asr/warmup 预热接口');
    assert.ok(serverSrc.includes('syncHttpsCertForRequest'), 'server.js 必须支持动态将访问 IP 写入 HTTPS 证书 SAN 并热重载');
    assert.ok(serverSrc.includes('startAsrAutoWarmupWatcher'), 'server.js 必须支持模型下载完成后自动预热 ASR');
    assert.ok(serverSrc.includes('PUBLIC_URL'), 'server.js 必须支持 PUBLIC_URL 云端二维码');
    assert.ok(startSrc.includes('sherpa-onnx-linux-x64'), 'start.js 必须支持 Linux 离线语音原生组件');
    assert.ok(fs.existsSync(path.join(ROOT, 'deploy', 'install-linux.sh')), '缺少 Linux 一键部署脚本');
  });

  await check('src/feedbackGenerator.js 模板一按节次分条汇总并随当天巡查动态生成改进建议', () => {
    const { generateFeedbackReports } = require('./feedbackGenerator');
    const { buildDefaultClasses, DEFAULT_TEMPLATE_CONFIG } = require('./constants');
    const settings = { classes: buildDefaultClasses(), templateConfig: DEFAULT_TEMPLATE_CONFIG, termStartMonday: '2026-08-31' };
    const entries = [
      { class_code: '2402', slot: 'early', period_num: 0, category: 'other', content: '1-3和2-3讲话' },
      { class_code: '2603', slot: 'am', period_num: 4, category: 'other', content: '4-倒1和5-倒2讲话' },
      { class_code: '2604', slot: 'am', period_num: 4, category: 'other', content: '3-倒1和4-倒1嬉闹' },
      { class_code: '2607', slot: 'am', period_num: 4, category: 'other', content: '1-倒2玩玩具' },
      { class_code: '2504', slot: 'pm', period_num: 5, category: 'sleep', sleep_count: 1, content: '2-4睡觉' }
    ];
    const day = { week_num: 17, grade_slots: { '九年级': { early: true, am: null, pm: null }, '七年级': { early: false, am: 4, pm: null }, '八年级': { early: false, am: null, pm: 5 } } };
    const { template1 } = generateFeedbackReports('2026-12-21', entries, settings, day);
    assert.ok(template1.startsWith('第17周 2026年12月21日 星期一\n一、早自习巡查情况'), '模板一首行与早自习标题不匹配');
    assert.ok(template1.includes('二、上午第4节课课堂巡查情况'), '模板一上午节次标题不匹配');
    assert.ok(template1.includes('少数班级有学生讲话、嬉闹或玩玩具：2603班4-倒1和5-倒2讲话；2604班3-倒1和4-倒1嬉闹；2607班1-倒2玩玩具。'), '上午违纪汇总格式不匹配');
    assert.ok(template1.includes('三、下午第5节课课堂巡查情况'), '模板一下午节次标题不匹配');
    assert.ok(template1.includes('四、改进建议'), '模板一改进建议编号不匹配');
    assert.ok(template1.includes('兼顾前后排学生听课状态'), '后排违纪时应动态提示兼顾前后排');
    assert.ok(template1.includes('早自习氛围'), '早自习有违纪时应动态生成早自习引导建议');

    const { template1: cleanT1 } = generateFeedbackReports('2026-12-28', [], settings, { week_num: 18, grade_slots: { '七年级': { early: false, am: 1, pm: null } } });
    assert.ok(cleanT1.includes('未发现违纪情况') && cleanT1.includes('二、改进建议'), '零违纪场景应正常生成鼓励性建议');
  });

  await check('移动端底部导航合并为单排 4 图标且悬浮语音按钮避让底部导航栏', () => {
    const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'public', 'styles.css'), 'utf8');
    const navButtons = html.match(/class="mobile-nav-btn[^"]*"/g) || [];
    assert.strictEqual(navButtons.length, 4, `移动端底部导航应为 4 个图标，当前为 ${navButtons.length}`);
    assert.ok(html.includes('id="ttSubViewTabs"'), '课表页必须包含按节次/全校总课表切换');
    assert.ok(css.includes('grid-template-columns: repeat(4, 1fr)'), '移动端底部导航必须为单排 4 列');
    assert.ok(css.includes('bottom: calc(168px + env(safe-area-inset-bottom, 0px))'), '移动端悬浮语音按钮需上移避开底部导航');
  });

  await check('已巡课日期日历标注与历史日期防误触提醒完备', () => {
    const db = require('./db');
    assert.strictEqual(typeof db.listPatrolledCalendarMarks, 'function', 'db.js 必须导出 listPatrolledCalendarMarks');
    const serverSrc = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
    const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'public', 'styles.css'), 'utf8');
    const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');

    assert.ok(serverSrc.includes("'/api/calendar-marks'"), 'server.js 必须提供 /api/calendar-marks 接口');
    assert.ok(serverSrc.includes('listPatrolledCalendarMarks()'), 'server.js 必须下发全学期已巡日期标注');
    assert.ok(html.includes('id="btnOpenCalendar"'), '顶部日期栏必须包含自定义日历触发按钮');
    assert.ok(html.includes('id="datePatrolledBadge"'), '顶部日期栏必须包含当前日已巡徽标');
    assert.ok(html.includes('id="calendarPopover"') && html.includes('id="calendarGrid"'), '页面必须包含自定义月历弹窗');
    assert.ok(html.includes('id="historyDateGuard"'), '巡堂页必须包含历史已巡日期防误触提醒条');
    assert.ok(appJs.includes('patrolledDatesMap') && appJs.includes('renderCalendarGrid') && appJs.includes('renderHistoryDateGuard'), 'app.js 必须包含已巡日历渲染与防误触提示逻辑');
    assert.ok(css.includes('.cal-day.is-patrolled') && css.includes('.history-date-guard'), 'styles.css 必须包含已巡日期高亮与防误触条样式');
  });

  await check('总课表专属上传、精简按钮文案与悬浮语音按钮自由拖动完备', () => {
    const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'public', 'styles.css'), 'utf8');
    const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');

    assert.ok(!html.includes('id="btnImportTimetable"'), '按节次查老师页不应保留上传课表按钮');
    assert.ok(!html.includes('全校总课表（长期调课）'), '全校总课表后不应保留括号“长期调课”');
    assert.ok(html.includes('data-tt-view="full">全校总课表</button>'), '课表切换栏应显示简洁的“全校总课表”');
    const fullSectionIdx = html.indexOf('id="ttViewFull"');
    const importBtnIdx = html.indexOf('id="btnImportFullTimetable"');
    const fileInputIdx = html.indexOf('id="timetableFileInput"');
    assert.ok(fullSectionIdx > 0 && importBtnIdx > fullSectionIdx && fileInputIdx > fullSectionIdx, '新课表上传按钮与文件控件必须位于全校总课表内');
    assert.ok(appJs.includes('VOICE_FAB_POS_KEY') && appJs.includes('applyVoiceFabPosition') && appJs.includes('DRAG_THRESHOLD_PX'), 'app.js 必须支持悬浮语音键自由拖动与位置记忆');
    assert.ok(css.includes('.voice-fab-toggle.is-positioned') && css.includes('.voice-fab-toggle.is-dragging'), 'styles.css 必须包含悬浮语音键自由定位与拖动样式');
  });

  console.log(`\n全部 ${checks.length} 项语音稳定性与界面布局自检通过！`);
}

run().catch(err => {
  console.error('\n[自检失败]', err.message);
  process.exit(1);
});
