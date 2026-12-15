/**
 * Isolamento multi-tenant e por usuário do Assistente Zapito.
 *
 * Garante que:
 *  - tabelas `zapito_conversations`, `zapito_messages` e `zapito_action_proposals`
 *    existem no baseline, têm RLS ativa e policy isolando por organização e usuário;
 *  - a listagem e busca da camada de persistência filtram `organization_id` e `user_id`
 *    explicitamente e não vazam dados entre organizações nem entre usuários da mesma org.
 */
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  buscarPropostaZapito,
  carregarConversaZapito,
  criarConversaZapito,
  criarPropostaZapito,
  listarConversasZapito,
  salvarMensagemZapito,
} from "@/lib/zapito/persistencia";
import { routingPgSupabase } from "../support/routing-pg-supabase";

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 2,
});
const admin = routingPgSupabase(pool).client;

const P = "d4a70010-0000-4000-8000";
const uuid = (n: number) => `${P}-${String(n).padStart(12, "0")}`;

const ORG_A = uuid(1);
const ORG_B = uuid(2);
const USER_A1 = uuid(11);
const USER_A2 = uuid(12);
const USER_B1 = uuid(21);

describe("Zapito — isolamento multi-tenant e por usuário", () => {
  beforeAll(async () => {
    await pool.query(
      `insert into public.organizations (id, name, slug, display_name, status)
       values
         ($1, 'Org Zapito A', 'org-zapito-a', 'Org Zapito A', 'active'),
         ($2, 'Org Zapito B', 'org-zapito-b', 'Org Zapito B', 'active')
       on conflict (id) do nothing`,
      [ORG_A, ORG_B],
    );

    await pool.query(
      `insert into auth.users (id, email)
       values
         ($1, 'zapito-a1@example.test'),
         ($2, 'zapito-a2@example.test'),
         ($3, 'zapito-b1@example.test')
       on conflict (id) do nothing`,
      [USER_A1, USER_A2, USER_B1],
    );
  });

  afterAll(async () => {
    await pool.query(`delete from public.zapito_conversations where organization_id in ($1, $2)`, [
      ORG_A,
      ORG_B,
    ]);
    await pool.query(`delete from public.organizations where id in ($1, $2)`, [ORG_A, ORG_B]);
    await pool.query(`delete from auth.users where id in ($1, $2, $3)`, [
      USER_A1,
      USER_A2,
      USER_B1,
    ]);
    await pool.end();
  });

  it("RLS habilitada nas três tabelas do Zapito", async () => {
    const { rows } = await pool.query(
      `select tablename, rowsecurity
         from pg_tables
        where schemaname = 'public'
          and tablename in ('zapito_conversations', 'zapito_messages', 'zapito_action_proposals')
        order by tablename`,
    );
    expect(rows).toEqual([
      { tablename: "zapito_action_proposals", rowsecurity: true },
      { tablename: "zapito_conversations", rowsecurity: true },
      { tablename: "zapito_messages", rowsecurity: true },
    ]);
  });

  it("não vaza conversas, mensagens nem propostas entre organizações ou usuários", async () => {
    const convA1 = await criarConversaZapito(admin, {
      organizationId: ORG_A,
      userId: USER_A1,
      title: "Funil da Org A",
    });
    expect(convA1.persistenceReady).toBe(true);
    expect(convA1.conversation).not.toBeNull();
    const convId = convA1.conversation!.id;

    await salvarMensagemZapito(admin, {
      organizationId: ORG_A,
      conversationId: convId,
      role: "user",
      content: "Segredo comercial da Org A",
    });

    const prop = await criarPropostaZapito(admin, {
      organizationId: ORG_A,
      conversationId: convId,
      userId: USER_A1,
      actionType: "criar_funil",
      title: "Criar funil B2B",
      summary: "Cria funil B2B com etapas padrão.",
      payloadJson: { name: "B2B" },
    });
    expect(prop).not.toBeNull();

    const listB = await listarConversasZapito(admin, { organizationId: ORG_B, userId: USER_B1 });
    expect(listB.conversations).toHaveLength(0);

    const listA2 = await listarConversasZapito(admin, { organizationId: ORG_A, userId: USER_A2 });
    expect(listA2.conversations).toHaveLength(0);

    const loadedWrongOrg = await carregarConversaZapito(admin, {
      organizationId: ORG_B,
      userId: USER_A1,
      conversationId: convId,
    });
    expect(loadedWrongOrg.conversation).toBeNull();

    const loadedWrongUser = await carregarConversaZapito(admin, {
      organizationId: ORG_A,
      userId: USER_A2,
      conversationId: convId,
    });
    expect(loadedWrongUser.conversation).toBeNull();

    const propWrongOrg = await buscarPropostaZapito(admin, {
      organizationId: ORG_B,
      userId: USER_A1,
      proposalId: prop!.id,
    });
    expect(propWrongOrg).toBeNull();

    const propWrongUser = await buscarPropostaZapito(admin, {
      organizationId: ORG_A,
      userId: USER_A2,
      proposalId: prop!.id,
    });
    expect(propWrongUser).toBeNull();
  });
});
