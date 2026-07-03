/**
 * S.S.S Relay Server
 *
 * Dos caras:
 *
 *   WebSocket  (puerto 8080 por defecto, path /ws)
 *      Los agentes locales abren conexión saliente y se autentican con su token.
 *      El relay les manda jobs y recibe progreso/resultados.
 *
 *   HTTP REST  (mismo puerto, paths /api/*)
 *      El backend principal (agent/) le pide "ejecuta este job en el agente X".
 *      Requiere un secreto compartido (RELAY_INTERNAL_SECRET) — no es público.
 *
 *      POST /api/jobs              Crear y despachar un job
 *      POST /api/jobs/:id/cancel   Cancelar un job en curso
 *      GET  /api/agents/online     Listar agentes online (debug)
 *      GET  /health                Health check (público)
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { randomUUID } from "node:crypto";
import { URL } from "node:url";
import {
  verifyAgentToken,
  markAgentOnline,
  markAgentOffline,
  supabase,
} from "./auth.js";
import * as registry from "./registry.js";

const PORT = Number(process.env["PORT"] ?? 8080);
const INTERNAL_SECRET = process.env["RELAY_INTERNAL_SECRET"] ?? "";
const JOB_TIMEOUT_MS = Number(process.env["JOB_TIMEOUT_MS"] ?? 30 * 60_000); // 30 min default

if (!INTERNAL_SECRET) {
  console.warn("⚠  RELAY_INTERNAL_SECRET no configurado — el endpoint /api/jobs está abierto");
}

/* ─── HTTP server (sirve a /health y /api/*) ─── */

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("Body inválido"));
      }
    });
    req.on("error", reject);
  });
}

function getClientIp(req: IncomingMessage): string {
  const fwd = req.headers["x-forwarded-for"];
  const xfwd = (Array.isArray(fwd) ? fwd[0] : fwd ?? "").split(",")[0]?.trim();
  return xfwd || req.socket.remoteAddress || "unknown";
}

function checkInternalSecret(req: IncomingMessage): boolean {
  if (!INTERNAL_SECRET) return true;
  return req.headers["x-internal-secret"] === INTERNAL_SECRET;
}

