/**
 * Verificación del token del agente contra la tabla `agents` de Supabase.
 * Reusa la misma lógica de hashing que el backend principal.
 */
import { createHash } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const SUPABASE_URL = process.env["SUPABASE_URL"];
const SUPABASE_SERVICE_ROLE_KEY = process.env["SUPABASE_SERVICE_ROLE_KEY"];

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error("FATAL: SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY son requeridos");
  process.exit(1);
}

export const supabase: SupabaseClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface AuthenticatedAgent {
  agentId: string;
  userId: string;
}

export async function verifyAgentToken(token: string): Promise<AuthenticatedAgent | null> {
  if (!token) return null;
  const tokenHash = hashToken(token);
  const { data, error } = await supabase
    .from("agents")
    .select("id, user_id, status")
    .eq("token_hash", tokenHash)
    .maybeSingle();
  if (error || !data) return null;
  if (data.status === "revoked") return null;
  return { agentId: data.id as string, userId: data.user_id as string };
}

/** Marca el agente como online en la DB cuando conecta. */
export async function markAgentOnline(
  agentId: string,
  systemInfo: Record<string, unknown> | null,
  agentVersion: string | null,
  ip: string | null,
): Promise<void> {
  const update: Record<string, unknown> = {
    status: "online",
    last_seen: new Date().toISOString(),
  };
  if (systemInfo) update.system_info = systemInfo;
  if (agentVersion) update.agent_version = agentVersion;
  if (ip) update.last_ip = ip;

  await supabase.from("agents").update(update).eq("id", agentId);
}

/** Marca el agente como offline cuando se desconecta. */
export async function markAgentOffline(agentId: string): Promise<void> {
  await supabase
    .from("agents")
    .update({ status: "offline", last_seen: new Date().toISOString() })
    .eq("id", agentId);
}
