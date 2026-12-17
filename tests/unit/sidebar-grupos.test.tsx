/**
 * Sidebar agrupado por objetivo. O que estes testes protegem:
 *
 *  - a hierarquia existe (o usuário reclamou de 17 itens no mesmo peso visual);
 *  - Funis é alcançável sem passar por Configurações — o achado que originou tudo;
 *  - agrupar não criou cabeçalho órfão (grupo cujos filhos a permissão filtrou);
 *  - colapsado não renderiza título nenhum: 6 rótulos em 64px seria ilegível.
 *
 * A regra de quem-vê-o-quê é do registro e está coberta em
 * `navegacao-registry.test.ts`; aqui é a superfície.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { Sidebar } from "@/components/shell/Sidebar";
import type { ActiveOrg, AuthUser } from "@/lib/auth/types";
import { validarCssPersonalizado } from "@/lib/branding/css-personalizado";
import { NAV_GROUPS } from "@/lib/navigation/catalogo";

const authRef: { user: Pick<AuthUser, "is_platform_admin">; activeOrg: ActiveOrg | null } = {
  user: { is_platform_admin: false },
  activeOrg: null,
};

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => authRef,
  usePermission: () => false,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: vi.fn() }),
  usePathname: () => "/app/inbox",
}));
vi.mock("@/components/connections/ConnectionHealthDot", () => ({
  ConnectionHealthDot: () => null,
}));
// Os contadores leem pelo React Query; aqui não há provider, e o NÚMERO não é
// o objeto destes casos (mora em contador-de-casos/contador-da-fila.test.tsx).
// O dublê desenha um marcador vazio: o que se mede aqui é ONDE o Sidebar o põe.
vi.mock("@/components/shell/ContadorDeCasos", () => ({
  ContadorDeCasos: ({ compacto }: { compacto: boolean }) => (
    <span data-testid="marcador-casos" data-compacto={String(compacto)} />
  ),
}));
vi.mock("@/components/shell/ContadorDaFila", () => ({
  ContadorDaFila: ({ compacto }: { compacto: boolean }) => (
    <span data-testid="marcador-fila" data-compacto={String(compacto)} />
  ),
}));
vi.mock("@/components/shell/ContadorDeTarefas", () => ({
  ContadorDeTarefas: ({ compacto }: { compacto: boolean }) => (
    <span data-testid="marcador-tarefas" data-compacto={String(compacto)} />
  ),
}));
vi.mock("@/app/actions/shell/toggleSidebar", () => ({
  toggleSidebar: vi.fn(),
}));
// Busca a versão via react-query; sem QueryClientProvider ele lança, e o
// rodapé de versão não é o que estes testes examinam.
vi.mock("@/components/shell/VersionFooter", () => ({
  VersionFooter: () => null,
}));

function comoPapel(role: ActiveOrg["role"]) {
  authRef.user = { is_platform_admin: false };
  authRef.activeOrg = { orgId: "org-1", name: "Org", role };
}

afterEach(cleanup);

describe("Sidebar agrupado", () => {
  it("renderiza os títulos de grupo na ordem de uso", () => {
    comoPapel("admin");
    render(<Sidebar collapsed={false} />);
    const titulos = screen
      .getAllByRole("heading")
      .map((el) => el.textContent?.trim())
      .filter(Boolean);
    // Organização não tem título aqui: seu hub (Configurações) vive no rodapé
    // fixo, fora da área que rola — medido, ele caía fora da dobra até em 1080px.
    expect(titulos).toEqual(["Atendimento", "CRM", "Agente de IA", "Canais", "Análise"]);
  });

  it("abre o CRM e mostra Etapas do funil direto, sem 'Ver tudo em CRM'", () => {
    comoPapel("admin");
    render(<Sidebar collapsed={false} />);
    // MENU EM ACORDEÃO: o grupo aberto lista TODAS as telas dele, então a tela
    // que antes ficava atrás do hub ("Ver tudo em CRM") aparece no próprio menu.
    // Fechado, o grupo não desenha link nenhum.
    expect(screen.queryByRole("link", { name: "Etapas do funil" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "CRM" }));
    expect(screen.getByRole("link", { name: "Etapas do funil" })).toHaveAttribute(
      "href",
      expect.stringMatching(/^\/app\//),
    );
    expect(screen.queryByRole("link", { name: /Ver tudo em/ })).toBeNull();
  });

  it("abrir um grupo fecha o que estava aberto; Atendimento nunca fecha", () => {
    comoPapel("admin");
    render(<Sidebar collapsed={false} />);
    const crm = screen.getByRole("button", { name: "CRM" });
    const ia = screen.getByRole("button", { name: "Agente de IA" });
    expect(crm).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(crm);
    expect(crm).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(ia);
    expect(ia).toHaveAttribute("aria-expanded", "true");
    expect(crm).toHaveAttribute("aria-expanded", "false");
    // Clicar no aberto fecha.
    fireEvent.click(ia);
    expect(ia).toHaveAttribute("aria-expanded", "false");
    // Atendimento é título simples (sem botão) e seus links ficam sempre à vista.
    expect(screen.queryByRole("button", { name: "Atendimento" })).toBeNull();
    expect(screen.getByRole("link", { name: /Inbox/ })).toBeTruthy();
  });

  it("o número de Casos mora no item de Casos, o da Fila no de Inbox e o de Tarefas no de Tarefas", () => {
    comoPapel("admin");
    render(<Sidebar collapsed={false} />);
    fireEvent.click(screen.getByRole("button", { name: "CRM" }));
    const fila = screen.getAllByTestId("marcador-fila");
    const tarefas = screen.getAllByTestId("marcador-tarefas");
    expect(fila).toHaveLength(1);
    expect(tarefas).toHaveLength(1);
    expect(fila[0]!.closest("a")).toHaveAttribute("href", "/app/inbox");
    // O contador de tarefas NÃO pode cair no item do Inbox nem no de Casos: ele
    // é do item que leva à tela de Tarefas (#3938).
    expect(tarefas[0]!.closest("a")).toHaveAttribute("href", "/app/tasks");
    // Um grupo por vez: Casos (Agente de IA) só aparece com o grupo dele aberto.
    expect(screen.queryAllByTestId("marcador-casos")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Agente de IA" }));
    const casos = screen.getAllByTestId("marcador-casos");
    expect(casos).toHaveLength(1);
    expect(casos[0]!.closest("a")).toHaveAttribute("href", "/app/ai/cases");
    cleanup();
    // Recolhido, o contador vira ponto — é o componente que decide, com esta dica.
    render(<Sidebar collapsed />);
    expect(screen.getByTestId("marcador-casos")).toHaveAttribute("data-compacto", "true");
    expect(screen.getByTestId("marcador-tarefas")).toHaveAttribute("data-compacto", "true");
  });

  it("e os dois itens de funil não disputam o mesmo nome", () => {
    comoPapel("admin");
    render(<Sidebar collapsed={false} />);
    fireEvent.click(screen.getByRole("button", { name: "CRM" }));
    expect(screen.getByRole("link", { name: "Funis" })).toHaveAttribute("href", "/app/kanban");
  });

  it("desenterra Audit Log — e Nuvemshop ficou de fora, por escolha", () => {
    comoPapel("admin");
    render(<Sidebar collapsed={false} />);
    // ⚠️ O CAMINHO MUDOU, A PROPRIEDADE NÃO. O que esta linha sempre prendeu é
    // que Audit Log deixou de existir só como card enterrado em Configurações.
    // Quando Atividades (PR #583) virou o quinto destino do grupo Análise e o
    // menu passou a rolar em 900px, a resposta foi o hub do grupo — como o
    // comentário de densidade do `Sidebar.tsx` já mandava. Audit Log foi para
    // dentro dele: a porta agora é "Ver tudo em Análise", nunca Configurações.
    //
    // Que a porta desemboca na tela é o e2e `navegacao.spec.ts` que percorre,
    // clicando; aqui prende-se que ela EXISTE, no grupo certo do sidebar.
    //
    // Canal oficial não está aqui de propósito: virou aba de Conexões no PR
    // #105, e Conexões é a porta.
    // No acordeão, abrir Análise já lista Audit Log: não há mais "Ver tudo em".
    expect(screen.queryByRole("link", { name: /Audit Log/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Análise" }));
    expect(screen.getByRole("link", { name: /Audit Log/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Ver tudo em/ })).toBeNull();

    // NUVEMSHOP SAIU, e esta linha é a reversão explícita de uma decisão que
    // este mesmo teste travava: a integração tinha sido "desenterrada" para o
    // menu justamente por não ter link nenhum. O dono do produto pediu para
    // ocultá-la — não usa a integração —, então o que era garantia virou o
    // contrário, e fica dito aqui para ninguém "consertar" de volta sem saber.
    //
    // Some do MENU, não do produto: a rota e a página seguem de pé e o ⌘K
    // continua achando (`searchable()` filtra por papel, nunca por `sidebar`).
    expect(screen.queryByRole("link", { name: /Nuvemshop/ })).toBeNull();
  });

  it("Configurações fica no rodapé, nunca dependendo de scroll", () => {
    comoPapel("admin");
    render(<Sidebar collapsed={false} />);
    const config = screen.getByRole("link", { name: /Configurações/ });
    expect(config).toHaveAttribute("href", "/app/settings");
    // Fora da <nav> que rola.
    const nav = screen.getByRole("navigation", { name: "Navegação principal" });
    expect(nav.contains(config)).toBe(false);
  });

  it("não deixa cabeçalho órfão quando a permissão esvazia o grupo", () => {
    // CANAIS é todo manager+/admin. Um agent não pode ver o título sozinho.
    comoPapel("agent");
    render(<Sidebar collapsed={false} />);
    const titulos = screen.getAllByRole("heading").map((el) => el.textContent?.trim());
    expect(titulos).not.toContain("Canais");
    expect(titulos).toContain("Atendimento");
  });

  it("só o trilho recolhido mantém a porta do hub (não há onde listar tudo em 64px)", () => {
    comoPapel("admin");
    render(<Sidebar collapsed />);
    expect(screen.getByRole("link", { name: /Ver tudo em IA/ })).toHaveAttribute("href", "/app/ai");
  });

  it("colapsado esconde os títulos mas mantém os links", () => {
    comoPapel("admin");
    render(<Sidebar collapsed />);
    expect(screen.queryAllByRole("heading")).toHaveLength(0);
    expect(screen.getByRole("link", { name: /Inbox/ })).toBeTruthy();
  });

  it("marca a rota atual com aria-current", () => {
    comoPapel("admin");
    render(<Sidebar collapsed={false} />);
    expect(screen.getByRole("link", { name: /Inbox/ })).toHaveAttribute("aria-current", "page");
    // "Kanban" saiu da interface; o item da mesma URL agora se chama "Funis".
    fireEvent.click(screen.getByRole("button", { name: "CRM" }));
    expect(screen.getByRole("link", { name: "Funis" })).not.toHaveAttribute("aria-current");
  });

  /**
   * CLASSE POR GRUPO É CONTRATO DO CSS PERSONALIZADO (#4463). O validador de
   * /admin/marca só aceita seletor de classe, e o título do grupo só tinha `id`:
   * não havia como dar cor a uma seção do menu. O que se prende aqui é que cada
   * grupo desenhado (o rodapé inclusive) carrega `nav-grupo` e `nav-grupo-<id>`,
   * aberto e recolhido, e que a classe de QUALQUER grupo do catálogo (inclusive
   * um que nascer depois) passa no validador — um id com ponto ou espaço viraria classe inalcançável.
   */
  it("cada grupo leva uma classe estável que o CSS personalizado alcança", () => {
    comoPapel("admin");
    const { container, unmount } = render(<Sidebar collapsed={false} />);
    fireEvent.click(screen.getByRole("button", { name: "CRM" }));
    const grupos = Array.from(container.querySelectorAll(".nav-grupo"));
    // `organizacao` é o rodapé fixo, desenhado fora do loop e sem título: leva
    // a classe comum do mesmo jeito, senão `.nav-grupo` pinta o menu pela metade.
    const ids = ["atendimento", "crm", "ia", "canais", "analise", "organizacao"];
    expect(grupos).toHaveLength(ids.length);
    grupos.forEach((grupo, i) => {
      expect(grupo).toHaveClass(`nav-grupo-${ids[i]}`);
      if (ids[i] !== "organizacao") {
        expect(grupo.querySelector(`h2#nav-grupo-${ids[i]}`)).not.toBeNull();
      }
    });
    expect(
      container.querySelector(".nav-grupo-crm")?.querySelector('a[href="/app/kanban"]'),
    ).not.toBeNull();
    // A doc ensina `.nav-grupo-crm .text-muted-foreground` porque o item da tela
    // aberta não tem essa classe: ele tem fundo de destaque, e a cor escolhida
    // para o fundo do menu sumiria ali (medido em 1,05:1 com `.rounded-md`).
    expect(container.querySelector('.nav-grupo [aria-current="page"]')).not.toBeNull();
    expect(container.querySelector('[aria-current="page"].text-muted-foreground')).toBeNull();
    unmount();

    const recolhido = render(<Sidebar collapsed />);
    expect(recolhido.container.querySelectorAll(".nav-grupo")).toHaveLength(ids.length);
    expect(recolhido.container.querySelector(".nav-grupo-atendimento")).not.toBeNull();

    for (const { id } of NAV_GROUPS) {
      const folha = validarCssPersonalizado(
        `.nav-grupo-${id} .rounded-md:hover { color: var(--color-accent); }`,
      );
      expect(folha.erro, id).toBeNull();
      expect(folha.css).toContain(`:root:root .nav-grupo-${id} .rounded-md:hover`);
    }
  });
});
