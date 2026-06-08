#!/usr/bin/env bash
#
# Despliegue del relay al VPS de osnarci.online.
# ──────────────────────────────────────────────
# Cómo se usa (desde tu máquina local, dentro de la carpeta relay/):
#
#   VPS_HOST=oscar@TU_IP_DEL_VPS ./deploy/deploy.sh
#
# Lo que hace:
#   1. Compila el TypeScript localmente (npm run build).
#   2. Crea un tarball con dist/, package.json y package-lock.json (sin node_modules).
#   3. Lo sube por SCP al VPS.
#   4. En el VPS: lo desempaca en /var/www/relay, instala deps de producción,
#      reinicia PM2.
#
# Prerequisitos en el VPS (lee el README de despliegue para el setup inicial):
#   - Node.js 20+
#   - PM2 instalado y configurado para arrancar al boot
#   - Carpeta /var/www/relay creada (sudo mkdir -p /var/www/relay && sudo chown $USER:$USER /var/www/relay)
#   - /var/www/relay/.env ya configurado con SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
#     RELAY_INTERNAL_SECRET
#
set -e

if [ -z "${VPS_HOST:-}" ]; then
  echo "Falta la variable VPS_HOST."
  echo "Ejemplo:  VPS_HOST=oscar@1.2.3.4 ./deploy/deploy.sh"
  exit 1
fi

REMOTE_DIR="${REMOTE_DIR:-/var/www/relay}"
APP_NAME="shs-relay"
TARBALL="/tmp/shs-relay-deploy.tar.gz"

echo "▸ 1/5  Compilando TypeScript localmente…"
npm install --silent
npm run build

echo "▸ 2/5  Empaquetando…"
rm -f "$TARBALL"
tar -czf "$TARBALL" \
  dist \
  package.json \
  package-lock.json \
  ecosystem.config.js

echo "▸ 3/5  Subiendo a $VPS_HOST:$REMOTE_DIR…"
scp -q "$TARBALL" "$VPS_HOST:/tmp/"

echo "▸ 4/5  Desempacando e instalando deps en el VPS…"
ssh "$VPS_HOST" "
  set -e
  cd $REMOTE_DIR
  tar -xzf /tmp/shs-relay-deploy.tar.gz
  rm /tmp/shs-relay-deploy.tar.gz
  npm install --omit=dev --silent
"

echo "▸ 5/5  Reiniciando PM2…"
ssh "$VPS_HOST" "
  cd $REMOTE_DIR
  pm2 reload ecosystem.config.js --update-env || pm2 start ecosystem.config.js
  pm2 save
"

rm -f "$TARBALL"

echo
echo "✓ Despliegue completado."
echo
echo "  Verifica el servicio con:"
echo "    ssh $VPS_HOST 'pm2 status $APP_NAME'"
echo "    ssh $VPS_HOST 'pm2 logs $APP_NAME --lines 30'"
echo "    curl https://relay.osnarci.online/health"
echo
