# OneDrive CLI — instruções do projeto

## Objetivo

CLI para o OneDrive pessoal (conta Microsoft, consumer) pelos endpoints do OneDrive web, irmã do [`teamscli`](https://github.com/DanielSLucas/teamscli): mesma stack, mesma estrutura, mesmos contratos de saída. O público é gente e agentes; a CLI precisa ser estável para scripts.

## Fluxo local

Se existir `AGENTS.local.md` na raiz (fora do git), leia-o também. Ao iniciar: ler este arquivo e `docs/conventions.md` (padrões de código, obrigatórios) e conferir `git status`.

## Direção técnica

- TypeScript com Node.js 24+, um único pacote, zero dependência de runtime. `node:sqlite` e `fetch` nativos.
- Só o serviço do OneDrive web, com endpoints mapeados (os poucos que a página não usa estão marcados) em `docs/web-api.md`, concentrados em `src/onedrive/`. Não usar Microsoft Graph. Nada fora de `onedrive/` conhece formato do serviço. Endpoint novo: capturar, atualizar o mapa e o drive simulado juntos.
- Só conta pessoal (authority `consumers`). OneDrive for Business e SharePoint estão fora do escopo.
- Device code é o único login. A CLI nunca recebe senha nem abre navegador. Refresh token no cofre do sistema.
- O token só vai para `my.microsoftpersonalcontent.com`. URL de download já traz autorização própria: tratar como segredo, nunca mostrar nem logar. Mensagem de erro do serviço pode trazer e-mail: mostrar só o código.
- `sync` espelha metadados (delta) em SQLite; não baixa conteúdo.
- `--read-only` bloqueia qualquer mutação remota ou local.
- Nada sobrescreve ou apaga por padrão: conflito é erro (`conflict`, 9); `rm` exige `--yes` e manda para a lixeira.

## Contrato da CLI

- stdout contém o resultado; progresso e diagnóstico vão para stderr.
- `--json` devolve `{"ok":true,"data":…}` ou `{"ok":false,"error":…}`; `--events` emite NDJSON no `sync`.
- Códigos de saída em `src/errors.ts`. Mudar qualquer um desses é quebra de contrato.

## Teste contra conta real

Só com autorização do dono da conta e só dentro de uma pasta própria (`/onedrivecli-test`), criada e removida pelo teste. Não ler em massa, mover, alterar nem apagar item existente. `sync` real só com `--folder /onedrivecli-test` e `--store` temporário.

## Commits

- Pequenos e coerentes, Conventional Commits com escopo (`feat(onedrive): …`), com `npm run check` e `npm test` verdes.
- Nunca versionar token, e-mail, nome ou conteúdo de arquivo pessoal, banco real nem tráfego capturado. Fixtures são sintéticas.
