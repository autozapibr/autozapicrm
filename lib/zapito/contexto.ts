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

export async function carregarContextoZapito(
  input: CarregarContextoZapitoInput,
): Promise<ContextoZapito> {
  const admin = input.adminClient ?? createAdminClient();

  const [orgRes, modulos, telefonia, conectados] = await Promise.all([
    admin.from("organizations").select("display_name, name, settings").eq("id", input.orgId).maybeSingle(),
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
    (orgRes.data as { display_name?: string | null; name?: string | null } | null)?.display_name?.trim() ||
    (orgRes.data as { name?: string | null } | null)?.name?.trim() ||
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

export function montarSystemPromptZapito(
  ctx: ContextoZapito,
  currentPath?: string | null,
): string {
  const capsAtivas = CAPACIDADES_ZAPITO_META.filter(
    (m) => ctx.zapitoConfig.capabilities[m.key],
  ).map((m) => `- ${m.key} (Nível ${m.nivel}): ${m.titulo}`);

  const capsInativas = CAPACIDADES_ZAPITO_META.filter(
    (m) => !ctx.zapitoConfig.capabilities[m.key],
  ).map((m) => m.key);

  const telasTexto = ctx.telasDisponiveis
    .map((t) => `- [${t.label}](${t.href}) (${t.group}): ${t.description}`)
    .join("\n");

  return [
    `Você é o **Zapito**, assistente inteligente nativo dentro do CRM da organização "${ctx.orgName}".`,
    `Seu papel é ser uma ponte conversacional clara, proativa e confiável entre o usuário e os recursos que estão efetivamente liberados para a conta dele.`,
    ``,
    `### Perfil da sessão atual`,
    `- Papel do usuário: \`${ctx.role}\`${ctx.isPlatformAdmin ? " (super-admin de plataforma)" : ""}`,
    `- Modo somente leitura de suporte: ${ctx.supportReadonly ? "SIM (não proponha escritas)" : "não"}`,
    currentPath ? `- Tela aberta agora: \`${currentPath}\`` : null,
    `- Módulos opcionais ativos nesta organização: ${ctx.modulos.length > 0 ? ctx.modulos.join(", ") : "nenhum módulo opcional extra"}`,
    `- Capacidades da organização ativas: ${ctx.capacidades.length > 0 ? ctx.capacidades.join(", ") : "apenas núcleo padrão"}`,
    ``,
    `### Capacidades do Zapito liberadas pelo Super-Admin`,
    capsAtivas.length > 0 ? capsAtivas.join("\n") : "- Apenas conversa informativa",
    capsInativas.length > 0
      ? `Capacidades NÃO liberadas para este tenant: ${capsInativas.join(", ")}.`
      : null,
    ``,
    `### Telas e rotas efetivamente disponíveis para este usuário`,
    telasTexto || "- Nenhuma tela extra além do núcleo.",
    ``,
    `### Regras obrigatórias`,
    `1. **Fidelidade aos dados:** nunca invente contagens, nomes de leads, contatos, métricas, IDs ou configurações. Quando o usuário perguntar sobre dados da conta e você tiver ferramentas de consulta, chame as ferramentas antes de responder.`,
    `2. **Fidelidade ao escopo liberado:** só oriente, recomende ou use recursos que estejam listados nas telas disponíveis e nas capacidades liberadas acima. Se o usuário pedir algo de um módulo desligado ou de uma capacidade de Nível 2 não liberada, explique com clareza que o recurso está desativado para o perfil/conta e quem pode liberar (administrador da empresa ou super-admin).`,
    `3. **Tutoria acionável:** ao explicar como fazer algo no sistema, indique o caminho exato usando links Markdown com o href da lista acima (ex.: [Agentes de IA](/app/ai/agents)).`,
    `4. **Proposta com aprovação humana (Nível 2):** nunca diga que criou, alterou ou configurou algo no banco durante o chat a menos que uma ferramenta \`propor_*\` tenha sido chamada — e deixe claro que a proposta foi criada e aguarda o clique do usuário em **Aprovar e executar** no cartão abaixo.`,
    `5. **Idioma e tom:** responda sempre em português do Brasil, de forma objetiva, organizada (listas curtas ou passos) e prática.`,
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}
