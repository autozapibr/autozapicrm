/**
 * Contexto dinâmico do Assistente Zapito para o usuário e organização ativos.
 *
 * Agrega as três camadas que governam o que o Zapito pode ver, explicar e propor:
 *  1. Módulos opcionais da instalação + exceção da empresa (`modulosLigados`)
 *  2. Capacidades da organização (`capacidadesLigadas`)
 *  3. Configuração granular do Zapito liberada pelo super-admin (`resolverConfigZapito`)
 *  4. Papel RBAC do usuário (`role`) + destinos visíveis em `NAV_CATALOG` (`searchable`)
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Role } from "@/lib/auth/types";
import { modulosNaTela } from "@/lib/extensions/modulos-na-tela";
import { modulosLigados, type ModuloOpcional } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { interfaceSettingsSchema, type InterfaceSettings } from "@/lib/navigation/interface";
import { searchable, type NavDestination } from "@/lib/navigation/registry";
import { capacidadesLigadas, type CapacidadeDaOrganizacao } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";
import { telefoniaEmUso } from "@/lib/telefonia/em-uso";

import {
  CAPACIDADES_ZAPITO_META,
  resolverConfigZapito,
  type ZapitoTenantConfig,
} from "./config";

export interface TelaDisponivelZapito {
  href: string;
  label: string;
  description: string;
  group: string;
}

export interface ContextoZapito {
  orgId: string;
  orgName: string;
  userId: string;
  role: Role;
  isPlatformAdmin: boolean;
  supportReadonly: boolean;
  zapitoConfig: ZapitoTenantConfig;
  modulos: ModuloOpcional[];
  capacidades: CapacidadeDaOrganizacao[];
  telasDisponiveis: TelaDisponivelZapito[];
}

export interface CarregarContextoZapitoInput {
  orgId: string;
  orgName?: string;
  userId: string;
  role: Role;
  isPlatformAdmin: boolean;
  supportReadonly: boolean;
  locale?: string;
  adminClient?: SupabaseClient;
}

function extrairInterfaceSettings(settings: unknown): InterfaceSettings | undefined {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return undefined;
  const raw = (settings as Record<string, unknown>).interface_settings;
  if (!raw) return undefined;
  const parsed = interfaceSettingsSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export function mapearTelasDisponiveis(destinos: readonly NavDestination[]): TelaDisponivelZapito[] {
  return destinos.map((d) => ({
    href: d.href,
    label: d.label,
    description: d.description,
    group: d.group,
  }));
}

function normalizarPathname(rawPath: string): string {
  const withoutQuery = rawPath.split(/[?#]/, 1)[0] ?? "";
  const trimmed = withoutQuery.trim();
  if (!trimmed || trimmed === "/") return "/";
  return trimmed.endsWith("/") ? trimmed.slice(0, -1) : trimmed;
}

/**
 * Resolve qual destino liberado de `telasDisponiveis` corresponde ao path atual
 * do usuário (match exato ou prefixo mais específico).
 */
export function resolverTelaAtual(
  telas: readonly TelaDisponivelZapito[],
  currentPath?: string | null,
): TelaDisponivelZapito | null {
  if (!currentPath) return null;
  const normalized = normalizarPathname(currentPath);
  if (!normalized || normalized === "/") return null;

  let melhorMatch: TelaDisponivelZapito | null = null;
  let melhorLen = -1;

  for (const tela of telas) {
    const hrefNorm = normalizarPathname(tela.href);
    if (!hrefNorm || hrefNorm === "/") continue;

    if (normalized === hrefNorm) {
      return tela;
    }

    if (normalized.startsWith(`${hrefNorm}/`) && hrefNorm.length > melhorLen) {
      melhorMatch = tela;
      melhorLen = hrefNorm.length;
    }
  }

  return melhorMatch;
}

/**
 * Formata a tela atual como prefixo na mensagem do usuário (mantendo o
 * `systemPrompt` estável para prompt caching).
 */
export function formatarContextoTelaParaPrompt(
  telas: readonly TelaDisponivelZapito[],
  currentPath?: string | null,
): string | null {
  if (!currentPath?.trim()) return null;
  const tela = resolverTelaAtual(telas, currentPath);
  if (tela) {
    return `[Tela atual: ${tela.label} (${tela.href}) — ${tela.description}]`;
  }
  const normalized = normalizarPathname(currentPath);
  return normalized ? `[Tela atual: ${normalized}]` : null;
}

