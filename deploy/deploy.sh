#!/bin/sh
# Put a change live on the droplet: build for Linux, copy it up over Tailscale SSH, restart, check it answers.
# Run as `deno task deploy` (which type-checks first). See README → The server.
set -eu

HOST="${DEPLOY_HOST:-typo-apps}"
URL="https://${HOST}.tailce29d7.ts.net"
cd "$(dirname "$0")/.."

out="$(mktemp -d)/recipe-saver"
trap 'rm -rf "$(dirname "$out")"' EXIT

echo "==> Building for Linux"
deno compile --allow-all --target x86_64-unknown-linux-gnu --output "$out" src/main.ts

echo "==> Copying to $HOST"
scp -q "$out" "root@$HOST:/usr/local/bin/recipe-saver.new"

echo "==> Restarting"
# Swap the binary in one step, so a failed copy never leaves half a program in place. A run in progress keeps the old
# one until it finishes; the next run uses the new one.
ssh "root@$HOST" 'chmod 755 /usr/local/bin/recipe-saver.new &&
  mv /usr/local/bin/recipe-saver.new /usr/local/bin/recipe-saver &&
  systemctl restart recipe-saver &&
  for i in 1 2 3 4 5 6 7 8 9 10; do curl -sf -o /dev/null http://127.0.0.1:8787/ && exit 0; sleep 1; done;
  systemctl status recipe-saver --no-pager | tail -15; exit 1'

echo "==> Checking $URL"
curl -sf -o /dev/null "$URL/" && echo "Live: $URL"
