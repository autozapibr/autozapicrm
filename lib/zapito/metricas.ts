/**
 * Agregação de métricas de uso e checagem de limite mensal do Zapito por tenant.
 *
 * Todas as consultas filtram explicitamente por `organization_id` e são
 * tolerantes a ausência da tabela em bancos ainda não migrados.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export interface ZapitoTenantMetrics {
  period_days: 30;
  conversations_30d: number;
  assistant_turns_30d: number;
  tokens_in_30d: number;
  tokens_out_30d: number;
  monthly_tokens_used: number;
  feedback_up_30d: number;
  feedback_down_30d: number;
  proposals: {
    pending: number;
    executed: number;
    rejected: number;
    failed: number;
    expired: number;
  };
}

export function inicioDoMesUtcIso(now: Date = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0)).toISOString();
}

export function metricasZapitoVazias(): ZapitoTenantMetrics {
  return {
    period_days: 30,
    conversations_30d: 0,
    assistant_turns_30d: 0,
    tokens_in_30d: 0,
    tokens_out_30d: 0,
    monthly_tokens_used: 0,
    feedback_up_30d: 0,
    feedback_down_30d: 0,
    proposals: {
      pending: 0,
      executed: 0,
      rejected: 0,
      failed: 0,
      expired: 0,
    },
  };
}

export async function calcularUsoMensalZapito(
  db: SupabaseClient,
  organizationId: string,
  now: Date = new Date(),
): Promise<number> {
  const { data, error } = await db
    .from("zapito_messages")
    .select("tokens_in, tokens_out")
    .eq("organization_id", organizationId)
    .eq("role", "assistant")
    .gte("created_at", inicioDoMesUtcIso(now))
    .limit(5000);

  if (error || !data) return 0;

  let total = 0;
  for (const row of data as Array<{ tokens_in?: number | null; tokens_out?: number | null }>) {
    total += (row.tokens_in ?? 0) + (row.tokens_out ?? 0);
  }
  return total;
}

export async function verificarLimiteMensalZapito(
  db: SupabaseClient,
  organizationId: string,
  limit: number,
  now: Date = new Date(),
): Promise<{ allowed: boolean; used: number; limit: number }> {
  const used = await calcularUsoMensalZapito(db, organizationId, now);
  return {
    allowed: used < limit,
    used,
    limit,
  };
}

export async function obterMetricasZapitoTenant(
  db: SupabaseClient,
  organizationId: string,
  now: Date = new Date(),
): Promise<ZapitoTenantMetrics> {
  const base = metricasZapitoVazias();
  const since30d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const monthStartIso = inicioDoMesUtcIso(now);

  try {
    const [convRes, msgRes, propRes] = await Promise.all([
      db
        .from("zapito_conversations")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", organizationId)
        .gte("created_at", since30d),
      db
        .from("zapito_messages")
        .select("tokens_in, tokens_out, feedback, created_at")
        .eq("organization_id", organizationId)
        .eq("role", "assistant")
        .gte("created_at", since30d < monthStartIso ? since30d : monthStartIso)
        .limit(5000),
      db
        .from("zapito_action_proposals")
        .select("status")
        .eq("organization_id", organizationId)
        .gte("created_at", since30d)
        .limit(5000),
    ]);

    if (!convRes.error && typeof convRes.count === "number") {
      base.conversations_30d = convRes.count;
    }

    if (!msgRes.error && msgRes.data) {
      for (const row of msgRes.data as Array<{
        tokens_in?: number | null;
        tokens_out?: number | null;
        feedback?: string | null;
        created_at?: string;
      }>) {
        const tIn = row.tokens_in ?? 0;
        const tOut = row.tokens_out ?? 0;
        const createdAt = row.created_at ?? "";

        if (createdAt >= since30d) {
          base.assistant_turns_30d += 1;
          base.tokens_in_30d += tIn;
          base.tokens_out_30d += tOut;
          if (row.feedback === "up") base.feedback_up_30d += 1;
          if (row.feedback === "down") base.feedback_down_30d += 1;
        }
        if (createdAt >= monthStartIso) {
          base.monthly_tokens_used += tIn + tOut;
        }
      }
    }

    if (!propRes.error && propRes.data) {
      for (const row of propRes.data as Array<{ status?: string }>) {
        if (row.status === "pending") base.proposals.pending += 1;
        else if (row.status === "executed") base.proposals.executed += 1;
        else if (row.status === "rejected") base.proposals.rejected += 1;
        else if (row.status === "failed") base.proposals.failed += 1;
        else if (row.status === "expired") base.proposals.expired += 1;
      }
    }
  } catch {
    return metricasZapitoVazias();
  }

  return base;
}
