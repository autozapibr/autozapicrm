import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { carregarContextoZapito } from "@/lib/zapito/contexto";
import { listarConversasZapito } from "@/lib/zapito/persistencia";
import { isZapitoProviderConfigured } from "@/lib/zapito/provider";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "zapito" });
  if (!authz.ok) return authz.response;

  const { user, org } = authz;
  const admin = createAdminClient();

  const [ctx, lista] = await Promise.all([
    carregarContextoZapito({
      orgId: org.orgId,
      userId: user.id,
      role: org.role,
      isPlatformAdmin: user.is_platform_admin,
      supportReadonly: user.support?.access_mode === "support_readonly",
      locale: user.idioma,
      adminClient: admin,
    }),
    listarConversasZapito(admin, {
      organizationId: org.orgId,
      userId: user.id,
    }),
  ]);

  return ok(
    {
      persistence_ready: lista.persistenceReady,
      provider_configured: isZapitoProviderConfigured(),
      config: ctx.zapitoConfig,
      conversations: lista.conversations,
      pending_proposals: lista.pendingProposals,
    },
    { requestId },
  );
}
