import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { generateText, stepCountIs, streamText, type ModelMessage } from "ai";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  processarAnexosZapito,
  ZAPITO_MAX_ATTACHMENTS,
  zapitoAttachmentSchema,
} from "@/lib/zapito/anexos";
import {
  carregarContextoZapito,
  formatarContextoTelaParaPrompt,
  montarSystemPromptZapito,
} from "@/lib/zapito/contexto";
import { verificarLimiteMensalZapito } from "@/lib/zapito/metricas";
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

const chatBodySchema = z
  .object({
    conversation_id: z.string().uuid().optional(),
    message: z.string().trim().max(4000).optional().default(""),
    attachments: z.array(zapitoAttachmentSchema).max(ZAPITO_MAX_ATTACHMENTS).optional().default([]),
    current_path: z.string().max(240).optional(),
    stream: z.boolean().optional().default(false),
    history: z
      .array(
        z.object({
          role: z.enum(["user", "assistant"]),
          content: z.string().max(8000),
        }),
      )
      .max(20)
      .optional(),
  })
  .refine((d) => d.message.length > 0 || d.attachments.length > 0, {
    message: "Digite uma mensagem ou envie um anexo.",
  });

interface RawUsageShape {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedInputTokens?: number;
  reasoningTokens?: number;
  inputTokenDetails?: { cacheReadTokens?: number };
  outputTokenDetails?: { reasoningTokens?: number };
}

function extrairTelemetriaUso(usageRaw: RawUsageShape, stepsCount: number, latencyMs: number) {
  const input_tokens = typeof usageRaw.inputTokens === "number" ? usageRaw.inputTokens : null;
  const output_tokens = typeof usageRaw.outputTokens === "number" ? usageRaw.outputTokens : null;
  const cached_input_tokens =
    typeof usageRaw.inputTokenDetails?.cacheReadTokens === "number"
      ? usageRaw.inputTokenDetails.cacheReadTokens
      : typeof usageRaw.cachedInputTokens === "number"
        ? usageRaw.cachedInputTokens
        : null;
  const reasoning_tokens =
    typeof usageRaw.outputTokenDetails?.reasoningTokens === "number"
      ? usageRaw.outputTokenDetails.reasoningTokens
      : typeof usageRaw.reasoningTokens === "number"
        ? usageRaw.reasoningTokens
        : null;
  const total_tokens =
    typeof usageRaw.totalTokens === "number"
      ? usageRaw.totalTokens
      : input_tokens !== null && output_tokens !== null
        ? input_tokens + output_tokens
        : null;

  return {
    input_tokens,
    cached_input_tokens,
    output_tokens,
    reasoning_tokens,
    total_tokens,
    steps: stepsCount,
    latency_ms: latencyMs,
  };
}

