**English** | [Русский](EVENT-MODE.ru.md) · [README](../README.md)

# Event mode

The tool itself is neutral; for hackathons and other time-boxed events there is an optional mode driven by `events/event.json` (copy it from `event.example.json`, and set `"event": "events/event.json"` in `crew.config.json`; `crew up --start ... --end ...` does this for you):

- CI checks that there are no commits before the start or after the end, that PRs come only from `team_members`, and that AI is used only if allowed;
- `crew compliance check` runs those checks locally; `crew compliance disclosure` writes `DISCLOSURE.md`: which tools and agents were used and how many commits came from whom;
- the repo of the product is created empty at the start (`crew init`), and during the event only team members commit to it;
- the product playbooks in `templates/product/docs/playbooks/` describe a timeline for a day of such an event ([`timeline.md`](../templates/product/docs/playbooks/timeline.md)), a pre-event checklist ([`preflight.md`](../templates/product/docs/playbooks/preflight.md)) and the issue rules: statuses, labels, Definition of Ready, who does what ([`issues.md`](../templates/product/docs/playbooks/issues.md)).

Always re-read the rules of each event; organizers differ. Without `events/event.json` none of this applies.
