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

export function isZapitoProviderConfigured(): boolean {
  return (
    env.OPENCODE_GO_API_KEY.trim().length > 0 &&
    env.OPENCODE_GO_URL_BASE.trim().length > 0
  );
}

export function resolveZapitoModel(opts?: { sessionId?: string }): ResolvedZapitoModel | null {
  const apiKey = env.OPENCODE_GO_API_KEY.trim();
  const baseURL = env.OPENCODE_GO_URL_BASE.trim().replace(/\/+$/, "");
  if (!apiKey || !baseURL) return null;

  const modelId = env.OPENCODE_GO_MODEL.trim() || DEFAULT_ZAPITO_MODEL;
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

