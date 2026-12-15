/**
 * Sistema de Propostas (Nível 2) do Assistente Zapito.
 *
 * Nenhuma mutação de CRM/IA/Automação acontece direto na conversa:
 *  1. Quando o super-admin libera a capacidade correspondente ao tenant e o usuário
 *     tem papel suficiente, o Zapito expõe `propor_*` que grava um rascunho em
 *     `zapito_action_proposals` (`status = 'pending'`).
 *  2. O usuário revisa na tela e clica em "Aprovar e executar".
 *  3. `aprovarEExecutarProposta` revalida organização, usuário, suporte, capacidade do
 *     Zapito, papel RBAC, expiração e executa via serviços/regras canônicas + `audit()`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { tool, type ToolSet } from "ai";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { roleAtLeast, type Role } from "@/lib/auth/types";
import { criarEtapa } from "@/lib/leads/stage-operations";
import {
  ETAPAS_INICIAIS,
  posicaoEntre,
  slugDeFunil,
  validarNomeDeFunil,
  type FunilEditavel,
} from "@/lib/pipelines/pipeline-editing";
import { createAutomationRuleSchema } from "@/lib/schemas/webhooks";
import { createAdminClient } from "@/lib/supabase/admin";
import { posicaoEntre as posicaoEntreTemplates } from "@/lib/templates/ordem";

import type { ZapitoCapacidade } from "./config";
import type { ContextoZapito } from "./contexto";
import {
  buscarPropostaZapito,
  type ZapitoProposalRow,
} from "./persistencia";

export type ZapitoActionType =
  | "criar_funil"
  | "criar_etapa"
  | "criar_agente_rascunho"
  | "criar_regra_automacao"
  | "criar_template_mensagem"
  | "salvar_memoria_org";

interface ExecucaoResultado {
  resource_type: string;
  resource_id: string;
  resource_url: string;
  detail: Record<string, unknown>;
}

interface DefinicaoProposta<T extends z.ZodTypeAny> {
  actionType: ZapitoActionType;
  toolName: string;
  description: string;
  requiredCapability: ZapitoCapacidade;
  minRole: Role;
  schema: T;
  summarize: (input: z.infer<T>) => { title: string; summary: string };
  execute: (
    db: SupabaseClient,
    ctx: ContextoZapito,
    input: z.infer<T>,
    requestId: string,
  ) => Promise<ExecucaoResultado>;
}

const criarFunilSchema = z.object({
  name: z.string().trim().min(1).max(80).describe("Nome do novo funil"),
  description: z.string().trim().max(280).optional().describe("Descrição opcional do funil"),
});

const criarEtapaSchema = z.object({
  pipeline_id: z.string().uuid().describe("ID do funil existente onde a etapa será criada"),
  name: z.string().trim().min(1).max(80).describe("Nome da nova etapa"),
});

const criarAgenteRascunhoSchema = z.object({
  name: z.string().trim().min(2).max(80).describe("Nome do agente de IA"),
  description: z.string().trim().max(280).optional(),
  system_prompt: z
    .string()
    .trim()
    .min(20)
    .max(8000)
    .describe("Prompt base do agente com tom, regras e objetivo"),
  model: z
    .string()
    .trim()
    .min(3)
    .max(120)
    .optional()
    .default("anthropic/claude-sonnet-4-6")
    .describe("Identificador provedor/modelo"),
});

const criarRegraAutomacaoSchema = z.object({
  name: z.string().trim().min(1).max(120),
  trigger_event: z.string().trim().min(1).max(80),
  actions: z
    .array(z.record(z.string(), z.unknown()))
    .min(1)
    .max(5)
    .describe("Lista de ações no formato aceito pelo motor de automação"),
});

const criarTemplateSchema = z.object({
  title: z.string().trim().min(1).max(80),
  body: z.string().trim().min(1).max(4096),
  shortcut: z.string().trim().min(1).max(40).optional(),
  shared: z.boolean().optional().default(true),
});

const salvarMemoriaSchema = z.object({
  titulo: z.string().trim().min(3).max(200),
  corpo: z.string().trim().min(10).max(4000),
  valido_ate: z.string().date().optional(),
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const DEFINICOES_PROPOSTA: Record<ZapitoActionType, DefinicaoProposta<any>> = {
  criar_funil: {
    actionType: "criar_funil",
    toolName: "propor_criar_funil",
    description:
      "Propõe a criação de um novo funil de vendas no Kanban com etapas iniciais. Não cria imediatamente: gera uma proposta para o usuário aprovar.",
    requiredCapability: "criar_funis",
    minRole: "manager",
    schema: criarFunilSchema,
    summarize: (input: z.infer<typeof criarFunilSchema>) => ({
      title: `Criar funil "${input.name}"`,
      summary: input.description
        ? `Cria o funil "${input.name}" com etapas iniciais padrão. Descrição: ${input.description}`
        : `Cria o funil "${input.name}" com etapas iniciais padrão.`,
    }),
    execute: async (db, ctx, input: z.infer<typeof criarFunilSchema>, requestId) => {
      const { data: existentes, error: listErr } = await db
        .from("crm_pipelines")
        .select("id, name, slug, position, is_archived")
        .eq("organization_id", ctx.orgId)
        .order("position", { ascending: true });
      if (listErr) throw new Error(listErr.message);

      const funis = (existentes ?? []) as FunilEditavel[];
      const veredito = validarNomeDeFunil(input.name, funis, null);
      if (!veredito.ok) throw new Error(veredito.erro);

      const slug = slugDeFunil(input.name, funis.map((f) => f.slug));
      const row = {
        organization_id: ctx.orgId,
        name: input.name,
        description: input.description ?? null,
        slug,
        position: posicaoEntre(funis[funis.length - 1]?.position ?? null, null),
        is_default: funis.filter((f) => !f.is_archived).length === 0,
      };

      const { data: criado, error: insErr } = await db
        .from("crm_pipelines")
        .insert(row)
        .select("id")
        .single();
      if (insErr || !criado) throw new Error(insErr?.message ?? "Falha ao criar funil.");

      const pipelineId = (criado as { id: string }).id;
      const etapas = ETAPAS_INICIAIS.map((etapa, i) => ({
        organization_id: ctx.orgId,
        pipeline_id: pipelineId,
        name: etapa.name,
        slug: etapa.slug,
        position: (i + 1) * 1000,
        is_won: etapa.is_won,
        is_lost: etapa.is_lost,
      }));

      const { error: etapasErr } = await db.from("crm_stages").insert(etapas);
      if (etapasErr) {
        await db.from("crm_pipelines").delete().eq("id", pipelineId).eq("organization_id", ctx.orgId);
        throw new Error(`Falha ao criar etapas iniciais: ${etapasErr.message}`);
      }

      void audit({
        action: "pipeline.created",
        actorUserId: ctx.userId,
        organizationId: ctx.orgId,
        resourceType: "crm_pipeline",
        resourceId: pipelineId,
        requestId,
        bypassedRls: true,
        metadata: { name: input.name, via: "zapito" },
      });

      return {
        resource_type: "crm_pipeline",
        resource_id: pipelineId,
        resource_url: `/app/kanban?pipeline=${pipelineId}`,
        detail: { name: input.name, slug },
      };
    },
  },

  criar_etapa: {
    actionType: "criar_etapa",
    toolName: "propor_criar_etapa",
    description:
      "Propõe a criação de uma nova etapa em um funil existente. Aguarda aprovação do usuário antes de gravar.",
    requiredCapability: "criar_funis",
    minRole: "manager",
    schema: criarEtapaSchema,
    summarize: (input: z.infer<typeof criarEtapaSchema>) => ({
      title: `Adicionar etapa "${input.name}"`,
      summary: `Adiciona a etapa "${input.name}" ao final do funil selecionado.`,
    }),
    execute: async (db, ctx, input: z.infer<typeof criarEtapaSchema>, requestId) => {
      const etapa = await criarEtapa(
        {
          supabase: db,
          organizationId: ctx.orgId,
          actor: { type: "user", id: ctx.userId },
          requestId,
        },
        {
          pipelineId: input.pipeline_id,
          nome: input.name,
        },
      );
      return {
        resource_type: "crm_stage",
        resource_id: etapa.stageId,
        resource_url: `/app/kanban?pipeline=${input.pipeline_id}`,
        detail: { name: input.name, pipeline_id: input.pipeline_id },
      };
    },
  },

  criar_agente_rascunho: {
    actionType: "criar_agente_rascunho",
    toolName: "propor_criar_agente_rascunho",
    description:
      "Propõe a criação de um rascunho inicial de agente de IA (v1 draft, não publicado automaticamente). Exige aprovação do usuário.",
    requiredCapability: "criar_agentes",
    minRole: "manager",
    schema: criarAgenteRascunhoSchema,
    summarize: (input: z.infer<typeof criarAgenteRascunhoSchema>) => ({
      title: `Criar rascunho de agente "${input.name}"`,
      summary: `Cria o agente "${input.name}" em modo rascunho (não publicado) para você revisar e publicar em IA › Agentes.`,
    }),
    execute: async (db, ctx, input: z.infer<typeof criarAgenteRascunhoSchema>, requestId) => {
      const { data: agente, error: agErr } = await db
        .from("ai_agents")
        .insert({
          organization_id: ctx.orgId,
          name: input.name,
          description: input.description ?? null,
          model: input.model,
          system_prompt: input.system_prompt,
          kind: "mcp_agent",
          priority: 100,
          is_active: true,
          is_default: false,
          created_by: ctx.userId,
        })
        .select("id, name")
        .single();

      if (agErr || !agente) throw new Error(agErr?.message ?? "Falha ao criar agente.");
      const agentId = (agente as { id: string }).id;

      const [providerPart, ...modelParts] = input.model.split("/");
      const provider = modelParts.length > 0 ? providerPart : "anthropic";
      const modelName = modelParts.length > 0 ? modelParts.join("/") : input.model;

      const { error: verErr } = await db.from("ai_agent_versions").insert({
        organization_id: ctx.orgId,
        agent_id: agentId,
        version_number: 1,
        status: "draft",
        provider,
        model: modelName,
        system_prompt: input.system_prompt,
        created_by: ctx.userId,
      });

      if (verErr) {
        await db
          .from("ai_agents")
          .update({ archived_at: new Date().toISOString() })
          .eq("id", agentId)
          .eq("organization_id", ctx.orgId);
        throw new Error(`Falha ao criar versão rascunho: ${verErr.message}`);
      }

      void audit({
        action: "ai_agent.created",
        actorUserId: ctx.userId,
        organizationId: ctx.orgId,
        resourceType: "ai_agent",
        resourceId: agentId,
        requestId,
        bypassedRls: true,
        metadata: { name: input.name, via: "zapito", draft: true },
      });

      return {
        resource_type: "ai_agent",
        resource_id: agentId,
        resource_url: `/app/ai/agents/${agentId}`,
        detail: { name: input.name, status: "draft" },
      };
    },
  },

  criar_regra_automacao: {
    actionType: "criar_regra_automacao",
    toolName: "propor_criar_regra_automacao",
    description:
      "Propõe uma regra de automação/fluxo (nasce pausada para segurança). Exige aprovação explícita do usuário.",
    requiredCapability: "criar_fluxos",
    minRole: "manager",
    schema: criarRegraAutomacaoSchema,
    summarize: (input: z.infer<typeof criarRegraAutomacaoSchema>) => ({
      title: `Criar automação "${input.name}"`,
      summary: `Cria a regra "${input.name}" (gatilho: ${input.trigger_event}) inicialmente pausada para revisão segura.`,
    }),
    execute: async (db, ctx, input: z.infer<typeof criarRegraAutomacaoSchema>, requestId) => {
      const parsed = createAutomationRuleSchema.safeParse({
        name: input.name,
        trigger_event: input.trigger_event,
        actions: input.actions,
      });
      if (!parsed.success) {
        throw new Error("A estrutura da regra de automação é inválida para o motor.");
      }

      const { data: created, error } = await db
        .from("automation_rules")
        .insert({
          organization_id: ctx.orgId,
          created_by_user_id: ctx.userId,
          name: parsed.data.name,
          trigger_event: parsed.data.trigger_event,
          conditions: parsed.data.conditions,
          actions: parsed.data.actions,
          trigger_config: parsed.data.trigger_config ?? {},
          is_active: false,
        })
        .select("id, name")
        .single();

      if (error || !created) throw new Error(error?.message ?? "Falha ao criar regra.");
      const ruleId = (created as { id: string }).id;

      void audit({
        action: "automation.rule_created",
        actorUserId: ctx.userId,
        organizationId: ctx.orgId,
        resourceType: "automation_rule",
        resourceId: ruleId,
        requestId,
        bypassedRls: true,
        metadata: { name: parsed.data.name, trigger_event: parsed.data.trigger_event, via: "zapito" },
      });

      return {
        resource_type: "automation_rule",
        resource_id: ruleId,
        resource_url: `/app/webhooks`,
        detail: { name: parsed.data.name, is_active: false },
      };
    },
  },

  criar_template_mensagem: {
    actionType: "criar_template_mensagem",
    toolName: "propor_criar_template_mensagem",
    description:
      "Propõe a criação de um modelo de resposta pronta / mensagem de campanha. Exige aprovação do usuário.",
    requiredCapability: "criar_campanhas",
    minRole: "manager",
    schema: criarTemplateSchema,
    summarize: (input: z.infer<typeof criarTemplateSchema>) => ({
      title: `Criar modelo "${input.title}"`,
      summary: `Salva o modelo de mensagem "${input.title}" (${input.shared ? "compartilhado com a equipe" : "pessoal"}).`,
    }),
    execute: async (db, ctx, input: z.infer<typeof criarTemplateSchema>, requestId) => {
      const { data: primeira } = await db
        .from("message_templates")
        .select("ordem")
        .eq("organization_id", ctx.orgId)
        .order("ordem", { ascending: true })
        .limit(1)
        .maybeSingle();

      const ordem = posicaoEntreTemplates(null, (primeira as { ordem?: number } | null)?.ordem ?? null);
      const { data: created, error } = await db
        .from("message_templates")
        .insert({
          organization_id: ctx.orgId,
          owner_user_id: input.shared ? null : ctx.userId,
          title: input.title,
          body: input.body,
          shortcut: input.shortcut ?? null,
          midias: [],
          created_by_user_id: ctx.userId,
          ordem,
        })
        .select("id, title")
        .single();

      if (error || !created) throw new Error(error?.message ?? "Falha ao criar modelo.");
      const templateId = (created as { id: string }).id;

      void audit({
        action: "template.created",
        actorUserId: ctx.userId,
        organizationId: ctx.orgId,
        resourceType: "message_template",
        resourceId: templateId,
        requestId,
        bypassedRls: true,
        metadata: { title: input.title, shared: input.shared, via: "zapito" },
      });

      return {
        resource_type: "message_template",
        resource_id: templateId,
        resource_url: `/app/templates`,
        detail: { title: input.title },
      };
    },
  },

  salvar_memoria_org: {
    actionType: "salvar_memoria_org",
    toolName: "propor_salvar_memoria_org",
    description:
      "Propõe gravar uma política, regra de negócio ou anotação na memória da organização para orientar os agentes de IA.",
    requiredCapability: "operar_crm",
    minRole: "manager",
    schema: salvarMemoriaSchema,
    summarize: (input: z.infer<typeof salvarMemoriaSchema>) => ({
      title: `Registrar memória "${input.titulo}"`,
      summary: `Grava a diretriz "${input.titulo}" na memória ativa da organização.`,
    }),
    execute: async (db, ctx, input: z.infer<typeof salvarMemoriaSchema>, requestId) => {
      const { data: created, error } = await db
        .from("org_memory_entries")
        .insert({
          organization_id: ctx.orgId,
          title: input.titulo,
          body: input.corpo,
          source: "user",
          status: "active",
          valid_until: input.valido_ate ?? null,
        })
        .select("id, title")
        .single();

      if (error || !created) throw new Error(error?.message ?? "Falha ao gravar memória.");
      const memId = (created as { id: string }).id;

      return {
        resource_type: "org_memory_entry",
        resource_id: memId,
        resource_url: `/app/ai/memory`,
        detail: { title: input.titulo, requestId },
      };
    },
  },
};

export function podeProporAcaoZapito(
  ctx: ContextoZapito,
  actionType: ZapitoActionType,
): boolean {
  if (ctx.supportReadonly || !ctx.zapitoConfig.enabled) return false;
  const def = DEFINICOES_PROPOSTA[actionType];
  if (!ctx.zapitoConfig.capabilities[def.requiredCapability]) return false;
  return roleAtLeast(ctx.role, def.minRole);
}

export function criarToolsDeProposta(
  ctx: ContextoZapito,
  onProposalCreated: (proposal: {
    actionType: ZapitoActionType;
    title: string;
    summary: string;
    payloadJson: Record<string, unknown>;
  }) => Promise<ZapitoProposalRow | null>,
): ToolSet {
  if (ctx.supportReadonly || !ctx.zapitoConfig.enabled) return {};

  const tools: ToolSet = {};
  for (const def of Object.values(DEFINICOES_PROPOSTA)) {
    if (!podeProporAcaoZapito(ctx, def.actionType)) continue;

    tools[def.toolName] = tool({
      description: def.description,
      inputSchema: def.schema,
      execute: async (rawInput) => {
        const parsed = def.schema.parse(rawInput);
        const { title, summary } = def.summarize(parsed);
        const created = await onProposalCreated({
          actionType: def.actionType,
          title,
          summary,
          payloadJson: parsed as Record<string, unknown>,
        });

        if (!created) {
          return {
            status: "persistence_unavailable",
            mensagem:
              "A tabela de propostas ainda não foi aplicada neste banco; o plano foi apenas exibido na conversa.",
          };
        }

        return {
          status: "pending_approval",
          proposal_id: created.id,
          title: created.title,
          summary: created.summary,
          mensagem:
            "Proposta registrada! Aguarde o usuário clicar em 'Aprovar e executar' para aplicar a mudança.",
        };
      },
    });
  }

  return tools;
}

export type ResultadoAprovacao =
  | { ok: true; proposal: ZapitoProposalRow; resourceUrl: string }
  | { ok: false; code: string; message: string; status: number };

export async function aprovarEExecutarProposta(params: {
  ctx: ContextoZapito;
  proposalId: string;
  requestId: string;
  dbClient?: SupabaseClient;
}): Promise<ResultadoAprovacao> {
  const db = params.dbClient ?? createAdminClient();
  const { ctx, proposalId, requestId } = params;

  const proposal = await buscarPropostaZapito(db, {
    organizationId: ctx.orgId,
    userId: ctx.userId,
    proposalId,
  });

  if (!proposal) {
    return { ok: false, code: "not_found", message: "Proposta não encontrada.", status: 404 };
  }

  if (proposal.status !== "pending") {
    return {
      ok: false,
      code: "conflict",
      message: `Esta proposta já está no estado "${proposal.status}".`,
      status: 409,
    };
  }

  if (new Date(proposal.expires_at).getTime() <= Date.now()) {
    await db
      .from("zapito_action_proposals")
      .update({ status: "expired" })
      .eq("id", proposal.id)
      .eq("organization_id", ctx.orgId);
    return {
      ok: false,
      code: "conflict",
      message: "Esta proposta expirou. Peça ao Zapito para gerar uma nova.",
      status: 409,
    };
  }

  const def = DEFINICOES_PROPOSTA[proposal.action_type as ZapitoActionType];
  if (!def) {
    return {
      ok: false,
      code: "invalid_request",
      message: "Tipo de proposta desconhecido.",
      status: 400,
    };
  }

  if (!podeProporAcaoZapito(ctx, def.actionType)) {
    return {
      ok: false,
      code: "forbidden",
      message: "Esta capacidade do Zapito não está liberada para o seu perfil ou organização.",
      status: 403,
    };
  }

  const parsedPayload = def.schema.safeParse(proposal.payload_json);
  if (!parsedPayload.success) {
    return {
      ok: false,
      code: "validation_failed",
      message: "Os parâmetros desta proposta são inválidos.",
      status: 422,
    };
  }

  const nowIso = new Date().toISOString();
  const { data: claimed, error: claimErr } = await db
    .from("zapito_action_proposals")
    .update({ status: "executing", approved_at: nowIso })
    .eq("id", proposal.id)
    .eq("organization_id", ctx.orgId)
    .eq("user_id", ctx.userId)
    .eq("status", "pending")
    .select("id")
    .maybeSingle();

  if (claimErr || !claimed) {
    return {
      ok: false,
      code: "conflict",
      message: "Proposta já está em execução ou foi processada.",
      status: 409,
    };
  }

  try {
    const result = await def.execute(db, ctx, parsedPayload.data, requestId);
    const { data: updated, error: updErr } = await db
      .from("zapito_action_proposals")
      .update({
        status: "executed",
        executed_at: new Date().toISOString(),
        result_json: result,
        error_message: null,
      })
      .eq("id", proposal.id)
      .eq("organization_id", ctx.orgId)
      .select("*")
      .single();

    if (updErr || !updated) {
      throw new Error(updErr?.message ?? "Falha ao finalizar registro da proposta.");
    }

    void audit({
      action: "zapito.proposal_approved",
      actorUserId: ctx.userId,
      organizationId: ctx.orgId,
      resourceType: result.resource_type,
      resourceId: result.resource_id,
      requestId,
      bypassedRls: true,
      metadata: {
        proposal_id: proposal.id,
        action_type: proposal.action_type,
      },
    });

    return {
      ok: true,
      proposal: updated as ZapitoProposalRow,
      resourceUrl: result.resource_url,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao executar proposta.";
    await db
      .from("zapito_action_proposals")
      .update({
        status: "failed",
        executed_at: new Date().toISOString(),
        error_message: msg,
      })
      .eq("id", proposal.id)
      .eq("organization_id", ctx.orgId);

    return {
      ok: false,
      code: "unprocessable_entity",
      message: msg,
      status: 422,
    };
  }
}
