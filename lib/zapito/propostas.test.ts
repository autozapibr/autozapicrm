import { describe, expect, it, vi } from "vitest";

import { ZAPITO_CONFIG_PADRAO } from "./config";
import type { ContextoZapito } from "./contexto";
import {
  aprovarEExecutarProposta,
  criarToolsDeProposta,
  podeProporAcaoZapito,
} from "./propostas";

function makeCtx(overrides: Partial<ContextoZapito> = {}): ContextoZapito {
  return {
    orgId: "00000000-0000-4000-8000-000000000001",
    orgName: "Org Teste",
    userId: "00000000-0000-4000-8000-000000000002",
    role: "manager",
    isPlatformAdmin: false,
    supportReadonly: false,
    zapitoConfig: ZAPITO_CONFIG_PADRAO,
    modulos: [],
    capacidades: [],
    telasDisponiveis: [],
    ...overrides,
  };
}

describe("Zapito — propostas Nível 2 e governança de aprovação", () => {
  it("não expõe nenhuma ferramenta de escrita no Nível 1 padrão", () => {
    const ctx = makeCtx();
    expect(podeProporAcaoZapito(ctx, "criar_funil")).toBe(false);
    const tools = criarToolsDeProposta(ctx, vi.fn());
    expect(Object.keys(tools)).toEqual([]);
  });

  it("expõe apenas as capacidades liberadas pelo super-admin e compatíveis com o papel", () => {
    const ctxManager = makeCtx({
      role: "manager",
      zapitoConfig: {
        enabled: true,
        monthly_token_limit: null,
        capabilities: {
          ...ZAPITO_CONFIG_PADRAO.capabilities,
          criar_funis: true,
          criar_agentes: true,
        },
      },
    });
    expect(Object.keys(criarToolsDeProposta(ctxManager, vi.fn())).sort()).toEqual([
      "propor_criar_agente_rascunho",
      "propor_criar_etapa",
      "propor_criar_faq_conhecimento",
      "propor_criar_funil",
      "propor_melhorar_prompt_agente",
      "propor_pacote_nicho",
    ]);

    // Papel agent não pode propor criação de funil ou agente mesmo com flag ligada
    const ctxAgent = makeCtx({
      role: "agent",
      zapitoConfig: ctxManager.zapitoConfig,
    });
    expect(Object.keys(criarToolsDeProposta(ctxAgent, vi.fn()))).toEqual([]);

    // Papel agent com operar_crm ligado recebe apenas ferramentas operacionais de CRM (sem memória de org, que exige manager)
    const ctxAgentCrm = makeCtx({
      role: "agent",
      zapitoConfig: {
        enabled: true,
        monthly_token_limit: null,
        capabilities: {
          ...ZAPITO_CONFIG_PADRAO.capabilities,
          operar_crm: true,
        },
      },
    });
    expect(Object.keys(criarToolsDeProposta(ctxAgentCrm, vi.fn())).sort()).toEqual([
      "propor_adicionar_nota_lead",
      "propor_criar_lead",
      "propor_mover_lead_etapa",
    ]);

    // Papel manager com operar_crm ligado recebe também propor_salvar_memoria_org
    const ctxManagerCrm = makeCtx({
      role: "manager",
      zapitoConfig: ctxAgentCrm.zapitoConfig,
    });
    expect(Object.keys(criarToolsDeProposta(ctxManagerCrm, vi.fn())).sort()).toEqual([
      "propor_adicionar_nota_lead",
      "propor_criar_lead",
      "propor_mover_lead_etapa",
      "propor_salvar_memoria_org",
    ]);

    // support_readonly bloqueia qualquer escrita (incluindo propor_pacote_nicho)
    const ctxReadonly = makeCtx({
      supportReadonly: true,
      zapitoConfig: ctxManager.zapitoConfig,
    });
    expect(Object.keys(criarToolsDeProposta(ctxReadonly, vi.fn()))).toEqual([]);
  });

  it("recusa aprovação quando capacidade não foi liberada para o tenant", async () => {
    const ctx = makeCtx(); // criar_funis: false
    const fakeDb = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: "00000000-0000-4000-8000-000000000099",
                    organization_id: ctx.orgId,
                    conversation_id: "00000000-0000-4000-8000-000000000010",
                    message_id: null,
                    user_id: ctx.userId,
                    action_type: "criar_funil",
                    title: "Criar funil",
                    summary: "Cria funil",
                    payload_json: { name: "Vendas B2B" },
                    status: "pending",
                    result_json: null,
                    error_message: null,
                    approved_at: null,
                    executed_at: null,
                    expires_at: new Date(Date.now() + 60_000).toISOString(),
                    created_at: new Date().toISOString(),
                  },
                  error: null,
                }),
              }),
            }),
          }),
        }),
      }),
    };

    const res = await aprovarEExecutarProposta({
      ctx,
      proposalId: "00000000-0000-4000-8000-000000000099",
      requestId: "req-1",
      dbClient: fakeDb as never,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(403);
    }
  });
});

