# Multi-stage build: compila TS en una capa, copia solo lo necesario a la final
FROM node:20-alpine AS builder
WORKDIR /app

# Instalar dependencias (con cache)
COPY package.json package-lock.json* ./
RUN npm install --include=dev

# Compilar
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Limpiar devDependencies
RUN npm prune --omit=dev

# ─── Imagen final, slim ───────────────────────────────────────────
FROM node:20-alpine
WORKDIR /app

# Usuario no-root por seguridad
RUN addgroup -S app && adduser -S app -G app
USER app

COPY --from=builder --chown=app:app /app/node_modules ./node_modules
COPY --from=builder --chown=app:app /app/dist ./dist
COPY --from=builder --chown=app:app /app/package.json ./package.json

ENV NODE_ENV=production
EXPOSE 8080

CMD ["node", "dist/index.js"]
