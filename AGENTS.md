# OneDrive CLI — instruções do projeto

## Objetivo

CLI para o OneDrive pessoal (conta Microsoft, consumer) via Microsoft Graph, irmã do [`teamscli`](https://github.com/DanielSLucas/teamscli): mesma stack, mesma estrutura, mesmos contratos de saída. O público é gente e agentes; a CLI precisa ser estável para scripts.

## Fluxo local

Se existir `AGENTS.local.md` na raiz (fora do git), leia-o também. Ao iniciar: ler este arquivo e `docs/conventions.md` (padrões de código, obrigatórios) e conferir `git status`.

## Direção técnica

- TypeScript com Node.js 24+, um único pacote, zero dependência de runtime. `node:sqlite` e `fetch` nativos.
- Só Microsoft Graph v1.0, concentrado em `src/graph/`. Nada fora de `graph/` conhece formato do Graph.
- Só conta pessoal (authority `consumers`). OneDrive for Business e SharePoint estão fora do escopo.
- Device code é o único login. A CLI nunca recebe senha nem abre navegador. Refresh token no cofre do sistema.
- O token só vai para `graph.microsoft.com`. URL de upload, download e cópia já traz autorização própria: tratar como segredo, nunca mostrar nem logar.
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

- Pequenos e coerentes, Conventional Commits com escopo (`feat(graph): …`), com `npm run check` e `npm test` verdes.
- Nunca versionar token, e-mail, nome ou conteúdo de arquivo pessoal, banco real nem tráfego capturado. Fixtures são sintéticas.
