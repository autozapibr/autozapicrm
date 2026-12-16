/**
 * Provedor LLM do Assistente Zapito (Opencode-GO / deepseek-v4.1-flash).
 *
 * Usa o adapter OpenAI-compatível de `@ai-sdk/openai` apontado para
 * `OPENCODE_GO_URL_BASE`. Nunca lança no import ou na ausência de credenciais:
 * devolve `null` para o endpoint informar claramente na interface.
 */
import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";

import { env } from "@/lib/env";

export const DEFAULT_ZAPITO_MODEL = "deepseek-v4.1-flash";

export interface ResolvedZapitoModel {
  model: LanguageModel;
  modelId: string;
  baseURL: string;
}

function lerEnvSegura(valorEnv: string | undefined, chave: string): string {
  return (valorEnv ?? process.env[chave] ?? "").trim();
}

export function isZapitoProviderConfigured(): boolean {
  return (
    lerEnvSegura(env.OPENCODE_GO_API_KEY, "OPENCODE_GO_API_KEY").length > 0 &&
    lerEnvSegura(env.OPENCODE_GO_URL_BASE, "OPENCODE_GO_URL_BASE").length > 0
  );
}

export function resolveZapitoModel(opts?: { sessionId?: string }): ResolvedZapitoModel | null {
  const apiKey = lerEnvSegura(env.OPENCODE_GO_API_KEY, "OPENCODE_GO_API_KEY");
  const baseURL = lerEnvSegura(env.OPENCODE_GO_URL_BASE, "OPENCODE_GO_URL_BASE").replace(
    /\/+$/,
    "",
  );
  if (!apiKey || !baseURL) return null;

  const modelId =
    lerEnvSegura(env.OPENCODE_GO_MODEL, "OPENCODE_GO_MODEL") || DEFAULT_ZAPITO_MODEL;
  const sessionId = opts?.sessionId?.trim() || "zapito-session";
  const provider = createOpenAI({
    apiKey,
    baseURL,
    headers: {
      "x-opencode-session": sessionId,
    },
  });

  return {
    model: provider.chat(modelId),
    modelId,
    baseURL,
  };
}

