import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import {
  falhaDaEscritaDePlatformAdmin,
  requirePlatformAdmin,
  requirePlatformAdminEscrita,
} from "@/lib/auth/requirePlatformAdmin";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  mesclarConfigZapitoEmSettings,
  resolverConfigZapito,
  zapitoTenantPatchSchema,
} from "@/lib/zapito/config";
import { obterMetricasZapitoTenant } from "@/lib/zapito/metricas";

export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = randomUUID();
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) {
    return fail("invalid_request", "Organização inválida.", 422, { requestId });
  }

  await requirePlatformAdmin();
  const db = createAdminClient();
  const { data: org, error } = await db
    .from("organizations")
    .select("id, settings")
    .eq("id", id.data)
    .maybeSingle();

  if (error) {
    return fail("internal_error", "Não foi possível consultar a organização.", 500, { requestId });
  }
  if (!org) {
    return fail("not_found", "Organização não encontrada.", 404, { requestId });
  }

  const [metrics] = await Promise.all([obterMetricasZapitoTenant(db, org.id)]);

  return ok({ config: resolverConfigZapito(org.settings), metrics }, { requestId });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = randomUUID();
  const id = z.string().uuid().safeParse((await params).id);
  const body = await req.json().catch(() => null);
  const input = zapitoTenantPatchSchema.safeParse(body);

  if (!id.success || !input.success) {
    return fail("validation_failed", "Configuração do Zapito inválida.", 422, {
      requestId,
      ...(input.success ? {} : { details: input.error.flatten() }),
    });
  }

  const denied = await requireSupportWrite();
  if (denied) return denied;

  let ctx;
  try {
    ctx = await requirePlatformAdminEscrita();
  } catch (error) {
    return falhaDaEscritaDePlatformAdmin(error, requestId);
  }

  const db = createAdminClient();
  const { data: org, error: orgError } = await db
    .from("organizations")
    .select("id, settings")
    .eq("id", id.data)
    .maybeSingle();

  if (orgError) {
    return fail("internal_error", "Não foi possível consultar a organização.", 500, { requestId });
  }
  if (!org) {
    return fail("not_found", "Organização não encontrada.", 404, { requestId });
  }

  const { nextSettings, nextConfig } = mesclarConfigZapitoEmSettings(org.settings, input.data);

  const { error: updateError } = await db
    .from("organizations")
    .update({ settings: nextSettings })
    .eq("id", org.id);

  if (updateError) {
    return fail("internal_error", "Não foi possível salvar a configuração do Zapito.", 500, {
      requestId,
    });
  }

  await audit({
    action: "admin.tenant.zapito_updated",
    actorUserId: ctx.user.id,
    organizationId: org.id,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    resourceType: "organization",
    resourceId: org.id,
    requestId,
    metadata: { zapito: nextConfig },
  });

  return ok({ config: nextConfig }, { requestId });
}
