import { describe, expect, it } from "vitest";

import { ZAPITO_CONFIG_PADRAO } from "./config";
import {
  formatarContextoTelaParaPrompt,
  montarSystemPromptZapito,
  resolverTelaAtual,
  type ContextoZapito,
} from "./contexto";

describe("Zapito — contexto e system prompt", () => {
  it("injeta apenas as telas liberadas e declara capacidades ativas vs desativadas", () => {
    const ctx: ContextoZapito = {
      orgId: "00000000-0000-4000-8000-000000000001",
      orgName: "Clínica Vida",
      userId: "00000000-0000-4000-8000-000000000002",
      role: "agent",
      isPlatformAdmin: false,
      supportReadonly: false,
      zapitoConfig: ZAPITO_CONFIG_PADRAO,
      modulos: ["propostas"],
      capacidades: ["propostas"],
      telasDisponiveis: [
        {
          href: "/app/inbox",
          label: "Inbox",
          description: "Atendimento em tempo real",
          group: "atendimento",
        },
        {
          href: "/app/proposals",
          label: "Propostas",
          description: "Orçamentos enviados",
          group: "crm",
        },
      ],
    };

    const prompt = montarSystemPromptZapito(ctx);
    expect(prompt).toContain("Clínica Vida");
    expect(prompt).toContain("Grupos de menu liberados (2 telas): atendimento, crm");
    expect(prompt).toContain("consultar_telas_disponiveis");
    expect(prompt).toContain("consultas_banco (Nível 1)");
    expect(prompt).toContain("Capacidades NÃO liberadas: criar_funis");
    // Prompt enxuto e cacheável: não despeja lista completa nem path volátil
    expect(prompt).not.toContain("/app/proposals");
  });

  it("resolve a tela atual por match exato, prefixo mais longo ou fallback", () => {
    const telas = [
      {
        href: "/app/ai",
        label: "Agentes de IA",
        description: "Gerencie seus agentes",
        group: "ia",
      },
      {
        href: "/app/ai/agents",
        label: "Meus Agentes",
        description: "Lista e edição de agentes",
        group: "ia",
      },
      {
        href: "/app/inbox",
        label: "Inbox",
        description: "Atendimento em tempo real",
        group: "atendimento",
      },
    ];

    expect(resolverTelaAtual(telas, "/app/inbox/")?.href).toBe("/app/inbox");
    expect(resolverTelaAtual(telas, "/app/ai/agents/123?tab=prompt")?.href).toBe("/app/ai/agents");
    expect(resolverTelaAtual(telas, "/app/unknown")).toBeNull();

    expect(formatarContextoTelaParaPrompt(telas, "/app/ai/agents/abc")).toBe(
      "[Tela atual: Meus Agentes (/app/ai/agents) — Lista e edição de agentes]",
    );
    expect(formatarContextoTelaParaPrompt(telas, "/app/unknown?x=1")).toBe(
      "[Tela atual: /app/unknown]",
    );
    expect(formatarContextoTelaParaPrompt(telas, null)).toBeNull();
  });
});

