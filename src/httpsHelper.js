const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');

const CERT_DIR = path.join(__dirname, '..', 'data', 'cert');
const KEY_PATH = path.join(CERT_DIR, 'local-key.pem');
const CERT_PATH = path.join(CERT_DIR, 'local-cert.pem');
const META_PATH = path.join(CERT_DIR, 'cert-ips.json');

// Version bump forces existing SHA-1 / missing-EKU certs to regenerate cleanly on upgrade
const CERT_SCHEMA_VERSION = 2;
const CERT_VALIDITY_DAYS = 390; // <= 398d (Chrome) & <= 825d (Apple iOS/macOS Safari)
const MAX_CERT_AGE_MS = 300 * 24 * 60 * 60 * 1000; // Auto-renew 90 days before expiry

let inflightGen = null;

function isValidIpv4(value) {
  return typeof value === 'string' && net.isIPv4(value.trim());
}

function isValidDnsHost(value) {
  if (typeof value !== 'string') return false;
  const s = value.trim().toLowerCase();
  if (!s || s.length > 253 || net.isIP(s)) return false;
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(s);
}

function parseEnvExtraHosts() {
  const raw = [process.env.CERT_EXTRA_IPS || '', process.env.PUBLIC_IP || ''].join(',');
  const ips = [];
  const domains = [];
  for (const part of raw.split(/[\s,;]+/).map(s => s.trim()).filter(Boolean)) {
    const cleaned = part.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/:\d+$/, '');
    if (isValidIpv4(cleaned)) ips.push(cleaned);
    else if (isValidDnsHost(cleaned)) domains.push(cleaned.toLowerCase());
  }
  return { ips, domains };
}

function getLanIpList() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const list of Object.values(nets)) {
    if (!list) continue;
    for (const item of list) {
      if (item.family === 'IPv4' && !item.internal) {
        ips.push(item.address);
      }
    }
  }
  return [...new Set(ips)].sort();
}

function readStoredMeta() {
  try {
    if (!fs.existsSync(META_PATH)) return null;
    const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf8'));
    if (Array.isArray(meta)) {
      return { ips: meta, domains: [], createdAt: 0, schemaVersion: 1 };
    }
    return {
      ips: Array.isArray(meta?.ips) ? meta.ips : [],
      domains: Array.isArray(meta?.domains) ? meta.domains : [],
      createdAt: Number(meta?.createdAt || 0),
      expiresAt: Number(meta?.expiresAt || 0),
      schemaVersion: Number(meta?.schemaVersion || 1),
      algorithm: meta?.algorithm || 'sha1'
    };
  } catch {
    return null;
  }
}

function isStoredCertHealthy(requiredIps, requiredDomains = []) {
  try {
    if (!fs.existsSync(KEY_PATH) || !fs.existsSync(CERT_PATH) || !fs.existsSync(META_PATH)) {
      return false;
    }
    const key = fs.readFileSync(KEY_PATH, 'utf8');
    const cert = fs.readFileSync(CERT_PATH, 'utf8');
    if (!key.includes('-----BEGIN') || !cert.includes('-----BEGIN CERTIFICATE-----')) {
      return false;
    }
    const meta = readStoredMeta();
    if (!meta || meta.schemaVersion < CERT_SCHEMA_VERSION) return false;
    if (!requiredIps.every(ip => meta.ips.includes(ip))) return false;
    if (!requiredDomains.every(d => meta.domains.includes(d))) return false;
    if (!meta.createdAt || (Date.now() - meta.createdAt) > MAX_CERT_AGE_MS) return false;
    if (meta.expiresAt && Date.now() > meta.expiresAt - 15 * 24 * 60 * 60 * 1000) return false;
    return true;
  } catch {
    return false;
  }
}

function normalizeHosts(extraHosts = []) {
  const envExtra = parseEnvExtraHosts();
  const prevMeta = readStoredMeta();
  const prevIps = (prevMeta && prevMeta.schemaVersion >= CERT_SCHEMA_VERSION) ? prevMeta.ips : [];
  const prevDomains = (prevMeta && prevMeta.schemaVersion >= CERT_SCHEMA_VERSION) ? prevMeta.domains : [];

  const ips = new Set([...getLanIpList(), ...envExtra.ips, ...prevIps]);
  const domains = new Set(['localhost', ...envExtra.domains, ...prevDomains]);

  for (const h of extraHosts) {
    const cleaned = String(h || '').trim().replace(/^\[|\]$/g, '').replace(/:\d+$/, '');
    if (isValidIpv4(cleaned)) ips.add(cleaned);
    else if (isValidDnsHost(cleaned)) domains.add(cleaned.toLowerCase());
  }

  ips.delete('127.0.0.1');
  return {
    ips: [...ips].sort(),
    domains: [...domains].sort()
  };
}

