/**
 * AVISA O AUTOZAPI ONE que o contato recusou ofertas ("não tenho interesse").
 *
 * O Core (`POST /v1/preferences`, canal `whatsapp` = `deny`) grava a preferência, emite
 * `contact.opted_out` e pausa as campanhas ativas em que o contato está na fila (N2 → N1).
 * Sem o aviso, o "não" fica só aqui e o disparo de outro app continua.
 *
 * ═══ Autenticação ═══
 *
 * O CRM ainda não guarda token de serviço por tenant: o aviso leva, no `X-One-Service-Key`,
 * a chave de serviço desta instalação (a mesma que o Core usa para falar com o CRM) e a
 * organização no corpo — o Core resolve `organization_id` → tenant. Nada de segredo novo.
 *
 * ═══ Nunca lança nem atrasa ═══
 *
 * Quem chama está respondendo ao atendente que marcou a recusa. Falha de rede, de tempo
 * (3 s) ou HTTP de erro vira `warn`; a recusa já está gravada aqui, e o `IDEMPOTENCY-KEY`
 * (por contato) faz a próxima tentativa cair no mesmo lugar no Core.
 */
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

const TEMPO_LIMITE_MS = 3_000;

export interface AvisoDeSemInteresse {
  organizationId: string;
  contactId: string;
}

/** Chave do Core: repetir o aviso do mesmo contato não duplica nada (o Core é idempotente). */
export const chaveDoAviso = (contactId: string): string => `crm-sem-interesse:${contactId}`;

export async function avisarOneSemInteresse(aviso: AvisoDeSemInteresse): Promise<void> {
  const base = (env.ONE_URL || "https://one.autozapi.com").replace(/\/+$/, "");
  const chave = env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    const resposta = await fetch(`${base}/v1/preferences`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-One-Service-Key": chave,
        "Idempotency-Key": chaveDoAviso(aviso.contactId),
      },
      body: JSON.stringify({
        organization_id: aviso.organizationId,
        contact_id: aviso.contactId,
        channels: { whatsapp: "deny" },
        priority: "marketing",
      }),
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    });
    if (!resposta.ok) {
      logger.warn("one: aviso de sem-interesse NAO aceito pelo Core", {
        organization_id: aviso.organizationId,
        contact_id: aviso.contactId,
        status: resposta.status,
      });
    }
  } catch (erro) {
    logger.warn("one: aviso de sem-interesse NAO chegou ao Core", {
      organization_id: aviso.organizationId,
      contact_id: aviso.contactId,
      detail: erro instanceof Error ? erro.message.slice(0, 160) : "erro",
    });
  }
}
