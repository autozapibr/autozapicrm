import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { atualizarFeedbackMensagemZapito } from "@/lib/zapito/persistencia";

export const dynamic = "force-dynamic";

const feedbackBodySchema = z.object({
  feedback: z.enum(["up", "down"]),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const id = z.string().uuid().safeParse((await params).id);
  const body = await req.json().catch(() => null);
  const parsed = feedbackBodySchema.safeParse(body);

  if (!id.success || !parsed.success) {
    return fail("validation_failed", "Feedback inválido.", 422, { requestId });
  }

  const authz = await requireRole("viewer", { requestId, resource: "zapito" });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  const res = await atualizarFeedbackMensagemZapito(admin, {
    organizationId: authz.org.orgId,
    userId: authz.user.id,
    messageId: id.data,
    feedback: parsed.data.feedback,
  });

  if (!res.persistenceReady) {
    return ok({ saved: false, persistence_ready: false }, { requestId });
  }
  if (!res.updated) {
    return fail("not_found", "Mensagem não encontrada.", 404, { requestId });
  }

  return ok({ saved: true, feedback: parsed.data.feedback }, { requestId });
}
