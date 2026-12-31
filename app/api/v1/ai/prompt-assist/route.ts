import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { generateText } from "ai";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { isZapitoProviderConfigured, resolveZapitoModel } from "@/lib/zapito/provider";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  prompt_atual: z.string().max(20000).optional().default(""),
  agent_name: z.string().max(120).optional().default(""),
  instrucao_extra: z.string().max(1000).optional().default(""),
});

function montarPromptDeterministico(params: {
  orgName: string;
  agentName: string;
  produtos: string[];
  funis: string[];
  fontes: string[];
  memorias: string[];
  promptAtual: string;
}): string {
  const nomeAgente = params.agentName.trim() || "Assistente";
  const empresa = params.orgName.trim() || "nossa empresa";
  const blocos: string[] = [];

  blocos.push(
    `# Identidade\nVocê é ${nomeAgente}, assistente de atendimento da ${empresa}.`,
  );
  blocos.push(
    `# Objetivo\nAtender clientes com clareza, agilidade e empatia, qualificando a necessidade e conduzindo para o próximo passo.`,
  );
  blocos.push(
    `# Tom de voz\n- Seja cordial, natural, objetivo e escreva em português do Brasil.\n- Evite respostas longas demais ou termos técnicos desnecessários.`,
  );

  if (params.produtos.length > 0) {
    blocos.push(
      `# Produtos e serviços da empresa\n${params.produtos.map((p) => `- ${p}`).join("\n")}`,
    );
  }
  if (params.funis.length > 0) {
    blocos.push(`# Funis ativos\n${params.funis.map((f) => `- ${f}`).join("\n")}`);
  }
  if (params.memorias.length > 0) {
    blocos.push(
      `# Informações importantes do negócio\n${params.memorias.map((m) => `- ${m}`).join("\n")}`,
    );
  }
  if (params.fontes.length > 0) {
    blocos.push(
      `# Fontes de consulta\nPriorize informações de: ${params.fontes.join(", ")}.`,
    );
  }

  if (params.promptAtual.trim()) {
    blocos.push(`# Diretrizes informadas por você\n${params.promptAtual.trim()}`);
  }

  blocos.push(
    `# Regras e escalação\n- Não invente preços, prazos ou condições que não estejam confirmados.\n- Quando o cliente pedir atendimento humano ou houver dúvida fora da base, transfira para a equipe.`,
  );

  return blocos.join("\n\n").slice(0, 18000);
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "ai_agents" });
  if (!authz.ok) return authz.response;

  const rawBody = await req.json().catch(() => null);
  const parsed = bodySchema.safeParse(rawBody ?? {});
  if (!parsed.success) {
    return fail("validation_failed", "Dados inválidos para estruturar o prompt.", 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  const db = createAdminClient();
  const orgId = authz.org.orgId;

  const [orgRes, produtosRes, funisRes, fontesRes, memRes] = await Promise.all([
    db.from("organizations").select("display_name, legal_name").eq("id", orgId).maybeSingle(),
    db
      .from("catalog_products")
      .select("nome, descricao")
      .eq("organization_id", orgId)
      .eq("ativo", true)
      .limit(12),
    db
      .from("crm_pipelines")
      .select("name")
      .eq("organization_id", orgId)
      .eq("is_archived", false)
      .limit(8),
    db
      .from("ai_knowledge_sources")
      .select("name, source_type")
      .eq("organization_id", orgId)
      .eq("is_active", true)
      .limit(10),
    db
      .from("org_memory_entries")
      .select("title, body")
      .eq("organization_id", orgId)
      .eq("status", "active")
      .limit(10),
  ]);

  const orgName = String(orgRes.data?.display_name ?? orgRes.data?.legal_name ?? "").trim();
  const produtos = (produtosRes.data ?? [])
    .map((p) => {
      const desc = p.descricao ? `: ${String(p.descricao).slice(0, 120)}` : "";
      return `${String(p.nome ?? "").trim()}${desc}`;
    })
    .filter(Boolean);
  const funis = (funisRes.data ?? [])
    .map((f) => String(f.name ?? "").trim())
    .filter(Boolean);
  const fontes = (fontesRes.data ?? [])
    .map((s) => String(s.name ?? "").trim())
    .filter(Boolean);
  const memorias = (memRes.data ?? [])
    .map((m) => {
      const title = String(m.title ?? "").trim();
      const body = String(m.body ?? "").trim().slice(0, 180);
      return title && body ? `${title}: ${body}` : title || body;
    })
    .filter(Boolean);

  const promptAtual = parsed.data.prompt_atual.trim();
  const agentName = parsed.data.agent_name.trim();
  const instrucaoExtra = parsed.data.instrucao_extra.trim();

  if (isZapitoProviderConfigured()) {
    const resolved = resolveZapitoModel({ sessionId: "crm-prompt-assist" });
    if (resolved) {
      try {
        const contextoNegocio = [
          `Empresa: ${orgName || "não informada"}`,
          agentName ? `Nome do agente: ${agentName}` : null,
          produtos.length > 0 ? `Produtos/serviços ativos:\n${produtos.map((p) => `- ${p}`).join("\n")}` : null,
          funis.length > 0 ? `Funis ativos: ${funis.join(", ")}` : null,
          fontes.length > 0 ? `Fontes da base de conhecimento: ${fontes.join(", ")}` : null,
          memorias.length > 0 ? `Memória da empresa:\n${memorias.map((m) => `- ${m}`).join("\n")}` : null,
          instrucaoExtra ? `Pedido extra do usuário: ${instrucaoExtra}` : null,
        ]
          .filter(Boolean)
          .join("\n\n");

        const result = await generateText({
          model: resolved.model,
          temperature: 0.25,
          maxOutputTokens: 1400,
          system:
            "Você é um especialista em engenharia de prompts para atendimento comercial no WhatsApp em português do Brasil. " +
            "Estruture um system prompt claro, direto, bem organizado e pronto para uso, combinando os dados já coletados do negócio " +
            "com tudo que o usuário já digitou no rascunho. Preserve nomes, preços, horários, regras e quaisquer placeholders {{...}} existentes. " +
            "Organize em seções curtas: Identidade, Objetivo, Tom de voz, Fluxo de atendimento, Regras e limites, Escalação humana. " +
            "Responda SOMENTE com o prompt final, sem explicações antes ou depois.",
          prompt: `DADOS DO NEGÓCIO:\n${contextoNegocio}\n\nRASCUNHO ATUAL DO USUÁRIO:\n${promptAtual || "(vazio — gere uma base completa usando os dados do negócio)"}`,
        });

        const texto = result.text.trim();
        if (texto.length >= 20) {
          return ok(
            {
              prompt: texto.slice(0, 18000),
              origem: "ia" as const,
              resumo: "Prompt estruturado com IA usando os dados do seu negócio e o que você digitou.",
            },
            { requestId },
          );
        }
      } catch {
        // Fallback determinístico logo abaixo.
      }
    }
  }

  return ok(
    {
      prompt: montarPromptDeterministico({
        orgName,
        agentName,
        produtos,
        funis,
        fontes,
        memorias,
        promptAtual,
      }),
      origem: "template" as const,
      resumo: "Prompt estruturado com os dados do seu negócio e seu rascunho.",
    },
    { requestId },
  );
}
