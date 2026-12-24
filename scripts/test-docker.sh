#!/usr/bin/env bash
# 用镜像起一个与生产相同安全参数的容器(只读根文件系统、非 root、丢弃全部 capability),再跑 API 测试。
# 用法: scripts/test-docker.sh [镜像,默认 ghcr.io/dming623/fileshelf:latest]
set -euo pipefail
IMAGE="${1:-ghcr.io/dming623/fileshelf:latest}"; NAME="fileshelf-test-$$"; PORT="${PORT:-18088}"; PW="docker-test-pass-1"
D="$(mktemp -d)"; chmod 777 "$D"; trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$D"' EXIT
docker pull "$IMAGE" >/dev/null
docker run -d --name "$NAME" --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges --user 1000:1000 \
  -e FILESHELF_PASSWORD="$PW" -e FILESHELF_CHUNK_MB=1 -p 127.0.0.1:$PORT:8080 -v "$D:/data" "$IMAGE" >/dev/null
for i in $(seq 1 40); do curl -sf "http://127.0.0.1:$PORT/api/session" >/dev/null && break; sleep 0.5; done
echo "容器健康状态: $(docker inspect -f '{{.State.Health.Status}}' "$NAME" 2>/dev/null || echo n/a)"; sleep 11
echo "容器健康状态(11s 后): $(docker inspect -f '{{.State.Health.Status}}' "$NAME")"
docker exec "$NAME" /usr/local/bin/fileshelf version
BASE_URL="http://127.0.0.1:$PORT" FILESHELF_PASSWORD="$PW" node "$(dirname "$0")/test-api.mjs"
echo "重启持久化检查"; docker restart "$NAME" >/dev/null; for i in $(seq 1 40); do curl -sf "http://127.0.0.1:$PORT/api/session" >/dev/null && break; sleep 0.5; done
curl -s -c /tmp/fs-cj-$$ -H 'content-type: application/json' -d "{\"password\":\"$PW\"}" "http://127.0.0.1:$PORT/api/login" >/dev/null
curl -s -b /tmp/fs-cj-$$ "http://127.0.0.1:$PORT/api/fs/list?root=files" | grep -q '"entries"' && echo "✓ 重启后数据与登录仍可用"; rm -f /tmp/fs-cj-$$
