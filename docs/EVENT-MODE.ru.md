[English](EVENT-MODE.md) | **Русский** · [README](../README.ru.md)

# Режим события

Сам инструмент нейтрален; для хакатонов и других событий с ограничением по времени есть необязательный режим на основе `events/event.json` (скопируйте его из `event.example.json` и пропишите `"event": "events/event.json"` в `crew.config.json`; `crew up --start ... --end ...` делает это за вас):

- CI проверяет, что нет коммитов до старта и после конца, что PR идут только от `team_members` и что ИИ используется только если разрешён;
- `crew compliance check` запускает те же проверки локально; `crew compliance disclosure` пишет `DISCLOSURE.md`: какие инструменты и агенты использовались и сколько коммитов от кого;
- репо продукта создаётся пустым на старте (`crew init`), и во время события в него коммитят только участники команды;
- плейбуки продукта в `templates/product/docs/playbooks/` описывают расписание дня такого события ([`timeline.md`](../templates/product/docs/playbooks/timeline.md)), чек-лист перед событием ([`preflight.md`](../templates/product/docs/playbooks/preflight.md)) и правила ведения задач: статусы, метки, Definition of Ready, кто что делает ([`issues.md`](../templates/product/docs/playbooks/issues.md)).

Правила каждого события всё равно читайте заново: у организаторов они разные. Без `events/event.json` ничего из этого не действует.
