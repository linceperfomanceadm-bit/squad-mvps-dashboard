# CLAUDE.md

Mapa do projeto para quem vai mexer no código (Claude no chat, Claude Code no terminal ou outro dev). Descreve **como o app é por dentro**. Se algo aqui contradisser o código, o código vence — corrija este arquivo no mesmo commit.

Referências são por nome de arquivo e função, não por número de linha, para o documento não envelhecer a cada edição.

## Comandos

```bash
npm install
npm start          # servidor de dev do CRA em :3000 (lê .env.local)
npm run build      # build de produção em build/ (não versionado)
npx firebase deploy --only functions   # publica functions/ (Node 20)
```

Não há testes nem script de lint. O lint é só o `eslintConfig: ["react-app"]` que roda no `start`/`build`.

**Deploy:** a Vercel publica automaticamente a partir da `main` (`vercel.json`: rewrite de tudo para `/`, saída `build/`). O build roda com `CI=true`, então **qualquer warning de ESLint derruba o deploy** — import ou variável sem uso, dependência de hook faltando, `no-loop-func`. `functions/` é publicado à parte pelo Firebase CLI e não entra no build da Vercel.

**Versão no rodapé:** o `buildCommand` do `vercel.json` grava `REACT_APP_VERSAO` (commit) e `REACT_APP_BUILD_EM` (hora do build) antes do `npm run build`; `src/lib/versao.js` formata e o rodapé da sidebar (`Aside`, no `AppShell`) mostra "v 24/11 10:45 · d83e99c". Serve para conferir se alguém está com uma aba antiga aberta — já aconteceu de uma aba de antes de um deploy rodar código velho por dias e desfazer o trabalho dos outros. No `npm start` aparece "dev".

Variáveis obrigatórias: as seis `REACT_APP_FIREBASE_*` — sem elas o `initializeApp` recebe config indefinida e o app abre em branco.

> A CONFIRMAR: o comando de deploy das functions foi inferido de `firebase.json`; não há `.firebaserc` nem project id versionado.

## Fluxo de trabalho

- As alterações sobem pela interface web do GitHub: lápis para editar arquivo existente, "Create new file" para arquivo novo. Não usar "Add files via upload" (gera arquivo fantasma).
- Entrega de código é sempre o arquivo completo, nunca diff ou trecho.
- Antes de subir: checagem de sintaxe por arquivo com esbuild (`--loader=jsx`), bundle completo de `src/index.js` procurando `Could not resolve "./...`, e ESLint com a config `react-app`.

## Idioma

Código, comentários, textos de UI e semântica dos campos do Firestore são em **pt-BR**. Os comentários existentes são longos e explicam o *porquê* de cada regra (normalmente uma decisão da agência ou um formato legado de dado). Siga o mesmo tom.

## Arquitetura

Create React App (JavaScript, sem TypeScript, sem biblioteca de estado, sem framework de CSS). O Firebase é todo o backend: Firestore para dados, Auth para o login da equipe, Storage para uploads e uma Cloud Function.

### Constantes do domínio vivem num arquivo só

`src/lib/firebase.js` é a fonte única do domínio, não só a inicialização do SDK. Grupos de exports:

- **SDK** — `db`, `auth`, `storage`, `functions`
- **Login** — `AUTH_EMAIL_DOMAIN`, `loginIdToEmail`
- **Identidade** — `SECTORS`, `ADMIN_CONFIG`, `sectorTheme`, `CS_ROLES`, `SETORES_COM_PAINEL`, `SETORES_INDICADOS_PELA_CS`
- **Ciclo de vida do cliente** — `CLIENT_STAGES`, `stageOf`, `isStaffing`, `aceitaIndicacao`, `onboardingAgendado`, `naCarteira`, `STAFFING_ALERT_DAYS`, e a saída da base: `isInativo`, `CLIENTE_FORA`, `situacaoFora`, `isPausado`, `isEncerrado`
- **Contrato** — `CONTRACT_ALERT_DAYS`, `CONTRACT_STATUS`, `addMonths`, `contractState`, `contractNeedsAttention`
- **Cadastro / venda** — `SERVICE_SECTOR_MAP`, `SALE_SERVICES`, `PAYMENT_METHODS`, `RECURRENCE_SERVICES`, `REQUESTING_SECTORS`, `TIKTOK_SHOP`, `temTiktokShop`, `TIKTOK_SHOP_CORES`
- **WebDesign e ID Visual** — `WD_SERVICE_CONFIG`, `WD_WEB_SERVICES`, `ID_VISUAL_CONFIG`
- **Reporte da CS** — `REQUEST_STATUS`, `REQUEST_SECTORS`, `REQUEST_SLA_HOURS`
- **Quadros** — `SM_COLUMNS`, `TASK_COLUMNS`, `TASK_PRIORITIES`, `APPROVAL_STATUS`, `SLA_DAYS`
- **Portal** — `ECOMMERCE_PLATFORMS`, `PRODUCT_CATEGORIES`, `PORTAL_STATUS`
- **Entregas do contrato** — `ENTREGAVEIS`, `ENTREGA_SECTORS`, `ENTREGA_STATUS`, `CADASTRO_PENDENCIAS`, `HEALTH_STALE_DAYS`, `FLUXO_PARADO_DIAS`
- **Comercial** — `COMERCIAL_TEAM` (time Hunters, logo `/logos/hunters.png`)

**Mude a cor de um setor ou adicione um status aqui e o app inteiro acompanha.** Sempre consulte este arquivo antes de escrever um rótulo, cor ou status em outro lugar. Constante nova entra dentro do bloco correspondente — os outros arquivos importam por nome e o bundle quebra se o export não resolver.

Armadilha: **ID Visual saiu do WebDesign e foi para o Design.** É um bloco próprio do cliente, `idv`, do designer responsável (`ID_VISUAL_CONFIG`, renderizado por `IdVisualBoard.js`). A lista atual de serviços de Web é `WD_WEB_SERVICES`; `WD_SERVICE_CONFIG.id_visual` sobrevive só para clientes do fluxo antigo. Adicionar ID Visual a cliente que já está na casa é exclusivo do admin.

