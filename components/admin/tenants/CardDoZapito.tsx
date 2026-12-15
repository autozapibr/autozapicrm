"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import {
  ZAPITO_CAPACIDADES,
  type ZapitoCapacidade,
  type ZapitoTenantConfig,
} from "@/lib/zapito/config";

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
  const [salvando, setSalvando] = useState(false);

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
    setSalvando(true);
    try {
      const res = await apiClient.patch<{ data: { config: ZapitoTenantConfig } }>(
        `/api/v1/admin/tenants/${organizationId}/zapito`,
        config,
      );
      setConfig(res.data.config);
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

      <Button type="submit" disabled={!podeEditar || salvando}>
        {salvando ? t("Salvando…") : t("Salvar configurações do Zapito")}
      </Button>
    </form>
  );
}
