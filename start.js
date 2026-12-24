const fs = require('fs');
const path = require('path');
const { spawnSync, spawn } = require('child_process');

const rootDir = __dirname;
const requiredPackages = ['express', 'ws', 'sql.js', 'exceljs', 'multer', 'qrcode', 'pinyin-pro'];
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

async function ensureWindowsVoicePack() {
  const modelPath = path.join(rootDir, 'models', 'sherpa-onnx-paraformer-zh-small-2024-03-09', 'model.int8.onnx');
  const winBinPath = path.join(rootDir, 'node_modules', 'sherpa-onnx-win-x64', 'sherpa-onnx.node');
  const needModel = !fs.existsSync(modelPath);
  const needWinBin = process.platform === 'win32' && !fs.existsSync(winBinPath);
  if (!needModel && !needWinBin) return;

  let repo = 'dengchang30-wq/xuntang-platform';
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(rootDir, 'update-config.json'), 'utf8'));
    if (cfg.repo) repo = cfg.repo;
  } catch {}

  const rawUrl = `https://github.com/${repo}/releases/download/voice-v1/voice-pack-win64.zip`;
  const urls = [
    { name: '国内加速镜像 (ghfast)', url: `https://ghfast.top/${rawUrl}` },
    { name: '国内加速镜像 (gh-proxy)', url: `https://gh-proxy.com/${rawUrl}` },
    { name: 'GitHub 直连', url: rawUrl }
  ];

  console.log('[首次配置] 正在通过国内免 VPN 镜像自动下载本地离线中文语音包（约 80MB，只需下载这一次）...');
  const tmpZip = path.join(rootDir, 'data', 'voice-pack-win64.zip.tmp');
  fs.mkdirSync(path.dirname(tmpZip), { recursive: true });

  let downloaded = false;
  for (const item of urls) {
    try {
      console.log(`  尝试节点：${item.name}...`);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 120000);
      const res = await fetch(item.url, { signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const total = Number(res.headers.get('content-length') || 0);
      const reader = res.body.getReader();
      const ws = fs.createWriteStream(tmpZip);
      let received = 0;
      let lastPct = -1;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        ws.write(Buffer.from(value));
        received += value.length;
        if (total > 0) {
          const pct = Math.floor((received / total) * 100);
          if (pct >= lastPct + 10) {
            lastPct = pct;
            process.stdout.write(`  下载进度：${pct}% (${(received / 1024 / 1024).toFixed(1)} MB)\r`);
          }
        }
      }
      await new Promise((resolve, reject) => {
        ws.on('finish', resolve);
        ws.on('error', reject);
        ws.end();
      });
      console.log('\n  下载完成，正在解压语音模型到本地...');

      // Extract using Windows PowerShell Expand-Archive or unzipper
      if (process.platform === 'win32') {
        const ps = spawnSync('powershell', [
          '-NoProfile', '-Command',
          `Expand-Archive -Path '${tmpZip.replace(/'/g, "''")}' -DestinationPath '${rootDir.replace(/'/g, "''")}' -Force`
        ], { stdio: 'inherit' });
        if (ps.status !== 0) throw new Error('PowerShell 解压失败');
      } else {
        const unzipper = require('unzipper');
        await fs.createReadStream(tmpZip).pipe(unzipper.Extract({ path: rootDir })).promise();
      }
      if (fs.existsSync(tmpZip)) fs.unlinkSync(tmpZip);
      console.log('[完成] 离线中文语音引擎安装成功，以后永久免费离线可用！\n');
      downloaded = true;
      break;
    } catch (err) {
      console.log(`  ${item.name} 失败：${err.message}`);
      if (fs.existsSync(tmpZip)) { try { fs.unlinkSync(tmpZip); } catch {} }
    }
  }

  if (!downloaded) {
    console.log('[提示] 离线语音包暂未下载成功（不影响巡堂表格、查老师、反馈与导出正常使用），下次启动会自动重试。\n');
  }
}

async function autoSyncOnStartup() {
  try {
    const updater = require('./src/updater');
    const cfg = updater.readUpdateConfig();
    if (!cfg.repo) return;
    console.log('[自动同步] 正在通过国内免 VPN 节点检查是否有最新修改...');
    const info = await Promise.race([
      updater.checkForUpdates(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5500))
    ]);
    if (info && info.hasUpdate) {
      console.log(`[自动同步] 发现新版本 v${info.latestVersion}（当前 v${info.currentVersion}），正在自动更新代码...`);
      const res = await updater.applyUpdates();
      console.log(`[自动同步] ✓ 已自动更新到 v${res.version}（更新 ${res.updatedFiles.length} 个代码文件，本地巡堂记录与课表完好无损）！\n`);
    } else if (info && info.configured) {
      console.log(`[自动同步] 当前已是最新版 v${info.currentVersion}（${info.mirrorName}，${info.elapsedMs}ms）。\n`);
    }
  } catch {
    console.log('[自动同步] 当前离线或网络较慢，已跳过在线检查，直接使用本地版本启动。\n');
  }
}

let firstLaunch = true;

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
      console.log('\n[同步更新] 检测到已完成在线同步更新，正在 0.5 秒后自动重启服务...\n');
      setTimeout(launchServer, 500);
    } else {
      process.exit(code || 0);
    }
  });
}

(async () => {
  await autoSyncOnStartup();
  await ensureWindowsVoicePack();
  console.log('[启动中] 正在启动本地服务，就绪后会自动打开浏览器...');
  console.log('[提示] 保持此黑色窗口开启即可，关闭窗口将停止服务。\n');
  launchServer();
})();
