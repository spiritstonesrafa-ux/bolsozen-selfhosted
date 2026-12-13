# BolsoZen

<div align="center">

**Assistente financeiro mobile-first que transforma conversas em registros, consultas e acompanhamento financeiro.**

[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=111827)](https://react.dev/)
[![TanStack Start](https://img.shields.io/badge/TanStack_Start-Full_Stack-FF4154)](https://tanstack.com/start)
[![Supabase](https://img.shields.io/badge/Supabase-PostgreSQL-3FCF8E?logo=supabase&logoColor=white)](https://supabase.com/)
[![Docker](https://img.shields.io/badge/Docker-Self--hosted-2496ED?logo=docker&logoColor=white)](https://www.docker.com/)
<p>
  <a href="https://bolsozen-site-public.lovable.app">
    <img src="https://img.shields.io/badge/Visitar_o_BolsoZen-0F766E?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Acessar a landing page do BolsoZen">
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

### Experiência e notificações

- interface responsiva e mobile-first;
- temas claro e escuro;
- navegação acessível por teclado;
- estados de carregamento, vazio, erro e item não encontrado;
- Web Push com ativação explícita e envio manual de teste;
- estrutura preparada para lembretes diários idempotentes;
- notificações externas opcionais, ativadas somente com configuração explícita e segura.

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
- Row Level Security no Supabase;
- consultas e mutações executadas por funções server-side;
- Content Security Policy com nonce no ambiente self-hosted;
- segredos de runtime fora do bundle entregue ao navegador;
- snapshots de fechamento e vencimento para impedir reclassificação retroativa de compras;
- pagamentos de cartão armazenados separadamente das despesas;
- proteção contra edição isolada que deixaria uma série parcelada inconsistente;
- testes E2E com conta dedicada, cleanup por IDs e proteção contra resíduos.

## Tecnologias

| Camada               | Tecnologias                                                       |
| -------------------- | ----------------------------------------------------------------- |
| Frontend             | React 19, TypeScript, Tailwind CSS 4, Radix UI, Recharts e Motion |
| Full stack           | TanStack Start, TanStack Router, TanStack Query, Vite e Nitro     |
| Backend e validação  | Node.js 22, funções server-side e Zod                             |
| Banco e autenticação | Supabase e PostgreSQL com RLS                                     |
| Testes               | Vitest e Playwright                                               |
| Infraestrutura       | Docker Compose e execução self-hosted                             |

## Qualidade e homologação

Na última homologação técnica registrada:

- **571/571 testes unitários aprovados**;
- **105/105 testes Playwright aprovados**;
- build de produção aprovado;
- fluxos mobile e desktop validados;
- acessibilidade e navegação por teclado validadas;
- zero resíduo após os cenários E2E;
- isolamento entre contas e integridade das faturas validados.

A suíte cobre, entre outros pontos, criação e edição de lançamentos, esclarecimentos em múltiplas mensagens, compras parceladas consecutivas, pagamentos de fatura, metas, orçamentos, recorrências, histórico, Dashboard e proteção cross-account.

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

Detalhes operacionais de publicação, proxy reverso, HTTPS, backup e rollback ficam fora deste mirror público.

## Scripts principais

| Comando            | Descrição                                  |
| ------------------ | ------------------------------------------ |
| `npm run dev`      | Inicia o ambiente de desenvolvimento.      |
| `npm run build`    | Gera o build de produção.                  |
| `npm run start`    | Executa o servidor Node gerado pelo Nitro. |
| `npm run lint`      | Executa a análise estática com ESLint.     |
| `npm run typecheck` | Executa a verificação de tipos TypeScript. |
| `npm run format`    | Formata o projeto com Prettier.            |
| `npm test`          | Executa a suíte completa de testes Vitest. |
| `npm run test:e2e`  | Executa a suíte Playwright.                |

## Estrutura conceitual

```text
src/routes/      rotas, páginas e endpoints
src/lib/         regras de domínio e serviços server-side
e2e/             cenários Playwright e infraestrutura de isolamento
documentação    decisões e notas técnicas selecionadas
```

## Estado do projeto

O MVP v1 está implementado e tecnicamente homologado. Entre as entregas mais recentes estão a fatura detalhada de cartão e o reforço da integridade de compras parceladas em conversas com o Zen.

Próximas evoluções possíveis:

- disponibilizar uma demonstração pública com dados fictícios;
- adicionar imagens e um vídeo curto dos principais fluxos;
- concluir a ativação operacional dos lembretes automáticos;
- evoluir observabilidade, documentação de API e integração contínua.

## Origem do projeto

O BolsoZen começou como um experimento de vibe coding no Lovable. A versão original com IA permanece no repositório [dio-lab-vibe-coding-app-financas](https://github.com/spiritstonesrafa-ux/dio-lab-vibe-coding-app-financas).

Este repositório contém uma evolução independente, Docker/self-hosted, com runtime determinístico e IA não obrigatória. Providers opcionais permanecem desativados por padrão. Arquitetura, instalação e funcionalidades das duas versões não devem ser misturadas.

## Autor

Desenvolvido por **Rafael** — estudante de Análise e Desenvolvimento de Sistemas.

[GitHub](https://github.com/spiritstonesrafa-ux)

---

> O BolsoZen é um projeto educacional de finanças pessoais e não substitui orientação financeira profissional.
