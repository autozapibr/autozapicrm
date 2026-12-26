#!/usr/bin/env bash
# Deploy pull-based do AutoZapiCRM: quando o digest da tag :producao no GHCR
# muda (job "promover" do GitHub Actions), sobe app/worker/scheduler.
# Silencioso quando nao ha novidade. Log: /var/log/autozapicrm-deploy.log
set -uo pipefail
cd /opt/deskcommcrm || exit 0
LOG=/var/log/autozapicrm-deploy.log
COMPOSE=(docker compose -f docker-compose.prod.yml -f docker-compose.single-server.yml -f docker-compose.traefik.yml)
IMGS=(ghcr.io/autozapibr/deskcommcrm-app:producao ghcr.io/autozapibr/deskcommcrm-worker:producao ghcr.io/autozapibr/deskcommcrm-scheduler:producao)

notify(){
  [ -s /opt/deskcommcrm/.notify ] || return 0
  read -r TOK CHAT < /opt/deskcommcrm/.notify
  curl -fsS -m 10 -o /dev/null "https://api.telegram.org/bot${TOK}/sendMessage" --data-urlencode "chat_id=${CHAT}" --data-urlencode "text=$1" || true
}
digests(){ for i in "${IMGS[@]}"; do docker image inspect --format '{{if .RepoDigests}}{{index .RepoDigests 0}}{{end}}' "$i" 2>/dev/null; done | sort; }

before=$(digests)
for i in "${IMGS[@]}"; do
  docker pull -q "$i" >/dev/null 2>&1 || { echo "$(date -Is) pull falhou: $i" >> "$LOG"; exit 0; }
done
after=$(digests)
[ -z "$after" ] && exit 0
[ "$before" = "$after" ] && exit 0

revs=$(for i in "${IMGS[@]}"; do docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$i" 2>/dev/null; done | sort -u)
if [ "$(printf '%s\n' "$revs" | grep -c .)" -ne 1 ]; then echo "$(date -Is) revisoes diferentes, aguardando: $revs" >> "$LOG"; exit 0; fi
sha=$(printf '%s' "$revs" | cut -c1-10)

echo "$(date -Is) aplicando revisao $sha" >> "$LOG"
"${COMPOSE[@]}" up -d --no-deps app worker scheduler >> "$LOG" 2>&1
for i in $(seq 1 60); do
  code=$(curl -s -o /dev/null -w '%{http_code}' -m 5 https://crm.autozapi.com/api/v1/health || true)
  if [ "$code" = "200" ]; then
    echo "$(date -Is) no ar (http 200)" >> "$LOG"
    notify "AutoZapiCRM: deploy concluido - revisao ${sha} no ar (https://crm.autozapi.com)."
    exit 0
  fi
  sleep 2
done
echo "$(date -Is) FALHA: health nao respondeu 200" >> "$LOG"
notify "ALERTA: AutoZapiCRM deploy ${sha} nao confirmou saude. Ver /var/log/autozapicrm-deploy.log"
exit 1
