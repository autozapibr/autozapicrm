import { describe, expect, it } from "vitest";

import { classificarModelosDoProvedor, escolherModeloInicial } from "./modelos-da-chave";

describe("classificarModelosDoProvedor — quais modelos são grátis e a ordem", () => {
  it("OpenRouter: o sufixo :free é o degrau gratuito e vem primeiro", () => {
    const r = classificarModelosDoProvedor("openrouter", [
      "openai/gpt-6-luna",
      "acme/modelo:free",
      "anthropic/claude-x",
    ]);
    expect(r.map((m) => m.id)).toEqual([
      "acme/modelo:free",
      "openai/gpt-6-luna",
      "anthropic/claude-x",
    ]);
    expect(r[0].gratis).toBe(true);
    expect(r[1].gratis).toBe(false);
  });

  it("OpenCode Zen: usa o preço zero que a API publica e o sufixo -free", () => {
    const r = classificarModelosDoProvedor(
      "opencode-zen",
      ["big-pickle", "gpt-6-luna", "mimo-v2.6-flash-free"],
      ["big-pickle"],
    );
    expect(r.find((m) => m.id === "big-pickle")?.gratis).toBe(true);
    expect(r.find((m) => m.id === "mimo-v2.6-flash-free")?.gratis).toBe(true);
    expect(r.find((m) => m.id === "gpt-6-luna")?.gratis).toBe(false);
    expect(r[0].gratis).toBe(true);
  });

  it("NVIDIA: a lista inteira é o caminho gratuito (créditos de boas-vindas)", () => {
    const r = classificarModelosDoProvedor("nvidia", ["nvidia/a", "nvidia/b"]);
    expect(r.every((m) => m.gratis)).toBe(true);
  });

  it("provedor pago: grátis só quando o provedor disser", () => {
    const r = classificarModelosDoProvedor("anthropic", ["claude-a", "claude-b"], ["claude-b"]);
    expect(r.find((m) => m.id === "claude-b")?.gratis).toBe(true);
    expect(r.find((m) => m.id === "claude-a")?.gratis).toBe(false);
  });

  it("deduplica, tira espaço e ignora vazio", () => {
    const r = classificarModelosDoProvedor("openrouter", [" a ", "a", "", "b"]);
    expect(r.map((m) => m.id)).toEqual(["a", "b"]);
  });
});

describe("escolherModeloInicial — o pré-escolhido da tela", () => {
  it("prefere o primeiro grátis", () => {
    expect(
      escolherModeloInicial([
        { id: "pago", gratis: false },
        { id: "gratis", gratis: true },
      ]),
    ).toBe("gratis");
  });

  it("sem grátis, cai no primeiro da lista", () => {
    expect(escolherModeloInicial([{ id: "pago", gratis: false }])).toBe("pago");
  });

  it("lista vazia devolve string vazia", () => {
    expect(escolherModeloInicial([])).toBe("");
  });
});
