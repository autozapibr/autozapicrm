"use client";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { SYSTEM_PROMPT_PLACEHOLDERS } from "@/lib/ai/guardrails-schema";
import { Sparkle } from "@/lib/ui/icons";
import { useT } from "@/hooks/i18n/useT";

interface Props {
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
}

export function SystemPromptEditor({ value, onChange, disabled }: Props) {
  const t = useT();
  const ref = React.useRef<HTMLTextAreaElement | null>(null);
  const [assisting, setAssisting] = React.useState(false);
  const [prevValue, setPrevValue] = React.useState<string | null>(null);

  async function estruturarComIA() {
    if (assisting || disabled) return;
    setAssisting(true);
    try {
      const res = await fetch("/api/v1/ai/prompt-assist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt_atual: value }),
      });
      const payload = (await res.json().catch(() => null)) as {
        data?: { prompt?: string; resumo?: string };
        error?: { message?: string };
      } | null;
      const novo = payload?.data?.prompt?.trim();
      if (!res.ok || !novo) {
        toast.error(payload?.error?.message ?? t("Não foi possível estruturar o prompt agora."));
        return;
      }
      setPrevValue(value);
      onChange(novo);
      toast.success(
        payload?.data?.resumo ??
          t("Prompt estruturado com IA usando os dados do negócio e seu rascunho."),
      );
    } catch {
      toast.error(t("Não foi possível estruturar o prompt agora."));
    } finally {
      setAssisting(false);
    }
  }

  function insertPlaceholder(token: string) {
    const el = ref.current;
    if (!el) {
      onChange(value + token);
      return;
    }
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const next = value.slice(0, start) + token + value.slice(end);
    onChange(next);
    // Restaura cursor após inserção (tick depois)
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + token.length;
      el.setSelectionRange(pos, pos);
    });
  }

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-[1fr_280px]">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label htmlFor="system_prompt">{t("System prompt")}</Label>
          {!disabled ? (
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 gap-1.5 border-primary/40 px-2.5 text-xs text-primary hover:bg-primary/10 hover:text-primary"
                disabled={assisting}
                onClick={() => void estruturarComIA()}
                title={t(
                  "Usa os dados já coletados do seu negócio e o que você digitou para estruturar o prompt",
                )}
              >
                <Sparkle className="h-3.5 w-3.5" />
                {assisting ? t("Estruturando…") : t("Estruturar com IA")}
              </Button>
              {prevValue !== null ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs text-muted-foreground"
                  onClick={() => {
                    onChange(prevValue);
                    setPrevValue(null);
                  }}
                >
                  {t("Desfazer")}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
        <Textarea
          id="system_prompt"
          ref={ref}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          rows={18}
          className="font-mono text-sm"
          placeholder={t("Você é um assistente da loja. Responda com clareza e cordialidade…")}
        />
        <p className="text-xs text-muted-foreground">
          {t("Mínimo 20 caracteres, máximo 10.000. Use placeholders para injetar contexto dinâmico.")}
        </p>
      </div>

      <aside className="space-y-2 rounded-md border bg-muted/30 p-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t("Placeholders")}
        </p>
        <ul className="space-y-1.5">
          {SYSTEM_PROMPT_PLACEHOLDERS.map((p) => (
            <li key={p.token} className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <code className="rounded-md bg-background px-1.5 py-0.5 text-[11px]">{p.token}</code>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-xs"
                  onClick={() => insertPlaceholder(p.token)}
                  disabled={disabled}
                >
                  {t("Inserir")}
                </Button>
              </div>
              <span className="text-[11px] text-muted-foreground">{t(p.description)}</span>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}
