// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import { ZapitoMessageContent } from "./ZapitoMessageContent";

describe("ZapitoMessageContent", () => {
  it("renderiza tabelas, negrito, itálico, sublinhado, tachado, código e links internos sem símbolos crus", () => {
    const markdown = [
      "### Visão geral",
      "",
      "| Indicador | Valor |",
      "|---|---|",
      "| Funis ativos | 2 |",
      "| Negócios abertos | 19 |",
      "",
      "### Funis em operação",
      "",
      "1. **Orçamentos** *(funil padrão)* — __atenção__ e ~~antigo~~ em [Kanban](/app/kanban)",
      "  - Etapa `crm_leads` pronta",
      "",
      "> Dica prática: revise o funil antes de publicar.",
    ].join("\n");

    const { container } = render(<ZapitoMessageContent content={markdown} />);

    // Tabela real sem '|---|' visível
    const table = container.querySelector("table");
    expect(table).not.toBeNull();
    expect(container.textContent).not.toContain("|---|");
    expect(screen.getByText("Funis ativos")).toBeTruthy();
    expect(screen.getByText("19")).toBeTruthy();

    // Formatação semântica sem símbolos crus
    expect(container.querySelector("strong")?.textContent).toBe("Orçamentos");
    expect(container.querySelector("em")?.textContent).toBe("(funil padrão)");
    expect(container.querySelector("u")?.textContent).toBe("atenção");
    expect(container.querySelector("del")?.textContent).toBe("antigo");

    const link = container.querySelector("a");
    expect(link?.getAttribute("href")).toBe("/app/kanban");
    expect(link?.textContent).toBe("Kanban");

    // snake_case dentro de code ou texto não vira itálico acidental
    expect(container.querySelector("code")?.textContent).toBe("crm_leads");

    // Citação e listas
    expect(container.querySelector("blockquote")?.textContent).toContain("Dica prática");
    expect(container.querySelector("ol")).not.toBeNull();
    expect(container.querySelector("ul")).not.toBeNull();
  });

  it("não transforma snake_case em itálico no texto comum", () => {
    const { container } = render(
      <ZapitoMessageContent content="Tabela crm_leads e funis_ativos com _destaque_." />,
    );

    const ems = container.querySelectorAll("em");
    expect(ems).toHaveLength(1);
    expect(ems[0]?.textContent).toBe("destaque");
    expect(container.textContent).toContain("crm_leads");
    expect(container.textContent).toContain("funis_ativos");
  });
});
