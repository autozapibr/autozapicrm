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
import { posicaoDeEntradaNaEtapa } from "@/lib/kanban/entrada-na-etapa";
import { emitLeadActivity, stageChangeReason } from "@/lib/leads/activity-emitter";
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
  | "melhorar_prompt_agente"
  | "criar_faq_conhecimento"
  | "criar_regra_automacao"
  | "criar_template_mensagem"
  | "criar_lead"
  | "mover_lead_etapa"
  | "adicionar_nota_lead"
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

const criarLeadSchema = z.object({
  title: z.string().trim().min(1).max(120).describe("Título do negócio/lead"),
  pipeline_id: z.string().uuid().optional().describe("ID do funil (opcional: usa o padrão ativo)"),
  stage_id: z.string().uuid().optional().describe("ID da etapa (opcional: usa a 1ª etapa aberta)"),
  value_cents: z.number().int().min(0).max(1_000_000_000).optional(),
  notes: z.string().trim().max(1000).optional().describe("Nota inicial opcional"),
});

const moverLeadEtapaSchema = z.object({
  lead_id: z.string().uuid().describe("ID do lead"),
  stage_id: z.string().uuid().describe("ID da etapa de destino no mesmo funil"),
  reason: z.string().trim().max(280).optional(),
});

const adicionarNotaLeadSchema = z.object({
  lead_id: z.string().uuid().describe("ID do lead"),
  note: z.string().trim().min(2).max(2000).describe("Texto da anotação na timeline do negócio"),
});

const melhorarPromptAgenteSchema = z.object({
  agent_id: z.string().uuid().describe("ID do agente de IA existente"),
  system_prompt: z.string().trim().min(20).max(8000).describe("Novo prompt sugerido"),
  previous_prompt: z
    .string()
    .max(8000)
    .optional()
    .describe("Opcional: trecho do prompt anterior para exibir comparativo Antes x Depois"),
  change_summary: z.string().trim().min(5).max(280).describe("Resumo das melhorias propostas"),
});

