import { notFound } from "next/navigation";

import { loadAuthUser } from "@/lib/auth/server";

export const metadata = { title: "Atualização do sistema" };
export const dynamic = "force-dynamic";

/**
 * AutoZapi: o controle de versão e as atualizações deste sistema ficam no painel AutoZapi
 * (sb.autozapi.com, aba Atualizações). A tela do projeto original atualizava pelas imagens
 * dele e apagaria as melhorias do AutoZapi — aqui fica só o aviso, sem versão e sem botão.
 */
export default async function Page() {
  const user = await loadAuthUser();
  if (!user?.is_platform_admin) notFound();
  return (
    <div className="mx-auto w-full max-w-2xl px-6 py-8">
      <p className="text-sm">
        As atualizações deste sistema são controladas pelo painel AutoZapi:{" "}
        <a href="https://sb.autozapi.com" className="underline" rel="noreferrer">
          sb.autozapi.com
        </a>
        , aba Atualizações.
      </p>
    </div>
  );
}
