<h1 align="center">agent-crew</h1>

<p align="center"><a href="README.md">English</a> · <b>Русский</b></p>

<p align="center"><b>ИИ-агенты слишком рано говорят «готово». agent-crew не верит им на слово: PR не уйдёт на ревью, пока проверки не зелёные, и ни один агент не одобрит собственную работу.</b></p>

<p align="center"><a href="https://www.npmjs.com/package/@gredescerber/agent-crew"><b>Установить из npm</b></a><br><sub>Нужны Node.js 22+, git и GitHub CLI с выполненным входом</sub></p>

<p align="center">
<a href="https://github.com/GredesCerber/agent-crew/actions/workflows/ci.yml"><img src="https://github.com/GredesCerber/agent-crew/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
<a href="https://www.npmjs.com/package/@gredescerber/agent-crew"><img src="https://img.shields.io/npm/v/@gredescerber/agent-crew" alt="npm"></a>
<a href="LICENSE"><img src="https://img.shields.io/github/license/GredesCerber/agent-crew" alt="License: MIT"></a>
</p>

![crew берёт задачу, показывает красную проверку, потом зелёную и открывает pull request, который ждёт другого ревьюера](https://raw.githubusercontent.com/GredesCerber/agent-crew/main/docs/images/tour.svg)

**Нейтральная к вендору обвязка (Agent Development Harness), которая кодом и CI обеспечивает инженерную дисциплину кодинг-агентов: Claude Code, Codex, Antigravity и других через адаптеры. Работает поверх GitHub Issues и Pull Requests.**

С ней любой кодинг-агент становится предсказуемым участником инженерного процесса на GitHub. Правильный путь здесь самый короткий: `crew task claim`, `crew commit`, `crew check`, `crew pr open`. На неправильном либо откажет сама команда, либо мерж остановит обязательная проверка, либо отклонение будет обнаружено и попадёт в отчёт.

Инструмент работает и с одним агентом, и с командой. Аренда задач, отдельный worktree на каждую задачу и очередь ревью нужны, чтобы несколько агентов работали по одним правилам и не мешали друг другу; это средство, а не цель. Само решение, данные, на которые оно опирается, и то, чем проект заниматься не будет, записаны в [ADR 0001](docs/adr/0001-agent-discipline-harness.md) (на английском). Хакатонные функции предшественника `hk` вынесены в необязательный [режим события](docs/EVENT-MODE.ru.md).

## Зачем

У кодинг-агентов уже есть всё для хорошей инженерной работы: issues, pull requests, `AGENTS.md`, CI, worktree. Но сами по себе они раз за разом ошибаются одинаково:

- начинают без понятных требований или объявляют работу готовой слишком рано;
- «зеленят CI», ослабив тест или поправив конфиг CI;
- правят файлы за пределами своей задачи и теряют сделанное, когда сессия умирает;
- их код никто не ревьюит, или агент одобряет собственную работу;
- когда агентов несколько, двое берут одну задачу, упавший агент оставляет задачу «зависшей», а файлы инструкций разных вендоров расходятся.

`AGENTS.md` объясняет правила, но заставить их соблюдать не может. Люди, которые запускают агентов, тоже ошибаются.

![Без crew и с ним. Два агента берут одну задачу: у задачи один агент, другим дадут следующую. Непонятно, кто чем занят: crew status покажет, кто что взял и что застряло. Агент остановился, и его задача зависла: задача сама вернётся в очередь, если PR ещё нет. Агент правит правила или CI, чтобы пройти проверку: проверка crew-guard покраснеет, решает человек.](https://raw.githubusercontent.com/GredesCerber/agent-crew/main/docs/images/without-and-with.ru.svg)

## Что умеет

| Часть | Что это | Что делает |
|---|---|---|
| **Пульт `crew`** | маленькая программа на Node.js без зависимостей (она же MCP-сервер) | Короткий путь: взять задачу, проверить код, закоммитить, сдать работу, сделать ревью. Команды одинаковы для всех агентов; на неверный шаг они отвечают отказом и говорят, что делать вместо него |
| **Проверки** | GitHub Actions (`check`, `crew-guard`), защита ветки `main` | Что не может остановить команда, останавливается на мерже: красные тесты, изменённый файл правил, приёмочный тест, изменённый без разрешения задачи, а в команде ещё и отсутствие ревью другим агентом |
| **Отчёты** | `crew digest`, `crew status`, `crew flow` | Показывают людям, что прошло мимо проверок и что ждёт их решения; считаются по данным GitHub, без LLM |
| **Правила** | `AGENTS.md`, роли, навыки | Регламент: что делать, когда остановиться, что запрещено. Текст один для всех вендоров; конфиги каждого агента генерирует `crew adapters build` |

Всё живёт в **GitHub**: Issues это очередь задач, Pull Requests это сдача работы, Actions это проверки. Отдельного сервера нет. Агенты работают **на машинах участников, на их подписках**.

В команде у каждой задачи один исполнитель: аренда на issue, отдельные worktree и ветка, а очередь ставит ревью впереди новых задач. Один агент работает теми же командами: в [соло-режиме](#соло-один-человек-один-агент) проверки и защищённый `main` остаются, а фаза discovery, ревью вторым агентом и передача капитанства убираются.

**Правило языка:** всё, что пишется в GitHub (issues, PR, коммиты, комментарии), и всё, что агенты пишут друг другу, по-английски. С каждым человеком агенты говорят на языке этого человека.

## Как это работает

![Путь одной задачи. Её берёт один агент, другим её пока не дадут. Он работает в своей папке и ветке. С красными проверками PR не уйдёт на ревью. В команде код смотрит другой агент или человек, но не автор. Красная проверка остановит слияние в main, а после слияния задача закроется сама.](https://raw.githubusercontent.com/GredesCerber/agent-crew/main/docs/images/how-it-works.ru.svg)

Задачи — это issues на GitHub. Напишите задачу сами, с критериями Given/When/Then и меткой `area:*`, и отметьте готовой (`crew task status <n> ready`), или crew создаст их по плану: ТЗ (`docs/brief.md`), исследования и решения, PRD, затем `crew kickoff --apply`. В [соло-режиме](#соло-один-человек-один-агент) чужое ревью не требуется. Красная проверка останавливает слияние там, где GitHub защищает `main`: в публичном репо или на платном тарифе.

## Обзор за пять минут

Понадобятся Node.js 22+, git и GitHub CLI с выполненным входом (`gh auth login`). Установите crew, проверьте машину и создайте пробный проект. На GitHub пока ничего не создаётся:

```bash
npm install -g @gredescerber/agent-crew
crew doctor
crew init crew-tour --solo
```

```text
✔ Project created: …/crew-tour (stack web-fastapi, hosts claude, solo)
  files: 18
  solo: true
  next:
    → cd crew-tour
    → git add -A && git commit -m "chore: crew init"
    → gh repo create <you>/<name> --private --source . --push (or crew up for the whole setup)
```

**Одна задача от начала до конца.** Вы пишете issue с критериями приёмки и меткой `area:*`, помечаете его готовым (`crew task status 13 ready`) и поручаете задачу агенту. Дальше показаны команды, которые запускает он. Вывод взят из настоящего прогона crew 0.26.0 в тестовом репозитории, где работают несколько агентов, и сокращён до главного.

Чтобы выполнить их самому, проект сначала должен оказаться на GitHub (строки `next` выше или `crew up` из [быстрого старта](#быстрый-старт)), а стеку по умолчанию нужен ещё [uv](https://docs.astral.sh/uv/) для части на Python.

Агент берёт задачу. Пока он над ней работает, никто другой взять её не может. Он получает свою ветку и свою папку и переходит в неё:

```text
$ crew task claim 13
✔ Claimed #13: Greet a person by name
  branch: crew/13-greet-a-person-by-name
  worktree: …/13
```

Сначала он пишет тест по критериям приёмки. Кода ещё нет, поэтому проверка красная:

```text
$ crew check
✖ Failed: web-test
    actual: 'hello',
    expected: 'hello, Ann',
  next:
    → fix and run crew check again
```

Потом пишет код, делает коммит и проверяет именно этот коммит. Только после этого crew даёт открыть PR, готовый к ревью:

```text
$ crew commit -m "feat: greet a person by name (#13)"
✔ Commit 8a42661: feat: greet a person by name (#13)

$ crew check
✔ All checks green (web-lint, web-test; …)
  sha: 8a42661…
  verified: true

$ crew pr open --summary "- hello(name) greets by name; hello() is unchanged"
! PR opened: …/pull/14 (… auto-merge not enabled; the agent that crew task next hands the merge to will merge after checks and required reviews pass)
  reviews_needed: 1
  next:
    → review: an agent from another vendor (not claude), approvals needed — 1: …
```

Одобрить этот PR автор не может: ревью делает другой агент или вы сами. Если агент пропустит проверку, `crew pr open` откажет и скажет, что делать.

**Дальше:** [пилот на одной задаче](docs/PILOT.md) (на английском) поможет попробовать это в репозитории, который у вас уже есть. [Быстрый старт](#быстрый-старт) настраивает новый проект, для одного человека или команды. Когда закончите, просто удалите папку `crew-tour`.

## Быстрый старт

**Быстрее всего: одно сообщение агенту.** Агент читает [docs/AGENT-SETUP.md](docs/AGENT-SETUP.md) и разворачивает всё сам. Готовые сообщения для капитана, участника и плана лежат в конце того файла. Команды, которые за ними стоят:

```bash
# капитан: сначала посмотреть (ничего не меняет), потом проект, репо на GitHub, приглашения и защита main
crew up --repo owner/name --public --check
crew up --repo owner/name --public --invite alice,bob

# участник: принять приглашение, клонировать, собрать локальные конфиги агентов
crew up --join owner/name
```

Вручную остаётся то, что агенту нельзя или нечем: вход в аккаунты (`gh auth login`, Claude, Codex, Antigravity) и подтверждение доверия проекту в Codex.

**Приватный репо на бесплатном тарифе GitHub?** На этом тарифе GitHub не защищает `main` в приватных репозиториях, поэтому правила для PR и проверки можно обойти. `crew up` проверяет тариф до первой записи. Чтобы команда не остановилась с `preflight`, укажите `--public`, перейдите на платный тариф или явно откажитесь от защиты флагом `--no_protection`. Репо уже есть? Сначала [попробуйте crew на одной задаче](docs/PILOT.md): `crew github setup` сохраняет обязательные проверки и правила ревью, которые уже стоят на вашем `main`.

### 1. Установить (один раз на каждой машине)

Нужны Node.js 22+, git, [GitHub CLI](https://cli.github.com/) (`gh auth login`) и хотя бы один агент: [Claude Code](https://code.claude.com), [Codex CLI](https://github.com/openai/codex) или [Antigravity](https://antigravity.google). Два агента разных вендоров в команде дают перекрёстное ревью.

Инструмент ставится из публичного реестра npm (без токенов):

```bash
npm install -g @gredescerber/agent-crew
```

```bash
crew doctor
```

`crew doctor` покажет, чего не хватает. Ещё он предупреждает, если репозиторий перенесли или переименовали, а `origin` всё ещё указывает на старое имя, и печатает исправление `git remote set-url origin ...`.

**Windows:** если PowerShell не запускает `crew` («выполнение сценариев отключено в этой системе»), вызывайте `crew.cmd` (и `npm.cmd`); менять политику не нужно. Запускайте crew из папки проекта: в PowerShell `cd D:\путь\к\проекту` (в cmd нужен `cd /d`).

В Windows включите длинные пути в git (`git config --global core.longpaths true`); подробнее о длинных путях и папках задач в [docs/SETUP.ru.md](docs/SETUP.ru.md#windows-длинные-пути-и-папки-задач).

### 2. Создать проект или подключиться к готовому

Обе вещи делают команды выше. По шагам, настройки GitHub, discovery, план и `crew kickoff`: [docs/SETUP.ru.md](docs/SETUP.ru.md).

### 3. Запустить агентов

Откройте папку проекта в Claude Code и отправьте `/loop 10m Work the crew-workflow loop`. Про Codex и Antigravity: [Запустить агентов](docs/SETUP.ru.md#7-запустить-агентов).

### Соло: один человек, один агент

`crew init <папка> --solo` (или `crew up ... --solo`) пропускает фазу discovery и ревью вторым агентом (`review.approvals: 0`), использует один хост (Claude, если не задан `--hosts`) и отключает передачу капитанства. Проверки CI, правила crew-guard о защищённых файлах и приёмочных тестах и защита `main` остаются. После успешных проверок PR сливаете вы. Задачи можно оформить как issue с критериями Given/When/Then и меткой `area:*` (`crew task status <n> ready`) или как PRD с `crew kickoff`.

При `review.approvals: 0` команды `crew task next` и `crew merge-ready` оставляют вам слияние PR с низким и средним риском. Чтобы разрешить автоматическое слияние после успешных проверок, задайте в `crew.config.json` параметр `review.auto_merge: true` (по умолчанию `false`). Если ревью обязательно, на защищённой ветке `main` команда `crew pr open` по-прежнему включает автоматическое слияние после проверок и ревью. В режиме solo PR с `risk:high` всегда ждёт вас.

## Что интересного внутри

agent-crew это небольшой протокол поверх GitHub, который обеспечивается кодом и CI, а не текстом. Правила держатся на трёх уровнях:

- **Предотвращено:** команда отказывает. `crew pr open` не откроет PR без зелёного полного `crew check` на текущем коммите, а `crew task claim` не выдаст задачу, которую держит другой агент.
- **Заблокировано:** на мерже падает обязательная проверка. `crew-guard` не пропустит PR, который меняет правила агентов или конфиг CI, либо существующий приёмочный тест, если задача этого не разрешает.
- **Обнаружено:** отклонение попадает в отчёт постфактум. `crew guard` отмечает изменение кода без изменения тестов и удалённый или сократившийся файл тестов, но PR из-за этого не блокируется.

То, что код не проверяет, остаётся в `AGENTS.md` как совет. Каждый отказ говорит, что делать дальше (`retry`, `stop_when`, `next_actions`).

Эти правила ловят ошибки честных агентов. Это не средство защиты от агента, который намеренно подделывает ревью, и от админа, который мержит в обход проверок. Такие мержи не скрываются: `crew digest`, `crew status` и `crew flow` показывают PR, смерженные при красной или ещё идущей обязательной проверке, и PR, открытые не через `crew pr open`.

- **PR не может ослабить собственную проверку.** Workflow `crew-guard` берётся из `main` и никогда не запускает код из PR ([перекрёстное ревью](docs/CONCEPTS.ru.md#перекрёстное-ревью-и-crew-guard)).
- **Без сервера и без зависимостей.** Очередь, сдача работы и проверки живут в GitHub; новая агентская среда это один файл в `adapters/` ([архитектура](docs/ARCHITECTURE.md), на английском).

## Ограничения

- GitHub не защищает `main` в приватном репозитории на бесплатном тарифе: там правила PR и проверки никого не связывают.
- `crew-guard` ловит лень и ошибки, а не агента, который намеренно обманывает.
- В приватном репозитории crew тратит платные минуты Actions: около 180 в месяц на простое плюс ваши проверки.
- `crew worker` экспериментальный. Antigravity нельзя запустить через `crew worker` и `crew eval`.
- `crew init` копирует в ваш репозиторий правила, роли и навыки: если он публичный, они тоже видны всем.

Все ограничения с подробностями: [docs/LIMITATIONS.ru.md](docs/LIMITATIONS.ru.md).

## Подробности

<details>
<summary><b>Ежедневные команды</b></summary>
<br>

```text
Start
  crew up      Set up a project, or join one, with one command
  crew doctor  Check that this machine and project are ready

Work
  crew task    Take a task and see it through
               next, claim, release, status, heartbeat, sweep, promote, cleanup, lint
  crew check   Run the project's checks: linter, types, tests
  crew commit  Commit the work of the task
  crew pr      Submit, review and merge the work
               open, review, waive, merge, logs, read
  crew guard   See why a PR may or may not be merged

Team
  crew status  Who does what, and what is stuck
  crew ask     Ask the owner of an area, or a person
  crew inbox   Questions for you, and answers to yours
  crew answer  Answer a question
  crew idea    Record an idea outside your task for the captain
               list, accept, reject
```

</details>

<details>
<summary><b>Как расширять</b></summary>
<br>

| Хочу | Что сделать |
|---|---|
| Новую команду `crew` | файл в `src/commands/` + строка в `src/core/registry.js`; она появится и в CLI, и в MCP |
| Поддержку нового агента (Cursor, Gemini CLI, ...) | `adapters/<host>/adapter.js` с `generate()` (и `headless()` для `crew worker`, `installed()` для приложения без команды в PATH), добавить хост в `hosts`; короткий пример: [`adapters/antigravity`](adapters/antigravity/adapter.js) |
| Новый стек | `templates/stacks/<name>.json`: зоны, генераторы, проверки |
| Новую роль или навык | `roles/<name>.md` или `skills/<name>/SKILL.md` (формат Agent Skills) |

Подробности: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) (на английском). Какие готовые решения мы изучили и чем отличаемся: [`docs/RESEARCH.md`](docs/RESEARCH.md).

</details>

<details>
<summary><b>Документация</b></summary>
<br>

- [Настройка проекта](docs/SETUP.ru.md): все шаги, discovery, план, агенты, ECC и MCP
- [Как устроен crew](docs/CONCEPTS.ru.md): задачи и аренда, зоны, очередь, ревью и `crew-guard`, обновления
- [Команды](docs/COMMANDS.ru.md): все команды и формат ответа
- [Worker, метрики и eval](docs/AUTOMATION.ru.md)
- [Режим события](docs/EVENT-MODE.ru.md) для хакатонов
- [Ограничения](docs/LIMITATIONS.ru.md)
- [Архитектура](docs/ARCHITECTURE.md) (на английском) и [роадмап](docs/ROADMAP.ru.md): что уже выпущено и что осталось до 1.0

</details>

## Разработка самого инструмента

```bash
npm test
```

Правила для контрибьюторов (и их агентов) лежат в [`AGENTS.md`](AGENTS.md) в корне этого репо.

## Лицензия

[MIT](LICENSE). Версии, вышедшие раньше под Apache-2.0 (0.28.3 и старше), остаются под ней.
