#!/usr/bin/env bash
set -euo pipefail

# 株洲市二中莲花中学 · 课堂巡查协作平台 — Ubuntu / Debian 云服务器一键部署脚本
# 特点：
# 1. 多网站友好：仅独立写入 /opt/xuntang-platform 与单独 Nginx 站点配置，不破坏服务器上其他网站
# 2. 国内加速免 VPN：npmmirror + 阿里云魔搭 ModelScope 自动安装离线语音模型 SenseVoiceSmall
# 3. 24 小时守护：systemd 开机自启、进程崩溃 3 秒自动拉起、2G 小内存自动加 2G Swap 防 OOM
# 4. 安全与真 HTTPS：支持设置访问口令（90天免重复输入），绑定域名时自动申请免费 HTTPS 证书

APP_DIR="${APP_DIR:-/opt/xuntang-platform}"
REPO_URL="${REPO_URL:-https://ghfast.top/https://github.com/dengchang30-wq/xuntang-platform.git}"
FALLBACK_REPO_URL="https://github.com/dengchang30-wq/xuntang-platform.git"
APP_PORT="${APP_PORT:-3000}"
HTTPS_PORT="${HTTPS_PORT:-3443}"
DOMAIN="${DOMAIN:-}"
ACCESS_PASSCODE="${ACCESS_PASSCODE:-}"

if [ "$(id -u)" -ne 0 ]; then
  echo "请使用 root 或 sudo 运行此脚本：sudo bash deploy/install-linux.sh"
  exit 1
fi

echo "============================================================"
echo "  课堂巡查协作平台 · Linux 云服务器一键部署（支持多网站共存）"
echo "============================================================"

# Interactive prompts when env vars are not pre-set
if [ -t 0 ]; then
  read -r -p "1) 服务监听端口 [默认 ${APP_PORT}，如已被其他网站占用可改 3001]: " input_port
  APP_PORT="${input_port:-$APP_PORT}"

  read -r -p "2) 绑定的子域名（如 xuntang.yourdomain.cn，暂未备好域名可直接回车跳过）: " input_domain
  DOMAIN="${input_domain:-$DOMAIN}"

  read -r -p "3) 网页访问口令（强烈建议设置，保护学校课表数据；留空则不设口令）: " input_pass
  ACCESS_PASSCODE="${input_pass:-$ACCESS_PASSCODE}"
fi

# 1. Add 2GB swap automatically if RAM <= 2.5GB (prevents OOM with SenseVoiceSmall + other websites)
TOTAL_MEM_MB=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
if [ "$TOTAL_MEM_MB" -le 2600 ] && [ ! -f /swapfile ] && [ "$(swapon --show | wc -l)" -eq 0 ]; then
  echo "[1/6] 检测到内存 ${TOTAL_MEM_MB}MB，正在自动创建 2GB 虚拟内存（Swap）防止多站点内存不足..."
  fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

# 2. Ensure base tools & Node.js 22 LTS
echo "[2/6] 检查基础工具与 Node.js 环境..."
apt-get update -y
apt-get install -y curl git ca-certificates gnupg

if ! command -v node >/dev/null 2>&1 || [ "$(node -v | sed 's/v//' | cut -d. -f1)" -lt 20 ]; then
  echo "  正在安装 Node.js 22 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
echo "  Node.js 版本：$(node -v)"

# 3. Clone or update code (never touches existing data/ or models/)
echo "[3/6] 同步平台代码到 ${APP_DIR}..."
if [ -d "${APP_DIR}/.git" ]; then
  git -C "${APP_DIR}" fetch --all --tags || true
  git -C "${APP_DIR}" pull --ff-only origin main || true
else
  mkdir -p "$(dirname "${APP_DIR}")"
  git clone "${REPO_URL}" "${APP_DIR}" || git clone "${FALLBACK_REPO_URL}" "${APP_DIR}"
fi

# 4. Install npm dependencies via China npmmirror & download SenseVoiceSmall offline model
echo "[4/6] 安装运行依赖（国内镜像加速）..."
cd "${APP_DIR}"
npm install --no-package-lock --registry=https://registry.npmmirror.com

ARCH=$(uname -m)
NATIVE_PKG="sherpa-onnx-linux-x64"
if [ "$ARCH" = "aarch64" ] || [ "$ARCH" = "arm64" ]; then
  NATIVE_PKG="sherpa-onnx-linux-arm64"
fi
if [ ! -f "${APP_DIR}/node_modules/${NATIVE_PKG}/sherpa-onnx.node" ]; then
  echo "  补装 Linux 离线语音原生组件 ${NATIVE_PKG}@2.0.4..."
  npm install --no-save --no-package-lock "${NATIVE_PKG}@2.0.4" --registry=https://registry.npmmirror.com || true
fi

