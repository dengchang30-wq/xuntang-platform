const fs = require('fs');
const path = require('path');
const { spawnSync, spawn } = require('child_process');

const rootDir = __dirname;
const requiredPackages = ['express', 'ws', 'sql.js', 'exceljs', 'multer', 'qrcode', 'pinyin-pro', 'selfsigned', 'sherpa-onnx-node'];
const missing = requiredPackages.filter(pkg => !fs.existsSync(path.join(rootDir, 'node_modules', pkg)));

console.log('============================================================');
console.log('  株洲市二中莲花中学 · 课堂巡查协作平台（Windows 自动同步版）');
console.log('============================================================\n');

if (missing.length > 0) {
  console.log(`[提示] 检测到缺少依赖 (${missing.join(', ')})，正在通过国内镜像安装（无需 VPN）...\n`);
  const res = spawnSync('npm install --no-package-lock --registry=https://registry.npmmirror.com', {
    cwd: rootDir,
    stdio: 'inherit',
    shell: true
  });
  if (res.status !== 0) {
    console.error('\n[错误] 依赖安装失败，请检查网络连接后重试。');
    process.exit(1);
  }
  console.log('\n[完成] 依赖安装成功！\n');
}

async function downloadFileWithProgress(url, destPath, label) {
  const tmp = `${destPath}.tmp`;
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const ctrl = new AbortController();
  let timer = setTimeout(() => ctrl.abort(new Error('连接超时')), 25000);
  const resetStallTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ctrl.abort(new Error('下载中断超时')), 45000);
  };
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length') || 0);
    const reader = res.body.getReader();
    const ws = fs.createWriteStream(tmp);
    let received = 0;
    let lastPct = -1;
    resetStallTimer();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      resetStallTimer();
      ws.write(Buffer.from(value));
      received += value.length;
      if (total > 1024 * 1024) {
        const pct = Math.floor((received / total) * 100);
        if (pct >= lastPct + 10) {
          lastPct = pct;
          process.stdout.write(`  ${label} 进度：${pct}% (${(received / 1024 / 1024).toFixed(1)} MB)\r`);
        }
      }
    }
    clearTimeout(timer);
    await new Promise((resolve, reject) => {
      ws.on('finish', resolve);
      ws.on('error', reject);
      ws.end();
    });
    if (total > 1024 * 1024) process.stdout.write('\n');
    fs.renameSync(tmp, destPath);
  } catch (err) {
    clearTimeout(timer);
    if (fs.existsSync(tmp)) { try { fs.unlinkSync(tmp); } catch {} }
    throw err;
  }
}

function isValidFile(filePath, minBytes, rejectHtml = false) {
  try {
    if (!fs.existsSync(filePath)) return false;
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size < minBytes) return false;
    if (rejectHtml) {
      const fd = fs.openSync(filePath, 'r');
      const head = Buffer.alloc(64);
      fs.readSync(fd, head, 0, 64, 0);
      fs.closeSync(fd);
      const text = head.toString('utf8').trim().toLowerCase();
      if (text.startsWith('<!doctype') || text.startsWith('<html')) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function getExpectedSherpaVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    const raw = String(pkg?.dependencies?.['sherpa-onnx-node'] || '').replace(/^[~^]/, '').trim();
    if (/^\d+\.\d+\.\d+$/.test(raw)) return raw;
  } catch {}
  return '2.0.4';
}

function getInstalledPkgVersion(pkgName) {
  if (!pkgName) return null;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'node_modules', pkgName, 'package.json'), 'utf8'));
    return pkg?.version || null;
  } catch {
    return null;
  }
}

function getInstalledSherpaVersion() {
  return getInstalledPkgVersion('sherpa-onnx-node') || getExpectedSherpaVersion();
}

function getNativeSherpaPkgName() {
  if (process.platform === 'win32') {
    if (process.arch === 'arm64') return 'sherpa-onnx-win-arm64';
    if (process.arch === 'ia32') return 'sherpa-onnx-win-ia32';
    return 'sherpa-onnx-win-x64';
  }
  if (process.platform === 'linux') {
    if (process.arch === 'arm64') return 'sherpa-onnx-linux-arm64';
    if (process.arch === 'x64') return 'sherpa-onnx-linux-x64';
  }
  if (process.platform === 'darwin') {
    if (process.arch === 'arm64') return 'sherpa-onnx-darwin-arm64';
    return 'sherpa-onnx-darwin-x64';
  }
  return null;
}

