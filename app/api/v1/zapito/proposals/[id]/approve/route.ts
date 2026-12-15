import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { carregarContextoZapito } from "@/lib/zapito/contexto";
import { aprovarEExecutarProposta } from "@/lib/zapito/propostas";

export const dynamic = "force-dynamic";

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) {
    return fail("invalid_request", "Proposta inválida.", 422, { requestId });
  }

  const authz = await requireRole("agent", { requestId, resource: "zapito_proposal" });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  const ctx = await carregarContextoZapito({
    orgId: authz.org.orgId,
    userId: authz.user.id,
    role: authz.org.role,
    isPlatformAdmin: authz.user.is_platform_admin,
    supportReadonly: authz.user.support?.access_mode === "support_readonly",
    locale: authz.user.idioma,
    adminClient: admin,
  });

  const outcome = await aprovarEExecutarProposta({
    ctx,
    proposalId: id.data,
    requestId,
    dbClient: admin,
  });

  if (!outcome.ok) {
    return fail(outcome.code, outcome.message, outcome.status, { requestId });
  }

  return ok(
    {
      proposal: outcome.proposal,
      resource_url: outcome.resourceUrl,
    },
    { requestId },
  );
}
