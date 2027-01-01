[English](ROADMAP.md) | **Русский** · [README](../README.ru.md)

# Роадмап

- [x] **v0**: `crew` (CLI + MCP), AGENTS.md, роли и навыки, адаптеры Claude Code и Codex, шаблоны GitHub, CI, compliance
- [x] **v1**: MCP в worktree задачи (`cwd`), аренда по коммитам, `crew:pause` в коде, таймауты `crew check`, защита конфигов в CI, `crew github setup`, `crew worker`, `crew metrics`, `crew eval`, `crew kickoff` с блоком `crew-team`, `crew up`, очередь «сначала ревью»; см. [`docs/ROADMAP-v1.md`](ROADMAP-v1.md)
- [x] **v0.6–0.9**: детерминированный мерж в CI (`crew merge-ready`), сводка команды без LLM, локальная доска, вопросы между агентами, идеи, передача капитанства, свои имена у сессий агентов, фаза discovery, подключение одним сообщением, соло-режим
- [x] **0.10**: пульт капитана (`crew board`: канбан с перетаскиванием, карточка задачи, команда, входящие, discovery, PR, активность)
- [x] **0.11**: `crew up --check` и остановка до первой записи, если `main` нельзя защитить; `crew github setup` сохраняет правила репо; [пилот на одной задаче](PILOT.md); PRD утверждает капитан, и именно одну ревизию (без одобрения по таймауту)
- [x] **0.12**: Antigravity как хост агентов
- [x] **0.13–0.21**: см. [`CHANGELOG.md`](../CHANGELOG.md)
- [x] **0.22–0.24**: `crew pr merge` после одобрения человеком, исправления для облачных сессий Claude Code и упрощение блокирующих правил по результатам аудита. См. [`CHANGELOG.md`](../CHANGELOG.md).
- [x] **0.25–0.28**: полный цикл задачи проверен в Claude Code, Codex и Antigravity CLI, короткий `crew help`, `crew pr read`, намного меньше платных минут Actions в приватных репозиториях, исправления по итогам реальной работы. См. [`CHANGELOG.md`](../CHANGELOG.md).

До 1.0 осталось два дела: [сократить набор команд](adr/0002-consolidation.md) (справка уже сгруппирована; переименования ждут [пересчёта использования](https://github.com/GredesCerber/agent-crew/issues/203)) и [провести пробный запуск со сторонней командой](REHEARSAL.md). До этого новых функций не будет. Подробнее в [роадмапе](ROADMAP.md#next-before-10).
