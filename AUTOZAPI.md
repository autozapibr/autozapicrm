# AutoZapiCRM — espelho do app em produção

Este repositório guarda o estado do app que roda em **https://crm.autozapi.com**
(snapshot de 15/12/2026, base atualizada para v1.162.1 em 26/12/2026).

## Base
- Upstream: https://github.com/melgarafael/DeskcommCRM (MIT)
- Base atual do repositório: **v1.162.1** — commit `f9cc5fcb2b997510052d36b69332cf52d9fa5821` (19/12/2026)
- Produção em 26/12/2026: **v1.162.1** (imagem oficial `ghcr.io/melgarafael/deskcommcrm:1.162.1`), sem os patches
  AutoZapi (Zapito, menu em acordeão, agenda 2000) — a atualização pelo botão do app em 26/12 11:38 UTC
  devolveu `APP_IMAGE` para a imagem oficial.
- Imagens próprias (CI `publicar.yml`): `ghcr.io/autozapibr/deskcommcrm-{app,worker,scheduler}:producao`
- O código aqui é **idêntico ao upstream nessa tag** (árvore limpa, sem commits próprios).
  Não há melhorias de código nossas — o que é "nosso" está em configuração (ver abaixo).

## O que é nosso (configuração, não código)
Servidor: Hostinger VPS (`/opt/deskcommcrm`, clone do upstream detached em v1.143.0).
- Marca via env: `APP_NAME="AutoZapiCRM"`, `APP_LOCALE=pt-BR`, `APP_ACCENT_HEX=#25d366`,
  `APP_LOGO_URL=https://autozapi.com/assets/img/crm/autozapi-logo-claro.png`
- Supabase próprio: `wacrm.sb.autozapi.com` (projeto `kqycoivgugtgnkaagrqm`, "deskcrm", sa-east-1)
- WAHA `latest-2026.11.1`, worker, scheduler, srh, redis (ver compose de produção)
- Trial / settings de organização em `organizations.settings.autozapi` (dado, não código)
- Valores sensíveis ficam só em `/opt/deskcommcrm/.env` no servidor — nunca neste repo.

## Como atualizar (quando decidirmos)
1. Acompanhar releases do upstream (tags `v1.x.y`).
2. Produção hoje: `git fetch && git checkout vX.Y.Z` + `docker compose -f docker-compose.prod.yml pull && up -d`.

_Nota: snapshot veio da mesma tag v1.143.0 que está rodando; histórico do upstream não foi importado._