**Remover ID Visual** (marcado no cadastro sem ter sido vendido) é correção de cadastro: CS, líder e admin, na aba Serviços da edição do cliente (`IdVisualCadastro` em `cadastro/kit.js` → `acoes.removerIdv` → `idvRemover` no `useClients`). O designer não remove pelo painel dele — o card só orienta a pedir à CS. Regras do `idvRemover`:
- zera `contrato.hasIdVisual` junto com o bloco `idv` — sem isso, a próxima indicação de responsável do Design recria o bloco (`setSectorResponsibles`);
- ID Visual `finished` não sai (entrega feita);
- havendo um anterior em `idvHistory[]`, ele volta a ser o `idv` (e `hasIdVisual` continua `true`);
- nada é apagado de vez: o bloco removido vai para `idvRemovidos[]` com `removedAt`, `removedBy` e `motivo` (obrigatório), e aparece na ficha do cliente, em Entregas únicas (`EntregasCliente`);
- `responsibles.design` não é mexido — se o designer estava no cliente só pelo ID Visual, o admin tira pela aba Equipe.

### Setor TikTok Shop — sem painel, indicado pela CS

Desde nov/2026 o TikTok Shop tem setor próprio (`SECTORS.tiktokshop`), porque uma pessoa só cuida dessa frente. O serviço `tiktok_shop` sugere esse setor (`SERVICE_SECTOR_MAP`), então o cliente só de TikTok não precisa de Tráfego, Social ou Web marcados. Duas marcas no setor mudam o comportamento:

- `semPainel` — não tem rota, painel nem cartão na tela inicial (a `HomePage` tem a lista própria). Fica fora da criação e da atribuição de tasks: os seletores do Kanban usam `SETORES_COM_PAINEL`, não `SECTORS`. Continua em tudo que mostra a equipe do cliente (colunas do admin, quadro de responsáveis, Carteira) e no cadastro de colaborador.
- `indicadoPelaCs` (`SETORES_INDICADOS_PELA_CS`) — não tem líder. A CS escolhe a pessoa na aba Serviços do `ClienteForm` (bloco "Quem cuida do TikTok Shop", já marcada quando o setor tem uma pessoa só):
  - cadastro novo → entra em `responsibles` com `staffing.log` (`montarClienteNovo`); obrigatório só se houver alguém ativo no setor, senão a vaga fica pendente;
  - cliente em fluxo → vai em `corrigirFluxo` como `dados.diretos`;
  - cliente na base → `acoes.indicarDireto` (`setSectorResponsibles`, a mesma indicação do líder).
  No quadro de responsáveis da CS o setor entra em "Indicar responsáveis" e nunca em "Cobrar". Não conta como "líder já indicou" no `cancelStaffing`. Se nada falta quando o Kick Off é realizado (cliente só de TikTok Shop, ou líderes que indicaram durante o Kick Off), o `confirmKickoffCall` já fecha o quadro (`fechamentoDoQuadro`). O admin define pela aba Equipe, como os outros setores.

Setor novo com as mesmas características só precisa das duas marcas em `SECTORS`.

### Serviços de WebDesign por cliente

`src/lib/wdJobs.js`. O bloco `wd` do cliente é o serviço principal (legado, id `'main'`); serviços contratados depois ficam em `wdJobs[]` no mesmo documento — nunca cliente duplicado. Use `wdJobsOf(client)` para a lista normalizada e `WD_ACTIVE_STATUSES` para saber o que está em andamento. O mesmo arquivo exporta `asArray`, o normalizador de campos que podem ser string ou array.

**Relógio, pausa e pontuação (nov/2026).** O temporizador do Web deixou de ser lembrete: vale ponto. Tudo passa por `wdRelogio(client, job)` em `wdJobs.js` — card, visão geral, Entregas únicas da CS e conclusão. Não recalcule prazo de Web com data crua.
- Prazos em dias **corridos** (prazo combinado com o cliente): `WD_ONBOARDING_DIAS` a partir da call de onboarding, `WD_SERVICE_CONFIG[service].days` a partir de `productionStartedAt`.
- `WD_PRAZO_ZERADO_EM` (firebase.js): nenhum prazo começa e nenhum ponto conta antes dessa data. É o "zerar contagens" — data, não migração na base.
- **Pausa**: `job.pausa` (`pendente` → `ativa`) + histórico em `job.pausas[]` (`encerrada`, `recusada`, `cancelada`). O colaborador pede com justificativa; só vale depois que o líder do setor (`leaderOf` com `'webdesign'`) aprova, e aí conta desde o pedido. Pausa do líder já nasce ativa. Mudar de fase fecha a pausa. Ações em `useClients`: `wdPedirPausa`, `wdDecidirPausa`, `wdRetomar`.
- **Pontos** (`WD_PONTOS`): 1 por item do checklist para quem marcou (`checkedBy`); 5 no prazo / 2 fora para cada responsável quando o serviço sai da produção para finalizado ou recorrência — carimbado em `job.conclusao` por `wdConclusao` e nunca recalculado. Pontos são derivados do estado (`wdPlacarDoMes`, `wdRanking`), então "Reativar" arquiva o ciclo em `job.ciclos[]` antes de zerar o checklist. O placar aparece na Visão Geral do Web e o primeiro colocado no destaque do Web na TV.
- **Líder** troca tipo (`wdTrocarServico`, refaz o checklist mantendo itens de mesmo nome; espelha `contrato.wdService` no principal) e responsáveis (`wdTrocarResponsaveis`, sincroniza `responsibles.webdesign`) pelo lápis do card. Trocas ficam em `trocas[]` / `trocasServico[]`.

### Camada de dados = hooks com listeners ao vivo

`src/hooks/use*.js` são a camada de dados de tudo que uma tela renderiza. Cada hook abre um `onSnapshot`, mapeia `{ id, ...data }` para o estado e expõe funções de CRUD. Sem cache, sem normalização, sem store global — o componente assina chamando o hook e toda aba aberta atualiza em tempo real.

**Leitura custa — cada listener relê tudo a cada abertura do app.** O Firestore cobra uma leitura por documento que o listener devolve, a cada abertura, F5, aba nova e volta depois de 30 min parado (o cache local só poupa dentro desses 30 min). `getDocs` não usa o cache: cobra o resultado inteiro toda vez. Listener na coleção inteira de algo que só cresce estoura a cota (aconteceu com `tasks` em 22/out/2026: 74 mil leituras num dia, contra 50 mil do plano gratuito; e de novo em 26/out, 72 mil, porque a janela de 8 semanas cobria quase todo o histórico de um app que começou em set/2026). Por isso **a leitura é por papel**:
- `useTasks` ouve as tasks abertas e as concluídas desde `inicioJanelaTasks(agora, isAdmin)`: **admin** = início do mês passado ou `TASKS_RECENTES_SEMANAS` atrás (Visão Geral e Relatórios); **demais** = dia 1 do mês corrente (Kanban, visão do setor e sino só olham o mês). O histórico mais antigo só existe no admin, sob demanda: os Relatórios (`AdminCharts`) chamam `carregarHistorico` quando o período escolhido passa da janela (leitura única, guardada na sessão).
- `useRequests`: só a **CS** (`sector === 'cs'`) ouve a coleção inteira (arquivo de encerradas). Os demais ouvem `status in ['open','answered']`, que é tudo o que caixa de entrada, contador e notificação mostram.
- O papel é lido dentro do hook (via `useAuth`), não passado por quem chama: todas as instâncias numa sessão (painel + sino) montam a **mesma** consulta, e o Firestore cobra uma vez só por consulta repetida. Hook novo que roda no sino ou em vários painéis segue a mesma regra.

