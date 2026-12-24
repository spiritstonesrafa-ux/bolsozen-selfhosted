# BolsoZen

<div align="center">

**Assistente financeiro mobile-first que transforma conversas em registros, consultas e acompanhamento financeiro.**

[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=111827)](https://react.dev/)
[![TanStack Start](https://img.shields.io/badge/TanStack_Start-Full_Stack-FF4154)](https://tanstack.com/start)
[![Supabase](https://img.shields.io/badge/Supabase-PostgreSQL-3FCF8E?logo=supabase&logoColor=white)](https://supabase.com/)
[![Vercel](https://img.shields.io/badge/Vercel-Live-000000?logo=vercel&logoColor=white)](https://bolsozen-selfhosted.vercel.app)
[![Docker](https://img.shields.io/badge/Docker-Self--hosted-2496ED?logo=docker&logoColor=white)](https://www.docker.com/)
[![CI](https://github.com/spiritstonesrafa-ux/bolsozen-selfhosted/actions/workflows/ci.yml/badge.svg)](https://github.com/spiritstonesrafa-ux/bolsozen-selfhosted/actions/workflows/ci.yml)
<p>
  <a href="https://bolsozen-selfhosted.vercel.app">
    <img src="https://img.shields.io/badge/Acessar_o_BolsoZen-0F766E?style=for-the-badge&logo=vercel&logoColor=white" alt="Acessar o BolsoZen em produção">
  </a>
</p>

**License: [MIT](LICENSE)**

</div>

## Sobre o projeto

O **BolsoZen** é uma aplicação web de finanças pessoais criada para reduzir o atrito comum dos aplicativos financeiros tradicionais. Em vez de depender de vários formulários, o usuário pode conversar com o assistente **Zen** em linguagem natural:

```text
Gastei 42 reais no almoço e paguei em dinheiro.
Comprei um celular de 2.400 reais em 12x no Nubank.
Quanto ainda posso gastar com alimentação este mês?
Paguei 50 reais da fatura do Nubank.
```

A aplicação interpreta a intenção, valida os dados, executa a operação financeira e só confirma o resultado depois da persistência. O objetivo é oferecer uma experiência simples para o usuário sem abrir mão de regras de domínio, rastreabilidade e segurança no backend.

> Projeto pessoal desenvolvido como parte da minha evolução em Análise e Desenvolvimento de Sistemas, reunindo produto, UX mobile, desenvolvimento full stack, modelagem financeira, segurança e testes automatizados.

## Problema e solução

Aplicativos de finanças pessoais costumam exigir muitos campos, categorias e decisões antes mesmo de registrar uma compra. Isso aumenta a fricção e favorece o abandono.

O BolsoZen adota uma experiência conversacional com processamento financeiro determinístico. O roteador de intenções interpreta a linguagem natural e encaminha operações válidas para serviços de domínio server-side.

## Principais funcionalidades

### Conversa financeira com o Zen

- registro de receitas e despesas em linguagem natural;
- entendimento de datas como hoje, ontem, semana passada e meses específicos;
- esclarecimentos em múltiplas mensagens quando faltam valor, cartão ou método de pagamento;
- correção segura de valor, categoria, descrição, data e forma de pagamento;
- confirmação explícita para operações destrutivas ou ambíguas;
- consultas de saldo, receitas, despesas, categorias e períodos.

### Cartões e faturas

- cadastro de cartões com fechamento e vencimento;
- compras simples e parceladas;
- preservação do ciclo histórico da compra;
- fatura detalhada por cartão e vencimento;
- cobranças agrupadas por data;
- exibição de parcelas no formato `N/M`;
- pagamentos separados das compras, evitando dupla contagem;
- acompanhamento de valor bruto, pago e restante, com proteção contra pagamento excedente;
- acesso à fatura pelo Dashboard e pela área de Cartões.

### Planejamento financeiro

- metas com acompanhamento de progresso;
- orçamentos mensais por categoria;
- alertas de orçamento normal, próximo do limite ou excedido;
- recorrências com criação, edição, pausa, retomada e cancelamento;
- compromissos e parcelamentos futuros;
- resumo mensal e comparação com o período anterior.

### Experiência, autenticação e notificações

- login por e-mail/senha e Google OAuth (PKCE);
- interface responsiva, mobile-first e instalável como PWA;
- temas claro e escuro;
- navegação acessível por teclado;
- estados de carregamento, vazio, erro e item não encontrado;
- Web Push com ativação explícita e envio manual de teste;
- estrutura preparada para lembretes diários idempotentes;
- notificações externas opcionais, ativadas somente com configuração explícita e segura.

Em **Perfil → Notificações neste dispositivo**, use **Ouvir exemplo** para testar o som de caixa registradora. O efeito começa desligado e a escolha fica salva por conta neste navegador. Quando ativado, toca nas confirmações de movimentações e nos avisos push com o app em primeiro plano. O navegador pode exigir uma interação antes de reproduzir áudio. Com o app fechado ou em segundo plano, o dispositivo controla o som do push.

## Decisão de arquitetura mais importante

O núcleo do Zen é o **Financial Intent Router**, executado antes de qualquer provedor de IA. Ele reconhece intenções financeiras claras, valida os dados e chama serviços de domínio server-side.

```mermaid
flowchart TD
    A[Interface React mobile-first] --> B[Rotas e funções server-side]
    B --> C[Financial Intent Router]
    C --> D[Serviços do domínio financeiro]
    D --> E[Supabase PostgreSQL com RLS]
```

Essa arquitetura reduz a dependência de modelos generativos em operações sensíveis. O sistema não considera uma transação concluída apenas porque o assistente produziu uma resposta: a confirmação ocorre somente após a gravação real no banco.

O BolsoZen funciona integralmente sem depender de IA. O processamento financeiro determinístico é executado primeiro; providers opcionais permanecem desativados por padrão. Quando `AI_PROVIDER` está ausente, o comportamento é equivalente a `AI_PROVIDER=disabled`, e o profile Ollama não é iniciado pelo Compose padrão.

## Segurança e integridade financeira

- ownership aplicado por `user_id` nas operações financeiras;
- isolamento entre contas validado no backend e nos testes E2E;
- Row Level Security no Supabase otimizado com `(select auth.uid())`;
- consultas e mutações executadas por funções server-side;
- proteção CSRF por origem configurável (`CSRF_TRUSTED_ORIGINS`, com derivação automática na Vercel);
- Content Security Policy com nonce no ambiente self-hosted e em produção;
- endpoint `/api/health` com `Cache-Control: no-store` para probes de saúde;
- segredos de runtime fora do bundle entregue ao navegador;
- snapshots de fechamento e vencimento para impedir reclassificação retroativa de compras;
- pagamentos de cartão armazenados separadamente das despesas;
- proteção contra edição isolada que deixaria uma série parcelada inconsistente;
- testes E2E com conta dedicada, cleanup por IDs e proteção contra resíduos.

## Tecnologias

| Camada               | Tecnologias                                                   |
| -------------------- | ------------------------------------------------------------- |
| Frontend             | React 19, TypeScript, Tailwind CSS 4, Radix UI e Motion       |
| Full stack           | TanStack Start, TanStack Router, TanStack Query, Vite e Nitro |
| Backend e validação  | Node.js 22+, funções server-side e Zod                        |
| Banco e autenticação | Supabase, PostgreSQL 17 com RLS e Google OAuth (PKCE)         |
| Testes               | Vitest e Playwright                                           |
| Infraestrutura       | Vercel, Docker Compose e GitHub Actions CI                    |

## Qualidade e homologação

Consulte os totais da versão em uso com `npm test` e `npm run test:e2e -- --list`. A [integração contínua](.github/workflows/ci.yml) executa `npm run typecheck`, `npm run lint -- --max-warnings=0`, os testes unitários, os scripts `scripts/smoke-*.mjs`, o build e os testes de banco. Consulte os resultados de cada execução para conferir falhas e avisos.

A validação autenticada completa exige um Supabase descartável e uma conta dedicada conforme `e2e/HARNESS.md`. O teste `node tests/financial-ui.mjs` usa o build com as variáveis fictícias da CI, Chrome instalado (Chromium no ambiente CI), sessão simulada e duas portas locais livres, 3538 e 53117. Ele cobre uma nova tentativa de aporte após perda da resposta, falha na consulta de metas, alteração entre páginas do histórico, recuperação da Agenda e uma pergunta que não pode criar despesas.

A suíte cobre, entre outros pontos, criação e edição de lançamentos, esclarecimentos em múltiplas mensagens, compras parceladas consecutivas, pagamentos de fatura, metas, orçamentos, recorrências, histórico, Dashboard e proteção cross-account.

### Painel e recuperação de dados

O painel usa a data de São Paulo. Durante o mês, o resumo e as categorias consideram os lançamentos até hoje. A previsão inclui receitas e despesas futuras cadastradas e desconta compromissos pendentes uma única vez. A comparação padrão vai até o mesmo dia do mês anterior, limitado ao último dia disponível. Use **Mês inteiro** para comparar com o mês anterior completo.

Em **Perfil**, use **Exportar meus dados** e guarde o JSON em local privado. Para recuperar registros, selecione **Restaurar backup**, escolha o arquivo da mesma conta, confira a prévia e clique em **Confirmar restauração**. O sistema preserva registros com o mesmo identificador, assim como perfil, saldo inicial e preferências já configurados. A restauração inclui lançamentos, cartões, pagamentos, orçamentos, compromissos e metas. Conversas, credenciais e inscrições em dispositivos ficam fora do arquivo. Backups antigos precisam identificar o titular pelos registros financeiros. Mudanças durante a revisão exigem uma nova prévia. Conflitos de integridade cancelam a importação inteira.

## Executando localmente

### Pré-requisitos

- Node.js 22 ou superior;
- npm;
- um projeto Supabase configurado;
- Docker e Docker Compose, caso utilize a execução em containers.

### Desenvolvimento

```bash
git clone https://github.com/spiritstonesrafa-ux/bolsozen-selfhosted.git
cd bolsozen-selfhosted
npm ci
cp .env.example .env
npm run dev
```

Preencha o `.env` com as variáveis do seu ambiente Supabase. Não versione chaves, tokens ou arquivos `.env`.

### Docker

```bash
cp .env.example .env
docker compose up --build
```

A aplicação ficará disponível em [http://localhost:3000](http://localhost:3000).

### Banco de dados (Supabase)

Todas as **migrações SQL** (tabelas, policies RLS otimizadas, RPCs de fatura/agendamento e índices) estão versionadas em `supabase/migrations/` e devem ser aplicadas em ordem cronológica no seu projeto Supabase.

Para habilitar o botão **Continuar com Google**:

- crie um cliente OAuth 2.0 (Aplicativo da Web) no Google Cloud Console apontando o callback para `https://<seu-project-ref>.supabase.co/auth/v1/callback`;
- ative o provedor **Google** e configure `Site URL` / `Redirect URLs` no painel **Authentication** do Supabase.

### Integridade financeira

Aplique todas as migrações de `supabase/migrations/` em ordem antes de iniciar esta versão. A migração `20261224180000_cash_and_restore.sql` adiciona as funções `cash_balance_totals` e `restore_financial_backup`. A migração anterior cria os recibos de mensagens, adiciona a versão de cada lançamento e substitui a assinatura da função de pagamento. Atualize banco e aplicação na mesma janela de manutenção, pois a assinatura antiga de cinco argumentos deixa de existir. As regras de caixa, parcelas, faturas e metas estão em [Decisões da auditoria](DECISOES-AUDITORIA.md).

Para testar SQL, use **somente um cluster PostgreSQL local descartável**. O teste cria um banco com nome aleatório, simula a autenticação e abre duas conexões. Ele cria os papéis de teste se necessário e deixa o banco disponível para inspeção. As duas migrações de integração com o agendador ficam fora deste teste. Instale as dependências com `npm ci --prefix tests/postgres --ignore-scripts`, configure `BOLSOZEN_TEST_PG_PORT` para a porta desse cluster e rode `node tests/postgres/financial-integrity.mjs`. O servidor deve aceitar a conexão do usuário local `postgres` com permissão de criar bancos e papéis.

### Deploy na Vercel

O [vite.config.ts](vite.config.ts) seleciona automaticamente `preset: "vercel"` quando `VERCEL=1` (mantendo `node-server` no Docker/local), e `CSRF_TRUSTED_ORIGINS` é derivada automaticamente a partir de `VERCEL_PROJECT_PRODUCTION_URL` / `VERCEL_URL` se não houver valor explícito.

Configure as seguintes variáveis de ambiente na Vercel (`production` e `preview`):

- `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_PROJECT_ID`;
- `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`;
- `AI_PROVIDER=disabled` (e, opcionalmente, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`).

## Scripts principais

| Comando             | Descrição                                  |
| ------------------- | ------------------------------------------ |
| `npm run dev`       | Inicia o ambiente de desenvolvimento.      |
| `npm run build`     | Gera o build de produção.                  |
| `npm run start`     | Executa o servidor Node gerado pelo Nitro. |
| `npm run lint`      | Executa a análise estática com ESLint.     |
| `npm run typecheck` | Executa a verificação de tipos TypeScript. |
| `npm run format`    | Formata o projeto com Prettier.            |
| `npm test`          | Executa a suíte completa de testes Vitest. |
| `npm run test:e2e`  | Executa a suíte Playwright.                |

## Estrutura conceitual

```text
src/routes/          rotas, páginas e endpoints (inclui /api/chat e /api/health)
src/lib/             regras de domínio, roteador determinístico e serviços server-side
supabase/migrations/ Migrações SQL versionadas com RLS otimizado
e2e/                 cenários Playwright e infraestrutura de isolamento multiplataforma
.github/workflows/   pipeline CI (typecheck, lint, testes unitários e build)
```

## Estado do projeto

O aplicativo está em produção na Vercel com banco Supabase dedicado, Google OAuth, pipeline CI no GitHub Actions e auditoria de segurança/RLS aplicada.

Próximas evoluções possíveis:

- adicionar imagens e um vídeo curto dos principais fluxos no README;
- disponibilizar uma demonstração pública com dados fictícios;
- concluir a ativação operacional dos lembretes automáticos via cron/Vault;
- modularizar progressivamente os arquivos maiores e evoluir a observabilidade.

## Origem do projeto

O BolsoZen começou como um experimento de vibe coding no Lovable. A versão original com IA permanece no repositório [dio-lab-vibe-coding-app-financas](https://github.com/spiritstonesrafa-ux/dio-lab-vibe-coding-app-financas).

Este repositório contém uma evolução independente, Docker/self-hosted, com runtime determinístico e IA não obrigatória. Providers opcionais permanecem desativados por padrão. Arquitetura, instalação e funcionalidades das duas versões não devem ser misturadas.

## Autor

Desenvolvido por **Rafael** — estudante de Análise e Desenvolvimento de Sistemas.

[GitHub](https://github.com/spiritstonesrafa-ux)

---

> O BolsoZen é um projeto educacional de finanças pessoais e não substitui orientação financeira profissional.

## Pagamentos de faturas e atualização do banco

Valide todas as migrações primeiro em um banco descartável. A quitação exige o saldo exibido na confirmação. Pagamentos parciais continuam usando o valor informado. Para pagamentos anteriores à migração, o sistema mantém os valores existentes e rejeita a reutilização de chaves cuja modalidade não pode ser comprovada.

O registro de pagamentos integrais e parciais vem desativado no exemplo. Após validar `record_card_invoice_payment` com um usuário de teste, defina `PARTIAL_SETTLEMENT_SCHEMA_ENABLED=true` no ambiente do servidor e reinicie a aplicação. Com `false` ou sem a variável, painel e chat permitem consultas e informam que o registro está indisponível. A variável não deve receber o prefixo VITE_.
