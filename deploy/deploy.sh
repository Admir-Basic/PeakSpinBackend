#!/bin/sh
# Podigne (ili ponovo izgradi) servise PeakSpina. Bez argumenata: sve.
#   deploy.sh               sve
#   deploy.sh backend       samo backend (+ Caddy učita Caddyfile ponovo)
#   deploy.sh dashboard     samo dashboard
#   deploy.sh website       samo web stranica
set -eu
cd "$(dirname "$0")"
# dva deploya u isto vrijeme (npr. push backenda i dashboarda) bi se sudarila u docker compose (dashboard zavisi od
# backenda, pa ga oba diraju): drugi čeka da prvi završi
exec 9>/tmp/peakspin-deploy.lock
flock 9
ROOT=$(cd ../.. && pwd)
ENV_FILE="$ROOT/.env"
[ -f "$ENV_FILE" ] || { echo "Nema $ENV_FILE (vidi env.production.example)"; exit 1; }
# prvi deploy backenda dođe prije dashboarda i weba: prazni folderi da compose može učitati projekat
mkdir -p "$ROOT/backups" "$ROOT/dashboard" "$ROOT/website"
dc() { docker compose --env-file "$ENV_FILE" "$@"; }

if [ $# -eq 0 ]; then
  dc up -d --build --remove-orphans
else
  dc up -d --build "$@"
fi
# Caddyfile je dio backend repozitorija: poslije deploya backenda ga Caddy učita bez restarta
case " $* " in
  *" backend "*|"  ") dc up -d caddy && dc exec -T caddy caddy reload --config /etc/caddy/Caddyfile || true ;;
esac
docker image prune -f >/dev/null
dc ps