async function ensureWindowsVoicePack() {
  const svDir = path.join(rootDir, 'models', 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09');
  const svModel = path.join(svDir, 'model.int8.onnx');
  const svTokens = path.join(svDir, 'tokens.txt');
  const pfModel = path.join(rootDir, 'models', 'sherpa-onnx-paraformer-zh-small-2024-03-09', 'model.int8.onnx');
  const nativePkgName = getNativeSherpaPkgName();
  const nativeBinPath = nativePkgName ? path.join(rootDir, 'node_modules', nativePkgName, 'sherpa-onnx.node') : null;
  const expectedVer = getExpectedSherpaVersion();
  const installedSherpaVer = getInstalledPkgVersion('sherpa-onnx-node');
  const installedNativeVer = getInstalledPkgVersion(nativePkgName);

  // 0. Repair sherpa-onnx-node version mismatch (e.g. after online update from an older release)
  if (installedSherpaVer !== expectedVer) {
    console.log(`[语音自检] 检测到 sherpa-onnx-node 版本 (${installedSherpaVer || '缺失'}) 与要求 (${expectedVer}) 不一致，正在自动对齐...`);
    spawnSync(`npm install --no-save --no-package-lock sherpa-onnx-node@${expectedVer} --registry=https://registry.npmmirror.com`, {
      cwd: rootDir,
      stdio: 'inherit',
      shell: true
    });
  }

  const sherpaVer = getInstalledSherpaVersion();
  const nativeVersionOk = !nativePkgName || (installedNativeVer === sherpaVer);
  let binReady = !nativeBinPath || (isValidFile(nativeBinPath, 100 * 1024) && nativeVersionOk);

  // 1. Ensure platform sherpa-onnx native binary matching exact sherpa-onnx-node version via Alibaba npmmirror (China CDN, no VPN!)
  if (nativePkgName && !binReady) {
    console.log(`[首次配置 1/2] 正在通过国内阿里镜像安装离线语音组件 ${nativePkgName}@${sherpaVer}（免 VPN，约 9MB）...`);
    const res = spawnSync(`npm install --no-save --no-package-lock ${nativePkgName}@${sherpaVer} --registry=https://registry.npmmirror.com`, {
      cwd: rootDir,
      stdio: 'inherit',
      shell: true
    });
    binReady = res.status === 0 && isValidFile(nativeBinPath, 100 * 1024) && (getInstalledPkgVersion(nativePkgName) === sherpaVer);
    if (!binReady) {
      console.log('[提示] 语音组件暂未安装成功（不影响表格/查老师/导出正常使用），后台将自动重试。\n');
    } else {
      console.log(`[完成] 离线语音组件 ${nativePkgName}@${sherpaVer} 已就绪！\n`);
    }
  }

  // Clean up corrupted/truncated partial files before checking
  if (fs.existsSync(svTokens) && !isValidFile(svTokens, 10 * 1024, true)) {
    try { fs.unlinkSync(svTokens); } catch {}
  }
  if (fs.existsSync(svModel) && !isValidFile(svModel, 50 * 1024 * 1024)) {
    try { fs.unlinkSync(svModel); } catch {}
  }

  let modelReady = isValidFile(svModel, 50 * 1024 * 1024) && isValidFile(svTokens, 10 * 1024, true);

  // 2. Ensure upgraded SenseVoiceSmall-int8 (226MB, anti-noise & dialect robust, zero hallucination on silence)
  if (!modelReady) {
    console.log('[首次配置 2/2] 正在通过阿里云魔搭国内高速镜像升级高精度离线中文语音模型 SenseVoiceSmall（约 226MB，抗噪/方言更准，仅下载这一次）...');
    const svMirrors = [
      {
        name: '阿里云魔搭社区国内镜像 1 (ModelScope)',
        base: 'https://modelscope.cn/models/Mr7Cat/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09/resolve/master'
      },
      {
        name: '阿里云魔搭社区国内镜像 2 (ModelScope)',
        base: 'https://modelscope.cn/models/poloniumrock/SenseVoiceSmallOnnx/resolve/master'
      },
      {
        name: '国内镜像 (hf-mirror)',
        base: 'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09/resolve/main'
      }
    ];

    for (const m of svMirrors) {
      try {
        console.log(`  尝试节点：${m.name}...`);
        if (!isValidFile(svTokens, 10 * 1024, true)) {
          await downloadFileWithProgress(`${m.base}/tokens.txt`, svTokens, '词表 tokens.txt');
          if (!isValidFile(svTokens, 10 * 1024, true)) {
            try { fs.unlinkSync(svTokens); } catch {}
            throw new Error('下载到的 tokens.txt 不完整');
          }
        }
        if (!isValidFile(svModel, 50 * 1024 * 1024)) {
          await downloadFileWithProgress(`${m.base}/model.int8.onnx`, svModel, 'SenseVoice 高精度模型');
          if (!isValidFile(svModel, 50 * 1024 * 1024)) {
            try { fs.unlinkSync(svModel); } catch {}
            throw new Error('下载到的 model.int8.onnx 不完整');
          }
        }
        modelReady = true;
        console.log('[完成] SenseVoiceSmall 高精度离线语音模型已就绪，以后永久免费离线可用！\n');
        break;
      } catch (err) {
        console.log(`  ${m.name} 失败：${err.message}`);
      }
    }

    if (!modelReady) {
      if (isValidFile(pfModel, 20 * 1024 * 1024)) {
        console.log('[提示] 高精度模型暂未下载完成，本次先使用已有的本地模型，后台会自动续下。\n');
      } else {
        console.log('[提示] 离线语音模型暂未下载完成（巡堂表格、查老师、自动反馈与 Excel 导出均已可正常使用），后台会自动重试。\n');
      }
    }
  }

  return binReady && modelReady;
}

function scheduleVoicePackAutoHeal(attempt = 0) {
  const retryDelaysMs = [30 * 1000, 2 * 60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000];
  const nextDelay = retryDelaysMs[Math.min(attempt, retryDelaysMs.length - 1)];
  ensureWindowsVoicePack()
    .then(allReady => {
      if (!allReady) {
        setTimeout(() => scheduleVoicePackAutoHeal(attempt + 1), nextDelay);
      }
    })
    .catch(() => {
      setTimeout(() => scheduleVoicePackAutoHeal(attempt + 1), nextDelay);
    });
}

async function autoSyncOnStartup() {
  try {
    const updater = require('./src/updater');
    const cfg = updater.readUpdateConfig();
    if (!cfg.repo) return false;
    console.log('[自动同步] 正在通过国内免 VPN 节点检查是否有最新修改...');
    const info = await Promise.race([
      updater.checkForUpdates(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5500))
    ]);
    if (info && info.hasUpdate) {
      console.log(`[自动同步] 发现新版本 v${info.latestVersion}（当前 v${info.currentVersion}），正在自动更新代码...`);
      const res = await updater.applyUpdates();
      console.log(`[自动同步] ✓ 已自动更新到 v${res.version}（更新 ${res.updatedFiles.length} 个代码文件，本地巡堂记录与课表完好无损）！\n`);
      return res.updatedFiles.includes('start.js');
    } else if (info && info.configured) {
      console.log(`[自动同步] 当前已是最新版 v${info.currentVersion}（${info.mirrorName}，${info.elapsedMs}ms）。\n`);
    }
  } catch {
    console.log('[自动同步] 当前离线或网络较慢，已跳过在线检查，直接使用本地版本启动。\n');
  }
  return false;
}

