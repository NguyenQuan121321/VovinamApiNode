#!/usr/bin/env bash
set -euo pipefail

# Provision a fresh Ubuntu/Debian VPS for running VovinamApiNode via Docker Compose.
# Usage: sudo bash scripts/vps-setup.sh [APP_DIR]

APP_DIR="${1:-/opt/vovinam-api}"
DEPLOY_USER="deploy"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "This setup script must be run as root." >&2
  exit 1
fi

if ! command -v apt-get >/dev/null 2>&1; then
  echo "Only Debian/Ubuntu systems with apt-get are supported." >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive

echo "[1/7] Installing base system packages..."
apt-get update
apt-get install -y ca-certificates curl gnupg lsb-release ufw unattended-upgrades

echo "[2/7] Installing Docker Engine and Docker Compose plugin..."
if ! command -v docker >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  . /etc/os-release
  DOCKER_DISTRO="${ID}"
  if [[ "$DOCKER_DISTRO" != "ubuntu" && "$DOCKER_DISTRO" != "debian" ]]; then
    DOCKER_DISTRO="ubuntu"
  fi
  curl -fsSL "https://download.docker.com/linux/${DOCKER_DISTRO}/gpg" -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo \
    "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/${DOCKER_DISTRO} ${VERSION_CODENAME} stable" | \
    tee /etc/apt/sources.list.d/docker.list >/dev/null
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi

systemctl enable --now docker

echo "[3/7] Configuring Docker log rotation..."
if [[ ! -f /etc/docker/daemon.json ]]; then
  cat <<'EOF' | tee /etc/docker/daemon.json >/dev/null
{
  "log-driver": "json-file",
  "log-opts": {
    "max-size": "10m",
    "max-file": "5"
  }
}
EOF
  systemctl reload docker || systemctl restart docker
fi

echo "[4/7] Configuring swap for low-memory VPS plans if needed..."
TOTAL_MEM_KB="$(awk '/MemTotal/ { print $2 }' /proc/meminfo)"
ACTIVE_SWAP="$(swapon --show --noheadings | wc -l)"
if [[ "$ACTIVE_SWAP" -eq 0 && "$TOTAL_MEM_KB" -lt 4194304 && ! -f /swapfile ]]; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  if ! grep -q '^/swapfile ' /etc/fstab; then
    echo '/swapfile none swap sw 0 0' | tee -a /etc/fstab >/dev/null
  fi
fi

echo "[5/7] Creating non-root deploy user and copying SSH authorized keys..."
if ! id -u "$DEPLOY_USER" >/dev/null 2>&1; then
  useradd --create-home --shell /bin/bash "$DEPLOY_USER"
fi
usermod -aG docker "$DEPLOY_USER"

if [[ -f /root/.ssh/authorized_keys ]]; then
  install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "/home/${DEPLOY_USER}/.ssh"
  install -m 600 -o "$DEPLOY_USER" -g "$DEPLOY_USER" /root/.ssh/authorized_keys "/home/${DEPLOY_USER}/.ssh/authorized_keys"
fi

echo "[6/7] Preparing application directory at ${APP_DIR}..."
install -d -m 755 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$APP_DIR"
install -d -m 755 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "${APP_DIR}/deploy"
install -d -m 755 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "${APP_DIR}/scripts"
install -d -m 750 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "${APP_DIR}/backups"

echo "[7/7] Configuring UFW firewall (SSH, HTTP, HTTPS, HTTP/3)..."
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable

echo ""
echo "VPS base provisioning complete."
echo "Next steps:"
echo "  1. Verify SSH key login as ${DEPLOY_USER} before disabling password auth."
echo "  2. Harden SSH: set PasswordAuthentication no and PermitRootLogin no, then reload sshd."
echo "  3. Populate ${APP_DIR}/.env.production with chmod 600 and deploy."
