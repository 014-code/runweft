#!/usr/bin/env bash
set -euo pipefail

# Run on the owner's host after inspecting its existing services and ports.
test "$(id -u)" = 0 || { echo 'Run installation as root'; exit 1; }
cd /opt/runweft
test -f package-lock.json && test -f deploy/runweft.service
command -v docker >/dev/null || { echo 'Install/start Docker before continuing'; exit 1; }
command -v python3 >/dev/null || { echo 'Python 3.10+ with venv is required'; exit 1; }
command -v curl >/dev/null
case "$(uname -m)" in x86_64) arch=x64 ;; aarch64) arch=arm64 ;; *) echo 'Unsupported Node architecture'; exit 1 ;; esac
version=v24.12.0
archive="node-${version}-linux-${arch}.tar.xz"
temporary=$(mktemp -d)
trap 'rm -rf -- "$temporary"' EXIT
curl --fail --location "https://nodejs.org/dist/${version}/${archive}" -o "$temporary/$archive"
curl --fail --location "https://nodejs.org/dist/${version}/SHASUMS256.txt" -o "$temporary/SHASUMS256.txt"
(cd "$temporary" && grep "  ${archive}$" SHASUMS256.txt | sha256sum --check -)
mkdir -p node-runtime
tar -xJf "$temporary/$archive" --strip-components=1 -C node-runtime
export PATH="/opt/runweft/node-runtime/bin:$PATH"
npm ci
npm run build
python3 -m venv /opt/runweft-memory
/opt/runweft-memory/bin/python3 -m pip install -r deploy/memory-linux.lock.txt
/opt/runweft-memory/bin/python3 -I -c 'import mem0,qdrant_client,portalocker'
getent group runweft >/dev/null || groupadd --system runweft
id runweft >/dev/null 2>&1 || useradd --system --gid runweft --home-dir /var/lib/runweft --shell /usr/sbin/nologin runweft
usermod -aG docker runweft
install -d -m 700 -o runweft -g runweft /var/lib/runweft
docker build -t runweft-worker:local -f deploy/worker.Dockerfile deploy
install -m 644 deploy/runweft.service /etc/systemd/system/runweft.service
systemctl daemon-reload
test -s /etc/runweft.env || { echo 'Create private /etc/runweft.env with model configuration, then start runweft'; exit 1; }
systemctl enable --now runweft
curl --fail http://127.0.0.1:8787/healthz
