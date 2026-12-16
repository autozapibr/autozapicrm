"use client";

import Link from "next/link";
import { ArrowSquareOut, Check, X } from "@/lib/ui/icons";

import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import type { ZapitoProposalRow } from "@/lib/zapito/persistencia";

type TranslateFn = ReturnType<typeof useT>;

function rotuloStatus(t: TranslateFn, status: ZapitoProposalRow["status"]): string {
  switch (status) {
    case "pending":
      return t("Aguardando aprovação");
    case "approved":
    case "executing":
      return t("Executando");
    case "executed":
      return t("Executada");
    case "rejected":
      return t("Recusada");
    case "failed":
      return t("Falhou");
    case "expired":
      return t("Expirada");
  }
}

export function ZapitoProposalCard({
  proposal,
  busy,
  onApprove,
  onReject,
}: {
  proposal: ZapitoProposalRow;
  busy: boolean;
  onApprove: (proposalId: string) => void;
  onReject: (proposalId: string) => void;
}) {
  const t = useT();
  const resourceUrl =
    typeof proposal.result_json?.resource_url === "string"
      ? proposal.result_json.resource_url
      : null;

  const proposedPrompt =
    typeof proposal.payload_json?.system_prompt === "string"
      ? proposal.payload_json.system_prompt
      : null;
  const previousPrompt =
    typeof proposal.payload_json?.previous_prompt === "string"
      ? proposal.payload_json.previous_prompt
      : null;

  return (
    <div className="space-y-2.5 rounded-lg border bg-card p-3 text-xs shadow-xs">
      <div className="flex items-start justify-between gap-2">
        <p className="font-semibold text-foreground">{proposal.title}</p>
        <span className="shrink-0 rounded-full border bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
          {rotuloStatus(t, proposal.status)}
        </span>
      </div>

      <p className="text-muted-foreground leading-relaxed">{proposal.summary}</p>

      {proposedPrompt && (
        <details className="rounded-md border bg-muted/30 p-2">
          <summary className="cursor-pointer font-medium text-foreground select-none">
            {previousPrompt ? t("Comparar prompt (Antes × Depois)") : t("Ver prompt proposto")}
          </summary>
          <div className="mt-2 space-y-2">
            {previousPrompt && (
              <div>
                <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {t("Antes")}
                </p>
                <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap rounded border border-destructive/30 bg-destructive/5 p-2 font-mono text-[10.5px] leading-relaxed text-foreground/85">
                  {previousPrompt}
                </pre>
              </div>
            )}
            <div>
              <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                {previousPrompt ? t("Depois (rascunho)") : t("Prompt proposto")}
              </p>
              <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded border border-primary/30 bg-primary/5 p-2 font-mono text-[10.5px] leading-relaxed text-foreground">
                {proposedPrompt}
              </pre>
            </div>
          </div>
        </details>
      )}

      {proposal.error_message && (
        <p className="rounded border border-destructive/30 bg-destructive/10 px-2 py-1 text-destructive">
          {proposal.error_message}
        </p>
      )}

      {proposal.status === "pending" && (
        <div className="flex items-center gap-2 pt-1">
          <Button
            type="button"
            size="sm"
            className="h-7 gap-1 text-xs"
            disabled={busy}
            onClick={() => onApprove(proposal.id)}
          >
            <Check className="h-3.5 w-3.5" />
            {t("Aprovar e executar")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 gap-1 text-xs"
            disabled={busy}
            onClick={() => onReject(proposal.id)}
          >
            <X className="h-3.5 w-3.5" />
            {t("Recusar")}
          </Button>
        </div>
      )}

      {proposal.status === "executed" && resourceUrl && (
        <Link
          href={resourceUrl}
          className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
        >
          {t("Abrir item criado")}
          <ArrowSquareOut className="h-3 w-3" />
        </Link>
      )}
    </div>
  );
}
