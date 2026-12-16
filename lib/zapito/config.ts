/**
 * Configuração e níveis de capacidade do Assistente Zapito por tenant.
 *
 * Nível 1 (ligado por padrão): consultas read-only ao banco do próprio cliente,
 * tutoria guiada pelas telas/módulos liberados, ideias e FAQ.
 * Nível 2 (desligado por padrão, liberado pelo super-admin por organização):
 * criação/configuração assistida mediante aprovação explícita do usuário.
 */
import { z } from "zod";

export const ZAPITO_CAPACIDADES = [
  "consultas_banco",
  "tutoria_ideias",
  "criar_funis",
  "criar_agentes",
  "criar_fluxos",
  "criar_campanhas",
  "operar_crm",
] as const;

export type ZapitoCapacidade = (typeof ZAPITO_CAPACIDADES)[number];

export interface ZapitoCapacidadesMap {
  consultas_banco: boolean;
  tutoria_ideias: boolean;
  criar_funis: boolean;
  criar_agentes: boolean;
  criar_fluxos: boolean;
  criar_campanhas: boolean;
  operar_crm: boolean;
}

export interface ZapitoTenantConfig {
  enabled: boolean;
  monthly_token_limit: number | null;
  capabilities: ZapitoCapacidadesMap;
}

export const ZAPITO_CONFIG_PADRAO: ZapitoTenantConfig = {
  enabled: true,
  monthly_token_limit: null,
  capabilities: {
    consultas_banco: true,
    tutoria_ideias: true,
    criar_funis: false,
    criar_agentes: false,
    criar_fluxos: false,
    criar_campanhas: false,
    operar_crm: false,
  },
};

export interface ZapitoCapacidadeMeta {
  key: ZapitoCapacidade;
  nivel: 1 | 2;
  titulo: string;
  descricao: string;
}

export const CAPACIDADES_ZAPITO_META: readonly ZapitoCapacidadeMeta[] = [
  {
    key: "consultas_banco",
    nivel: 1,
    titulo: "Consultas ao banco do cliente (somente leitura)",
    descricao:
      "Responde perguntas sobre leads, contatos, conversas, funis, agentes e métricas da própria organização.",
  },
  {
    key: "tutoria_ideias",
    nivel: 1,
    titulo: "Tutoria do sistema, FAQ e ideias",
    descricao:
      "Orienta o usuário pelos menus e recursos efetivamente ativos na conta, sugere estratégias e tira dúvidas.",
  },
  {
    key: "criar_funis",
    nivel: 2,
    titulo: "Criar funis e etapas (com aprovação)",
    descricao:
      "Permite ao Zapito propor novos funis e etapas no Kanban e criá-los após aprovação explícita do usuário.",
  },
  {
    key: "criar_agentes",
    nivel: 2,
    titulo: "Criar rascunhos de agentes de IA (com aprovação)",
    descricao:
      "Permite ao Zapito estruturar rascunhos de agentes e prompts para revisão e publicação do administrador.",
  },
  {
    key: "criar_fluxos",
    nivel: 2,
    titulo: "Criar fluxos e regras de automação (com aprovação)",
    descricao:
      "Permite ao Zapito propor regras automáticas (nascem pausadas para revisão segura) mediante aprovação.",
  },
  {
    key: "criar_campanhas",
    nivel: 2,
    titulo: "Criar modelos de mensagem e campanhas (com aprovação)",
    descricao:
      "Permite ao Zapito propor respostas prontas e templates de campanha mediante aprovação.",
  },
  {
    key: "operar_crm",
    nivel: 2,
    titulo: "Operar CRM e memória da empresa (com aprovação)",
    descricao:
      "Permite ao Zapito propor criação de leads e anotações na memória da organização mediante aprovação.",
  },
] as const;

export const zapitoCapabilitiesSchema = z.object({
  consultas_banco: z.boolean(),
  tutoria_ideias: z.boolean(),
  criar_funis: z.boolean(),
  criar_agentes: z.boolean(),
  criar_fluxos: z.boolean(),
  criar_campanhas: z.boolean(),
  operar_crm: z.boolean(),
});

