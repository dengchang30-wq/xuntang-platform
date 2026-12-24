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
  console.log('[启动中] 正在启动本地服务，就绪后会自动打开浏览器...');
  console.log('[提示] 保持此黑色窗口开启即可，关闭窗口将停止服务。\n');
  launchServer();
})();