const criarFaqConhecimentoSchema = z.object({
  name: z.string().trim().min(2).max(120).describe("Nome do material de FAQ"),
  items: z
    .array(
      z.object({
        question: z.string().trim().min(2).max(500),
        answer: z.string().trim().min(2).max(2000),
      }),
    )
    .min(1)
    .max(20),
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

  melhorar_prompt_agente: {
    actionType: "melhorar_prompt_agente",
    toolName: "propor_melhorar_prompt_agente",
    description:
      "Propõe uma nova versão em RASCUNHO do prompt de um agente de IA existente (nunca altera a versão publicada). Exige aprovação do usuário.",
    requiredCapability: "criar_agentes",
    minRole: "manager",
    schema: melhorarPromptAgenteSchema,
    summarize: (input: z.infer<typeof melhorarPromptAgenteSchema>) => ({
      title: "Propor melhoria no prompt do agente",
      summary: `${input.change_summary} (salva como nova versão rascunho para revisão segura).`,
    }),
    execute: async (db, ctx, input: z.infer<typeof melhorarPromptAgenteSchema>, requestId) => {
      const { data: agente, error: agErr } = await db
        .from("ai_agents")
        .select("id, name, model, archived_at")
        .eq("id", input.agent_id)
        .eq("organization_id", ctx.orgId)
        .maybeSingle();

      if (agErr || !agente || (agente as { archived_at?: string | null }).archived_at) {
        throw new Error("Agente de IA não encontrado ou arquivado nesta organização.");
      }

      const { data: ultima } = await db
        .from("ai_agent_versions")
        .select("version_number, provider, model")
        .eq("organization_id", ctx.orgId)
        .eq("agent_id", input.agent_id)
        .order("version_number", { ascending: false })
        .limit(1)
        .maybeSingle();

      const ultimaTyped = ultima as {
        version_number?: number;
        provider?: string;
        model?: string;
      } | null;

      const nextVersion = (ultimaTyped?.version_number ?? 0) + 1;
      const fallbackModel = (agente as { model?: string | null }).model || "anthropic/claude-sonnet-4-6";
      const [provPart, ...modParts] = fallbackModel.split("/");
      const provider = ultimaTyped?.provider || (modParts.length > 0 ? provPart : "anthropic");
      const model =
        ultimaTyped?.model || (modParts.length > 0 ? modParts.join("/") : fallbackModel);

      const { data: criada, error: insErr } = await db
        .from("ai_agent_versions")
        .insert({
          organization_id: ctx.orgId,
          agent_id: input.agent_id,
          version_number: nextVersion,
          status: "draft",
          provider,
          model,
          system_prompt: input.system_prompt,
          created_by: ctx.userId,
        })
        .select("id")
        .single();

      if (insErr || !criada) {
        throw new Error(insErr?.message ?? "Falha ao salvar rascunho do prompt.");
      }

      void audit({
        action: "ai_agent.version_created",
        actorUserId: ctx.userId,
        organizationId: ctx.orgId,
        resourceType: "ai_agent",
        resourceId: input.agent_id,
        requestId,
        bypassedRls: true,
        metadata: { version_number: nextVersion, change_summary: input.change_summary, via: "zapito" },
      });

      return {
        resource_type: "ai_agent",
        resource_id: input.agent_id,
        resource_url: `/app/ai/agents/${input.agent_id}`,
        detail: { version_number: nextVersion, status: "draft" },
      };
    },
  },

  criar_faq_conhecimento: {
    actionType: "criar_faq_conhecimento",
    toolName: "propor_criar_faq_conhecimento",
    description:
      "Propõe criar um material de Perguntas e Respostas (FAQ) na Base de Conhecimento da organização. Exige aprovação do usuário.",
    requiredCapability: "criar_agentes",
    minRole: "manager",
    schema: criarFaqConhecimentoSchema,
    summarize: (input: z.infer<typeof criarFaqConhecimentoSchema>) => ({
      title: `Criar FAQ "${input.name}"`,
      summary: `Adiciona material de conhecimento "${input.name}" com ${input.items.length} pergunta(s) e resposta(s).`,
    }),
    execute: async (db, ctx, input: z.infer<typeof criarFaqConhecimentoSchema>, requestId) => {
      const { data: ks, error: ksErr } = await db
        .from("ai_knowledge_sources")
        .insert({
          organization_id: ctx.orgId,
          agent_id: null,
          source_type: "faq",
          name: input.name,
          status: "ready",
          is_active: true,
          source_metadata: { origem: "zapito" },
          ingested_at: new Date().toISOString(),
        })
        .select("id")
        .single();

      if (ksErr || !ks) {
        if (ksErr?.code === "23505") {
          throw new Error(`Já existe um material chamado "${input.name}". Escolha outro nome.`);
        }
        throw new Error(ksErr?.message ?? "Falha ao criar material de conhecimento.");
      }

      const ksId = (ks as { id: string }).id;
      const rows = input.items.map((item, idx) => ({
        organization_id: ctx.orgId,
        knowledge_source_id: ksId,
        question: item.question,
        answer: item.answer,
        tags: [],
        locale: "pt-BR",
        position: idx,
      }));

      const { error: itemsErr } = await db.from("ai_faq_items").insert(rows);
      if (itemsErr) {
        await db
          .from("ai_knowledge_sources")
          .delete()
          .eq("organization_id", ctx.orgId)
          .eq("id", ksId);
        throw new Error(itemsErr.message);
      }

      await db.rpc("emit_event" as never, {
        p_event_type: "knowledge_source.updated",
        p_entity_kind: "ai_knowledge_source",
        p_entity_id: ksId,
        p_payload: { knowledge_source_id: ksId, source_type: "faq" },
        p_organization_id: ctx.orgId,
      } as never);

      void audit({
        action: "ai.knowledge_source_created",
        actorUserId: ctx.userId,
        organizationId: ctx.orgId,
        resourceType: "ai_knowledge_source",
        resourceId: ksId,
        requestId,
        bypassedRls: true,
        metadata: { name: input.name, items_count: rows.length, via: "zapito" },
      });

      return {
        resource_type: "ai_knowledge_source",
        resource_id: ksId,
        resource_url: `/app/ai/knowledge`,
        detail: { name: input.name, items_count: rows.length },
      };
    },
  },

  criar_lead: {
    actionType: "criar_lead",
    toolName: "propor_criar_lead",
    description:
      "Propõe a criação de um novo lead/negócio no funil da organização. Exige aprovação do usuário.",
    requiredCapability: "operar_crm",
    minRole: "agent",
    schema: criarLeadSchema,
    summarize: (input: z.infer<typeof criarLeadSchema>) => ({
      title: `Criar negócio "${input.title}"`,
      summary:
        typeof input.value_cents === "number" && input.value_cents > 0
          ? `Cria o negócio "${input.title}" no valor de R$ ${(input.value_cents / 100).toFixed(2)}.`
          : `Cria o negócio "${input.title}" no funil selecionado.`,
    }),
    execute: async (db, ctx, input: z.infer<typeof criarLeadSchema>, requestId) => {
      let pipelineId = input.pipeline_id ?? null;
      let stageId = input.stage_id ?? null;

      if (stageId) {
        const { data: stageRow } = await db
          .from("crm_stages")
          .select("id, pipeline_id")
          .eq("id", stageId)
          .eq("organization_id", ctx.orgId)
          .maybeSingle();
        if (!stageRow) throw new Error("Etapa informada não encontrada na organização.");
        pipelineId = (stageRow as { pipeline_id: string }).pipeline_id;
      }

      if (!pipelineId) {
        const { data: defaultFunil } = await db
          .from("crm_pipelines")
          .select("id")
          .eq("organization_id", ctx.orgId)
          .eq("is_archived", false)
          .order("is_default", { ascending: false })
          .order("position", { ascending: true })
          .limit(1)
          .maybeSingle();
        if (!defaultFunil) throw new Error("Nenhum funil ativo encontrado na organização.");
        pipelineId = (defaultFunil as { id: string }).id;
      }

      if (!stageId) {
        const { data: firstStage } = await db
          .from("crm_stages")
          .select("id")
          .eq("organization_id", ctx.orgId)
          .eq("pipeline_id", pipelineId)
          .order("position", { ascending: true })
          .limit(1)
          .maybeSingle();
        if (!firstStage) throw new Error("O funil selecionado não possui etapas.");
        stageId = (firstStage as { id: string }).id;
      }

      const { data: primeiroCard } = await db
        .from("crm_leads")
        .select("position_in_stage")
        .eq("organization_id", ctx.orgId)
        .eq("stage_id", stageId)
        .order("position_in_stage", { ascending: true })
        .limit(1)
        .maybeSingle();

      const pos = posicaoDeEntradaNaEtapa(
        (primeiroCard as { position_in_stage?: number } | null)?.position_in_stage ?? null,
      );

      const { data: criado, error: insErr } = await db
        .from("crm_leads")
        .insert({
          organization_id: ctx.orgId,
          pipeline_id: pipelineId,
          stage_id: stageId,
          title: input.title,
          status: "open",
          value_cents: input.value_cents ?? 0,
          owner_user_id: ctx.userId,
          position_in_stage: pos,
        })
        .select("id, title")
        .single();

      if (insErr || !criado) {
        throw new Error(insErr?.message ?? "Falha ao criar negócio.");
      }

      const leadId = (criado as { id: string }).id;

      await emitLeadActivity(db, {
        organizationId: ctx.orgId,
        leadId,
        type: "lead_created",
        sourceModule: "zapito",
        sourceId: leadId,
        actor: { type: "user", id: ctx.userId },
        reason: `Negócio "${input.title}" criado via Zapito`,
      });

      if (input.notes) {
        await emitLeadActivity(db, {
          organizationId: ctx.orgId,
          leadId,
          type: "note",
          sourceModule: "zapito",
          sourceId: leadId,
          actor: { type: "user", id: ctx.userId },
          reason: input.notes,
        });
      }

      void audit({
        action: "lead.created",
        actorUserId: ctx.userId,
        organizationId: ctx.orgId,
        resourceType: "crm_lead",
        resourceId: leadId,
        requestId,
        bypassedRls: true,
        metadata: { title: input.title, pipeline_id: pipelineId, stage_id: stageId, via: "zapito" },
      });

      return {
        resource_type: "crm_lead",
        resource_id: leadId,
        resource_url: `/app/leads/${leadId}`,
        detail: { title: input.title, pipeline_id: pipelineId, stage_id: stageId },
      };
    },
  },

  mover_lead_etapa: {
    actionType: "mover_lead_etapa",
    toolName: "propor_mover_lead_etapa",
    description:
      "Propõe mover um negócio para outra etapa dentro do mesmo funil. Exige aprovação do usuário.",
    requiredCapability: "operar_crm",
    minRole: "agent",
    schema: moverLeadEtapaSchema,
    summarize: (input: z.infer<typeof moverLeadEtapaSchema>) => ({
      title: "Mover negócio de etapa",
      summary: input.reason
        ? `Move o negócio para a etapa selecionada. Motivo: ${input.reason}`
        : "Move o negócio selecionado para a nova etapa do funil.",
    }),
    execute: async (db, ctx, input: z.infer<typeof moverLeadEtapaSchema>, requestId) => {
      const [{ data: lead }, { data: targetStage }] = await Promise.all([
        db
          .from("crm_leads")
          .select("id, pipeline_id, stage_id, contact_id")
          .eq("id", input.lead_id)
          .eq("organization_id", ctx.orgId)
          .maybeSingle(),
        db
          .from("crm_stages")
          .select("id, name, pipeline_id")
          .eq("id", input.stage_id)
          .eq("organization_id", ctx.orgId)
          .maybeSingle(),
      ]);

      if (!lead) throw new Error("Negócio não encontrado nesta organização.");
      if (!targetStage) throw new Error("Etapa de destino não encontrada nesta organização.");

      const leadTyped = lead as {
        id: string;
        pipeline_id: string;
        stage_id: string;
        contact_id: string | null;
      };
      const targetTyped = targetStage as { id: string; name: string; pipeline_id: string };

      if (leadTyped.pipeline_id !== targetTyped.pipeline_id) {
        throw new Error("A etapa de destino precisa pertencer ao mesmo funil do negócio.");
      }

      if (leadTyped.stage_id === targetTyped.id) {
        return {
          resource_type: "crm_lead",
          resource_id: leadTyped.id,
          resource_url: `/app/leads/${leadTyped.id}`,
          detail: { stage_id: targetTyped.id, unchanged: true },
        };
      }

      const { data: oldStage } = await db
        .from("crm_stages")
        .select("name")
        .eq("id", leadTyped.stage_id)
        .eq("organization_id", ctx.orgId)
        .maybeSingle();

      const { data: primeiroCard } = await db
        .from("crm_leads")
        .select("position_in_stage")
        .eq("organization_id", ctx.orgId)
        .eq("stage_id", targetTyped.id)
        .order("position_in_stage", { ascending: true })
        .limit(1)
        .maybeSingle();

      const pos = posicaoDeEntradaNaEtapa(
        (primeiroCard as { position_in_stage?: number } | null)?.position_in_stage ?? null,
      );

      const { error: updErr } = await db
        .from("crm_leads")
        .update({ stage_id: targetTyped.id, position_in_stage: pos })
        .eq("id", leadTyped.id)
        .eq("organization_id", ctx.orgId);

      if (updErr) throw new Error(updErr.message);

      const oldStageName = (oldStage as { name?: string } | null)?.name ?? null;
      await emitLeadActivity(db, {
        organizationId: ctx.orgId,
        leadId: leadTyped.id,
        contactId: leadTyped.contact_id,
        type: "stage_changed",
        sourceModule: "zapito",
        sourceId: leadTyped.id,
        actor: { type: "user", id: ctx.userId },
        reason: input.reason?.trim() || stageChangeReason(oldStageName, targetTyped.name),
      });

      void audit({
        action: "lead.moved",
        actorUserId: ctx.userId,
        organizationId: ctx.orgId,
        resourceType: "crm_lead",
        resourceId: leadTyped.id,
        requestId,
        bypassedRls: true,
        metadata: { from_stage_id: leadTyped.stage_id, to_stage_id: targetTyped.id, via: "zapito" },
      });

      return {
        resource_type: "crm_lead",
        resource_id: leadTyped.id,
        resource_url: `/app/leads/${leadTyped.id}`,
        detail: { stage_id: targetTyped.id, stage_name: targetTyped.name },
      };
    },
  },

  adicionar_nota_lead: {
    actionType: "adicionar_nota_lead",
    toolName: "propor_adicionar_nota_lead",
    description:
      "Propõe registrar uma anotação interna na timeline de um negócio existente. Exige aprovação do usuário.",
    requiredCapability: "operar_crm",
    minRole: "agent",
    schema: adicionarNotaLeadSchema,
    summarize: (input: z.infer<typeof adicionarNotaLeadSchema>) => ({
      title: "Adicionar anotação ao negócio",
      summary:
        input.note.length > 120 ? `${input.note.slice(0, 117)}…` : input.note,
    }),
    execute: async (db, ctx, input: z.infer<typeof adicionarNotaLeadSchema>, requestId) => {
      const { data: lead } = await db
        .from("crm_leads")
        .select("id, contact_id")
        .eq("id", input.lead_id)
        .eq("organization_id", ctx.orgId)
        .maybeSingle();

      if (!lead) throw new Error("Negócio não encontrado nesta organização.");
      const leadTyped = lead as { id: string; contact_id: string | null };

      const emitted = await emitLeadActivity(db, {
        organizationId: ctx.orgId,
        leadId: leadTyped.id,
        contactId: leadTyped.contact_id,
        type: "note",
        sourceModule: "zapito",
        sourceId: leadTyped.id,
        actor: { type: "user", id: ctx.userId },
        reason: input.note,
      });

      if (!emitted.ok) {
        throw new Error(emitted.error ?? "Falha ao registrar anotação.");
      }

      void audit({
        action: "lead.updated",
        actorUserId: ctx.userId,
        organizationId: ctx.orgId,
        resourceType: "crm_lead",
        resourceId: leadTyped.id,
        requestId,
        bypassedRls: true,
        metadata: { kind: "note", via: "zapito" },
      });

      return {
        resource_type: "crm_lead",
        resource_id: leadTyped.id,
        resource_url: `/app/leads/${leadTyped.id}`,
        detail: { note_added: true },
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

const pacoteNichoSchema = z.object({
  nicho: z
    .string()
    .trim()
    .min(2)
    .max(80)
    .describe("Segmento/nicho do negócio (ex.: clínica odontológica, imobiliária)"),
  funil: criarFunilSchema.optional().describe("Opcional: novo funil sugerido para o nicho"),
  agente: criarAgenteRascunhoSchema.optional().describe("Opcional: agente de IA em rascunho para o nicho"),
  templates: z
    .array(criarTemplateSchema)
    .max(3)
    .optional()
    .describe("Opcional: até 3 modelos de mensagem rápida para o nicho"),
});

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

  const podeMontarPacote =
    roleAtLeast(ctx.role, "manager") &&
    (ctx.zapitoConfig.capabilities.criar_funis ||
      ctx.zapitoConfig.capabilities.criar_agentes ||
      ctx.zapitoConfig.capabilities.criar_campanhas);

  if (podeMontarPacote) {
    tools.propor_pacote_nicho = tool({
      description:
        "Monta um pacote inicial completo de operação por nicho em um único pedido (funil, agente em rascunho e/ou modelos de mensagem), gerando propostas individuais para aprovação humana apenas do que estiver liberado para a organização.",
      inputSchema: pacoteNichoSchema,
      execute: async (rawInput) => {
        const parsed = pacoteNichoSchema.parse(rawInput);
        const itensSolicitados: Array<{
          actionType: ZapitoActionType;
          payload: Record<string, unknown>;
        }> = [];

        if (parsed.funil) {
          itensSolicitados.push({ actionType: "criar_funil", payload: parsed.funil });
        }
        if (parsed.agente) {
          itensSolicitados.push({ actionType: "criar_agente_rascunho", payload: parsed.agente });
        }
        if (parsed.templates) {
          for (const tpl of parsed.templates) {
            itensSolicitados.push({ actionType: "criar_template_mensagem", payload: tpl });
          }
        }

        const propostasCriadas: Array<{ id: string; title: string; action_type: ZapitoActionType }> =
          [];
        const ignorados: string[] = [];

        for (const item of itensSolicitados) {
          if (!podeProporAcaoZapito(ctx, item.actionType)) {
            ignorados.push(item.actionType);
            continue;
          }
          const def = DEFINICOES_PROPOSTA[item.actionType];
          const validated = def.schema.parse(item.payload);
          const { title, summary } = def.summarize(validated);
          const created = await onProposalCreated({
            actionType: item.actionType,
            title,
            summary: `[Nicho: ${parsed.nicho}] ${summary}`,
            payloadJson: validated as Record<string, unknown>,
          });
          if (created) {
            propostasCriadas.push({
              id: created.id,
              title: created.title,
              action_type: item.actionType,
            });
          }
        }

        return {
          status: propostasCriadas.length > 0 ? "pending_approval" : "nothing_created",
          nicho: parsed.nicho,
          proposals_created: propostasCriadas,
          ignored_capabilities: Array.from(new Set(ignorados)),
          mensagem:
            propostasCriadas.length > 0
              ? `${propostasCriadas.length} proposta(s) gerada(s) para aprovação do usuário.`
              : "Nenhuma proposta pôde ser criada com as capacidades liberadas atualmente.",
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
