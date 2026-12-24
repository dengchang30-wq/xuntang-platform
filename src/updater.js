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
 * China No-VPN Mirror Chain with 0-second freshness:
 * 1. Probes China proxies + jsDelivr + GitHub in parallel to discover the highest manifest version immediately.
 * 2. Downloads every verified file from immutable tag URL (@vX.Y.Z) via jsDelivr China CDN edges with automatic failover.
 */
async function resolveLatestRefAndMirror(repo, branch = 'main') {
  const t0 = Date.now();
  const candidates = [];

  const probeManifest = async (name, url, baseUrl) => {
    const buf = await fetchWithTimeout(url, 6500);
    const manifest = JSON.parse(buf.toString('utf8'));
    if (manifest && manifest.version && Array.isArray(manifest.files)) {
      return { name, manifest, baseUrl };
    }
    throw new Error('Invalid manifest');
  };

  const jsDelivrTagProbe = async () => {
    const metaBuf = await fetchWithTimeout(`https://data.jsdelivr.com/v1/package/gh/${repo}`, 5500);
    const meta = JSON.parse(metaBuf.toString('utf8'));
    const latestTag = (meta?.versions && meta.versions.length > 0)
      ? `v${String(meta.versions[0]).replace(/^v/, '')}`
      : (meta?.tags?.latest ? `v${String(meta.tags.latest).replace(/^v/, '')}` : branch);
    const baseUrl = `https://cdn.jsdelivr.net/gh/${repo}@${latestTag}`;
    return probeManifest('jsDelivr 国内加速节点 (cdn)', `${baseUrl}/manifest.json`, baseUrl);
  };

  const probes = [
    jsDelivrTagProbe(),
    probeManifest('国内镜像代理 (ghfast)', `https://ghfast.top/https://raw.githubusercontent.com/${repo}/${branch}/manifest.json`, `https://ghfast.top/https://raw.githubusercontent.com/${repo}/${branch}`),
    probeManifest('国内镜像代理 (gh-proxy)', `https://gh-proxy.com/https://raw.githubusercontent.com/${repo}/${branch}/manifest.json`, `https://gh-proxy.com/https://raw.githubusercontent.com/${repo}/${branch}`),
    probeManifest('jsDelivr Fastly 节点', `https://fastly.jsdelivr.net/gh/${repo}@${branch}/manifest.json`, `https://fastly.jsdelivr.net/gh/${repo}@${branch}`),
    probeManifest('GitHub 直连', `https://raw.githubusercontent.com/${repo}/${branch}/manifest.json`, `https://raw.githubusercontent.com/${repo}/${branch}`)
  ];

  const settled = await Promise.allSettled(probes);
  for (const s of settled) {
    if (s.status === 'fulfilled') candidates.push(s.value);
  }

  if (candidates.length === 0) {
    const errs = settled.map(s => s.reason?.message || 'timeout').slice(0, 3).join('；');
    throw new Error(`暂时无法连接国内更新节点（${errs}）`);
  }

  // Pick the highest version across all reachable mirrors (zero stale CDN lag!)
  candidates.sort((a, b) => compareSemver(b.manifest.version, a.manifest.version));
  const best = candidates[0];
  const tagRef = `v${String(best.manifest.version).replace(/^v/, '')}`;

  // Build immutable-tag CDN mirror list first for fast no-VPN China downloads
  const mirrors = [
    { name: 'jsDelivr 国内加速节点 (cdn)', baseUrl: `https://cdn.jsdelivr.net/gh/${repo}@${tagRef}` },
    { name: 'jsDelivr Fastly 节点', baseUrl: `https://fastly.jsdelivr.net/gh/${repo}@${tagRef}` },
    { name: 'jsDelivr Gcore 节点', baseUrl: `https://gcore.jsdelivr.net/gh/${repo}@${tagRef}` },
    { name: '国内镜像代理 (ghfast)', baseUrl: `https://ghfast.top/https://raw.githubusercontent.com/${repo}/${tagRef}` },
    { name: '国内镜像代理 (gh-proxy)', baseUrl: `https://gh-proxy.com/https://raw.githubusercontent.com/${repo}/${tagRef}` },
    { name: 'GitHub 直连', baseUrl: `https://raw.githubusercontent.com/${repo}/${tagRef}` }
  ];

  return {
    mirror: mirrors[0],
    mirrors,
    manifest: best.manifest,
    elapsedMs: Date.now() - t0
  };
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
