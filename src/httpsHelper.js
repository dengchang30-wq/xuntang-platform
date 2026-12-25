const fs = require('fs');
const path = require('path');
const os = require('os');

const CERT_DIR = path.join(__dirname, '..', 'data', 'cert');
const KEY_PATH = path.join(CERT_DIR, 'local-key.pem');
const CERT_PATH = path.join(CERT_DIR, 'local-cert.pem');
const META_PATH = path.join(CERT_DIR, 'cert-ips.json');
const MAX_CERT_AGE_MS = 730 * 24 * 60 * 60 * 1000; // Auto-renew after 2 years (1 year before 3-year expiry)

function getLanIpList() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const list of Object.values(nets)) {
    if (!list) continue;
    for (const net of list) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return [...new Set(ips)].sort();
}

function isStoredCertHealthy(currentIps) {
  try {
    if (!fs.existsSync(KEY_PATH) || !fs.existsSync(CERT_PATH) || !fs.existsSync(META_PATH)) {
      return false;
    }
    const key = fs.readFileSync(KEY_PATH, 'utf8');
    const cert = fs.readFileSync(CERT_PATH, 'utf8');
    if (!key.includes('-----BEGIN') || !cert.includes('-----BEGIN CERTIFICATE-----')) {
      return false;
    }
    const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf8'));
    const savedIps = Array.isArray(meta) ? meta : meta?.ips;
    const createdAt = Array.isArray(meta) ? 0 : Number(meta?.createdAt || 0);
    if (!Array.isArray(savedIps)) return false;
    if (!currentIps.every(ip => savedIps.includes(ip))) return false;
    if (!createdAt || (Date.now() - createdAt) > MAX_CERT_AGE_MS) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Loads or generates a local self-signed TLS cert (valid 3 years, auto-renewed at 2 years or IP change)
 * so mobile phones on campus Wi-Fi can access HTTPS microphone recording without VPN.
 */
async function getOrCreateLocalCert() {
  fs.mkdirSync(CERT_DIR, { recursive: true });
  const currentIps = getLanIpList();
  if (isStoredCertHealthy(currentIps)) {
    return {
      key: fs.readFileSync(KEY_PATH, 'utf8'),
      cert: fs.readFileSync(CERT_PATH, 'utf8')
    };
  }

  const selfsigned = require('selfsigned');
  const altNames = [
    { type: 2, value: 'localhost' },
    { type: 7, ip: '127.0.0.1' },
    ...currentIps.map(ip => ({ type: 7, ip }))
  ];

  const attrs = [{ name: 'commonName', value: 'Xuntang Local Platform' }];
  const pems = await Promise.resolve(
    selfsigned.generate(attrs, {
      days: 1095,
      keySize: 2048,
      extensions: [
        { name: 'basicConstraints', cA: true },
        { name: 'subjectAltName', altNames }
      ]
    })
  );

  fs.writeFileSync(KEY_PATH, pems.private, 'utf8');
  fs.writeFileSync(CERT_PATH, pems.cert, 'utf8');
  fs.writeFileSync(META_PATH, JSON.stringify({ ips: currentIps, createdAt: Date.now() }), 'utf8');
  return { key: pems.private, cert: pems.cert };
}

module.exports = {
  getOrCreateLocalCert
};