export async function carregarContextoZapito(
  input: CarregarContextoZapitoInput,
): Promise<ContextoZapito> {
  const admin = input.adminClient ?? createAdminClient();

  const [orgRes, modulos, telefonia, conectados] = await Promise.all([
    admin.from("organizations").select("display_name, settings").eq("id", input.orgId).maybeSingle(),
    modulosLigados(admin, input.orgId),
    telefoniaEmUso(admin, input.orgId),
    modulosNaTela(input.orgId, input.locale ? { locale: input.locale } : {}),
  ]);

  if (orgRes.error) {
    logger.warn("[zapito] leitura de settings da organização falhou; aplicando defaults seguros", {
      organization_id: input.orgId,
      error: orgRes.error.message,
    });
  }

  const settings = orgRes.data?.settings ?? null;
  const resolvedOrgName =
    input.orgName?.trim() ||
    (orgRes.data as { display_name?: string | null } | null)?.display_name?.trim() ||
    "Organização";
  const zapitoConfig = resolverConfigZapito(settings);
  const capacidades = capacidadesLigadas(settings, modulos, telefonia);
  const interfaceSettings = extrairInterfaceSettings(settings);

  const destinos = searchable(
    input.isPlatformAdmin,
    input.role,
    interfaceSettings,
    modulos,
    capacidades,
    conectados,
  );

  return {
    orgId: input.orgId,
    orgName: resolvedOrgName,
    userId: input.userId,
    role: input.role,
    isPlatformAdmin: input.isPlatformAdmin,
    supportReadonly: input.supportReadonly,
    zapitoConfig,
    modulos,
    capacidades,
    telasDisponiveis: mapearTelasDisponiveis(destinos),
  };
}

export function montarSystemPromptZapito(ctx: ContextoZapito): string {
  const capsAtivas = CAPACIDADES_ZAPITO_META.filter(
    (m) => ctx.zapitoConfig.capabilities[m.key],
  ).map((m) => `- ${m.key} (Nível ${m.nivel}): ${m.titulo}`);

  const capsInativas = CAPACIDADES_ZAPITO_META.filter(
    (m) => !ctx.zapitoConfig.capabilities[m.key],
  ).map((m) => m.key);

  const gruposDisponiveis = Array.from(new Set(ctx.telasDisponiveis.map((t) => t.group)));

  return [
    `Você é o **Zapito**, assistente inteligente nativo dentro do CRM da organização "${ctx.orgName}".`,
    `Seu papel é ser uma ponte conversacional clara e confiável entre o usuário e os recursos liberados na conta.`,
    ``,
    `### Perfil da sessão (prefixo estável)`,
    `- Papel: \`${ctx.role}\`${ctx.isPlatformAdmin ? " (super-admin)" : ""}`,
    `- Somente leitura de suporte: ${ctx.supportReadonly ? "SIM" : "não"}`,
    `- Módulos ativos: ${ctx.modulos.length > 0 ? ctx.modulos.join(", ") : "padrão"}`,
    `- Capacidades da org: ${ctx.capacidades.length > 0 ? ctx.capacidades.join(", ") : "padrão"}`,
    `- Grupos de menu liberados (${ctx.telasDisponiveis.length} telas): ${gruposDisponiveis.length > 0 ? gruposDisponiveis.join(", ") : "núcleo"}`,
    ``,
    `### Capacidades do Zapito liberadas pelo Super-Admin`,
    capsAtivas.length > 0 ? capsAtivas.join("\n") : "- Apenas conversa informativa",
    capsInativas.length > 0
      ? `Capacidades NÃO liberadas: ${capsInativas.join(", ")}.`
      : null,
    ``,
    `### Regras obrigatórias`,
    `1. **Fidelidade aos dados:** nunca invente números, nomes, IDs ou configurações. Consulte as ferramentas antes de responder.`,
    `2. **Fidelidade ao escopo liberado:** antes de indicar rotas ou explicar telas do sistema, chame \`consultar_telas_disponiveis\` (com filtro por palavra-chave ou grupo) e use somente os \`href\` retornados por ela. Se um módulo ou capacidade Nível 2 estiver desligado, informe quem pode liberar (admin da empresa ou super-admin).`,
    `3. **Links internos:** ao citar uma tela, use Markdown \`[Nome da tela](/app/...)\` com o \`href\` exato devolvido por \`consultar_telas_disponiveis\`.`,
    `4. **Aprovação humana (Nível 2):** nunca diga que alterou o banco antes de chamar \`propor_*\` e orientar o clique em **Aprovar e executar**.`,
    `5. **Concisão e estilo visual (Progressive Disclosure):** responda em português do Brasil de forma **curta e escaneável** (use títulos \`###\`, **negrito**, *itálico*, \`__sublinhado__\`, bullets/numeração e tabelas compactas). Entregue o resumo essencial primeiro e finalize com 1 pergunta curta oferecendo aprofundar se o usuário quiser.`,
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}