const httpServer = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

    // ── Public health check ────────────────────────────────────────
    if (req.method === "GET" && url.pathname === "/health") {
      sendJson(res, 200, {
        status: "ok",
        agentsOnline: registry.countAll(),
        uptime: Math.round(process.uptime()),
      });
      return;
    }

    // ── Internal: dispatch job to a connected agent ────────────────
    if (req.method === "POST" && url.pathname === "/api/jobs") {
      if (!checkInternalSecret(req)) {
        sendJson(res, 403, { error: "Secreto interno inválido" });
        return;
      }
      const body = (await readJsonBody(req)) as {
        agentId?: string;
        userId?: string;
        target?: string;
        nmapArgs?: string[];
        profileId?: string | null;
      };

      if (!body.agentId || !body.userId || !body.target) {
        sendJson(res, 400, { error: "agentId, userId y target son requeridos" });
        return;
      }

      const ws = registry.getSocket(body.agentId);
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        sendJson(res, 409, { error: "El agente no está online" });
        return;
      }

      const jobId = randomUUID();
      const nmapArgs = Array.isArray(body.nmapArgs) ? body.nmapArgs : [];

      // Crear el job en DB antes de despacharlo
      const { error: insErr } = await supabase.from("scan_jobs").insert({
        id: jobId,
        agent_id: body.agentId,
        user_id: body.userId,
        target: body.target,
        nmap_args: nmapArgs,
        profile_id: body.profileId ?? null,
        status: "dispatched",
        dispatched_at: new Date().toISOString(),
      });
      if (insErr) {
        sendJson(res, 500, { error: `No se pudo crear el job: ${insErr.message}` });
        return;
      }

      // Mandar al agente
      ws.send(JSON.stringify({
        type: "scan_request",
        jobId,
        target: body.target,
        nmapArgs,
      }));

      // Timeout de seguridad: si el agente no responde, marcar el job como expired
      setTimeout(async () => {
        const { data: jobRow } = await supabase
          .from("scan_jobs")
          .select("status")
          .eq("id", jobId)
          .maybeSingle();
        if (jobRow && (jobRow.status === "dispatched" || jobRow.status === "running")) {
          await supabase
            .from("scan_jobs")
            .update({
              status: "expired",
              finished_at: new Date().toISOString(),
              error_message: "El agente no respondió dentro del tiempo límite",
            })
            .eq("id", jobId);
        }
      }, JOB_TIMEOUT_MS).unref();

      sendJson(res, 200, { jobId, dispatchedAt: new Date().toISOString() });
      return;
    }

    // ── Internal: cancel running job ───────────────────────────────
    if (req.method === "POST" && url.pathname.match(/^\/api\/jobs\/[\w-]+\/cancel$/)) {
      if (!checkInternalSecret(req)) {
        sendJson(res, 403, { error: "Secreto interno inválido" });
        return;
      }
      const jobId = url.pathname.split("/")[3];

      const { data: job } = await supabase
        .from("scan_jobs")
        .select("agent_id, status")
        .eq("id", jobId)
        .maybeSingle();

      if (!job) {
        sendJson(res, 404, { error: "Job no encontrado" });
        return;
      }
      if (job.status === "done" || job.status === "failed" || job.status === "canceled") {
        sendJson(res, 200, { canceled: false, reason: "Ya estaba terminado" });
        return;
      }

      const ws = registry.getSocket(job.agent_id as string);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "cancel", jobId }));
      }

      await supabase
        .from("scan_jobs")
        .update({ status: "canceled", finished_at: new Date().toISOString() })
        .eq("id", jobId);

      sendJson(res, 200, { canceled: true });
      return;
    }

    // ── Debug: list online agents ──────────────────────────────────
    if (req.method === "GET" && url.pathname === "/api/agents/online") {
      if (!checkInternalSecret(req)) {
        sendJson(res, 403, { error: "Secreto interno inválido" });
        return;
      }
      sendJson(res, 200, { count: registry.countAll() });
      return;
    }

    sendJson(res, 404, { error: "No encontrado" });
  } catch (err) {
    console.error("[http] error:", err);
    sendJson(res, 500, { error: err instanceof Error ? err.message : "Error interno" });
  }
});

/* ─── WebSocket server (para los agentes) ─── */

// maxPayload: los mensajes del agente son JSON pequeño (el rawOutput ya viene
// capado por el propio agente muy por debajo de esto). Sin este limite, la
// libreria ws acepta hasta 100MB por frame, y un solo frame gigante podria
// tumbar por OOM la instancia de 256MB en Fly.io.
const MAX_WS_PAYLOAD = Number(process.env["RELAY_MAX_WS_PAYLOAD"] ?? 4 * 1024 * 1024);
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD });

httpServer.on("upgrade", async (req, socket, head) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  if (url.pathname !== "/ws") {
    socket.destroy();
    return;
  }

  const authHeader = req.headers.authorization ?? "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";

  const auth = await verifyAgentToken(token);
  if (!auth) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit("connection", ws, req, auth);
  });
});