Coleção nova que só cresce segue o mesmo padrão: recorte ao vivo pelo que a tela mostra, histórico sob demanda. Painel de setor não mostra contagem "de todos os tempos" nem de meses anteriores de tasks.

Coleções do Firestore: `clients`, `collaborators`, `tasks`, `requests`, `dayTasks` (agenda pessoal, filtrada por `ownerId`), `documents` (+ subcoleção `versions`), `planejamentos`, `vm_marcacoes`, `portal_clients`, `portal_products`, `userIndex` (escrito só pelas functions) e o `app_config` (`general` para a TV operacional e a agenda; `comercial` e `comercial_AAAA-MM` para o comercial).

Três arquivos acessam o Firestore direto, cada um por um motivo:

- `contexts/AuthContext.js` — lê o doc do colaborador durante o login, antes de qualquer hook montar; grava só `firstAccess` na troca de senha
- `contexts/PortalAuthContext.js` — login do portal e `lastLoginAt`
- `pages/sectors/DocPrintPage.js` — um `getDoc` sem listener, para o documento não mudar no meio da geração do PDF

Tela nova deve consumir hook. Acesso direto só com motivo forte e comentado.

**Toda gravação passa pela trava (`src/lib/gravacoes.js`).** `addDoc`, `setDoc`, `updateDoc`, `deleteDoc`, `runTransaction` e `writeBatch` são importados de lá, nunca direto de `firebase/firestore` — mesma assinatura e mesmo retorno. A trava conta as gravações de cada aba (60 em 10s, 900 em 10 min, 1500 em 1h) e, se uma aba passar disso, pausa só aquela aba até recarregar e mostra o `TravaGravacoesAviso` (montado no `App.js`). Existe porque, em 15/out/2026, um loop no editor do Lince Docs queimou a cota diária de gravações do Firebase e parou o app inteiro. O stack de quem disparou a trava vai para o console.

### Storage

Três áreas independentes no mesmo bucket:

- `brand-hub/{clientId}/{id}_{arquivo}` — materiais do Brand Hub/Cofre, indexados no cliente em `brandbook.materials`
- `contratos/` e `briefings/` — anexos do cadastro. Pastas separadas de propósito: o contrato tem CPF, CNPJ e valores e **nunca aparece em nenhuma tela** do app
- `portal-products/{portalClientId}/{productId}/{arquivo}` — fotos de produto do portal
- `planejamentos/{planoId}/{postId}/{arquivo}` — artes dos posts do planejamento (imagem ou vídeo, até `MIDIA_MAX_MB`). A página pública usa a URL com token do `getDownloadURL`, então o anônimo não precisa de leitura no Storage

Downloads do Storage dependem de uma política de CORS no bucket (GET com `Content-Type` e `Content-Disposition`).

### Dois sistemas de login independentes

- **Equipe** — `src/contexts/AuthContext.js`. O usuário digita um `loginId`, convertido em e-mail sintético (`loginIdToEmail`) para o Firebase Auth. O perfil (setor, csRole, leaderOf) fica no documento de `collaborators`, ligado por `authUid`. **Quem é da equipe e quem é admin é decidido no servidor**, não no navegador (ver "Acesso decidido no servidor" abaixo). Existe **migração preguiçosa**: contas anteriores ao Auth ainda guardam `password` em texto no Firestore; no primeiro login a função `migrarConta` confere essa senha, cria a conta no Auth e apaga o campo. Toda chamada no login passa por `withTimeout` — nada pode pendurar a tela.
- **Clientes do portal** — `src/contexts/PortalAuthContext.js`. Totalmente separado: usuário + hash SHA-256 conferido em `portal_clients`, sessão em `sessionStorage`. Nunca toca o Firebase Auth.

Criar colaborador usa uma **instância secundária e descartável do Firebase** (`useCollaborators.js`), porque `createUserWithEmailAndPassword` na instância padrão deslogaria o admin. Redefinir a senha de outra pessoa exige o Admin SDK, por isso a Cloud Function `resetCollaboratorPassword`.

### Acesso decidido no servidor

`functions/index.js`, desde 22/out/2026. Antes o admin era decidido no front, com uma senha reserva no código e um `userIndex` gravado pelo próprio usuário — e o repositório é público. **Nunca volte a decidir acesso no navegador nem a escrever credencial em código, `.env` ou documento**: todo `REACT_APP_*` é compilado para o bundle.

- `sincronizarAcesso` (callable, chamada a cada login e abertura do app) calcula o acesso pela conta do Auth e grava **custom claims** no token: `{ acessoV, staff, admin, collabId, trocarSenha }`. O front só lê o token (`getIdTokenResult`).
- Vínculo com o colaborador é só por `collaborators.authUid`. Ligar pelo loginId do e-mail deixaria qualquer um que criasse a conta antes do colaborador assumir o perfil dele — o cadastro pelo navegador segue ligado (criação de colaborador e TV anônima dependem dele).
- `active: false` no colaborador corta o acesso de verdade (antes só bloqueava a migração). Doc sem o campo é ativo.
- **Admin master** é a conta do Auth sem doc com o e-mail de um ID em `ADMINS_MASTER` (`admin`). Nunca apague essa conta no console: poderia ser recriada por outra pessoa. A senha dele anterior a 22/out/2026 é tratada como vazada: `trocarSenha` obriga a troca na tela de primeiro acesso, conferida pelo `tokensValidAfterTime` do Auth.
- `migrarConta` (callable sem login) faz a migração preguiçosa no servidor; `resetCollaboratorPassword` confere admin nos dados do servidor a cada chamada, nunca no `userIndex`.
- `userIndex` virou espelho escrito só pelas functions. Nada deve confiar nele enquanto as regras não travarem a escrita.
- `ACESSO_V` existe nos dois lados (`functions/index.js` e `AuthContext.js`) e muda junto.
- Ordem de publicação quando mexer nisso: functions primeiro, depois a `main`.
- **Plano B no front** (`perfilLegado` em `AuthContext.js`): se a `sincronizarAcesso` não responde e o token nunca passou por ela, o front aplica as mesmas regras lendo direto — colaborador pelo doc ligado ao `authUid` (desativado ou sem doc fica de fora), admin master pelo e-mail, com a troca obrigatória conferida pelo `passwordUpdatedAt` da própria conta (`accounts:lookup` do Auth). `ADMINS_MASTER` e `SENHA_MASTER_VALIDA_DESDE` existem nos dois lados.
- **Estado em 22/out/2026: as functions não estão no ar.** O projeto está sem cobrança ativa (plano Spark), e sem cobrança o Google não publica nem roda Cloud Functions — nem a `resetCollaboratorPassword` antiga. O app inteiro roda pelo plano B. No Spark valem as cotas diárias gratuitas do Firestore (50 mil leituras e 20 mil gravações por dia); estourou leitura nesse dia. Publicar as functions exige ligar o plano Blaze antes.
- A `api` usa o segredo `SQUAD_API_KEY` do Secret Manager, que ainda não existe. O deploy de qualquer function do arquivo exige o segredo criado (`firebase functions:secrets:set SQUAD_API_KEY`), porque a CLI resolve os parâmetros do arquivo inteiro antes de filtrar por `--only`.

