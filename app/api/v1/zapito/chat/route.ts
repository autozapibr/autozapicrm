import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { generateText, stepCountIs } from "ai";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { carregarContextoZapito, montarSystemPromptZapito } from "@/lib/zapito/contexto";
import {
  carregarConversaZapito,
  criarConversaZapito,
  criarPropostaZapito,
  salvarMensagemZapito,
  vincularPropostasNaMensagem,
  type ZapitoProposalRow,
} from "@/lib/zapito/persistencia";
import { criarToolsDeProposta } from "@/lib/zapito/propostas";
import { isZapitoProviderConfigured, resolveZapitoModel } from "@/lib/zapito/provider";
import { criarToolsDeLeitura } from "@/lib/zapito/tools-leitura";

export const dynamic = "force-dynamic";

const chatBodySchema = z.object({
  conversation_id: z.string().uuid().optional(),
  message: z.string().trim().min(1, "Digite uma mensagem.").max(4000),
  current_path: z.string().max(240).optional(),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().max(8000),
      }),
    )
    .max(20)
    .optional(),
});

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "zapito" });
  if (!authz.ok) return authz.response;

  const rawBody = await req.json().catch(() => null);
  const parsed = chatBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail("validation_failed", "Mensagem inválida para o Zapito.", 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  const { user, org } = authz;
  const admin = createAdminClient();
  const ctx = await carregarContextoZapito({
    orgId: org.orgId,
    userId: user.id,
    role: org.role,
    isPlatformAdmin: user.is_platform_admin,
    supportReadonly: user.support?.access_mode === "support_readonly",
    locale: user.idioma,
    adminClient: admin,
  });

  if (!ctx.zapitoConfig.enabled) {
    return fail("forbidden", "O Assistente Zapito está desativado para esta organização.", 403, {
      requestId,
    });
  }

  if (!isZapitoProviderConfigured()) {
    return fail(
      "upstream_unavailable",
      "Provedor do Zapito (Opencode-GO) ainda não está configurado no ambiente.",
      503,
      { requestId },
    );
  }

  let conversationId = parsed.data.conversation_id ?? null;
  let persistenceReady = true;
  let historyMessages: Array<{ role: "user" | "assistant"; content: string }> = [];

  if (conversationId) {
    const loaded = await carregarConversaZapito(admin, {
      organizationId: org.orgId,
      userId: user.id,
      conversationId,
    });
    persistenceReady = loaded.persistenceReady;
    if (loaded.persistenceReady && !loaded.conversation) {
      return fail("not_found", "Conversa do Zapito não encontrada.", 404, { requestId });
    }
    historyMessages = loaded.messages
      .filter((m): m is typeof m & { role: "user" | "assistant" } =>
        m.role === "user" || m.role === "assistant",
      )
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.content }));
  } else {
    const created = await criarConversaZapito(admin, {
      organizationId: org.orgId,
      userId: user.id,
      title: parsed.data.message.slice(0, 80),
    });
    persistenceReady = created.persistenceReady;
    conversationId = created.conversation?.id ?? null;
  }

  const resolvedModel = resolveZapitoModel({
    sessionId: conversationId ?? `zapito-${org.orgId}-${user.id}`,
  });
  if (!resolvedModel) {
    return fail(
      "upstream_unavailable",
      "Provedor do Zapito (Opencode-GO) ainda não está configurado no ambiente.",
      503,
      { requestId },
    );
  }

  if (!persistenceReady && parsed.data.history) {
    historyMessages = parsed.data.history.slice(-8);
  }

  if (persistenceReady && conversationId) {
    await salvarMensagemZapito(admin, {
      organizationId: org.orgId,
      conversationId,
      role: "user",
      content: parsed.data.message,
    });
  }

  const proposalsCreated: ZapitoProposalRow[] = [];
  const readTools = criarToolsDeLeitura(ctx, admin);
  const proposalTools = criarToolsDeProposta(ctx, async (p) => {
    if (!persistenceReady || !conversationId) return null;
    const row = await criarPropostaZapito(admin, {
      organizationId: org.orgId,
      conversationId,
      userId: user.id,
      actionType: p.actionType,
      title: p.title,
      summary: p.summary,
      payloadJson: p.payloadJson,
    });
    if (row) proposalsCreated.push(row);
    return row;
  });

  const allTools = { ...readTools, ...proposalTools };
  const systemPrompt = montarSystemPromptZapito(ctx);
  const userMessageForModel = parsed.data.current_path
    ? `[Tela atual: ${parsed.data.current_path}]\n\n${parsed.data.message}`
    : parsed.data.message;

  const startedAt = Date.now();
  try {
    const result = await generateText({
      model: resolvedModel.model,
      system: systemPrompt,
      messages: [
        ...historyMessages,
        { role: "user" as const, content: userMessageForModel },
      ],
      tools: allTools,
      maxOutputTokens: 1000,
      stopWhen: stepCountIs(4),
    });
    const latencyMs = Date.now() - startedAt;

    const toolsUsed = Array.from(
      new Set(
        result.steps.flatMap((step) =>
          (step.toolCalls ?? []).map((call) => call.toolName),
        ),
      ),
    );

    const assistantText =
      result.text.trim() ||
      "Consultei o sistema, mas não recebi uma resposta textual. Tente reformular sua pergunta.";

    const usageRaw = (result.totalUsage ?? result.usage ?? {}) as {
      inputTokens?: number;
      outputTokens?: number;
      totalTokens?: number;
      cachedInputTokens?: number;
      reasoningTokens?: number;
      inputTokenDetails?: { cacheReadTokens?: number };
      outputTokenDetails?: { reasoningTokens?: number };
    };
    const tokensIn = typeof usageRaw.inputTokens === "number" ? usageRaw.inputTokens : null;
    const tokensOut = typeof usageRaw.outputTokens === "number" ? usageRaw.outputTokens : null;
    const cachedTokens =
      typeof usageRaw.inputTokenDetails?.cacheReadTokens === "number"
        ? usageRaw.inputTokenDetails.cacheReadTokens
        : typeof usageRaw.cachedInputTokens === "number"
          ? usageRaw.cachedInputTokens
          : null;
    const reasoningTokens =
      typeof usageRaw.outputTokenDetails?.reasoningTokens === "number"
        ? usageRaw.outputTokenDetails.reasoningTokens
        : typeof usageRaw.reasoningTokens === "number"
          ? usageRaw.reasoningTokens
          : null;
    const totalTokens =
      typeof usageRaw.totalTokens === "number"
        ? usageRaw.totalTokens
        : tokensIn !== null && tokensOut !== null
          ? tokensIn + tokensOut
          : null;

    logger.info("[zapito] turno concluído", {
      organization_id: org.orgId,
      model: resolvedModel.modelId,
      request_id: requestId,
      steps: result.steps.length,
      tools_used: toolsUsed,
      input_tokens: tokensIn,
      cached_input_tokens: cachedTokens,
      output_tokens: tokensOut,
      reasoning_tokens: reasoningTokens,
      total_tokens: totalTokens,
      latency_ms: latencyMs,
    });

    let savedAssistantMsgId: string | null = null;
    if (persistenceReady && conversationId) {
      const saved = await salvarMensagemZapito(admin, {
        organizationId: org.orgId,
        conversationId,
        role: "assistant",
        content: assistantText,
        toolCalls: toolsUsed.length > 0 ? toolsUsed : null,
        model: resolvedModel.modelId,
        tokensIn,
        tokensOut,
      });
      savedAssistantMsgId = saved?.id ?? null;

      if (savedAssistantMsgId && proposalsCreated.length > 0) {
        await vincularPropostasNaMensagem(admin, {
          organizationId: org.orgId,
          proposalIds: proposalsCreated.map((p) => p.id),
          messageId: savedAssistantMsgId,
        });
      }
    }

    return ok(
      {
        conversation_id: conversationId,
        persistence_ready: persistenceReady,
        message: {
          id: savedAssistantMsgId ?? randomUUID(),
          role: "assistant" as const,
          content: assistantText,
          tools_used: toolsUsed,
          model: resolvedModel.modelId,
          usage: {
            input_tokens: tokensIn,
            cached_input_tokens: cachedTokens,
            output_tokens: tokensOut,
            reasoning_tokens: reasoningTokens,
            total_tokens: totalTokens,
            steps: result.steps.length,
            latency_ms: latencyMs,
          },
          created_at: new Date().toISOString(),
        },
        proposals: proposalsCreated,
      },
      { requestId },
    );
  } catch (err) {
    logger.error("[zapito] falha na chamada ao provedor LLM", {
      organization_id: org.orgId,
      model: resolvedModel.modelId,
      request_id: requestId,
      error: err instanceof Error ? err.message : String(err),
    });
    return fail(
      "upstream_unavailable",
      "Não foi possível obter resposta do Zapito agora. Tente novamente em instantes.",
      502,
      { requestId },
    );
  }
}
