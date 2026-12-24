const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT_DIR = path.join(__dirname, '..');
const CONFIG_PATH = path.join(ROOT_DIR, 'update-config.json');

// Strict allowlist: NEVER touches data/, models/, seed/, node_modules/, or .bat wrappers (CDNs block .bat)
const ALLOWED_PREFIXES = ['src/', 'public/'];
const ALLOWED_ROOT_FILES = new Set([
  'start.js',
  'package.json',
  '使用说明.md'
]);

function isAllowedUpdatePath(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm || norm.includes('..')) return false;
  if (ALLOWED_ROOT_FILES.has(norm)) return true;
  return ALLOWED_PREFIXES.some(p => norm.startsWith(p));
}

function readUpdateConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch {
    return { repo: '', branch: 'main', currentVersion: '1.0.0' };
  }
}

function writeUpdateConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function fetchWithTimeout(url, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'Cache-Control': 'no-cache' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

/**
 * China No-VPN Mirror Chain:
 * Uses jsDelivr China-accessible CDN edges + domestic GitHub proxies + raw GitHub fallback.
 * Queries data.jsdelivr.com first for the latest git tag so CDN never serves stale cache!
 */
async function resolveLatestRefAndMirror(repo, branch = 'main') {
  const t0 = Date.now();
  let tagRef = null;

  try {
    const metaBuf = await fetchWithTimeout(`https://data.jsdelivr.com/v1/package/gh/${repo}`, 6000);
    const meta = JSON.parse(metaBuf.toString('utf8'));
    if (meta?.versions && meta.versions.length > 0) {
      tagRef = `v${meta.versions[0].replace(/^v/, '')}`;
    } else if (meta?.tags?.latest) {
      tagRef = `v${String(meta.tags.latest).replace(/^v/, '')}`;
    }
  } catch {
    // Fall back to branch / proxies below
  }

  const refForCdn = tagRef || branch;
  const mirrors = [
    { name: 'jsDelivr 国内加速节点 (cdn)', baseUrl: `https://cdn.jsdelivr.net/gh/${repo}@${refForCdn}` },
    { name: 'jsDelivr Fastly 节点', baseUrl: `https://fastly.jsdelivr.net/gh/${repo}@${refForCdn}` },
    { name: 'jsDelivr Gcore 节点', baseUrl: `https://gcore.jsdelivr.net/gh/${repo}@${refForCdn}` },
    { name: '国内镜像代理 (ghfast)', baseUrl: `https://ghfast.top/https://raw.githubusercontent.com/${repo}/${branch}` },
    { name: '国内镜像代理 (gh-proxy)', baseUrl: `https://gh-proxy.com/https://raw.githubusercontent.com/${repo}/${branch}` },
    { name: 'GitHub 直连', baseUrl: `https://raw.githubusercontent.com/${repo}/${branch}` }
  ];

  const errors = [];
  for (const m of mirrors) {
    try {
      const manifestBuf = await fetchWithTimeout(`${m.baseUrl}/manifest.json`, 7000);
      const manifest = JSON.parse(manifestBuf.toString('utf8'));
      if (manifest && manifest.version && Array.isArray(manifest.files)) {
        return {
          mirror: m,
          mirrors,
          manifest,
          elapsedMs: Date.now() - t0
        };
      }
    } catch (err) {
      errors.push(`${m.name}: ${err.message}`);
    }
  }
  throw new Error(`暂时无法连接更新节点（${errors.slice(0, 2).join('；')}）`);
}

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/, '').split('.').map(Number);
  const pb = String(b || '0.0.0').replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

async function checkForUpdates() {
  const cfg = readUpdateConfig();
  if (!cfg.repo) {
    return {
      configured: false,
      currentVersion: cfg.currentVersion || '1.0.0',
      hasUpdate: false,
      message: '尚未绑定同步代码仓库'
    };
  }
  const { mirror, manifest, elapsedMs } = await resolveLatestRefAndMirror(cfg.repo, cfg.branch || 'main');
  const hasUpdate = compareSemver(manifest.version, cfg.currentVersion) > 0;
  return {
    configured: true,
    repo: cfg.repo,
    currentVersion: cfg.currentVersion,
    latestVersion: manifest.version,
    releaseNotes: manifest.notes || '',
    updatedAt: manifest.updatedAt || '',
    hasUpdate,
    mirrorName: mirror.name,
    elapsedMs
  };
}