> PENDENTE — regras do Firestore. As publicadas (lidas em 22/out/2026, ainda fora do repo) tratam como `isStaff()` **qualquer conta não anônima**, e o cadastro de conta pelo navegador está ligado: quem criar uma conta com a chave pública do app lê e grava quase tudo. `collaborators` tem leitura pública (`if true`) e `portal_clients`/`portal_products` são abertas. Correção: `isStaff()` precisa exigir vínculo real com a equipe (token das functions, ou, sem elas, um doc que só o admin grava), travar `isAdmin`, `active`, `sector`, `leaderOf`, `csRole`, `loginId` e `authUid` em `collaborators` para não admins e bloquear escrita do cliente em `userIndex`.

### Rotas e controle de acesso

`src/App.js` concentra todas as rotas e o `ProtectedRoute`, cujas flags são o modelo de acesso: `requireSector`, `requireAdmin`, `requireCsRole` e `allowAdmin` (rota compartilhada entre um setor e o admin). Admin é redirecionado para `/admin` a menos que a rota permita.

| Rota | Guarda |
|---|---|
| `/` · `/login/:sectorId` · `/first-access` | pública |
| `/webdesign` `/socialmedia` `/design` `/videomaker` `/trafego` | `requireSector` |
| `/cs` · `/cs-comercial` | só redirecionam para `/cs-operacional` (`CSRedirect`) |
| `/cs-operacional` | `requireCsRole="operacional"` |
| `/documentos/:docId` · `/documentos/:docId/imprimir` | `requireSector="socialmedia"` + `allowAdmin` |
| `/admin` | `requireAdmin` |
| `/tv` | nenhuma — painel público, login anônimo, só leitura, carregado sob demanda |
| `/tv/comercial` | nenhuma — TV da sala comercial, mesma lógica da `/tv` |
| `/aprovar/:token` | nenhuma — aprovação do planejamento pelo cliente, login anônimo; o token é o id do documento em `planejamentos` |
| `/portal/login` · `/portal` | `PortalProtectedRoute` (login do portal, não da equipe) |

**A CS é um time só.** Não existe mais CS Comercial: toda a CS faz o fluxo inteiro, do cadastro à entrada do cliente na base. `CS_ROLES` tem só `operacional`; colaboradores antigos com `csRole: 'comercial'` caem no mesmo painel, e `/cs-comercial` ficou como redirecionamento. O setor Comercial (SDR/Closer) foi removido — o cadastro manual pela CS é a única porta de entrada de cliente.

**Líder da CS = líder do comercial.** Não é setor nem rota própria: é quem tem `'cs'` em `leaderOf`. Entra pelo acesso da CS, mas o `CSOperacionalDashboard` vira um painel **só de gestão** (`modoGestao`): Gestão do Time, Carteira de todas as CSs, Comercial e Agenda — sem cadastro, Kick Off, onboarding ou solicitações. A etiqueta do usuário mostra "LÍDER DA CS".

As guardas do front são só UX — a barreira real são as regras do Firestore. Toda coleção nova precisa de regra separando equipe (`isStaff()`) de acesso anônimo (`isAnon()`); o anônimo (Painel de TV) só lê `tasks`, `clients` e `app_config`. Exceção: em `planejamentos` qualquer usuário logado (inclusive o anônimo do link) pode dar `get` — nunca `list` — e o anônimo só pode atualizar `respostas` e `respondidoEm` (`diff().affectedKeys().hasOnly(...)`). `vm_marcacoes` é só equipe.

> A CONFIRMAR: as regras publicadas não estão versionadas (não há `firestore.rules` no repo nem chave `firestore` no `firebase.json`). O README ainda sugere regra aberta e pode estar desatualizado.

### Motor de horário comercial

`src/lib/taskTime.js` calcula tudo em **tempo útil** (seg–sex, 09:00–18:48, `BUSINESS_DAY`): tempo de cada pessoa na tarefa, execução × refação × aprovação, e um relógio de prazo que *congela* enquanto a tarefa está em aprovação e devolve `pausedMs` se ela voltar. Nunca calcule duração com subtração crua de datas — use `taskTimeStats` / `deadlineState` / `businessMsBetween`.

**"No prazo" tem uma resposta só: `isTaskOnTime(task)`.** Quem decide é a *primeira* entrega (envio para aprovação), carimbada em `firstDeliveredAt` / `firstDeliveredOnTime`; a espera do aprovador e as rodadas de ajuste nunca viram atraso — ajuste é `reworkMs`. `deliveredOnTime` (última rodada) é só informação. TV, Relatórios, Extrato, badge e tela de conclusão leem essa função; não recrie a regra comparando `completedAt` com `deadline`.

**Troca de aprovador (nov/2026).** Com a task já na coluna de aprovação, o admin passa a aprovação para outra pessoa pelo modal da task (`trocarAprovador` em `useTasks.js`). Em aprovação o responsável da task é o aprovador, então a troca reescreve `responsibleName(s)`/`responsibleSector(s)` e nada mais: entrega, `deliveredBy*` e o carimbo de "no prazo" ficam os da primeira entrega, e o prazo segue congelado (`approvalStartedAt` não muda). O evento `approver_changed` na timeline é de posse (`OWNERSHIP_ACTIONS`): o tempo de aprovação até a troca fica com quem saiu e o resto com quem entrou. Quem recebe ganha o aviso de "Task aguardando sua aprovação" pelo `NotificationCenter`.

O mesmo relógio mede o SLA do Reporte da CS (`REQUEST_SLA_HOURS`, de 4h urgente a 72h baixa). Ele ordena a fila e sinaliza estouro; não bloqueia nada. O SLA de produção de Design/Vídeo (`SLA_DAYS`) é visível só no admin, nunca para o colaborador.

