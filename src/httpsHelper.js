const fs = require('fs');
const path = require('path');
const os = require('os');
const selfsigned = require('selfsigned');

const CERT_DIR = path.join(__dirname, '..', 'data', 'cert');
const KEY_PATH = path.join(CERT_DIR, 'local-key.pem');
const CERT_PATH = path.join(CERT_DIR, 'local-cert.pem');
const IPS_PATH = path.join(CERT_DIR, 'cert-ips.json');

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

function certCoversIps(currentIps) {
  try {
    const saved = JSON.parse(fs.readFileSync(IPS_PATH, 'utf8'));
    if (!Array.isArray(saved)) return false;
    return currentIps.every(ip => saved.includes(ip));
  } catch {
    return false;
  }
}

/**
 * Loads or generates a local self-signed TLS cert (valid 3 years)
 * so mobile phones on campus Wi-Fi can access HTTPS microphone recording without VPN.
 */
async function getOrCreateLocalCert() {
  fs.mkdirSync(CERT_DIR, { recursive: true });
  const currentIps = getLanIpList();
  if (fs.existsSync(KEY_PATH) && fs.existsSync(CERT_PATH) && certCoversIps(currentIps)) {
    return {
      key: fs.readFileSync(KEY_PATH, 'utf8'),
      cert: fs.readFileSync(CERT_PATH, 'utf8')
    };
  }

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
  fs.writeFileSync(IPS_PATH, JSON.stringify(currentIps), 'utf8');
  return { key: pems.private, cert: pems.cert };
}

module.exports = {
  getOrCreateLocalCert
};