function formatarEventoSSE(event: string, data: unknown): Uint8Array {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  return new TextEncoder().encode(payload);
}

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

  if (ctx.zapitoConfig.monthly_token_limit !== null) {
    const quota = await verificarLimiteMensalZapito(
      admin,
      org.orgId,
      ctx.zapitoConfig.monthly_token_limit,
    );
    if (!quota.allowed) {
      return fail(
        "rate_limited",
        "O limite mensal de tokens do Zapito desta organização foi atingido.",
        429,
        { requestId },
      );
    }
  }

  const textoDigitado = parsed.data.message;
  let anexosProcessados = {
    pdfTextBlocks: [] as string[],
    imageParts: [] as Array<{
      type: "image";
      image: Uint8Array;
      mediaType: "image/png" | "image/jpeg" | "image/webp";
    }>,
    attachmentNames: [] as string[],
  };
  if (parsed.data.attachments.length > 0) {
    try {
      anexosProcessados = await processarAnexosZapito(parsed.data.attachments);
    } catch (err) {
      return fail(
        "validation_failed",
        err instanceof Error ? err.message : "Anexo inválido.",
        422,
        { requestId },
      );
    }
  }

  const tituloConversa =
    textoDigitado ||
    (anexosProcessados.attachmentNames.length > 0
      ? `Anexos: ${anexosProcessados.attachmentNames.join(", ")}`
      : "Nova conversa");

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
      title: tituloConversa.slice(0, 80),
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

  const textoPersistidoUsuario = [
    textoDigitado || "Analise os anexos enviados.",
    anexosProcessados.attachmentNames.length > 0
      ? `[Anexos: ${anexosProcessados.attachmentNames.join(", ")}]`
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  if (persistenceReady && conversationId) {
    await salvarMensagemZapito(admin, {
      organizationId: org.orgId,
      conversationId,
      role: "user",
      content: textoPersistidoUsuario,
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
  const contextoTela = formatarContextoTelaParaPrompt(
    ctx.telasDisponiveis,
    parsed.data.current_path,
  );
  const textoBaseUsuario =
    textoDigitado ||
    "Analise os anexos enviados. Se for PDF/documento, resuma ou proponha FAQs para a Base de Conhecimento se útil; se for print/erro de tela, diagnostique e oriente como resolver.";
  const partesTextoPrompt = [
    contextoTela,
    textoBaseUsuario,
    ...anexosProcessados.pdfTextBlocks,
  ].filter((p): p is string => Boolean(p));
  const userMessageForModel = partesTextoPrompt.join("\n\n");

  const ultimaMensagemUsuario: ModelMessage =
    anexosProcessados.imageParts.length > 0
      ? {
          role: "user",
          content: [
            { type: "text", text: userMessageForModel },
            ...anexosProcessados.imageParts,
          ],
        }
      : { role: "user", content: userMessageForModel };

  const modelMessages: ModelMessage[] = [...historyMessages, ultimaMensagemUsuario];

  const startedAt = Date.now();

  async function finalizarTurnoZapito(params: {
    finalText: string;
    steps: ReadonlyArray<{ toolCalls?: ReadonlyArray<{ toolName: string }> }>;
    totalUsage: unknown;
    modo: "stream" | "json";
  }) {
    const latencyMs = Date.now() - startedAt;
    const toolsUsed = Array.from(
      new Set(
        params.steps.flatMap((step) =>
          (step.toolCalls ?? []).map((call) => call.toolName),
        ),
      ),
    );
    const assistantText =
      params.finalText.trim() ||
      "Consultei o sistema, mas não recebi uma resposta textual. Tente reformular sua pergunta.";

    const usage = extrairTelemetriaUso(
      (params.totalUsage ?? {}) as RawUsageShape,
      params.steps.length,
      latencyMs,
    );

    logger.info(
      params.modo === "stream" ? "[zapito] turno stream concluído" : "[zapito] turno concluído",
      {
        organization_id: org.orgId,
        model: resolvedModel!.modelId,
        request_id: requestId,
        steps: usage.steps,
        tools_used: toolsUsed,
        input_tokens: usage.input_tokens,
        cached_input_tokens: usage.cached_input_tokens,
        output_tokens: usage.output_tokens,
        reasoning_tokens: usage.reasoning_tokens,
        total_tokens: usage.total_tokens,
        latency_ms: latencyMs,
      },
    );

    let savedAssistantMsgId: string | null = null;
    if (persistenceReady && conversationId) {
      const saved = await salvarMensagemZapito(admin, {
        organizationId: org.orgId,
        conversationId,
        role: "assistant",
        content: assistantText,
        toolCalls: toolsUsed.length > 0 ? toolsUsed : null,
        model: resolvedModel!.modelId,
        tokensIn: usage.input_tokens,
        tokensOut: usage.output_tokens,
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

    return {
      conversation_id: conversationId,
      persistence_ready: persistenceReady,
      message: {
        id: savedAssistantMsgId ?? randomUUID(),
        role: "assistant" as const,
        content: assistantText,
        tools_used: toolsUsed,
        model: resolvedModel!.modelId,
        usage,
        created_at: new Date().toISOString(),
      },
      proposals: proposalsCreated,
    };
  }

  if (parsed.data.stream) {
    const bodyStream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          controller.enqueue(
            formatarEventoSSE("meta", {
              conversation_id: conversationId,
              persistence_ready: persistenceReady,
            }),
          );

          const streamed = streamText({
            model: resolvedModel.model,
            system: systemPrompt,
            messages: modelMessages,
            tools: allTools,
            maxOutputTokens: 1000,
            stopWhen: stepCountIs(4),
            abortSignal: req.signal,
          });

          for await (const part of streamed.fullStream) {
            if (part.type === "text-delta" && part.text) {
              controller.enqueue(formatarEventoSSE("delta", { text: part.text }));
            } else if (part.type === "tool-call") {
              controller.enqueue(formatarEventoSSE("tool", { name: part.toolName }));
            } else if (part.type === "error") {
              throw part.error instanceof Error
                ? part.error
                : new Error(String(part.error ?? "Erro no stream do modelo."));
            }
          }

          const [finalText, steps, totalUsage] = await Promise.all([
            streamed.text,
            streamed.steps,
            streamed.totalUsage,
          ]);
          const payload = await finalizarTurnoZapito({
            finalText,
            steps,
            totalUsage,
            modo: "stream",
          });

          controller.enqueue(formatarEventoSSE("done", payload));
          controller.close();
        } catch (err) {
          logger.error("[zapito] falha no stream do provedor LLM", {
            organization_id: org.orgId,
            model: resolvedModel.modelId,
            request_id: requestId,
            error: err instanceof Error ? err.message : String(err),
          });
          try {
            controller.enqueue(
              formatarEventoSSE("error", {
                message:
                  "Não foi possível obter resposta do Zapito agora. Tente novamente em instantes.",
              }),
            );
            controller.close();
          } catch {
            // Stream já fechado pelo cliente.
          }
        }
      },
    });

    return new Response(bodyStream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Request-Id": requestId,
      },
    });
  }

  try {
    const result = await generateText({
      model: resolvedModel.model,
      system: systemPrompt,
      messages: modelMessages,
      tools: allTools,
      maxOutputTokens: 1000,
      stopWhen: stepCountIs(4),
    });

    const payload = await finalizarTurnoZapito({
      finalText: result.text,
      steps: result.steps,
      totalUsage: result.totalUsage ?? result.usage ?? {},
      modo: "json",
    });

    return ok(payload, { requestId });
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
