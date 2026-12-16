import { describe, expect, it } from "vitest";

import {
  mesclarConfigZapitoEmSettings,
  resolverConfigZapito,
  ZAPITO_CONFIG_PADRAO,
} from "./config";

describe("Zapito — configuração por tenant", () => {
  it("nasce ligado no Nível 1 e desligado no Nível 2 quando settings está vazio ou malformado", () => {
    expect(resolverConfigZapito(null)).toEqual(ZAPITO_CONFIG_PADRAO);
    expect(resolverConfigZapito(undefined)).toEqual(ZAPITO_CONFIG_PADRAO);
    expect(resolverConfigZapito({ zapito: "invalido" })).toEqual(ZAPITO_CONFIG_PADRAO);

    const def = resolverConfigZapito({});
    expect(def.enabled).toBe(true);
    expect(def.monthly_token_limit).toBeNull();
    expect(def.capabilities.consultas_banco).toBe(true);
    expect(def.capabilities.tutoria_ideias).toBe(true);
    expect(def.capabilities.criar_funis).toBe(false);
    expect(def.capabilities.criar_agentes).toBe(false);
    expect(def.capabilities.criar_fluxos).toBe(false);
    expect(def.capabilities.criar_campanhas).toBe(false);
    expect(def.capabilities.operar_crm).toBe(false);
  });

  it("mescla alteração do super-admin preservando o restante de organizations.settings", () => {
    const original = {
      plan: "pro",
      branding: { name: "Clínica Exemplo" },
      zapito: {
        enabled: true,
        capabilities: { criar_funis: true },
      },
    };

    const { nextSettings, nextConfig } = mesclarConfigZapitoEmSettings(original, {
      monthly_token_limit: 250_000,
      capabilities: { criar_agentes: true },
    });

    expect(nextSettings.plan).toBe("pro");
    expect(nextSettings.branding).toEqual({ name: "Clínica Exemplo" });
    expect(nextConfig.enabled).toBe(true);
    expect(nextConfig.monthly_token_limit).toBe(250_000);
    expect(nextConfig.capabilities.criar_funis).toBe(true);
    expect(nextConfig.capabilities.criar_agentes).toBe(true);
    expect(nextConfig.capabilities.criar_fluxos).toBe(false);

    const { nextConfig: limpo } = mesclarConfigZapitoEmSettings(nextSettings, {
      monthly_token_limit: null,
    });
    expect(limpo.monthly_token_limit).toBeNull();
  });
});