/**
 * Loads or generates a modern SHA-256 self-signed TLS cert (390-day validity, auto-renewed at 300 days,
 * proper serverAuth EKU, and full SAN coverage for LAN + public/NAT IPs) so browsers on desktop and mobile
 * can reliably use HTTPS microphone recording without weak-signature or SAN-mismatch rejections.
 */
async function getOrCreateLocalCert(extraHosts = []) {
  fs.mkdirSync(CERT_DIR, { recursive: true });
  const { ips, domains } = normalizeHosts(extraHosts);
  if (isStoredCertHealthy(ips, domains)) {
    return {
      key: fs.readFileSync(KEY_PATH, 'utf8'),
      cert: fs.readFileSync(CERT_PATH, 'utf8')
    };
  }

  if (inflightGen) {
    await inflightGen;
    if (isStoredCertHealthy(ips, domains)) {
      return {
        key: fs.readFileSync(KEY_PATH, 'utf8'),
        cert: fs.readFileSync(CERT_PATH, 'utf8')
      };
    }
  }

  const runGen = async () => {
    const selfsigned = require('selfsigned');
    const altNames = [
      ...domains.map(d => ({ type: 2, value: d })),
      { type: 7, ip: '127.0.0.1' },
      ...ips.map(ip => ({ type: 7, ip }))
    ];

    const now = Date.now();
    const notBeforeDate = new Date(now - 24 * 60 * 60 * 1000); // 1 day back to tolerate device clock skew
    const notAfterDate = new Date(now + CERT_VALIDITY_DAYS * 24 * 60 * 60 * 1000);

    const attrs = [{ name: 'commonName', value: ips[0] || 'Xuntang Local Platform' }];
    const pems = await Promise.resolve(
      selfsigned.generate(attrs, {
        algorithm: 'sha256',
        keySize: 2048,
        notBeforeDate,
        notAfterDate,
        extensions: [
          { name: 'basicConstraints', cA: false, critical: true },
          { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
          { name: 'extKeyUsage', serverAuth: true },
          { name: 'subjectAltName', altNames }
        ]
      })
    );

    fs.writeFileSync(KEY_PATH, pems.private, 'utf8');
    fs.writeFileSync(CERT_PATH, pems.cert, 'utf8');
    fs.writeFileSync(
      META_PATH,
      JSON.stringify({
        schemaVersion: CERT_SCHEMA_VERSION,
        algorithm: 'sha256',
        ips,
        domains,
        createdAt: now,
        expiresAt: notAfterDate.getTime()
      }, null, 2),
      'utf8'
    );
    return { key: pems.private, cert: pems.cert };
  };

  inflightGen = runGen();
  try {
    return await inflightGen;
  } finally {
    inflightGen = null;
  }
}

/**
 * Dynamically ensures a client-accessed host (e.g. cloud public IP 110.111.16.213) is present in the
 * local HTTPS certificate SAN so switching from HTTP -> HTTPS has an exact SAN match without restarting.
 */
async function ensureHostInLocalCert(host) {
  const cleaned = String(host || '').trim().replace(/^\[|\]$/g, '').replace(/:\d+$/, '');
  if (!cleaned || cleaned === 'localhost' || cleaned === '127.0.0.1') {
    return { updated: false, creds: null };
  }
  if (!isValidIpv4(cleaned) && !isValidDnsHost(cleaned)) {
    return { updated: false, creds: null };
  }
  const meta = readStoredMeta();
  const alreadyCovered = Boolean(
    meta &&
    meta.schemaVersion >= CERT_SCHEMA_VERSION &&
    (meta.ips.includes(cleaned) || meta.domains.includes(cleaned.toLowerCase()))
  );
  if (alreadyCovered) {
    return { updated: false, creds: null };
  }
  const creds = await getOrCreateLocalCert([cleaned]);
  return { updated: true, creds };
}

function getCertInfo() {
  const meta = readStoredMeta();
  if (!meta) return null;
  return {
    schemaVersion: meta.schemaVersion,
    algorithm: meta.algorithm,
    ips: meta.ips,
    domains: meta.domains,
    createdAt: meta.createdAt,
    expiresAt: meta.expiresAt || null
  };
}

module.exports = {
  getOrCreateLocalCert,
  ensureHostInLocalCert,
  getCertInfo
};