export const monthlyTokenLimitSchema = z
  .number()
  .int()
  .min(1000)
  .max(500_000_000)
  .nullable();

export const zapitoTenantConfigSchema = z.object({
  enabled: z.boolean(),
  monthly_token_limit: monthlyTokenLimitSchema.optional().default(null),
  capabilities: zapitoCapabilitiesSchema,
});

export const zapitoTenantPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    monthly_token_limit: monthlyTokenLimitSchema.optional(),
    capabilities: zapitoCapabilitiesSchema.partial().optional(),
  })
  .strict();

export type ZapitoTenantPatch = z.infer<typeof zapitoTenantPatchSchema>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Resolve `organizations.settings.zapito` aplicando defaults seguros (Nível 1 ON,
 * Nível 2 OFF). Pura e tolerante a valores legados/malformados — nunca lança.
 */
export function resolverConfigZapito(settings: unknown): ZapitoTenantConfig {
  const root = asRecord(settings);
  const raw = asRecord(root?.zapito);
  const rawCaps = asRecord(raw?.capabilities);

  const rawLimit = raw?.monthly_token_limit;
  const resolvedLimit =
    typeof rawLimit === "number" &&
    Number.isInteger(rawLimit) &&
    rawLimit >= 1000 &&
    rawLimit <= 500_000_000
      ? rawLimit
      : null;

  return {
    enabled:
      typeof raw?.enabled === "boolean"
        ? raw.enabled
        : ZAPITO_CONFIG_PADRAO.enabled,
    monthly_token_limit: resolvedLimit,
    capabilities: {
      consultas_banco:
        typeof rawCaps?.consultas_banco === "boolean"
          ? rawCaps.consultas_banco
          : ZAPITO_CONFIG_PADRAO.capabilities.consultas_banco,
      tutoria_ideias:
        typeof rawCaps?.tutoria_ideias === "boolean"
          ? rawCaps.tutoria_ideias
          : ZAPITO_CONFIG_PADRAO.capabilities.tutoria_ideias,
      criar_funis:
        typeof rawCaps?.criar_funis === "boolean"
          ? rawCaps.criar_funis
          : ZAPITO_CONFIG_PADRAO.capabilities.criar_funis,
      criar_agentes:
        typeof rawCaps?.criar_agentes === "boolean"
          ? rawCaps.criar_agentes
          : ZAPITO_CONFIG_PADRAO.capabilities.criar_agentes,
      criar_fluxos:
        typeof rawCaps?.criar_fluxos === "boolean"
          ? rawCaps.criar_fluxos
          : ZAPITO_CONFIG_PADRAO.capabilities.criar_fluxos,
      criar_campanhas:
        typeof rawCaps?.criar_campanhas === "boolean"
          ? rawCaps.criar_campanhas
          : ZAPITO_CONFIG_PADRAO.capabilities.criar_campanhas,
      operar_crm:
        typeof rawCaps?.operar_crm === "boolean"
          ? rawCaps.operar_crm
          : ZAPITO_CONFIG_PADRAO.capabilities.operar_crm,
    },
  };
}

export function mesclarConfigZapitoEmSettings(
  settings: unknown,
  patch: ZapitoTenantPatch,
): { nextSettings: Record<string, unknown>; nextConfig: ZapitoTenantConfig } {
  const root = asRecord(settings) ?? {};
  const atual = resolverConfigZapito(root);
  const nextConfig: ZapitoTenantConfig = {
    enabled: patch.enabled ?? atual.enabled,
    monthly_token_limit:
      patch.monthly_token_limit !== undefined
        ? patch.monthly_token_limit
        : atual.monthly_token_limit,
    capabilities: {
      ...atual.capabilities,
      ...(patch.capabilities ?? {}),
    },
  };
  return {
    nextSettings: {
      ...root,
      zapito: nextConfig,
    },
    nextConfig,
  };
}

