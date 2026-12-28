# ci-boost

[![npm](https://img.shields.io/npm/v/ci-boost)](https://www.npmjs.com/package/ci-boost)
[![CI](https://github.com/Devgustavogomes/ci-boost/actions/workflows/ci-boost.yml/badge.svg)](https://github.com/Devgustavogomes/ci-boost/actions/workflows/ci-boost.yml)
[![licença](https://img.shields.io/npm/l/ci-boost)](../LICENSE)

[English](../README.md) | **Português**

_Divida seu CI entre máquinas pelo tempo medido e retome de onde parou._

- **Equilibrado por tempo.** Cada execução mede as tarefas, e a seguinte usa esses tempos.
- **Conta o preparo.** O tempo que o executor de testes leva para subir também é medido, então o plano sabe quanto custa uma máquina a mais.
- **Retomável.** O "Re-run failed jobs" pula tudo o que já passou.
- **Qualquer ferramenta, qualquer linguagem.** Uma tarefa é um comando de shell: Jest, Vitest, Playwright, pytest, lint, builds.
- **Sem servidor, sem conta.** Os tempos ficam em uma ref do git no seu próprio repositório.

[Por quê](#por-quê) · [Início rápido](#início-rápido) · [Como funciona](#como-funciona) · [Exemplo](#exemplo) · [Configuração](#configuração) · [Lotes](#lotes) · [Comandos](#comandos) · [Perguntas frequentes](#perguntas-frequentes)

## Por quê

O ci-boost é uma biblioteca para deixar o seu CI mais rápido. Ele separa os seus jobs entre máquinas de forma
inteligente: mede quanto cada tarefa leva de verdade e usa esses tempos para dar a cada máquina uma quantidade
parecida de trabalho. Nenhuma máquina fica parada esperando a outra, e o CI inteiro termina antes.

Por exemplo, quatro tarefas que levam 60s, 50s, 10s e 10s, em duas máquinas:

```text
Sem equilíbrio                          Com o ci-boost
máquina 1  60 + 50  ███████████ 110s    máquina 1  60 + 10  ███████ 70s
máquina 2  10 + 10  ██           20s    máquina 2  50 + 10  ██████  60s

O CI termina em 110s                    O CI termina em 70s
```

As mesmas tarefas, nas mesmas duas máquinas, com 36% menos espera.

## Início rápido

Requer Node.js 22.18 ou mais novo e GitHub Actions.

```sh
npm install --save-dev ci-boost
npx ci-boost init
```

O `init` cria três arquivos e nunca sobrescreve um que já existe:

| Arquivo | Para que serve |
| --- | --- |
| `ci-boost.config.json` | O que rodar e em quantas máquinas |
| `.github/workflows/ci-boost.yml` | Os jobs `plan` → `machine` → `finish` |
| `.github/workflows/ci-boost-resume.yml` | Reexecuta sozinho as máquinas que falharam, até 3 tentativas |

Ajuste as tarefas, faça o commit e o push. O GitHub só dispara a retomada automática quando esse workflow está na branch padrão.

### Deixe a sua IA configurar

O ci-boost vem com uma skill que ensina agentes de código, como Claude Code, Cursor e Codex, a configurá-lo no seu projeto:

```sh
npx skills add Devgustavogomes/ci-boost
```

Depois é só pedir: _"configure o ci-boost neste repositório"_. O agente lê o seu CI atual, escolhe a configuração certa,
adapta o workflow e confere se nenhum teste ficou de fora.

## Como funciona

```mermaid
flowchart LR
  T[(tempos)] --> P[plan]
  P --> M1[máquina 1]
  P --> M2[máquina 2]
  P --> M3[máquina 3]
  M1 --> F[finish]
  M2 --> F
  M3 --> F
  F --> T
```

### Jest

Com o Jest você não precisa gravar os resultados. Passe para ele o reporter que já vem no pacote:

```json
{
  "name": "unit",
  "list": "files=$(npx jest --listTests) && echo \"$files\" | sed \"s|$(pwd -P)/||\"",
  "command": "xargs npx jest --reporters=default --reporters=\"$CI_BOOST_JEST_REPORTER\" --runTestsByPath < \"$CI_BOOST_TASKS_FILE\"",
  "parallelTasks": 2
}
```

Cada arquivo de teste é uma tarefa. Um arquivo que não está na lista é tratado como um grupo: cada `describe` do
primeiro nível conta como a tarefa que dá nome a ele, como em `describe('src/cart.spec.ts')`.

### 1. O `plan` divide o trabalho

Ele lista as tarefas, lê os tempos das execuções anteriores e distribui da mais lenta para a mais rápida,
sempre na máquina mais leve. Uma tarefa nova, ainda sem tempo medido, conta como a média das conhecidas.

Cada lote começa em uma máquina só dele. Depois, a máquina que terminaria cedo recebe parte do lote mais
lento, mas só quando isso compensa o preparo de mais um lote.

### 2. O `run` executa uma máquina

Cada máquina da matriz de jobs roda a parte dela e grava cada resultado em `ci-boost-state/` assim que a
tarefa termina. Uma falha não interrompe as outras. O workflow sobe essa pasta como artifact.

### 3. O `finish` confere e aprende

Ele falha se alguma tarefa ficou pendente ou falhou, por isso é o job certo para exigir na proteção da branch.
Depois, faz a média dos tempos novos com os anteriores, para uma execução lenta não distorcer o próximo plano.

### 4. A retomada roda só o que falta

Quando você clica em "Re-run failed jobs", a máquina baixa o próprio progresso e pula o que já passou.
Uma máquina com 150 tarefas e 1 falha roda 1 tarefa.

### Como o preparo é medido

Você nunca configura quanto tempo um lote leva para subir. O ci-boost mede isso em todo lote que passa:

```text
preparo = tempo do comando inteiro − tempo das tarefas ÷ tarefas rodando em paralelo
```

Um comando que leva 90s para rodar 120s de tarefas, duas por vez, tem um preparo de 90 − 120 ÷ 2 = 30s.
O primeiro plano considera zero, e os seguintes usam o valor medido.

### Onde ficam os dados

| Dado | Lugar | Duração |
| --- | --- | --- |
| Plano e progresso | Artifacts da execução do workflow | `retention-days` do workflow |
| Tempos | `refs/ci-boost/timings/<suíte>` no seu repositório | Permanente |

A ref não aparece como branch e não dispara workflows. Só o `finish` precisa de `contents: write`.

## Exemplo

### Entrada

```json
{
  "suites": {
    "tests": {
      "machines": 2,
      "tasks": [
        "node --version",
        { "command": "node {file}", "files": "test/*.js" }
      ]
    }
  }
}
```

### Saída

O primeiro plano ainda não tem tempos, então todas as tarefas têm o mesmo peso:

```console
$ npx ci-boost plan tests
Machine 1 (standalone: 3 tasks), ~3s
Machine 2 (standalone: 2 tasks), ~2s
machines=[1,2]
```

O valor de `machines` também vai para o `$GITHUB_OUTPUT`, pronto para virar a matriz de jobs.

Cada máquina roda a parte dela. Uma falha não interrompe as outras tarefas:

```console
$ npx ci-boost run tests 1
Machine 1: 0 already passed, 3 to run
✓ node --version (0.0s)
✓ node test/checkout.js (3.1s)
✗ node test/search.js (0.1s)
Failed tasks:
node test/search.js
```

Rode de novo e só a tarefa que falhou é executada:

```console
$ npx ci-boost run tests 1
Machine 1: 2 already passed, 1 to run
✓ node test/search.js (0.0s)
```

O `finish` confere todas as máquinas e salva os tempos:

```console
$ npx ci-boost finish tests
Every task passed
```

O plano seguinte deixa a tarefa lenta em uma máquina só dela:

```console
$ npx ci-boost plan tests
Machine 1 (standalone: 1 task), ~3s
Machine 2 (standalone: 4 tasks), ~3s
machines=[1,2]
```

Os tempos são JSON puro, em segundos:

```console
$ git fetch origin 'refs/ci-boost/*:refs/ci-boost/*'
$ git cat-file blob refs/ci-boost/timings/tests
{"tasks":{"node test/checkout.js":3.05,"node test/cart.js":1.56},"startup":{}}
```

<sub>As saídas e as casas decimais foram encurtadas para facilitar a leitura.</sub>

## Configuração

O `ci-boost.config.json` tem uma ou mais suítes. Cada suíte tem plano, máquinas e tempos próprios.

| Campo | Tipo | Descrição |
| --- | --- | --- |
| `machines` | inteiro | Máximo de máquinas. Usa menos quando mais uma não ajudaria. |
| `tasks` | lista | Comandos, cada um em um processo próprio. |
| `batches` | lista | Grupos de tarefas que dividem um processo. Veja [Lotes](#lotes). |

Uma suíte precisa de ao menos uma tarefa ou lote. Uma tarefa é um comando ou um comando repetido para cada arquivo:

| Campo | Tipo | Descrição |
| --- | --- | --- |
| `command` | texto | Precisa conter `{file}`, que vira o caminho do arquivo já escapado. |
| `files` | glob | Arquivos a rodar. `node_modules` é sempre ignorado. |
| `exclude` | lista de globs | Opcional. Arquivos a deixar de fora. |

Uma tarefa pode cair em qualquer máquina, então nenhuma pode depender de outra.

## Lotes

Iniciar um processo por arquivo é caro quando ele precisa subir uma aplicação ou um executor de testes.
Um lote entrega várias tarefas a um processo só:

```json
{
  "suites": {
    "e2e": {
      "machines": 8,
      "batches": [
        {
          "name": "api",
          "list": "node scripts/list-specs.js",
          "command": "./scripts/run-specs.sh",
          "parallelTasks": 2
        }
      ]
    }
  }
}
```

| Campo | Padrão | Descrição |
| --- | --- | --- |
| `name` | obrigatório | Identifica o lote no plano e nos tempos. |
| `list` | obrigatório | Comando que imprime uma tarefa por linha. |
| `command` | obrigatório | Comando que roda as tarefas que recebe. |
| `parallelTasks` | `1` | Quantas tarefas o comando roda ao mesmo tempo. |
| `firstMachineExtraSeconds` | `0` | Trabalho extra que só a primeira máquina faz fora do comando, como salvar um cache. Ela recebe menos tarefas para compensar. |

### O contrato do lote

Seu comando recebe duas variáveis de ambiente:

| Variável | Direção | Conteúdo |
| --- | --- | --- |
| `CI_BOOST_TASKS_FILE` | entrada | As tarefas a rodar, uma por linha |
| `CI_BOOST_RESULTS_FILE` | saída | Uma linha de JSON acrescentada quando cada tarefa termina |
| `CI_BOOST_JEST_REPORTER` | entrada | Caminho do reporter de Jest que já vem no pacote e grava os resultados por você |

Entrada:

```text
src/cart.spec.ts
src/checkout.spec.ts
```

Saída:

```json
{"task":"src/cart.spec.ts","status":"passed","seconds":1.2}
{"task":"src/checkout.spec.ts","status":"failed","seconds":4.8}
```

- `status` é `passed` ou `failed`.
- Tarefa sem resultado conta como falha.
- Se o comando falha e nenhuma tarefa falhou, o lote inteiro conta como falha.

### Falhas que só acontecem perto de outras tarefas

Quando até 5 tarefas falham em um lote, cada uma roda de novo sozinha, em um processo novo:

- **Passou sozinha:** conta como aprovada, com um aviso no log e no resumo do job. Outra tarefa do lote provavelmente interferiu nela.
- **Falhou de novo:** conta como falha.

## Comandos

| Comando | O que faz |
| --- | --- |
| `ci-boost init` | Cria a configuração e os workflows. |
| `ci-boost plan <suíte>` | Divide as tarefas entre as máquinas e imprime a matriz. |
| `ci-boost run <suíte> <máquina>` | Roda o que falta de uma máquina. |
| `ci-boost finish <suítes...>` | Falha se algo ficou pendente e salva os tempos. Use como check obrigatório. |

Todo comando sai com código `1` quando falha. Use `ci-boost <comando> --help` para ver os detalhes.

## Perguntas frequentes

**O que acontece na primeira execução?**
Ainda não há tempos, então todas as tarefas têm o mesmo peso. A segunda execução já sai equilibrada.

**E se os tempos não puderem ser lidos ou salvos?**
O ci-boost mostra um aviso e segue. A divisão fica menos equilibrada, mas todas as tarefas rodam.

**Mais máquinas sempre deixam o CI mais rápido?**
Não. O CI nunca termina antes da tarefa mais lenta, e cada máquina paga o próprio preparo. O ci-boost para de
adicionar máquinas quando a tarefa mais lenta já está sozinha.

**Funciona com pull request de fork?**
Sim, mas ele não atualiza os tempos, porque o token de um fork só permite leitura.

**E se uma máquina cair no meio?**
A parte dela recomeça do zero, porque o progresso só sobe quando o job termina.

**Meu plano expirou. E agora?**
Use "Re-run all jobs". Ele cria um plano novo e começa do zero.

## Contribuindo

Issues e pull requests são bem-vindos. Veja o [CONTRIBUTING.md](../CONTRIBUTING.md) (em inglês).

## Licença

[MIT](../LICENSE)
