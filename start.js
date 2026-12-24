const fs = require('fs');
const path = require('path');
const { spawnSync, spawn } = require('child_process');

const rootDir = __dirname;
const requiredPackages = ['express', 'ws', 'sql.js', 'exceljs', 'multer', 'qrcode', 'pinyin-pro'];
const missing = requiredPackages.filter(pkg => !fs.existsSync(path.join(rootDir, 'node_modules', pkg)));

console.log('============================================================');
console.log('  株洲市二中莲花中学 · 课堂巡查协作平台（Windows 免安装版）');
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

console.log('[启动中] 正在启动本地服务，就绪后会自动打开浏览器...');
console.log('[提示] 保持此黑色窗口开启即可，支持网页内一键在线同步更新并自动无感重启。\n');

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

launchServer();