wss.on("connection", async (ws: WebSocket, req: IncomingMessage, auth: { agentId: string; userId: string }) => {
  const ip = getClientIp(req);
  console.log(`[ws] Agente conectado: ${auth.agentId} (user=${auth.userId}, ip=${ip})`);
  registry.register(auth.agentId, auth.userId, ws);

  // Ping cada 30s para mantener la conexión viva detrás de NAT/proxies
  const pingInterval = setInterval(() => {
    if (ws.readyState === WebSocket.OPEN) ws.ping();
  }, 30_000);

  ws.on("pong", () => registry.touch(auth.agentId));

  ws.on("message", async (raw: Buffer | ArrayBuffer | Buffer[]) => {
    let msg: { type: string; [k: string]: unknown };
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      console.warn(`[ws] Mensaje no-JSON de ${auth.agentId}`);
      return;
    }

    registry.touch(auth.agentId);

    // TODO lo que sigue va dentro de un try/catch: un rechazo de Supabase o un
    // msg con forma inesperada NO puede convertirse en unhandled rejection,
    // porque Node mataria TODO el proceso del relay y tumbaria a cada agente
    // conectado a la vez. Un mensaje malo de un agente solo se lo lleva a él.
    try {
      switch (msg.type) {
        case "hello": {
          const system = (msg["system"] && typeof msg["system"] === "object" ? msg["system"] : null) as Record<string, unknown> | null;
          const agentVersion = (msg["agentVersion"] as string | undefined) ?? null;
          await markAgentOnline(auth.agentId, system, agentVersion, ip);
          ws.send(JSON.stringify({ type: "ack", message: "Conectado al relay" }));
          break;
        }

        case "pong":
          // Heartbeat lógico (independiente del WS ping/pong nativo)
          break;

        case "scan_progress": {
          const jobId = msg["jobId"] as string;
          // No persistimos cada línea — sería ruido. El backend principal puede polleear el job.
          // Si en el futuro queremos streaming en vivo al UI, lo enviamos por canal Realtime de Supabase.
          // .eq("agent_id", ...) evita que un agente toque jobs que no son suyos (IDOR).
          await supabase
            .from("scan_jobs")
            .update({ status: "running" })
            .eq("id", jobId)
            .eq("agent_id", auth.agentId)
            .eq("status", "dispatched"); // solo el primer progress lo mueve a running
          break;
        }

        case "scan_result": {
          const jobId = msg["jobId"] as string;
          const rawOutput = String(msg["rawOutput"] ?? "").slice(0, 200_000);
          const durationMs = Number(msg["durationMs"] ?? 0);
          await supabase
            .from("scan_jobs")
            .update({
              status: "done",
              raw_output: rawOutput,
              duration_ms: durationMs,
              finished_at: new Date().toISOString(),
            })
            .eq("id", jobId)
            .eq("agent_id", auth.agentId);
          console.log(`[ws] Job ${jobId} terminado (${durationMs}ms, ${rawOutput.length}b)`);
          break;
        }

        case "scan_error": {
          const jobId = msg["jobId"] as string;
          const message = String(msg["message"] ?? "Error desconocido").slice(0, 1000);
          await supabase
            .from("scan_jobs")
            .update({
              status: "failed",
              error_message: message,
              finished_at: new Date().toISOString(),
            })
            .eq("id", jobId)
            .eq("agent_id", auth.agentId);
          break;
        }

        default:
          console.warn(`[ws] Tipo de mensaje desconocido: ${msg.type}`);
      }
    } catch (err) {
      console.error(`[ws] Error procesando mensaje '${msg.type}' de ${auth.agentId}:`, err instanceof Error ? err.message : err);
    }
  });

  ws.on("close", async (code: number, reason: Buffer) => {
    clearInterval(pingInterval);
    console.log(`[ws] Agente desconectado: ${auth.agentId} (${code} ${reason.toString()})`);
    registry.unregister(auth.agentId, ws);
    await markAgentOffline(auth.agentId);
  });

  ws.on("error", (err: Error) => {
    console.error(`[ws] Error de socket en ${auth.agentId}:`, err.message);
  });
});

/* ─── Reaper de agentes muertos ─── */
// El ping nativo se manda cada 30s y el pong refresca lastSeenAt. Si pasan
// 90s sin señal, la conexión está half-open: la cerramos para no dejar
// "fantasmas online" a los que despachar jobs que se perderían.
const REAP_IDLE_MS = Number(process.env["RELAY_REAP_IDLE_MS"] ?? 90_000);
const reaper = setInterval(() => {
  const n = registry.reapStale(REAP_IDLE_MS);
  if (n > 0) console.log(`[reaper] ${n} agente(s) sin señal reapado(s)`);
}, 30_000);
reaper.unref();

/* ─── Arranque ─── */

httpServer.listen(PORT, () => {
  console.log(`S.S.S Relay escuchando en puerto ${PORT}`);
  console.log(`  HTTP:      http://0.0.0.0:${PORT}/health`);
  console.log(`  WebSocket: ws://0.0.0.0:${PORT}/ws`);
  console.log(`  Internal secret: ${INTERNAL_SECRET ? "configurado" : "(abierto — solo dev)"}`);
});

/* ─── Apagado limpio ─── */

const shutdown = () => {
  console.log("Cerrando relay…");
  clearInterval(reaper);
  for (const ws of wss.clients) {
    try { ws.close(1001, "Server shutting down"); } catch { /* noop */ }
  }
  httpServer.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