### Ciclo de vida do cliente

A CS conduz tudo; os líderes de setor só indicam os responsáveis.

- `kickoff` — cadastrado. A CS agenda e realiza a call de Kick Off. Desde 30/nov/2026 os líderes **já podem indicar** o time aqui (`aceitaIndicacao`: Kick Off ou staffing) — antes a primeira indicação só abria no staffing e o setor ficava "aguardando o líder" sem ninguém conseguir agir. Indicação no Kick Off não muda o estágio: com o quadro completo, o `confirmKickoffCall` fecha direto para o onboarding.
- `staffing` — Kick Off realizado, falta responsável em algum setor. Os líderes terminam de indicar o time e, **em paralelo**, a CS já pode agendar a call de onboarding.
- `onboarding` — quadro completo (com ou sem call agendada).
- `live` — call de onboarding realizada. Só é possível marcar a call como realizada com o quadro completo.

Até a call de onboarding ser **agendada**, o cliente grava `active: false` — é isso que o esconde das visões gerais (métricas, TV, listas), porque o app filtra por `active !== false` em vez de checar estágio em dezenas de lugares. O agendamento (`scheduleOnboarding` em `useClients.js`) vira `active: true`. Quem já foi indicado responsável vê o cliente antes disso, pela regra de `naCarteira`. `onboardingAgendado(c)` diz se há call marcada e não realizada, valendo para `staffing` e `onboarding`. O prazo de onboarding do WebDesign segue a data dessa call.

**Saída da base — Pausado ou Encerrado (nov/2026, antes "Inativo").** Só cliente `live` sai, pelo admin (aba Clientes → `inativarCliente` com `tipo`). Grava `active: false` + `inativo = { at, by, motivo, tipo }` — o campo manteve o nome antigo de propósito. **Pausado**: deve voltar, contrato segue aberto, não é churn. **Encerrado**: encerra o contrato junto e entra no churn do mês. Pausado pode virar Encerrado (guarda `pausadoEm`); o caminho de volta é sempre Reativar. Docs sem `tipo` são lidos pelo contrato: encerrado → Encerrado, aberto → Pausado. `isInativo` continua sendo "fora da base" (é o que carteiras, Kanban e entregas usam); para saber qual dos dois, `situacaoFora`. A CS vê os dois nos filtros de saída da Carteira — "Todos" é só a carteira ativa.

Leia o estágio sempre por `stageOf(client)`: ele deriva o estágio efetivo e encaixa clientes do fluxo antigo de uma call só (`stage: 'live'` + `kickoff.pending: true`) em `onboarding`. Cliente sem `stage` conta como `live`. Ainda há comparações diretas `c.stage === 'staffing'` em `AdminClients.js`, `AdminDashboard.js` e `useClients.js` (e `it.stage === 'live'` em `CSCarteira.js`) — funcionam porque `staffing` nunca é derivado, mas código novo deve usar `stageOf()`.

**Duas calls, dois campos, nomes confusos:**

- `kickoffCall{}` — call 1, o **Kick Off**
- `kickoff{}` — call 2, o **Onboarding**

Ou seja, `kickoff.pending` se refere à call de *onboarding*. O nome é legado e foi mantido de propósito — renomear exigiria migrar a base inteira sem ganho. As duas calls geram link do Google Agenda por `src/lib/calendarLink.js` (`googleCalendarUrl`, `clientCallCalendarUrl`).

O código tolera formatos legados em vez de migrar: nunca use `c.active` (use `c.active !== false`), `responsibles` pode ser string ou array (use `asArray`), e `useTasks.js` repara sozinho tarefas presas em aprovação **sem aprovador** (`responsibleName` vazio) — e só essas: executor e aprovador serem a mesma pessoa é um caso legítimo (task criada para si mesmo), não corrupção. Campo novo precisa funcionar com documentos antigos que não o têm.

### Saúde do cliente — duas luzes independentes

`src/hooks/useClientHealth.js`. O cliente tem **dois** sinais que nunca se sobrepõem; os painéis de "críticos" consideram vermelho em qualquer um (`isCritical`).

1. **Saúde operacional — automática.** Derivada das tarefas atrasadas: 0 → verde, 1 → amarelo, 2 → laranja, 3+ → vermelho (`computeOpsHealth`).
2. **Saúde do cliente — manual.** Alimentada pela CS a partir do relacionamento, gravada como `clientHealth = { level, note, by, at }` (`resolveClientHealth`).

Use a API de **4 níveis** — `HEALTH_LEVELS_4`, `HEALTH_ORDER_4`, `computeOpsHealth`, `resolveClientHealth`, `isCritical`. Em tela nova, a cor do nível é `HEALTH_LEVELS_4[x].cor` (variável do tema); `color` é o hex antigo.

**Card da Carteira da CS (`CSCarteira.js`, nov/2026): hierarquia fixa.** Todos os cards têm o mesmo tamanho e as mesmas cinco linhas, na mesma ordem: identificação + selo (saúde manual na base, etapa em entrada, Pausado/Encerrado fora), aviso de uma linha (`avisoDo`: o item mais grave pinta a linha — atraso e contrato vencido em vermelho, ação pendente em âmbar, "Tudo em dia" neutro), contadores de tasks, equipe + contrato, ações. Muda o conteúdo, nunca a estrutura. A lista de tasks abre numa gaveta lateral (`Gaveta`), não dentro do card. A saúde operacional não tem selo próprio no card: ela é a contagem de atrasadas, que já aparece no aviso e no contador. A API antiga de 3 níveis (`HEALTH_LEVELS`, `computeAutoHealth`, `resolveHealth`) só é usada por `components/commercial/CSHealth.js`, **que nada importa** — é código morto; não construa em cima dele.

> A CONFIRMAR: `CSHealth.js` volta para algum painel ou é apagado junto com a API de 3 níveis?

### Painel de TV

`/tv` é um segundo produto dentro do app: painel público para a parede do escritório, visível para clientes e visitantes. **Mostra só dado operacional** — nunca faturamento, metas comerciais ou valores.