# 5. Write environment file & systemd daemon service
echo "[5/6] 配置 24 小时后台守护服务 (systemd)..."
BIND_HOST="0.0.0.0"
DISABLE_LOCAL_HTTPS="0"
PUBLIC_URL=""
PUB_IP=""
CERT_EXTRA_IPS=""
if [ -n "${DOMAIN}" ]; then
  BIND_HOST="127.0.0.1"
  DISABLE_LOCAL_HTTPS="1"
  PUBLIC_URL="https://${DOMAIN}"
else
  PUB_IP=$(curl -s --max-time 4 https://ifconfig.me || curl -s --max-time 4 https://ip.sb || echo "")
  if [[ "${PUB_IP}" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    CERT_EXTRA_IPS="${PUB_IP}"
  else
    PUB_IP=""
  fi
fi

cat > "${APP_DIR}/.env.cloud" <<EOF
NODE_ENV=production
HOST=${BIND_HOST}
PORT=${APP_PORT}
HTTPS_PORT=${HTTPS_PORT}
DISABLE_LOCAL_HTTPS=${DISABLE_LOCAL_HTTPS}
PUBLIC_URL=${PUBLIC_URL}
CERT_EXTRA_IPS=${CERT_EXTRA_IPS}
ACCESS_PASSCODE=${ACCESS_PASSCODE}
EOF
chmod 600 "${APP_DIR}/.env.cloud"

# Open local UFW firewall ports if UFW is enabled so 3443 HTTPS voice is never silently blocked
if command -v ufw >/dev/null 2>&1 && ufw status | grep -qi "Status: active"; then
  if [ -n "${DOMAIN}" ]; then
    ufw allow 80/tcp >/dev/null 2>&1 || true
    ufw allow 443/tcp >/dev/null 2>&1 || true
  else
    ufw allow "${APP_PORT}/tcp" >/dev/null 2>&1 || true
    ufw allow "${HTTPS_PORT}/tcp" >/dev/null 2>&1 || true
  fi
fi

cat > /etc/systemd/system/xuntang-platform.service <<EOF
[Unit]
Description=Xuntang School Classroom Patrol Platform
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
EnvironmentFile=${APP_DIR}/.env.cloud
ExecStart=$(command -v node) ${APP_DIR}/start.js
Restart=always
RestartSec=3
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable xuntang-platform.service
systemctl restart xuntang-platform.service

# 6. Optional Nginx reverse proxy + free Let's Encrypt HTTPS for custom domain
if [ -n "${DOMAIN}" ]; then
  echo "[6/6] 配置 Nginx 独立子站点（${DOMAIN}）与免费自动续期 HTTPS 证书..."
  apt-get install -y nginx certbot python3-certbot-nginx
  cat > "/etc/nginx/sites-available/xuntang-${DOMAIN}.conf" <<EOF
server {
    listen 80;
    server_name ${DOMAIN};

    client_max_body_size 25M;

    location /ws {
        proxy_pass http://127.0.0.1:${APP_PORT};
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 3600s;
    }

    location / {
        proxy_pass http://127.0.0.1:${APP_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 120s;
    }
}
EOF
  ln -sf "/etc/nginx/sites-available/xuntang-${DOMAIN}.conf" "/etc/nginx/sites-enabled/xuntang-${DOMAIN}.conf"
  nginx -t && systemctl reload nginx
  echo "  正在为 ${DOMAIN} 申请免费 HTTPS 证书（请确保域名 DNS 已解析到本机公网 IP，且安全组已放行 80 和 443 端口）..."
  certbot --nginx -d "${DOMAIN}" --non-interactive --agree-tos --register-unsafely-without-email --redirect || \
    echo "  [提示] 自动申请证书暂未成功（可能 DNS 尚未生效或 80 端口未放行），稍后运行：certbot --nginx -d ${DOMAIN}"
else
  echo "[6/6] 未填写域名，已启用内置端口运行模式。"
fi

echo ""
echo "============================================================"
echo "  部署完成！巡堂平台已在后台 24 小时运行（开机自启）"
echo "============================================================"
if [ -n "${DOMAIN}" ]; then
  echo "  访问地址：https://${DOMAIN}"
else
  DISPLAY_IP="${PUB_IP:-<你的云服务器公网IP>}"
  echo "  HTTPS 语音版（推荐，需在云厂商安全组放行 ${HTTPS_PORT} 端口）：https://${DISPLAY_IP}:${HTTPS_PORT}"
  echo "  HTTP 普通版（需在云厂商安全组放行 ${APP_PORT} 端口）：http://${DISPLAY_IP}:${APP_PORT}"
fi
if [ -n "${ACCESS_PASSCODE}" ]; then
  echo "  访问口令：已启用（保存于 ${APP_DIR}/.env.cloud，4 位老师首次输入后 90 天免输）"
fi
echo "  查看实时日志（含离线语音模型下载进度）：journalctl -u xuntang-platform -f"
echo "  重启服务：systemctl restart xuntang-platform"
echo "============================================================"
