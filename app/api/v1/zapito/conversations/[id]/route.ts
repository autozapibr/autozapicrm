import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { arquivarConversaZapito, carregarConversaZapito } from "@/lib/zapito/persistencia";

export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = randomUUID();
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) {
    return fail("invalid_request", "Identificador de conversa inválido.", 422, { requestId });
  }

  const authz = await requireRole("viewer", { requestId, resource: "zapito" });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  const res = await carregarConversaZapito(admin, {
    organizationId: authz.org.orgId,
    userId: authz.user.id,
    conversationId: id.data,
  });

  if (!res.persistenceReady) {
    return fail("upstream_unavailable", "Histórico do Zapito ainda não inicializado neste banco.", 503, {
      requestId,
    });
  }
  if (!res.conversation) {
    return fail("not_found", "Conversa não encontrada.", 404, { requestId });
  }

  return ok(
    {
      conversation: res.conversation,
      messages: res.messages,
      proposals: res.proposals,
    },
    { requestId },
  );
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) {
    return fail("invalid_request", "Identificador de conversa inválido.", 422, { requestId });
  }

  const authz = await requireRole("viewer", { requestId, resource: "zapito" });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  const res = await arquivarConversaZapito(admin, {
    organizationId: authz.org.orgId,
    userId: authz.user.id,
    conversationId: id.data,
  });

  if (!res.persistenceReady) {
    return fail("upstream_unavailable", "Histórico do Zapito ainda não inicializado.", 503, {
      requestId,
    });
  }
  if (!res.archived) {
    return fail("not_found", "Conversa não encontrada.", 404, { requestId });
  }

  return ok({ archived: true }, { requestId });
}