- **`app_config/general` é o controle remoto ao vivo** (`useAppConfig.js`): `tvPaused` + `tvPauseMessage` (tela de standby), `tvLockScene` (trava uma cena), `tvCelebrations` (confete em entrega), `tvReloadToken` (incrementar recarrega todas as TVs), `tvRadioUrl`/`tvRadioPlaying`/`tvRadioVolume`, `tvVisitMode` (trava na cena segura para visitas) e `tvHonorMetrics` (métrica por squad na cena de destaques — cada squad comparado só consigo mesmo; Social Media e WebDesign têm métrica fixa em `FIXED_HONOR_METRICS`: média do mês e pontos do mês). Controlado por `AdminTVControl.js`.
- **Dados vêm de `useTVData.js`**, que entra anonimamente e só lê. Os dois listeners de `tasks` são estreitos de propósito e **não têm `orderBy`** — status abertos e concluídas desde o início do mês — para nunca exigir índice composto.
- O rádio usa um `<audio>` HTML para sobreviver à suspensão de aba das Smart TVs.
- No modo visita, métricas em porcentagem ficam de fora: qualquer valor abaixo de 100% expõe um complemento negativo.
- **Estiliza a si mesmo.** `TVPanel.js` traz o próprio CSS num único `<style>{CSS}</style>` com unidades de container (`cqw`/`cqh`) para escalar em qualquer tela, e usa Unbounded/Lexend. É o único componente baseado em classes (`.tv-*`, `.sub`, `.nm`, `.v`), e esse estilo não vaza para o resto do app.

### Lince Docs

`src/lib/docs/` é um gerador de documentos por catálogo para as entregas do Social Media:

- `catalogo.js` — um objeto por documento: campos (`secoes`) e `render` dos slides (`DOCS`, `docPorId`, `docsAtivos`)
- `motor.js` — funções genéricas; `montarDeck(doc, dados, opcionais, extras, LAYOUTS)` monta o deck
- `layouts.js` — layouts de slide (`LAYOUTS`, `LAYOUT_PADRAO`), passados de fora para `montarDeck`
- `marca.js` — tokens de marca (`MARCA`, `varsDaMarca`)

Adicionar documento é um objeto em `catalogo.js` **se reutilizar um layout existente**; layout novo exige editar `layouts.js` também.

Persistência em `useDocuments.js`: o documento inteiro (dados, slides extras, seções opcionais, pendências) fica num registro de `documents`, passando por `DOC_STATUS` — `rascunho → revisao → aprovado → entregue`. Cada PDF gerado adiciona um snapshot à subcoleção `versions`. Há modo apresentação dentro do app, mantendo a opção de salvar PDF. `src/styles/lince-docs.css` estiliza a rota de impressão e usa Unbounded/Saira Extra Condensed — identidade própria do módulo.

### Entregas do contrato

`src/lib/entregas.js` (funções puras) + `src/components/entregas/` (telas). Responde "o cliente está recebendo o que contratou?".

- **Escopo** no cliente: `escopo.versoes[{ desde: 'AAAA-MM', itens: [{ id, sector, label, qtd, unica? }] }]` e `escopo.semRecorrencia`. Versões, e não um escopo só, para reconstruir qualquer mês passado — inclusive os meses em que ninguém marcou nada. O primeiro escopo vale no mês atual; mudança de quantidade ou de itens vale no próximo dia 1 (`inicioNovaVersao`), mas correção de setor, nome ou "única" de um item existente vale já (`aplicarCorrecoesNoMes`). O id do item se mantém entre versões.
- **Entrega única manual** (`unica: true`, qtd 1): algo entregue uma vez só sem card em painel (ex.: Google Meu Negócio). Pendente só no mês corrente, 1 de 1 no mês em que foi marcada, some depois (`mesDaEntregaUnica`). Não confundir com `ehEntregaUnica` (site e ID Visual, que nem entram no escopo).
- **Marcações** em `entregas['AAAA-MM'] = { feito: {itemId: n}, qtd: {itemId: n}, log: [...] }`. `qtd` é ajuste só daquele mês (cliente que entrou no meio do mês). O que falta não acumula para o mês seguinte.
- Regras da agência: o mês vira no dia 1 para todos; o mês anterior aceita marcação até o dia 5 (`mesesEditaveis`); o ritmo esperado usa tempo útil (`fracaoDoMes` → `businessMsBetween`).
- Entregas únicas (site, ID Visual) **não** têm checklist novo: `entregasUnicas` lê `wdJobsOf` e o bloco `idv`.
- `cadastroPendencias` aponta o que falta no cadastro (clientes antigos) — é o selo "cadastro incompleto". Contam só prazo, serviços e escopo; arquivo do contrato e briefing são opcionais. Completar é o formulário único de cadastro (ver abaixo).
- Escrita no `useClients`: `saveCadastro`, `saveEscopo`, `ajustarMesEntregas`, `marcarEntrega` (transação), `transferirCS`. As telas recebem essas funções já embrulhadas por `acoesDeEntregas` (`components/entregas/acoes.js`); ação ausente esconde o botão.
- Telas: `EntregasSetor` (aba "Entregas do Mês" de quem produz), `EntregasPainel` (lista "Entregas × Contrato" do admin; na CS o acompanhamento abre pelo botão "Contrato e entregas" do card da Carteira de Clientes — o card não mostra mais a barra do mês, só o resumo do topo traz o percentual geral), `ClienteFicha` (card de contrato e entregas + formulário de cadastro), `EntregasKit` (barra, situação, linha com − / +).

### Planejamento de conteúdo e calendário

Social Media monta o mês de cada cliente, manda um link sem login e o cliente aprova post a post. Constantes em `firebase.js` (bloco "Planejamento de conteúdo"), regras puras em `src/lib/planejamento.js`, dados em `usePlanejamentos` (equipe), `useAprovacaoPublica` (página pública) e `useMarcacoes` (agenda do Videomaker). Telas em `src/components/planejamento/` (`PlanejamentosPage`, `PlanejamentoEditor`, `PostDrawer`, `CalendarioConteudo`, `PostDetalheModal`, `ConteudoModais`, `kit.js`) e `src/pages/AprovacaoPage.js`.

- **Um documento por cliente e mês**, posts num array dentro dele (o cliente lê tudo com um `get`). Toda escrita no array é transação. O id do documento é o token do link (`gerarToken`, 24 caracteres do crypto).
- **Status do post é derivado** (`statusDoPost`), nunca gravado: `rodada` 0 = rascunho; enviado sem resposta da mesma rodada = com o cliente; resposta da rodada = aprovado/ajuste; depois de aprovado, `etapa` manual da social = em produção/publicado. Reenviar um post corrigido dá a ele a rodada nova e a resposta antiga deixa de valer sozinha. Atraso = dia de publicação passou sem publicar.
- **A aprovação do cliente só muda o status do calendário.** Entregas do Mês e o checklist do Mural continuam manuais (decisão out/2026) — não ligue um no outro.
- **Videomaker** vê só reels já enviados dos clientes em que está escalado; prazo do vídeo = `VIDEO_PRAZO_DIAS_UTEIS` antes da publicação (`voltaDiasUteis`, dias de `BUSINESS_DAY`). `videoEntregue` é marcado por ele. Marcações manuais em `vm_marcacoes`; captação com cliente aparece para a social no detalhe do reel.
- Quem da equipe abre o link logado vê uma **prévia**: a página não grava resposta.

