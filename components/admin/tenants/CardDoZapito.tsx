"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import {
  ZAPITO_CAPACIDADES,
  type ZapitoCapacidade,
  type ZapitoTenantConfig,
} from "@/lib/zapito/config";
import type { ZapitoTenantMetrics } from "@/lib/zapito/metricas";

type TranslateFn = ReturnType<typeof useT>;

function rotuloCapacidade(t: TranslateFn, cap: ZapitoCapacidade): string {
  switch (cap) {
    case "consultas_banco":
      return t("Consultas ao banco do cliente (somente leitura)");
    case "tutoria_ideias":
      return t("Tutoria do sistema, FAQ e ideias");
    case "criar_funis":
      return t("Criar funis e etapas (com aprovação)");
    case "criar_agentes":
      return t("Criar rascunhos de agentes de IA (com aprovação)");
    case "criar_fluxos":
      return t("Criar fluxos e regras de automação (com aprovação)");
    case "criar_campanhas":
      return t("Criar modelos de mensagem e campanhas (com aprovação)");
    case "operar_crm":
      return t("Operar CRM e memória da empresa (com aprovação)");
  }
}

function descricaoCapacidade(t: TranslateFn, cap: ZapitoCapacidade): string {
  switch (cap) {
    case "consultas_banco":
      return t(
        "Responde perguntas sobre leads, contatos, conversas, funis, agentes e métricas da própria organização.",
      );
    case "tutoria_ideias":
      return t(
        "Orienta o usuário pelos menus e recursos ativos na conta, sugere estratégias e tira dúvidas.",
      );
    case "criar_funis":
      return t(
        "Permite ao Zapito propor novos funis e etapas no Kanban e criá-los após aprovação explícita.",
      );
    case "criar_agentes":
      return t(
        "Permite ao Zapito estruturar rascunhos de agentes e prompts para revisão do administrador.",
      );
    case "criar_fluxos":
      return t(
        "Permite ao Zapito propor regras automáticas (nascem pausadas) mediante aprovação.",
      );
    case "criar_campanhas":
      return t(
        "Permite ao Zapito propor respostas prontas e modelos de campanha mediante aprovação.",
      );
    case "operar_crm":
      return t(
        "Permite ao Zapito propor criação de leads e anotações na memória da organização mediante aprovação.",
      );
  }
}

const CAPACIDADES_NIVEL_1: readonly ZapitoCapacidade[] = [
  "consultas_banco",
  "tutoria_ideias",
];

const CAPACIDADES_NIVEL_2: readonly ZapitoCapacidade[] = ZAPITO_CAPACIDADES.filter(
  (c) => c !== "consultas_banco" && c !== "tutoria_ideias",
);

