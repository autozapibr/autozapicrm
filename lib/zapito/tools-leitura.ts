/**
 * Ferramentas Read-Only (Nível 1) do Assistente Zapito.
 *
 * Toda tool é registrada dinamicamente de acordo com:
 *  - `ctx.zapitoConfig.capabilities` (`consultas_banco`, `tutoria_ideias`)
 *  - `ctx.role` (`viewer` < `agent` < `manager` < `admin`)
 *  - `ctx.modulos` e `ctx.capacidades` ativos na organização
 *
 * Todas as consultas usam `createAdminClient()` filtrando `organization_id = ctx.orgId`
 * explicitamente — nunca recebem `organization_id` como parâmetro do modelo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { tool, type ToolSet } from "ai";
import { z } from "zod";

import { roleAtLeast } from "@/lib/auth/types";
import { createAdminClient } from "@/lib/supabase/admin";

import type { ContextoZapito } from "./contexto";

export function criarToolsDeLeitura(
  ctx: ContextoZapito,
  dbClient?: SupabaseClient,
): ToolSet {
  const db = dbClient ?? createAdminClient();
  const tools: ToolSet = {};

  if (ctx.zapitoConfig.capabilities.tutoria_ideias) {
    tools.consultar_telas_disponiveis = tool({
      description:
        "Lista as telas e menus do CRM realmente liberados para este usuário, com rota (/app/...) e descrição. Use para orientar tutoriais sem sugerir recursos desativados.",
      inputSchema: z.object({
        busca: z.string().max(80).optional().describe("Filtro opcional por palavra-chave ou grupo"),
      }),
      execute: async ({ busca }) => {
        const termo = busca?.trim().toLowerCase();
        const telas = termo
          ? ctx.telasDisponiveis.filter(
              (t) =>
                t.label.toLowerCase().includes(termo) ||
                t.description.toLowerCase().includes(termo) ||
                t.group.toLowerCase().includes(termo) ||
                t.href.toLowerCase().includes(termo),
            )
          : ctx.telasDisponiveis;

        return {
          total: telas.length,
          telas: telas.slice(0, 40),
          modulos_ativos: ctx.modulos,
          capacidades_ativas: ctx.capacidades,
        };
      },
    });
  }

  if (!ctx.zapitoConfig.capabilities.consultas_banco) {
    return tools;
  }

  tools.consultar_resumo_crm = tool({
    description:
      "Retorna um resumo agregado em tempo real do banco do cliente: quantidade de funis, negócios por status (open/won/lost), contatos, conversas abertas, agentes de IA e regras de automação.",
    inputSchema: z.object({}),
    execute: async () => {
      const [
        funisRes,
        leadsOpenRes,
        leadsWonRes,
        leadsLostRes,
        contactsRes,
        convsOpenRes,
        agentsRes,
        rulesRes,
      ] = await Promise.all([
        db
          .from("crm_pipelines")
          .select("id", { count: "exact", head: true })
          .eq("organization_id", ctx.orgId)
          .eq("is_archived", false),
        db
          .from("crm_leads")
          .select("id", { count: "exact", head: true })
          .eq("organization_id", ctx.orgId)
          .eq("status", "open"),
        db
          .from("crm_leads")
          .select("id", { count: "exact", head: true })
          .eq("organization_id", ctx.orgId)
          .eq("status", "won"),
        db
          .from("crm_leads")
          .select("id", { count: "exact", head: true })
          .eq("organization_id", ctx.orgId)
          .eq("status", "lost"),
        db
          .from("contacts")
          .select("id", { count: "exact", head: true })
          .eq("organization_id", ctx.orgId),
        db
          .from("conversations")
          .select("id", { count: "exact", head: true })
          .eq("organization_id", ctx.orgId)
          .in("status", ["open", "pending", "claimed", "ai_handling"]),
        db
          .from("ai_agents")
          .select("id", { count: "exact", head: true })
          .eq("organization_id", ctx.orgId)
          .is("archived_at", null),
        db
          .from("automation_rules")
          .select("id", { count: "exact", head: true })
          .eq("organization_id", ctx.orgId)
          .eq("is_active", true),
      ]);

      return {
        funis_ativos: funisRes.count ?? 0,
        negocios: {
          abertos: leadsOpenRes.count ?? 0,
          ganhos: leadsWonRes.count ?? 0,
          perdidos: leadsLostRes.count ?? 0,
        },
        contatos: contactsRes.count ?? 0,
        conversas_ativas: convsOpenRes.count ?? 0,
        agentes_ia: agentsRes.count ?? 0,
        regras_automacao_ativas: rulesRes.count ?? 0,
      };
    },
  });

  tools.listar_funis_e_etapas = tool({
    description:
      "Lista os funis ativos da organização com suas etapas em ordem (id, nome, posição, se é ganho/perda).",
    inputSchema: z.object({
      pipeline_id: z.string().uuid().optional(),
    }),
    execute: async ({ pipeline_id }) => {
      let pq = db
        .from("crm_pipelines")
        .select("id, name, slug, description, is_default, position")
        .eq("organization_id", ctx.orgId)
        .eq("is_archived", false)
        .order("position", { ascending: true });

      if (pipeline_id) pq = pq.eq("id", pipeline_id);

      const { data: pipelines, error: pErr } = await pq.limit(20);
      if (pErr) return { erro: pErr.message };

      const ids = (pipelines ?? []).map((p) => (p as { id: string }).id);
      let stages: Array<Record<string, unknown>> = [];
      if (ids.length > 0) {
        const { data: st } = await db
          .from("crm_stages")
          .select("id, pipeline_id, name, slug, position, is_won, is_lost, win_probability")
          .eq("organization_id", ctx.orgId)
          .eq("is_archived", false)
          .in("pipeline_id", ids)
          .order("position", { ascending: true });
        stages = (st ?? []) as Array<Record<string, unknown>>;
      }

      return {
        funis: (pipelines ?? []).map((p) => {
          const row = p as { id: string; [k: string]: unknown };
          return {
            ...row,
            etapas: stages.filter((s) => s.pipeline_id === row.id),
          };
        }),
      };
    },
  });

  if (roleAtLeast(ctx.role, "agent")) {
    tools.consultar_leads = tool({
      description:
        "Consulta negócios/leads da organização por status, funil ou termo no título. Máximo 25 itens.",
      inputSchema: z.object({
        status: z.enum(["open", "won", "lost"]).optional(),
        pipeline_id: z.string().uuid().optional(),
        busca: z.string().max(100).optional(),
        limite: z.number().int().min(1).max(25).optional().default(10),
      }),
      execute: async ({ status, pipeline_id, busca, limite }) => {
        let q = db
          .from("crm_leads")
          .select(
            "id, title, status, pipeline_id, stage_id, value_cents, currency, tags, owner_user_id, created_at, updated_at",
          )
          .eq("organization_id", ctx.orgId)
          .order("updated_at", { ascending: false })
          .limit(limite);

        if (status) q = q.eq("status", status);
        if (pipeline_id) q = q.eq("pipeline_id", pipeline_id);
        if (busca?.trim()) q = q.ilike("title", `%${busca.trim()}%`);

        const { data, error } = await q;
        if (error) return { erro: error.message };
        return { leads: data ?? [] };
      },
    });

    tools.consultar_contatos = tool({
      description:
        "Busca contatos da organização por nome, telefone ou e-mail. Máximo 25 resultados.",
      inputSchema: z.object({
        busca: z.string().max(100).optional(),
        limite: z.number().int().min(1).max(25).optional().default(10),
      }),
      execute: async ({ busca, limite }) => {
        let q = db
          .from("contacts")
          .select("id, name, phone_whatsapp, email, tags, source, created_at")
          .eq("organization_id", ctx.orgId)
          .order("created_at", { ascending: false })
          .limit(limite);

        const termo = busca?.trim();
        if (termo) {
          q = q.or(`name.ilike.%${termo}%,email.ilike.%${termo}%,phone_whatsapp.ilike.%${termo}%`);
        }

        const { data, error } = await q;
        if (error) return { erro: error.message };
        return { contatos: data ?? [] };
      },
    });

    tools.consultar_conversas = tool({
      description:
        "Lista conversas recentes da organização filtradas opcionalmente por status. Máximo 20 resultados.",
      inputSchema: z.object({
        status: z
          .enum(["open", "pending", "claimed", "ai_handling", "closed", "archived"])
          .optional(),
        limite: z.number().int().min(1).max(20).optional().default(10),
      }),
      execute: async ({ status, limite }) => {
        let q = db
          .from("conversations")
          .select("id, contact_id, status, assigned_user_id, last_message_at, created_at")
          .eq("organization_id", ctx.orgId)
          .order("last_message_at", { ascending: false })
          .limit(limite);

        if (status) q = q.eq("status", status);

        const { data, error } = await q;
        if (error) return { erro: error.message };
        return { conversas: data ?? [] };
      },
    });

    tools.listar_agentes_ia = tool({
      description:
        "Lista os agentes de IA configurados na organização, status de publicação/pausa e modelo usado.",
      inputSchema: z.object({}),
      execute: async () => {
        const { data, error } = await db
          .from("ai_agents")
          .select("id, name, kind, model, is_active, is_default, paused_at, published_version_id")
          .eq("organization_id", ctx.orgId)
          .is("archived_at", null)
          .order("name", { ascending: true })
          .limit(30);

        if (error) return { erro: error.message };
        return { agentes: data ?? [] };
      },
    });

    tools.buscar_base_conhecimento = tool({
      description:
        "Lista fontes da base de conhecimento (RAG) e anotações ativas na memória da organização.",
      inputSchema: z.object({}),
      execute: async () => {
        const [sourcesRes, memRes] = await Promise.all([
          db
            .from("ai_knowledge_sources")
            .select("id, agent_id, name, source_type, status, chunks_count, is_active")
            .eq("organization_id", ctx.orgId)
            .eq("is_active", true)
            .order("created_at", { ascending: false })
            .limit(20),
          db
            .from("org_memory_entries")
            .select("id, title, body, source, valid_until, updated_at")
            .eq("organization_id", ctx.orgId)
            .eq("status", "active")
            .order("updated_at", { ascending: false })
            .limit(20),
        ]);

        return {
          fontes_conhecimento: sourcesRes.data ?? [],
          memoria_organizacao: memRes.data ?? [],
        };
      },
    });

    tools.diagnosticar_operacao_crm = tool({
      description:
        "Faz um checkup proativo da operação do CRM: negócios abertos parados há mais de 7 dias, conversas aguardando atendimento, agentes em rascunho/pausados e automações pausadas.",
      inputSchema: z.object({}),
      execute: async () => {
        const seteDiasAtras = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

        const [leadsParadosCount, leadsParadosEx, convAguardando, agentesRes, automacoesRes] =
          await Promise.all([
            db
              .from("crm_leads")
              .select("id", { count: "exact", head: true })
              .eq("organization_id", ctx.orgId)
              .eq("status", "open")
              .lt("updated_at", seteDiasAtras),
            db
              .from("crm_leads")
              .select("id, title, updated_at")
              .eq("organization_id", ctx.orgId)
              .eq("status", "open")
              .lt("updated_at", seteDiasAtras)
              .order("updated_at", { ascending: true })
              .limit(5),
            db
              .from("conversations")
              .select("id", { count: "exact", head: true })
              .eq("organization_id", ctx.orgId)
              .in("status", ["pending", "open"]),
            db
              .from("ai_agents")
              .select("id, name, published_version_id, paused_at, is_active")
              .eq("organization_id", ctx.orgId)
              .is("archived_at", null)
              .limit(30),
            db
              .from("automation_rules")
              .select("id", { count: "exact", head: true })
              .eq("organization_id", ctx.orgId)
              .eq("is_active", false),
          ]);

        const agentes = (agentesRes.data ?? []) as Array<{
          id: string;
          name: string;
          published_version_id: string | null;
          paused_at: string | null;
          is_active: boolean;
        }>;
        const agentesRascunhoOuPausados = agentes.filter(
          (a) => !a.published_version_id || a.paused_at !== null || !a.is_active,
        );

        return {
          leads_parados_7d: {
            total: leadsParadosCount.count ?? 0,
            exemplos: leadsParadosEx.data ?? [],
          },
          conversas_aguardando: convAguardando.count ?? 0,
          agentes_sem_publicar_ou_pausados: agentesRascunhoOuPausados.map((a) => ({
            id: a.id,
            name: a.name,
            sem_publicacao: !a.published_version_id,
            pausado: a.paused_at !== null || !a.is_active,
          })),
          automacoes_pausadas: automacoesRes.count ?? 0,
        };
      },
    });
  }

  if (roleAtLeast(ctx.role, "manager")) {
    tools.listar_automacoes_e_templates = tool({
      description:
        "Lista regras de automação e modelos de mensagem compartilhados da organização.",
      inputSchema: z.object({}),
      execute: async () => {
        const [rulesRes, templatesRes] = await Promise.all([
          db
            .from("automation_rules")
            .select("id, name, is_active, trigger_event, run_count, last_run_at")
            .eq("organization_id", ctx.orgId)
            .order("created_at", { ascending: false })
            .limit(25),
          db
            .from("message_templates")
            .select("id, title, shortcut, owner_user_id, updated_at")
            .eq("organization_id", ctx.orgId)
            .or(`owner_user_id.is.null,owner_user_id.eq.${ctx.userId}`)
            .order("updated_at", { ascending: false })
            .limit(25),
        ]);

        return {
          regras_automacao: rulesRes.data ?? [],
          modelos_mensagem: templatesRes.data ?? [],
        };
      },
    });
  }

  // Consulta read-only de produtos/catálogo ou propostas quando módulos ativos
  if (roleAtLeast(ctx.role, "agent") && ctx.capacidades.includes("propostas")) {
    tools.consultar_propostas_comerciais = tool({
      description:
        "Lista as propostas comerciais recentes da organização (módulo Propostas ativo).",
      inputSchema: z.object({
        limite: z.number().int().min(1).max(20).optional().default(10),
      }),
      execute: async ({ limite }) => {
        const { data, error } = await db
          .from("proposals")
          .select("id, title, status, total_cents, currency, lead_id, created_at")
          .eq("organization_id", ctx.orgId)
          .order("created_at", { ascending: false })
          .limit(limite);

        if (error) return { erro: error.message };
        return { propostas: data ?? [] };
      },
    });
  }

  return tools;
}

