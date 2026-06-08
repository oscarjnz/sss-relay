# S.S.S Relay

Servidor WebSocket que conecta los agentes locales con el backend principal.

## Responsabilidades

- Mantener conexiones WebSocket persistentes con cada agente instalado
- Despachar jobs de escaneo desde el backend a los agentes correspondientes
- Persistir resultados en Supabase (`scan_jobs`)
- No tiene estado propio — si reinicia, los agentes reconectan en segundos

## Variables de entorno

| Variable | Obligatoria | Descripción |
|---|---|---|
| `SUPABASE_URL` | sí | URL del proyecto Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | sí | Service role key (NO la anónima) |
| `RELAY_INTERNAL_SECRET` | recomendado | Secreto compartido con el backend para autorizar `/api/jobs` |
| `PORT` | no | Default 8080 |
| `JOB_TIMEOUT_MS` | no | Default 1800000 (30 min) |

## Dev local

```bash
npm install
cp ../.env .env   # toma SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY de tu .env raíz
echo "RELAY_INTERNAL_SECRET=dev-secret" >> .env
npm run dev
```

Probar health:

```bash
curl http://localhost:8080/health
```

## Despliegue en Fly.io

```bash
flyctl launch --no-deploy --name shs-relay --region mia
flyctl secrets set \
  SUPABASE_URL=https://xxx.supabase.co \
  SUPABASE_SERVICE_ROLE_KEY=eyJhb... \
  RELAY_INTERNAL_SECRET=$(openssl rand -hex 32)
flyctl deploy
```

URL final: `https://shs-relay.fly.dev` (HTTP) y `wss://shs-relay.fly.dev/ws` (WebSocket).