### Cadastro do cliente — formulário único

`src/components/cadastro/ClienteForm.js` (+ peças em `cadastro/kit.js`, regras puras em `src/lib/cadastro.js`). Um formulário em abas — Cliente · Serviços · Contrato · Entregas · Equipe — para as três portas:

- `modo="novo"` pela CS → nasce em `kickoff` e segue o fluxo.
- `modo="novo"` + `admin` → mesmos dados obrigatórios, mas nasce `live` com a equipe definida (pula só Kick Off e onboarding).
- `modo="editar"` (via `ClienteFicha`) → CS, líder e admin completam ou corrigem; só formato é validado. Aba Equipe e troca de nome só para o admin (`acoes.salvarEquipe` / `acoes.renomear`, que só o `AdminDashboard` passa para `acoesDeEntregas`). Remover ID Visual por engano fica na aba Serviços e grava na hora, sem esperar o Salvar (`onRemoverIdv`, que CS e admin passam via `idvRemover`).

- `modo="editar"` com o cliente **em fluxo** (Kick Off, staffing, onboarding) e `acoes.salvarFluxo` → a aba Serviços também corrige setores envolvidos, site, ID Visual que faltou marcar e a CS (`corrigirFluxo` no `useClients`). A CS abre pelo botão "Editar cadastro" do detalhe do cliente (`ClientOnboardingModal`); o admin, pelo Editar da lista. Regras do `corrigirFluxo` (transação):
  - setor que sai leva junto quem já foi indicado nele (registrado em `staffing.removidos[]`) e apaga vaga e cobrança do setor;
  - site só troca enquanto está em onboarding; site e ID Visual seguram o setor dono deles;
  - ID Visual que faltou: `contrato.hasIdVisual = true` e, se o Design já tem responsável, o bloco `idv` nasce com o primeiro dele;
  - o estágio é recalculado sempre — tirar o último setor pendente fecha o quadro (`fechamentoDoQuadro`, o mesmo da indicação do líder), incluir setor sem responsável num quadro fechado devolve o cliente ao staffing. O admin chama com `{}` depois de mexer na aba Equipe só para recalcular.
  - com o cliente em fluxo, o escopo de entregas corrigido vale já (`inicioNovaVersao`), não no próximo dia 1: ele ainda não começou a receber nada.

CPF, CNPJ, valor e pagamento são só escrita na edição: a tela diz "já cadastrado" e aceita valor novo, nunca mostra o gravado. A gravação da edição é o `saveCadastro` (bloco `contrato` + espelhos do topo do doc).

### Comercial (Hunters)

Tudo lançado à mão pelo líder do comercial (o CRM é externo). Fica em `app_config` porque é a coleção que a TV anônima já lê:

- `app_config/comercial` — controles da TV comercial (mesmos campos `tv*` da TV operacional) + `closers[]` e `sdrs[]`.
- `app_config/comercial_AAAA-MM` — `meta`, `leads`, `metasCloser{ [chaveSdr(nome)]: R$ }` (meta individual do mês), `metasPontosSdr{ [chaveSdr(nome)]: pts }` (meta de pontos do SDR; a antiga `metasSdr`, de agendamentos, ficou sem uso desde 22/out/2026 — não releia como pontos), `vendas[]` (cada uma com `sdr` opcional — quem agendou a call; vendas antigas não têm), `sdr{ [chaveSdr(nome)]: { agendados, realizados, noShow } }`, `churn[]`.
- `app_config/comercial_fotos` — `{ [chaveSdr(nome)]: dataURL }`, a foto de cada pessoa do time para o pódio, reduzida no navegador para 480×720 JPEG. Fica no Firestore (e não no Storage) porque a TV anônima já lê `app_config`; e num documento à parte para não pesar o listener dos controles da TV.

Pontuação dos SDRs (`SDR_PONTOS` em `firebase.js`): 1 ponto por reunião realizada, 5 por assistência — venda lançada com o SDR marcado. O ranking dos SDRs é por pontos, e a meta individual e a % da TV também; agendamentos aparecem só como detalhe.

Venda lançada pode ser corrigida (`updateVenda`, transação que reescreve o array mantendo o `id`, então a TV não comemora de novo).

No admin, a TV comercial é controlada dentro da aba "Painel de TV" (troca TV Operacional / TV Comercial); os lançamentos ficam com o líder. `src/hooks/useComercial.js` escreve (painel), `src/hooks/useComercialTVData.js` lê anônimo (TV), `src/lib/comercial.js` calcula meta, ritmo, rankings, funil, carteira e alertas para os dois. A TV (`pages/TVComercial.js`) segue o padrão da `/tv` — CSS próprio, palco 1920×1080, cinco cenas — com identidade Hunters (grafite, prata e o dourado do emblema só em conquista). A barra da meta fica no topo de todas as cenas, menos na dos SDRs, onde o funil do mês ocupa o lugar. Closers e SDRs têm pódio de cards em pé com a foto inteira e a pata da Lince (`COMERCIAL_TEAM.patas`, ouro/prata/bronze em `public/comercial/`) no lugar do troféu, e o ranking completo ao lado. O Sinal vermelho tem um card de clientes com tasks em atraso, com o mesmo listener estreito e a mesma régua (`isTaskOverdue`) da TV operacional. **Diferente da `/tv`, mostra R$**: fica na sala do comercial. O modo visita esconde todo valor e a cena de alerta. Churn do mês soma o lançado à mão com os contratos encerrados pela CS no mês.

## Visual

### Tokens

Os tokens vivem em `src/index.css` (bloco "Layout 01"). Não há `DESIGN.md`; o `index.css` e o kit compartilhado são a referência.

