/**
 * OS MODELOS DE UMA CHAVE — e quais deles são GRÁTIS.
 *
 * O passo de treinar pedia a chave e nenhuma escolha de modelo: quem colava a
 * chave via a lista só depois, no painel de Provedores, e a lista que ele
 * encontrava vinha do catálogo curado (`ai_models`) — que não tem linha para
 * os provedores que mais interessam a quem está testando (NVIDIA, OpenCode
 * Zen, OpenCode Go). O efeito era o pior desfecho possível no primeiro passo
 * do produto: a chave era aceita, o atendente nascia em rascunho e a tela
 * dizia "a lista de modelos desta empresa de IA ainda não chegou nesta
 * instalação".
 *
 * A lista daqui vem da própria API do provedor, devolvida pelo teste da chave
 * (`validateProviderKey`), e a marcação "grátis" tem a mesma régua para todos:
 *
 *  - **OpenRouter**: o sufixo `:free` é o degrau gratuito do agregador.
 *  - **OpenCode Zen**: `cost.text.input.price` e `cost.text.output.price`
 *    zerados (o `GET /models` dele publica o preço por token) e o sufixo
 *    `-free` nos ids em que a API não manda `cost`.
 *  - **NVIDIA (NIM)**: o provedor nasce com créditos grátis — a lista inteira
 *    é o caminho sem cartão.
 *  - **demais**: só é grátis o que o provedor disser (`gratuitosInformados`).
 *
 * A ordenação é a regra comercial: **grátis primeiro**, mantendo a ordem
 * original da API dentro de cada grupo — quem está testando vê primeiro o que
 * não vai gerar cobrança.
 */
export interface ModeloDaChave {
  id: string;
  gratis: boolean;
}

/** Provedores cuja lista inteira entra no caminho gratuito. */
const PROVEDORES_TODOS_GRATIS = new Set(["nvidia"]);

function ehGratuito(provider: string, id: string, informados: ReadonlySet<string>): boolean {
  if (PROVEDORES_TODOS_GRATIS.has(provider)) return true;
  if (provider === "openrouter") return id.endsWith(":free");
  if (provider === "opencode-zen") {
    if (informados.has(id)) return true;
    return /(?:^|[-_/])free$/i.test(id);
  }
  return informados.has(id);
}

export function classificarModelosDoProvedor(
  provider: string,
  modelos: readonly string[],
  gratuitosInformados: readonly string[] = [],
): ModeloDaChave[] {
  const informados = new Set(gratuitosInformados);
  const vistos = new Set<string>();
  const lista: ModeloDaChave[] = [];
  for (const bruto of modelos) {
    const id = (bruto ?? "").trim();
    if (!id || vistos.has(id)) continue;
    vistos.add(id);
    lista.push({ id, gratis: ehGratuito(provider, id, informados) });
  }
  return [...lista.filter((m) => m.gratis), ...lista.filter((m) => !m.gratis)];
}

/**
 * O modelo que a tela deixa pré-escolhido: o primeiro grátis, se houver; senão
 * o primeiro da lista. É o mesmo critério da ordenação — o padrão é a resposta
 * a "qual usar sem gastar nada".
 */
export function escolherModeloInicial(modelos: readonly ModeloDaChave[]): string {
  if (modelos.length === 0) return "";
  const primeiro = modelos.find((m) => m.gratis) ?? modelos[0];
  return primeiro ? primeiro.id : "";
}
