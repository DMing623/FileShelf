#!/usr/bin/env bash
# 在 InstaBox 机器(https://instabox.sh)上:拉取镜像 → 跑容器测试 →(可选)更新运行中的 FileShelf 容器。
# 用法:
#   export INSTABOX_API_KEY=ibk_...        # 只放环境变量,不要写进仓库
#   scripts/instabox-test.sh <机器名或ID> [镜像,默认 ghcr.io/dming623/fileshelf:latest]
#   UPDATE_RUNNING=fileshelf scripts/instabox-test.sh <机器> [镜像]   # 测试通过后把同名运行容器换成新镜像
# 依赖:npx instabox(InstaBox CLI)。编译也可以直接在机器上做:`instabox exec <机器> -- cargo build --release`。
set -euo pipefail
MACHINE="${1:?用法: $0 <机器名或ID> [镜像]}"; IMAGE="${2:-ghcr.io/dming623/fileshelf:latest}"
REPO="${REPO_URL:-https://github.com/DMing623/FileShelf.git}"; BRANCH="${BRANCH:-main}"
: "${INSTABOX_API_KEY:?请先 export INSTABOX_API_KEY}"
IB="${INSTABOX:-npx --yes instabox@latest}"
rexec() { $IB exec --timeout 600 --stream "$MACHINE" -- bash -lc "$1"; }
echo "== 1. 拉取镜像 $IMAGE =="; rexec "docker pull $IMAGE && docker image inspect $IMAGE --format '{{.Id}}'"
echo "== 2. 同步仓库并运行容器测试 =="
rexec "set -e; D=\$HOME/fileshelf-src; if [ -d \$D/.git ]; then cd \$D && git fetch -q origin $BRANCH && git checkout -q -B $BRANCH origin/$BRANCH; else git clone -q -b $BRANCH $REPO \$D && cd \$D; fi; node scripts/check-docs.mjs; bash scripts/test-docker.sh $IMAGE"
if [ -n "${UPDATE_RUNNING:-}" ]; then
  echo "== 3. 更新运行中的容器 $UPDATE_RUNNING =="
  rexec "set -e; C=$UPDATE_RUNNING; CDIR=\$(docker inspect -f '{{index .Config.Labels \"com.docker.compose.project.working_dir\"}}' \$C); [ -n \"\$CDIR\" ] && cd \"\$CDIR\" && docker compose pull && docker compose up -d && docker ps --filter name=\$C"
fi
echo "完成。"
