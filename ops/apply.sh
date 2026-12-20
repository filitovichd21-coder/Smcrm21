#!/bin/bash
set -Eeuo pipefail
umask 077
stage=$1
rev=$2
[[ $rev =~ ^[0-9a-f]{40}$ ]]
cd /root/sm-crm
test -f .env
dc=(docker compose -f docker-compose.yml)
cid=$("${dc[@]}" ps -q app)
[[ $cid =~ ^[a-f0-9]{12,64}$ ]]
old=$(docker inspect -f '{{.Image}}' "$cid")
image=$(docker inspect -f '{{.Config.Image}}' "$cid")
[[ $image == sm-crm-app || $image == sm-crm-app:latest ]]
[[ $(docker image inspect -f '{{.Id}}' "$image") == "$old" ]]
[[ $(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Type}}{{end}}{{end}}' "$cid") == volume ]]
docker exec "$cid" test -s /data/sm.db
docker exec "$cid" sha256sum /app/server.js /app/public/index.html /app/package.json |
  sed 's|  /app/|  |' | sha256sum -c -
cmp package.json "$stage/package.json"
health() {
  docker exec "$1" node -e 'fetch("http://127.0.0.1:3000/health",{signal:AbortSignal.timeout(2000)}).then(async r=>{if(!r.ok || (await r.json()).ok!==1)process.exit(1)}).catch(()=>process.exit(1))'
}
health "$cid"
if cmp -s server.js "$stage/server.js" && cmp -s public/index.html "$stage/public/index.html"; then
  echo "Already installed"
  exit 0
fi
base=sm-crm-local:runtime
if ! docker image inspect "$base" >/dev/null 2>&1; then docker image tag "$old" "$base"; fi
cat > "$stage/Dockerfile" <<'BUILD'
FROM sm-crm-local:runtime
COPY server.js /app/server.js
COPY public/index.html /app/public/index.html
BUILD
candidate=sm-crm-local:$rev
docker build --network none -t "$candidate" "$stage"
docker run --rm --network none "$candidate" node --check server.js
probe=$(docker run -d --network none --tmpfs /data -e SESSION_SECRET="$(openssl rand -hex 32)" -e ADMIN_PASSWORD="$(openssl rand -hex 32)" "$candidate")
trap 'docker rm -f "$probe" >/dev/null' EXIT
wait_ready() {
  for count in {1..30}; do
    if health "$1"; then return 0; fi
    sleep 1
  done
  return 1
}
wait_ready "$probe"
docker rm -f "$probe" >/dev/null
trap - EXIT
backup=$(mktemp -d /var/lib/sm-release/backup.XXXXXXXX)
echo "Backup: $backup"
cp -a --parents server.js public/index.html package.json docker-compose.yml .env "$backup/"
docker image tag "$old" "sm-crm-local:rollback-${backup##*.}"
echo "$old" > "$backup/image"
changed=0
recover() {
  trap - EXIT
  echo "Deployment failed. Recovering previous application" >&2
  if (( changed )); then
    cp -a "$backup/server.js" server.js
    cp -a "$backup/public/index.html" public/index.html
    docker image tag "$old" "$image"
    "${dc[@]}" up -d --no-deps --no-build --force-recreate app
  else
    docker start "$cid"
  fi
  wait_ready "$("${dc[@]}" ps -q app)"
  exit 1
}
trap recover EXIT
"${dc[@]}" stop -t 30 app
docker cp "$cid:/data/." "$backup/data"
test -s "$backup/data/sm.db"
python3 - "$backup/data/sm.db" <<'PY'
import sqlite3,sys
with sqlite3.connect("file:"+sys.argv[1]+"?mode=ro",uri=True) as db:
    if db.execute("pragma quick_check").fetchall()!=[("ok",)]:
        sys.exit("Invalid SQLite backup")
PY
changed=1
install -m 0644 "$stage/server.js" server.js
install -m 0644 "$stage/public/index.html" public/index.html
docker image tag "$candidate" "$image"
"${dc[@]}" up -d --no-deps --no-build --force-recreate app
new=$("${dc[@]}" ps -q app)
[[ $(docker inspect -f '{{.Image}}' "$new") == $(docker image inspect -f '{{.Id}}' "$candidate") ]]
wait_ready "$new"
trap - EXIT
echo "Active: $rev"