let firstLaunch = true;

function ensureMissingDepsQuietly() {
  const stillMissing = requiredPackages.filter(pkg => !fs.existsSync(path.join(rootDir, 'node_modules', pkg)));
  const expectedVer = getExpectedSherpaVersion();
  const installedVer = getInstalledPkgVersion('sherpa-onnx-node');
  const versionMismatch = installedVer !== expectedVer;
  if (stillMissing.length === 0 && !versionMismatch) return;
  const reason = stillMissing.length > 0
    ? `缺少组件 (${stillMissing.join(', ')})`
    : `语音组件版本对齐 (${installedVer || '未知'} -> ${expectedVer})`;
  console.log(`[依赖自检] ${reason}...`);
  spawnSync('npm install --no-package-lock --registry=https://registry.npmmirror.com', {
    cwd: rootDir,
    stdio: 'inherit',
    shell: true
  });
}

function launchServer() {
  const child = spawn(process.execPath, [path.join(rootDir, 'src', 'server.js')], {
    cwd: rootDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      AUTO_OPEN: firstLaunch ? '1' : '0',
      SUPERVISED: '1'
    }
  });
  firstLaunch = false;

  child.on('exit', code => {
    if (code === 42) {
      console.log('\n[同步更新] 检测到已完成在线同步更新，正在重启服务（保持端口不变）...\n');
      ensureMissingDepsQuietly();
      setTimeout(launchServer, 1200);
    } else {
      process.exit(code || 0);
    }
  });
}

(async () => {
  const startJsUpdated = await autoSyncOnStartup();
  if (startJsUpdated && process.env.RELAUNCHED_START !== '1') {
    console.log('[自动同步] 启动器已升级，正在应用新启动器...\n');
    const res = spawnSync(process.execPath, [__filename], {
      cwd: rootDir,
      stdio: 'inherit',
      env: { ...process.env, RELAUNCHED_START: '1' }
    });
    process.exit(res.status || 0);
  }
  console.log('[启动中] 正在立即启动本地服务，就绪后会自动打开浏览器...');
  console.log('[提示] 保持此黑色窗口开启即可，关闭窗口将停止服务。\n');
  launchServer();
  // Download/verify offline voice model quietly in the background with automatic retry on campus Wi-Fi blips
  scheduleVoicePackAutoHeal(0);
})();