export function CardDoZapito({
  organizationId,
  inicial,
  podeEditar,
}: {
  organizationId: string;
  inicial: ZapitoTenantConfig;
  podeEditar: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const [config, setConfig] = useState<ZapitoTenantConfig>(inicial);
  const [limitText, setLimitText] = useState<string>(
    inicial.monthly_token_limit !== null ? String(inicial.monthly_token_limit) : "",
  );
  const [metrics, setMetrics] = useState<ZapitoTenantMetrics | null>(null);
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    let active = true;
    void apiClient
      .get<{ data: { config: ZapitoTenantConfig; metrics?: ZapitoTenantMetrics } }>(
        `/api/v1/admin/tenants/${organizationId}/zapito`,
      )
      .then((res) => {
        if (!active) return;
        if (res.data.metrics) setMetrics(res.data.metrics);
      })
      .catch(() => {
        // Falha silenciosa na telemetria não impede edição das permissões.
      });
    return () => {
      active = false;
    };
  }, [organizationId]);

  function toggleCap(cap: ZapitoCapacidade, value: boolean) {
    setConfig((prev) => ({
      ...prev,
      capabilities: {
        ...prev.capabilities,
        [cap]: value,
      },
    }));
  }

  async function salvar(event: FormEvent) {
    event.preventDefault();
    const trimmed = limitText.trim();
    let monthly_token_limit: number | null = null;
    if (trimmed !== "") {
      const parsedLimit = Number(trimmed);
      if (!Number.isInteger(parsedLimit) || parsedLimit < 1000) {
        toast.error(t("Informe um limite mensal inteiro de pelo menos 1.000 tokens ou deixe vazio."));
        return;
      }
      monthly_token_limit = parsedLimit;
    }

    setSalvando(true);
    try {
      const payloadToSend: ZapitoTenantConfig = {
        ...config,
        monthly_token_limit,
      };
      const res = await apiClient.patch<{ data: { config: ZapitoTenantConfig } }>(
        `/api/v1/admin/tenants/${organizationId}/zapito`,
        payloadToSend,
      );
      setConfig(res.data.config);
      setLimitText(
        res.data.config.monthly_token_limit !== null
          ? String(res.data.config.monthly_token_limit)
          : "",
      );
      toast.success(t("Configuração do Zapito salva."));
      router.refresh();
    } catch {
      toast.error(t("Não foi possível salvar a configuração do Zapito."));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <form onSubmit={salvar} className="space-y-5 rounded-lg border p-6">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">{t("Assistente Zapito")}</h2>
        <p className="text-sm text-muted-foreground">
          {t(
            "Define se o assistente aparece para esta organização e quais capacidades estão liberadas além do nível nativo de consultas e tutoria.",
          )}
        </p>
      </div>

      <label className="flex items-center gap-2.5 text-sm font-medium">
        <input
          type="checkbox"
          checked={config.enabled}
          disabled={!podeEditar || salvando}
          onChange={(e) => setConfig((prev) => ({ ...prev, enabled: e.target.checked }))}
        />
        {t("Ativar Zapito dentro do sistema para esta organização")}
      </label>

      <div className="space-y-3 rounded-md border bg-muted/20 p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t("Nível 1 — Nativo (consultas, orientação e ideias)")}
        </p>
        <div className="space-y-3">
          {CAPACIDADES_NIVEL_1.map((cap) => (
            <label key={cap} className="flex items-start gap-2.5 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={config.capabilities[cap]}
                disabled={!podeEditar || salvando || !config.enabled}
                onChange={(e) => toggleCap(cap, e.target.checked)}
              />
              <span className="space-y-0.5">
                <span className="block font-medium">{rotuloCapacidade(t, cap)}</span>
                <span className="block text-xs text-muted-foreground">
                  {descricaoCapacidade(t, cap)}
                </span>
              </span>
            </label>
          ))}
        </div>
      </div>

      <div className="space-y-3 rounded-md border bg-muted/20 p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t("Nível 2 — Execução assistida (exige aprovação do usuário)")}
        </p>
        <div className="space-y-3">
          {CAPACIDADES_NIVEL_2.map((cap) => (
            <label key={cap} className="flex items-start gap-2.5 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={config.capabilities[cap]}
                disabled={!podeEditar || salvando || !config.enabled}
                onChange={(e) => toggleCap(cap, e.target.checked)}
              />
              <span className="space-y-0.5">
                <span className="block font-medium">{rotuloCapacidade(t, cap)}</span>
                <span className="block text-xs text-muted-foreground">
                  {descricaoCapacidade(t, cap)}
                </span>
              </span>
            </label>
          ))}
        </div>
      </div>

      {metrics && (
        <div className="space-y-3 rounded-md border bg-muted/10 p-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {t("Observabilidade (últimos 30 dias)")}
            </p>
            <span className="text-xs text-muted-foreground tabular-nums">
              {metrics.conversations_30d} {t("conversas")} · {metrics.assistant_turns_30d}{" "}
              {t("respostas")}
            </span>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-md border bg-background p-3">
              <p className="text-[11px] text-muted-foreground">{t("Tokens no mês atual")}</p>
              <p className="mt-1 text-base font-semibold tabular-nums">
                {metrics.monthly_tokens_used.toLocaleString("pt-BR")}
                {config.monthly_token_limit !== null && (
                  <span className="text-xs font-normal text-muted-foreground">
                    {" "}
                    / {config.monthly_token_limit.toLocaleString("pt-BR")}
                  </span>
                )}
              </p>
              {config.monthly_token_limit !== null && (
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full bg-primary transition-all"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round((metrics.monthly_tokens_used / config.monthly_token_limit) * 100),
                      )}%`,
                    }}
                  />
                </div>
              )}
            </div>

            <div className="rounded-md border bg-background p-3">
              <p className="text-[11px] text-muted-foreground">{t("Avaliações dos usuários")}</p>
              <p className="mt-1 text-base font-semibold tabular-nums">
                👍 {metrics.feedback_up_30d} · 👎 {metrics.feedback_down_30d}
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground tabular-nums">
                {t("Entrada")}: {metrics.tokens_in_30d.toLocaleString("pt-BR")} · {t("Saída")}:{" "}
                {metrics.tokens_out_30d.toLocaleString("pt-BR")}
              </p>
            </div>

            <div className="rounded-md border bg-background p-3">
              <p className="text-[11px] text-muted-foreground">{t("Propostas Nível 2")}</p>
              <p className="mt-1 text-base font-semibold tabular-nums">
                {metrics.proposals.executed} {t("executadas")}
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground tabular-nums">
                {metrics.proposals.pending} {t("pendentes")} · {metrics.proposals.rejected}{" "}
                {t("recusadas")}
              </p>
            </div>
          </div>
        </div>
      )}

      <div className="space-y-2 rounded-md border bg-muted/10 p-4">
        <label htmlFor="zapito-monthly-limit" className="block text-sm font-medium">
          {t("Limite mensal de tokens (opcional)")}
        </label>
        <Input
          id="zapito-monthly-limit"
          type="number"
          min={1000}
          step={1000}
          value={limitText}
          disabled={!podeEditar || salvando || !config.enabled}
          placeholder={t("Sem limite configurado")}
          onChange={(e) => setLimitText(e.target.value)}
          className="max-w-xs"
        />
        <p className="text-xs text-muted-foreground">
          {t("Deixe em branco para uso ilimitado. Ao atingir o teto mensal, novas perguntas retornam aviso de cota até o mês seguinte.")}
        </p>
      </div>

      <Button type="submit" disabled={!podeEditar || salvando}>
        {salvando ? t("Salvando…") : t("Salvar configurações do Zapito")}
      </Button>
    </form>
  );
}
