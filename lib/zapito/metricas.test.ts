import { describe, expect, it } from "vitest";

import {
  inicioDoMesUtcIso,
  obterMetricasZapitoTenant,
  verificarLimiteMensalZapito,
} from "./metricas";

describe("Zapito — métricas e cota mensal por tenant", () => {
  it("calcula corretamente o início do mês em UTC", () => {
    const dt = new Date("2026-12-16T18:30:45.123Z");
    expect(inicioDoMesUtcIso(dt)).toBe("2026-12-01T00:00:00.000Z");
  });

  it("bloqueia quando o uso mensal atinge ou supera o limite", async () => {
    const fakeDb = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              gte: () => ({
                limit: async () => ({
                  data: [
                    { tokens_in: 4000, tokens_out: 1000 },
                    { tokens_in: 4500, tokens_out: 500 },
                  ],
                  error: null,
                }),
              }),
            }),
          }),
        }),
      }),
    };

    const bloqueado = await verificarLimiteMensalZapito(
      fakeDb as never,
      "00000000-0000-4000-8000-000000000001",
      10_000,
    );
    expect(bloqueado).toEqual({ allowed: false, used: 10_000, limit: 10_000 });

    const liberado = await verificarLimiteMensalZapito(
      fakeDb as never,
      "00000000-0000-4000-8000-000000000001",
      20_000,
    );
    expect(liberado).toEqual({ allowed: true, used: 10_000, limit: 20_000 });
  });

  it("agrega turnos, tokens, feedbacks e status das propostas", async () => {
    const now = new Date("2026-12-16T12:00:00.000Z");
    const fakeDb = {
      from: (table: string) => {
        if (table === "zapito_conversations") {
          return {
            select: () => ({
              eq: () => ({
                gte: async () => ({ count: 4, error: null }),
              }),
            }),
          };
        }
        if (table === "zapito_messages") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  gte: () => ({
                    limit: async () => ({
                      data: [
                        {
                          tokens_in: 1200,
                          tokens_out: 300,
                          feedback: "up",
                          created_at: "2026-12-10T10:00:00.000Z",
                        },
                        {
                          tokens_in: 800,
                          tokens_out: 200,
                          feedback: "down",
                          created_at: "2026-11-25T10:00:00.000Z",
                        },
                      ],
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              gte: () => ({
                limit: async () => ({
                  data: [
                    { status: "executed" },
                    { status: "executed" },
                    { status: "rejected" },
                    { status: "pending" },
                  ],
                  error: null,
                }),
              }),
            }),
          }),
        };
      },
    };

    const metrics = await obterMetricasZapitoTenant(
      fakeDb as never,
      "00000000-0000-4000-8000-000000000001",
      now,
    );

    expect(metrics.conversations_30d).toBe(4);
    expect(metrics.assistant_turns_30d).toBe(2);
    expect(metrics.tokens_in_30d).toBe(2000);
    expect(metrics.tokens_out_30d).toBe(500);
    expect(metrics.monthly_tokens_used).toBe(1500);
    expect(metrics.feedback_up_30d).toBe(1);
    expect(metrics.feedback_down_30d).toBe(1);
    expect(metrics.proposals).toEqual({
      pending: 1,
      executed: 2,
      rejected: 1,
      failed: 0,
      expired: 0,
    });
  });
});
