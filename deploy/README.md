# Guía de despliegue del relay al VPS

Una vez. Después solo `./deploy/deploy.sh` para actualizaciones.

## 0. Antes de empezar

Necesitas saber:

- **IP pública** de tu VPS (la encuentras en el panel de tu proveedor)
- **Usuario SSH** con el que te conectas (`oscar`, `ubuntu`, `root`, etc.)

Verifica que entras al VPS:

```bash
ssh oscar@TU_IP
```

---

## 1. Cloudflare — añade el subdominio `relay.osnarci.online`

1. Entra a [dash.cloudflare.com](https://dash.cloudflare.com) → tu dominio `osnarci.online` → **DNS** → **Records**
2. Haz clic en **Add record**
3. Rellena:
   - **Type:** `A`
   - **Name:** `relay`
   - **IPv4 address:** la IP pública de tu VPS
   - **Proxy status:** **🟠 Proxied** (naranja activado — Cloudflare en frente)
   - **TTL:** Auto
4. **Save**

En Cloudflare → **SSL/TLS** → **Overview**: asegúrate que está en **Full** o **Full (strict)**. NO uses "Flexible" — rompe WebSockets.

Espera ~30 segundos a que propague. Verifica con:

```bash
nslookup relay.osnarci.online
```

Debería devolver IPs de Cloudflare (104.x o 172.67.x).

---

## 2. En el VPS — preparación una sola vez

Conéctate al VPS:

```bash
ssh oscar@TU_IP
```

Dentro del VPS, ejecuta estos comandos:

```bash
# Verificar que tenemos Node 20+ y PM2
node --version    # debe ser >= 20
pm2 --version     # cualquier 5.x sirve

# Si Node es viejo, instala 20:
#   curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
#   sudo apt install -y nodejs

# Crear las carpetas que necesitamos
sudo mkdir -p /var/www/relay
sudo chown $USER:$USER /var/www/relay
sudo mkdir -p /var/log/shs-relay
sudo chown $USER:$USER /var/log/shs-relay

# Crear el archivo de variables de entorno
nano /var/www/relay/.env
```

Pega esto dentro del editor `nano` (sustituye los placeholders):

```env
SUPABASE_URL=https://TU_PROYECTO.supabase.co
SUPABASE_SERVICE_ROLE_KEY=TU_SERVICE_ROLE_KEY
RELAY_INTERNAL_SECRET=46cba8d1b8ca7053a4dc1b451295bf17aaea492ef0052306ae6d5b5f82acac02
PORT=8080
JOB_TIMEOUT_MS=1800000
```

> El `RELAY_INTERNAL_SECRET` te lo generó Claude. Cópialo exacto.

Guarda con `Ctrl+O`, Enter, `Ctrl+X`.

Verifica permisos restrictivos en el .env:

```bash
chmod 600 /var/www/relay/.env
```

---

## 3. Nginx — configurar el reverse proxy

Sube el archivo de nginx desde tu máquina local:

```bash
# Desde tu PC, dentro de la carpeta relay/
scp deploy/nginx.conf oscar@TU_IP:/tmp/shs-relay.conf
```

Vuelve al VPS y muévelo a su lugar:

```bash
ssh oscar@TU_IP
sudo mv /tmp/shs-relay.conf /etc/nginx/sites-available/shs-relay
sudo ln -sf /etc/nginx/sites-available/shs-relay /etc/nginx/sites-enabled/shs-relay
sudo nginx -t       # debe decir "syntax is ok"
sudo systemctl reload nginx
```

---

## 4. SSL con Let's Encrypt

Sigue en el VPS:

```bash
# Instalar certbot si no lo tienes
sudo apt install -y certbot python3-certbot-nginx

# Obtener el certificado para el nuevo subdominio
sudo certbot --nginx -d relay.osnarci.online
```

Certbot te pregunta tu email, aceptas términos, y elige **2 (redirect HTTP→HTTPS)**.

Cuando termine, verifica:

```bash
curl https://relay.osnarci.online/health
```

Debe responder con algo tipo `{"status":"ok","agentsOnline":0,"uptime":N}`.

> **Si te da error 502** → significa que nginx ya está bien pero el relay todavía no
> está corriendo. Sigue al paso 5 y vuelve a probar.

---

## 5. Desplegar el código del relay (la primera vez Y todas las siguientes)

Desde tu PC (no del VPS), dentro de la carpeta `relay/`:

```bash
# Una sola vez: dar permisos de ejecución al script
chmod +x deploy/deploy.sh

# Cada vez que quieras actualizar:
VPS_HOST=oscar@TU_IP ./deploy/deploy.sh
```

El script compila localmente, sube el resultado, instala dependencias y reinicia PM2.

---

## 6. Que PM2 sobreviva un reboot del VPS

**Una sola vez**, en el VPS:

```bash
pm2 startup     # te imprime un comando para copiar/pegar — pégalo y dale Enter
pm2 save
```

A partir de ahora, si reinicias el VPS, PM2 arranca solo y vuelve a levantar el relay.

---

## 7. Conectar tu backend Vercel con el relay

En el dashboard de Vercel → tu proyecto → **Settings** → **Environment Variables**.

Añade estas dos:

| Variable | Valor |
|---|---|
| `RELAY_URL` | `https://relay.osnarci.online` |
| `RELAY_INTERNAL_SECRET` | el mismo secreto del .env del VPS |

Marca **Production** y **Preview**. Guarda. Haz un **redeploy** del proyecto para que tome las nuevas variables.

---

## ✅ Cómo verificar que TODO funciona

Desde tu PC:

```bash
# 1. Health del relay
curl https://relay.osnarci.online/health
# Debe responder: {"status":"ok","agentsOnline":0,"uptime":N}

# 2. Listar agentes online (requiere el secret)
curl https://relay.osnarci.online/api/agents/online \
  -H "X-Internal-Secret: 46cba8d1b8ca7053a4dc1b451295bf17aaea492ef0052306ae6d5b5f82acac02"
# Debe responder: {"count":0}
```

Si las dos respuestas son las esperadas, el relay está en producción. 🎉

---

## 🩺 Comandos útiles para el día a día

```bash
# Ver estado del relay
ssh oscar@TU_IP 'pm2 status'

# Ver logs en vivo
ssh oscar@TU_IP 'pm2 logs shs-relay'

# Reiniciar manualmente
ssh oscar@TU_IP 'pm2 reload shs-relay'

# Ver uso de RAM
ssh oscar@TU_IP 'pm2 monit'

# Renovar SSL (certbot lo hace solo, pero por si acaso)
sudo certbot renew --dry-run
```
