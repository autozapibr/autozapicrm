import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { buscarPropostaZapito } from "@/lib/zapito/persistencia";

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

  const authz = await requireRole("viewer", { requestId, resource: "zapito_proposal" });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  const proposal = await buscarPropostaZapito(admin, {
    organizationId: authz.org.orgId,
    userId: authz.user.id,
    proposalId: id.data,
  });

  if (!proposal) {
    return fail("not_found", "Proposta não encontrada.", 404, { requestId });
  }

  if (proposal.status !== "pending") {
    return fail("conflict", `Esta proposta já está no estado "${proposal.status}".`, 409, {
      requestId,
    });
  }

  const { data: updated, error } = await admin
    .from("zapito_action_proposals")
    .update({ status: "rejected" })
    .eq("id", proposal.id)
    .eq("organization_id", authz.org.orgId)
    .eq("user_id", authz.user.id)
    .eq("status", "pending")
    .select("*")
    .maybeSingle();

  if (error || !updated) {
    return fail("conflict", "Não foi possível recusar a proposta.", 409, { requestId });
  }

  void audit({
    action: "zapito.proposal_rejected",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "zapito_action_proposal",
    resourceId: proposal.id,
    requestId,
    bypassedRls: true,
    metadata: { action_type: proposal.action_type },
  });

  return ok({ proposal: updated }, { requestId });
}