- **Superfícies neutras:** `--bg` (fundo), `--bg2` (card), `--bg3` (card interno/campo), `--bg4` (hover), `--panel` (sidebar), `--surface`, `--soft`, `--border`, `--border-h`, `--border-s`, `--shadow`.
- **Texto:** `--text` principal, `--muted` secundário, `--dim` só para ícone, divisória e placeholder.
- **Identidade do painel ativo:** `--c`, `--c2`, `--on`, e os derivados `--grad`, `--c-dim`, `--c-border`. São pintadas em runtime por `useSectorTheme(sectorId)` (`contexts/ThemeContext.js`) a partir de `sectorTheme()` em `firebase.js`, que escolhe a variante `light` do setor quando o tema é claro (ciano do CS e amarelo do Tráfego não existem sobre branco). Chame uma vez por dashboard — o `AppShell` já faz isso.
- **Semântica — cor só onde é informação:** `--green` concluído/ok, `--amber` aguardando/atenção, `--red` atraso/erro, `--purple` refação/ajuste, `--blue` informativo, `--orange` intermediário de saúde. Cada uma tem variantes `-dim` e `-b` (borda).
- **Fontes:** `--f` (Outfit) para tudo e `--fm` (JetBrains Mono) para números, códigos e datas técnicas. Unbounded, Lexend e Saira são exclusivas da TV e do Lince Docs.
- **Raio:** `--r`.
- `--neon*` existe só por compatibilidade com telas antigas.

**Tema claro/escuro:** vive em `<html data-theme>`, trocado pelo `ThemeContext` e salvo em `localStorage` por navegador. Todo componente precisa funcionar nos dois — use só variáveis, nunca hex de superfície ou texto. A logo da agência muda com o tema (`useBrandLogo`).

A cor `#EE3363` ainda aparece fixa em cerca de 29 pontos fora do `firebase.js` (`AdminCharts.js`, `AdminPortalClients.js`, `ProductFormModal.js`, `TaskModal.js`, `useDocuments.js`...). É estilo anterior, não necessariamente bug; em código novo use `var(--c)` ou a constante.

### Tela de referência: notebook

A maior parte da agência trabalha num notebook **1366×768**, que no Chrome deixa ~**1366×620** de área útil. Toda tela é montada e conferida primeiro nesse tamanho; em monitor ela só ganha espaço (decisão de out/2026). Na prática:

- **Casca** (`AppShell` + `.app-main`/`.app-top` no `index.css`): abaixo de 1440px de largura a sidebar nasce só com ícones (`SIDEBAR_COMPACTA`, 68px) e as margens encolhem; abaixo de 800px de altura, os espaços verticais também. A pessoa alterna a sidebar pelo rodapé dela, e a escolha fica lembrada no navegador separada por notebook/monitor. `--sb-w` tem a largura atual da sidebar.
- **Quadro na altura da tela**: o Kanban (`TaskKanban`) ocupa o que sobra da tela e cada coluna rola por dentro, com cabeçalho fixo — a página não rola. Título, filtros e "Nova Task" ficam numa linha só; filtros de quem monta o quadro entram por `filtrosExtras`. Tela com lista longa segue o mesmo padrão.
- **Modal**: altura máxima `calc(100vh - 32px)`, cabeçalho e botões fixos, só o miolo rola. Botão de ação nunca fica no fim de uma rolagem.
- Não reduza o app com `zoom`/`scale`: embaça o texto e desalinha o arrastar e soltar do Kanban.
- Antes de subir mudança visual, confira em 1366×620 e 1920×950.

### Estilo nos componentes

Estilo com **objetos inline**, reunidos num `const S = {...}` no fim do arquivo. `className` só para animações, spinner, TV e as classes utilitárias do `index.css`: `ui-card`, `ui-btn` (`.primary`, `.small`, `.on`), `sb-item`, `top-btn`, `fade-up`, `fade-in`, `spinner`, `toast`.

Modais sempre via `ReactDOM.createPortal` no `document.body` — o `transform` residual da animação `.fade-up` quebra `position: fixed` nos descendentes.

Ícones: `lucide-react`. Sem emoji na interface (os `emoji` em `SECTORS` são legado). SVG que precisa herdar cor usa CSS mask — `currentColor` não atravessa `<img src>`.

### Kits compartilhados

Antes de criar card, KPI, modal, campo, tag ou estado vazio à mão, use os kits:

- **`src/components/shared/AppShell.js`** — casca única de todos os painéis: sidebar de 224px (`SIDEBAR_WIDTH`), ou só ícones no notebook (`SIDEBAR_COMPACTA`), com o item ativo no gradiente do setor e barra superior com Agenda, tema, notificações e perfil. Exporta `AppShell` e `Aside`.
- **`src/components/shared/ui.js`** — kit do Layout 01, usado pelas visões gerais (admin, Social Media, WebDesign, Criativos, CS): `PageHeader`, `Card`, `Grid`, `Kpi`, `Faixa` (resumo de números numa faixa só, sem gastar a altura de uma fileira de KPIs), `Breakdown`, `MiniBars`, `Goal`, `HBars`, `Pills`, `Trio`, `Tag`, `Row`, `Empty`. Tudo neutro; cor do painel por `var(--c)`/`var(--grad)`, semântica por `--green`/`--red`. **É o padrão para tela nova.**
- **`src/components/planejamento/kit.js`** — peças do conteúdo: `Pill`/`Dot` de status (ponto oco = ainda não andou), `KpiFiltro` (KPI clicável, com ícone ou anel), `Linha`, `Sigla`, `MiniCalendario`, `MesNav`, `ChipsClientes`, `Midia`, `Janela` e `Gaveta` (portais com Esc) e os estilos `JANELA`/`BTN`.
- **`src/components/commercial/ui.js`** — kit mais antigo, usado pelas telas da CS e por modais: constantes de estilo (`CARD`, `GRID`, `MODAL`, `LBL`, `INP`, `BTN_PRIMARY`, `BTN_GREEN`, `BTN_CANCEL`, `ICON_BTN`), componentes (`Overlay`, `ModalHeader`, `ConfirmModal`, `ScheduleModal`, `Field`, `Stat`, `Tag`, `Empty`, `Spinner`, `Section`, `RO`) e formatadores (`money`, `fmtDate`, `fmtDateTime`, `toLocalInput`). Para modal e formulário ainda é a peça certa. O comentário do topo cita SDR/Closer, que já não existem.

Se faltar uma peça que vai se repetir, crie no kit, não na tela. Tela nova deve parecer irmã das já migradas — mesma hierarquia de título, espaçamento e componentes.

## Convenções

- **Não há popup de novidades.** O `PatchNotesPopup` foi removido em 26/out/2026 por decisão do usuário (as notas não filtravam o que era relevante para a equipe). Não recrie aviso de atualização sem pedido. O campo `collaborators.lastPatchSeen` ficou órfão nos docs antigos; é inofensivo.

- Notificações de desktop são só Notification API (sem service worker/FCM): funcionam apenas com uma aba aberta. `NotificationCenter` é montado uma vez em `App.js` e é o único que dispara; `useDesktopNotifications` em outros lugares serve só como chave liga/desliga.
- Credenciais e dados sensíveis (contratos, CPF/CNPJ, valores) nunca aparecem em tela, em código do cliente ou em documentação.
