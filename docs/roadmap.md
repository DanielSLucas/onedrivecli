# Plano de implementação

## Contexto

`onedrivecli` é uma CLI open source (MIT) para o OneDrive pessoal, irmã do `teamscli`: dá a pessoas e agentes acesso aos arquivos pelo terminal, com espelho local dos metadados em SQLite e busca offline.

## Restrições

- Só o serviço do OneDrive web ([mapa](web-api.md), que marca os endpoints não vistos na página), como o teamscli faz com o Teams; Microsoft Graph não é usado. Só conta pessoal (`consumers`).
- Device code é o único login. Refresh token em cofre do sistema.
- Node.js 24+, TypeScript sem build em desenvolvimento, sem dependência de runtime.
- stdout para resultado, stderr para progresso; `--json` e `--events` estáveis, porque agentes dependem deles.
- Testes contra um drive simulado, com dados inventados. Nenhum dado real no repo.
- Código, mensagens da CLI e documentação pública em inglês; `AGENTS.md` e este arquivo em português.

## Fora do escopo

OneDrive for Business e SharePoint; sincronizar conteúdo de arquivos (isso é papel do cliente oficial); interface gráfica.

## Entregue

- Login, contas isoladas, `doctor`, cota.
- Navegação e busca: `ls`, `tree`, `stat`, `search`, `recent`, `shared list`.
- Transferência: `download`, `upload` com sessão retomável, `uploads list|cancel`.
- Organização: `mkdir`, `mv`, `cp`, `rm` (lixeira), `restore`.
- Compartilhamento: `links create`, `permissions list|invite|update|remove`.
- Versões: `versions list|download|restore`.
- Espelho local: `sync` (`--folder`, `--follow`, `--events`), `store stats`, `ls`, `tree`, `stat`, busca e recentes offline; os mesmos comandos respondem do espelho quando a rede falha.

## Próximos passos

- CI no GitHub Actions: check, test e `verify:pack`.
- Publicação no npm (exige autorização explícita).

## Pendências conhecidas

- `recent` usa uma lista que a página não usa mais; pode parar. `recent --offline` é a alternativa.
- `restore` exige o id mostrado pelo `rm`. A página lista a lixeira por `/_api/v2.1/sites/<site>/recyclebin/items`; falta um comando para isso.
- A busca online só olha nomes. A da página, com conteúdo, usa outro serviço e outro token.
- `permissions invite|update`, atalhos para pastas de outras pessoas e escrita em drive alheio não foram testados com conta real.
- Um segredo ilegível de uma conta faz `accounts list` falhar para todas (mesmo comportamento do teamscli).
- `auth logout` ao mesmo tempo que outro comando renova o token pode deixar o login salvo de novo (mesmo comportamento do teamscli).
- Dois `sync` iniciados no mesmo instante sobre um lock órfão podem rodar juntos (janela de milissegundos, mesmo lock do teamscli).