async function downloadFileWithFallback(mirrors, preferredMirror, encodedPath) {
  const ordered = [preferredMirror, ...mirrors.filter(m => m.baseUrl !== preferredMirror.baseUrl)];
  let lastErr = null;
  for (const m of ordered) {
    try {
      return await fetchWithTimeout(`${m.baseUrl}/${encodedPath}`, 10000);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`下载失败: ${encodedPath}`);
}

async function applyUpdates() {
  const cfg = readUpdateConfig();
  if (!cfg.repo) {
    throw new Error('尚未绑定同步代码仓库，无法执行在线同步');
  }
  const { mirror, mirrors, manifest } = await resolveLatestRefAndMirror(cfg.repo, cfg.branch || 'main');

  // Stage all files in memory & verify SHA-256 checksums before touching disk
  const staged = [];
  for (const item of manifest.files) {
    if (!isAllowedUpdatePath(item.path)) continue;
    const encodedPath = item.path.split('/').map(encodeURIComponent).join('/');
    const buf = await downloadFileWithFallback(mirrors, mirror, encodedPath);
    if (item.sha256 && sha256(buf) !== item.sha256) {
      throw new Error(`文件校验失败：${item.path}，已中止更新以保护本地程序`);
    }
    staged.push({ relPath: item.path, buf });
  }

  // Write verified code files atomically (never touches data/, models/, seed/, node_modules/)
  for (const file of staged) {
    const absPath = path.join(ROOT_DIR, ...file.relPath.split('/'));
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    const tmp = `${absPath}.upd.tmp`;
    fs.writeFileSync(tmp, file.buf);
    fs.renameSync(tmp, absPath);
  }

  const nextCfg = {
    ...cfg,
    currentVersion: manifest.version,
    lastSyncedAt: new Date().toISOString()
  };
  writeUpdateConfig(nextCfg);

  return {
    ok: true,
    previousVersion: cfg.currentVersion,
    version: manifest.version,
    releaseNotes: manifest.notes || '',
    mirrorName: mirror.name,
    updatedFiles: staged.map(f => f.relPath)
  };
}

/**
 * Helper to generate manifest.json before publishing a new release tag.
 */
function buildManifest(version, notes = '') {
  const files = [];
  const walk = relDir => {
    const absDir = path.join(ROOT_DIR, relDir);
    if (!fs.existsSync(absDir)) return;
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (ALLOWED_PREFIXES.includes(`${rel}/`)) walk(rel);
      } else if (isAllowedUpdatePath(rel) && rel !== 'update-config.json') {
        const buf = fs.readFileSync(path.join(ROOT_DIR, rel));
        files.push({ path: rel, sha256: sha256(buf), size: buf.length });
      }
    }
  };
  walk('');
  files.sort((a, b) => a.path.localeCompare(b.path));
  const manifest = {
    version,
    notes,
    updatedAt: new Date().toISOString(),
    files
  };
  fs.writeFileSync(path.join(ROOT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return manifest;
}

if (require.main === module && process.argv.includes('--cli')) {
  (async () => {
    try {
      console.log('正在通过国内免 VPN 加速节点检查巡堂平台最新版...');
      const info = await checkForUpdates();
      if (!info.configured) {
        console.log('[提示] 尚未配置同步仓库。');
        process.exit(0);
      }
      console.log(`当前版本：v${info.currentVersion} | 最新版本：v${info.latestVersion}（节点：${info.mirrorName}）`);
      if (!info.hasUpdate) {
        console.log('[完成] 您的巡堂平台已经是最新版，无需更新！');
        process.exit(0);
      }
      console.log('发现新版本，正在下载并校验代码文件（不会触碰 data/ 巡堂记录与课表）...');
      const res = await applyUpdates();
      console.log(`[成功] 已更新到 v${res.version}，共同步 ${res.updatedFiles.length} 个代码文件！`);
      if (res.releaseNotes) console.log(`更新说明：${res.releaseNotes}`);
    } catch (err) {
      console.error('[失败]', err.message);
      process.exit(1);
    }
  })();
}

module.exports = {
  readUpdateConfig,
  writeUpdateConfig,
  checkForUpdates,
  applyUpdates,
  buildManifest
};
