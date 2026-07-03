/**
 * Registro en memoria de agentes conectados.
 *
 * El relay es la única pieza que sabe en tiempo real quién está online.
 * Cuando un agente abre WebSocket, lo registramos aquí.
 * Cuando el dashboard pide "escanea con el agente X", buscamos su socket aquí.
 *
 * Es solo memoria, no DB: si el relay reinicia, los agentes reconectan en segundos.
 */
import type { WebSocket } from "ws";

interface ConnectedAgent {
  agentId: string;
  userId: string;
  ws: WebSocket;
  connectedAt: Date;
  lastSeenAt: Date;
}

const byAgentId = new Map<string, ConnectedAgent>();

export function register(agentId: string, userId: string, ws: WebSocket): void {
  // Si ya había una conexión vieja del mismo agente (ej. reconexión rápida), la cerramos
  const existing = byAgentId.get(agentId);
  if (existing && existing.ws !== ws) {
    try {
      existing.ws.close(1000, "Reemplazado por nueva conexión");
    } catch {
      /* noop */
    }
  }

  byAgentId.set(agentId, {
    agentId,
    userId,
    ws,
    connectedAt: new Date(),
    lastSeenAt: new Date(),
  });
}

export function unregister(agentId: string, ws: WebSocket): void {
  const entry = byAgentId.get(agentId);
  // Solo borrar si el socket que se desconecta es el mismo que tenemos guardado
  // (evita borrar la conexión "nueva" cuando se cierra la "vieja")
  if (entry && entry.ws === ws) {
    byAgentId.delete(agentId);
  }
}

export function touch(agentId: string): void {
  const entry = byAgentId.get(agentId);
  if (entry) entry.lastSeenAt = new Date();
}

export function getSocket(agentId: string): WebSocket | null {
  return byAgentId.get(agentId)?.ws ?? null;
}

export function isOnline(agentId: string): boolean {
  return byAgentId.has(agentId);
}

export function listOnlineForUser(userId: string): string[] {
  const out: string[] = [];
  for (const a of byAgentId.values()) {
    if (a.userId === userId) out.push(a.agentId);
  }
  return out;
}

export function countAll(): number {
  return byAgentId.size;
}

/**
 * Cierra y elimina los agentes que no dan señales de vida hace más de `maxIdleMs`.
 *
 * Por qué hace falta: en una conexión half-open (el usuario cierra la laptop,
 * el Wi-Fi cae sin FIN limpio) el evento `close` puede no dispararse nunca, y
 * `ws.readyState` sigue reportando OPEN. Sin esto, el agente muerto queda
 * "online" para siempre y los jobs que se le despachan se pierden en silencio
 * hasta que expira el timeout del job (30 min). El ping cada 30s actualiza
 * `lastSeenAt` vía pong; si pasan >maxIdleMs sin pong, lo damos por muerto.
 *
 * Devuelve cuántos agentes se reaparon (para logging).
 */
export function reapStale(maxIdleMs: number): number {
  const now = Date.now();
  let reaped = 0;
  for (const [agentId, entry] of byAgentId) {
    if (now - entry.lastSeenAt.getTime() > maxIdleMs) {
      try {
        entry.ws.terminate();
      } catch {
        /* noop */
      }
      byAgentId.delete(agentId);
      reaped++;
    }
  }
  return reaped;
}
