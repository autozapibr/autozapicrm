import { describe, expect, it } from "vitest";

import { ZAPITO_CONFIG_PADRAO } from "./config";
import { montarSystemPromptZapito, type ContextoZapito } from "./contexto";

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
});

