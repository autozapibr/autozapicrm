/**
 * Camada de persistência do Assistente Zapito (`zapito_conversations`,
 * `zapito_messages`, `zapito_action_proposals`).
 *
 * REGRA: este módulo aceita `SupabaseClient` (admin ou sessão). Como rotas de
 * usuário podem usar `createAdminClient()`, TODA função filtra explicitamente
 * `organization_id` e `user_id` vindos de fonte confiável (sessão).
 *
 * Também detecta graciosamente quando as tabelas ainda não existem num banco
 * remoto sem migration aplicada (`42P01` / `PGRST205`), retornando
 * `persistenceReady: false` para que o chat Nível 1 não devolva erro 500.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export type ZapitoProposalStatus =
  | "pending"
  | "approved"
  | "executing"
  | "executed"
  | "rejected"
  | "failed"
  | "expired";

export interface ZapitoConversationRow {
  id: string;
  organization_id: string;
  user_id: string;
  title: string;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

export interface ZapitoMessageRow {
  id: string;
  organization_id: string;
  conversation_id: string;
  role: "user" | "assistant" | "system";
  content: string;
  tool_calls: unknown;
  feedback: "up" | "down" | null;
  model: string | null;
  tokens_in: number | null;
  tokens_out: number | null;
  created_at: string;
}

export interface ZapitoProposalRow {
  id: string;
  organization_id: string;
  conversation_id: string;
  message_id: string | null;
  user_id: string;
  action_type: string;
  title: string;
  summary: string;
  payload_json: Record<string, unknown>;
  status: ZapitoProposalStatus;
  result_json: Record<string, unknown> | null;
  error_message: string | null;
  approved_at: string | null;
  executed_at: string | null;
  expires_at: string;
  created_at: string;
}

export function erroDeTabelaZapitoAusente(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const code = error.code ?? "";
  const msg = (error.message ?? "").toLowerCase();
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    msg.includes("zapito_") && (msg.includes("does not exist") || msg.includes("schema cache"))
  );
}

export async function listarConversasZapito(
  db: SupabaseClient,
  params: { organizationId: string; userId: string; limite?: number },
): Promise<{
  persistenceReady: boolean;
  conversations: ZapitoConversationRow[];
  pendingProposals: ZapitoProposalRow[];
}> {
  const limite = Math.min(Math.max(params.limite ?? 20, 1), 50);

  const [convsRes, propsRes] = await Promise.all([
    db
      .from("zapito_conversations")
      .select("id, organization_id, user_id, title, created_at, updated_at, archived_at")
      .eq("organization_id", params.organizationId)
      .eq("user_id", params.userId)
      .is("archived_at", null)
      .order("updated_at", { ascending: false })
      .limit(limite),
    db
      .from("zapito_action_proposals")
      .select(
        "id, organization_id, conversation_id, message_id, user_id, action_type, title, summary, payload_json, status, result_json, error_message, approved_at, executed_at, expires_at, created_at",
      )
      .eq("organization_id", params.organizationId)
      .eq("user_id", params.userId)
      .eq("status", "pending")
      .order("created_at", { ascending: false })
      .limit(20),
  ]);

  if (erroDeTabelaZapitoAusente(convsRes.error) || erroDeTabelaZapitoAusente(propsRes.error)) {
    return { persistenceReady: false, conversations: [], pendingProposals: [] };
  }
  if (convsRes.error) {
    throw new Error(`zapito_list_conversations_failed: ${convsRes.error.message}`);
  }
  if (propsRes.error) {
    throw new Error(`zapito_list_proposals_failed: ${propsRes.error.message}`);
  }

  return {
    persistenceReady: true,
    conversations: (convsRes.data ?? []) as ZapitoConversationRow[],
    pendingProposals: (propsRes.data ?? []) as ZapitoProposalRow[],
  };
}

export async function criarConversaZapito(
  db: SupabaseClient,
  params: { organizationId: string; userId: string; title?: string },
): Promise<{ persistenceReady: boolean; conversation: ZapitoConversationRow | null }> {
  const title = (params.title ?? "Nova conversa").trim().slice(0, 120) || "Nova conversa";
  const { data, error } = await db
    .from("zapito_conversations")
    .insert({
      organization_id: params.organizationId,
      user_id: params.userId,
      title,
    })
    .select("id, organization_id, user_id, title, created_at, updated_at, archived_at")
    .single();

  if (erroDeTabelaZapitoAusente(error)) {
    return { persistenceReady: false, conversation: null };
  }
  if (error || !data) {
    throw new Error(`zapito_create_conversation_failed: ${error?.message ?? "unknown"}`);
  }
  return { persistenceReady: true, conversation: data as ZapitoConversationRow };
}

export async function carregarConversaZapito(
  db: SupabaseClient,
  params: { organizationId: string; userId: string; conversationId: string },
): Promise<{
  persistenceReady: boolean;
  conversation: ZapitoConversationRow | null;
  messages: ZapitoMessageRow[];
  proposals: ZapitoProposalRow[];
}> {
  const convRes = await db
    .from("zapito_conversations")
    .select("id, organization_id, user_id, title, created_at, updated_at, archived_at")
    .eq("id", params.conversationId)
    .eq("organization_id", params.organizationId)
    .eq("user_id", params.userId)
    .is("archived_at", null)
    .maybeSingle();

  if (erroDeTabelaZapitoAusente(convRes.error)) {
    return { persistenceReady: false, conversation: null, messages: [], proposals: [] };
  }
  if (convRes.error) {
    throw new Error(`zapito_get_conversation_failed: ${convRes.error.message}`);
  }
  if (!convRes.data) {
    return { persistenceReady: true, conversation: null, messages: [], proposals: [] };
  }

  const [msgsRes, propsRes] = await Promise.all([
    db
      .from("zapito_messages")
      .select(
        "id, organization_id, conversation_id, role, content, tool_calls, feedback, model, tokens_in, tokens_out, created_at",
      )
      .eq("organization_id", params.organizationId)
      .eq("conversation_id", params.conversationId)
      .order("created_at", { ascending: true })
      .limit(100),
    db
      .from("zapito_action_proposals")
      .select(
        "id, organization_id, conversation_id, message_id, user_id, action_type, title, summary, payload_json, status, result_json, error_message, approved_at, executed_at, expires_at, created_at",
      )
      .eq("organization_id", params.organizationId)
      .eq("user_id", params.userId)
      .eq("conversation_id", params.conversationId)
      .order("created_at", { ascending: true })
      .limit(50),
  ]);

  if (msgsRes.error) {
    throw new Error(`zapito_get_messages_failed: ${msgsRes.error.message}`);
  }
  if (propsRes.error) {
    throw new Error(`zapito_get_proposals_failed: ${propsRes.error.message}`);
  }

  return {
    persistenceReady: true,
    conversation: convRes.data as ZapitoConversationRow,
    messages: (msgsRes.data ?? []) as ZapitoMessageRow[],
    proposals: (propsRes.data ?? []) as ZapitoProposalRow[],
  };
}

export async function salvarMensagemZapito(
  db: SupabaseClient,
  params: {
    organizationId: string;
    conversationId: string;
    role: "user" | "assistant" | "system";
    content: string;
    toolCalls?: unknown;
    model?: string | null;
    tokensIn?: number | null;
    tokensOut?: number | null;
  },
): Promise<ZapitoMessageRow | null> {
  const { data, error } = await db
    .from("zapito_messages")
    .insert({
      organization_id: params.organizationId,
      conversation_id: params.conversationId,
      role: params.role,
      content: params.content,
      tool_calls: params.toolCalls ?? null,
      model: params.model ?? null,
      tokens_in: params.tokensIn ?? null,
      tokens_out: params.tokensOut ?? null,
    })
    .select(
      "id, organization_id, conversation_id, role, content, tool_calls, feedback, model, tokens_in, tokens_out, created_at",
    )
    .single();

  if (erroDeTabelaZapitoAusente(error)) return null;
  if (error || !data) {
    throw new Error(`zapito_save_message_failed: ${error?.message ?? "unknown"}`);
  }

  await db
    .from("zapito_conversations")
    .update({ updated_at: new Date().toISOString() })
    .eq("id", params.conversationId)
    .eq("organization_id", params.organizationId);

  return data as ZapitoMessageRow;
}

export async function arquivarConversaZapito(
  db: SupabaseClient,
  params: { organizationId: string; userId: string; conversationId: string },
): Promise<{ persistenceReady: boolean; archived: boolean }> {
  const { data, error } = await db
    .from("zapito_conversations")
    .update({ archived_at: new Date().toISOString() })
    .eq("id", params.conversationId)
    .eq("organization_id", params.organizationId)
    .eq("user_id", params.userId)
    .is("archived_at", null)
    .select("id")
    .maybeSingle();

  if (erroDeTabelaZapitoAusente(error)) {
    return { persistenceReady: false, archived: false };
  }
  if (error) {
    throw new Error(`zapito_archive_conversation_failed: ${error.message}`);
  }
  return { persistenceReady: true, archived: Boolean(data) };
}

export async function criarPropostaZapito(
  db: SupabaseClient,
  params: {
    organizationId: string;
    conversationId: string;
    messageId?: string | null;
    userId: string;
    actionType: string;
    title: string;
    summary: string;
    payloadJson: Record<string, unknown>;
  },
): Promise<ZapitoProposalRow | null> {
  const { data, error } = await db
    .from("zapito_action_proposals")
    .insert({
      organization_id: params.organizationId,
      conversation_id: params.conversationId,
      message_id: params.messageId ?? null,
      user_id: params.userId,
      action_type: params.actionType,
      title: params.title,
      summary: params.summary,
      payload_json: params.payloadJson,
      status: "pending",
    })
    .select(
      "id, organization_id, conversation_id, message_id, user_id, action_type, title, summary, payload_json, status, result_json, error_message, approved_at, executed_at, expires_at, created_at",
    )
    .single();

  if (erroDeTabelaZapitoAusente(error)) return null;
  if (error || !data) {
    throw new Error(`zapito_create_proposal_failed: ${error?.message ?? "unknown"}`);
  }
  return data as ZapitoProposalRow;
}

export async function vincularPropostasNaMensagem(
  db: SupabaseClient,
  params: { organizationId: string; proposalIds: string[]; messageId: string },
): Promise<void> {
  if (params.proposalIds.length === 0) return;
  const { error } = await db
    .from("zapito_action_proposals")
    .update({ message_id: params.messageId })
    .eq("organization_id", params.organizationId)
    .in("id", params.proposalIds);
  if (error && !erroDeTabelaZapitoAusente(error)) {
    throw new Error(`zapito_link_proposals_failed: ${error.message}`);
  }
}

export async function buscarPropostaZapito(
  db: SupabaseClient,
  params: { organizationId: string; userId: string; proposalId: string },
): Promise<ZapitoProposalRow | null> {
  const { data, error } = await db
    .from("zapito_action_proposals")
    .select(
      "id, organization_id, conversation_id, message_id, user_id, action_type, title, summary, payload_json, status, result_json, error_message, approved_at, executed_at, expires_at, created_at",
    )
    .eq("id", params.proposalId)
    .eq("organization_id", params.organizationId)
    .eq("user_id", params.userId)
    .maybeSingle();

  if (erroDeTabelaZapitoAusente(error)) return null;
  if (error) {
    throw new Error(`zapito_get_proposal_failed: ${error.message}`);
  }
  return (data as ZapitoProposalRow | null) ?? null;
}

export async function atualizarFeedbackMensagemZapito(
  db: SupabaseClient,
  params: {
    organizationId: string;
    userId: string;
    messageId: string;
    feedback: "up" | "down";
  },
): Promise<{ persistenceReady: boolean; updated: boolean }> {
  const { data: msg, error: msgErr } = await db
    .from("zapito_messages")
    .select("id, conversation_id")
    .eq("id", params.messageId)
    .eq("organization_id", params.organizationId)
    .maybeSingle();

  if (erroDeTabelaZapitoAusente(msgErr)) {
    return { persistenceReady: false, updated: false };
  }
  if (msgErr) {
    throw new Error(`zapito_feedback_lookup_failed: ${msgErr.message}`);
  }
  if (!msg) {
    return { persistenceReady: true, updated: false };
  }

  const { data: conv } = await db
    .from("zapito_conversations")
    .select("id")
    .eq("id", (msg as { conversation_id: string }).conversation_id)
    .eq("organization_id", params.organizationId)
    .eq("user_id", params.userId)
    .maybeSingle();

  if (!conv) {
    return { persistenceReady: true, updated: false };
  }

  const { error: updErr } = await db
    .from("zapito_messages")
    .update({ feedback: params.feedback })
    .eq("id", params.messageId)
    .eq("organization_id", params.organizationId);

  if (updErr) {
    throw new Error(`zapito_feedback_update_failed: ${updErr.message}`);
  }

  return { persistenceReady: true, updated: true };
}

