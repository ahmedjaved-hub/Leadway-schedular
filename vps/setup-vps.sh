#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Leadway — Amazon VPS Bootstrap Script (2 GB RAM / 60 GB SSD)
# 1. Adds a 2 GB swapfile if no swap is active (safe headroom for Docker + n8n).
# 2. Validates vps/.env exists.
# 3. Builds and starts DuckDNS + Caddy (auto HTTPS) + n8n + leadway-media-proxy.
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if [ ! -f ".env" ]; then
  echo "Error: vps/.env not found. Copy vps/.env.example to vps/.env and fill in values first."
  exit 1
fi

if [ "$(swapon --show | wc -l)" -eq 0 ]; then
  echo "Creating 2 GB swapfile at /swapfile..."
  sudo fallocate -l 2G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  if ! grep -q '^/swapfile ' /etc/fstab; then
    echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
  fi
  sudo sysctl -w vm.swappiness=10 >/dev/null
  echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-leadway-swap.conf >/dev/null
  echo "2 GB swapfile active."
else
  echo "Swap already configured; skipping swapfile creation."
fi

echo "Starting Leadway VPS stack..."
docker compose up -d --build
docker compose ps
