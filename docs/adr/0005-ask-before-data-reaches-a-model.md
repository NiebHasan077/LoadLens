# ADR 0005: Ask before a student's data reaches a model

- **Status:** Accepted
- **Date:** 2026-12-24

## Context

LoadLens started with sample data, so ADR 0004 left disclosure and consent for later. A student now plans their own week with it, and can bring in their Canvas deadlines and their calendar. **Plan with AI**, the Coach and the task parser send parts of that to a company that runs an AI model. The buttons did not say so, and pressing one sent the data at once.

## Decision

LoadLens shows one AI Notice before the first use of any AI feature. It names what each feature sends, who receives it and how long they keep it. Nothing is sent before the student chooses **Turn on AI**, and everything that needs no model works without an answer.

- **One notice for all features.** A question per feature would be asked three times about the same receiver, and be read less each time.
- **The browser keeps the answer.** It is no part of the saved plan, so a copy of a plan that somebody else loads does not agree for them.
- **The server checks it.** Every AI request names the notice that the student agreed to, and `admitAiRequest` refuses one that names another. A page that forgets to ask, or one that was open when the notice changed, then sends nothing on.
- **The notice is known by its text's version and by the providers that receive the data.** A new provider or fallback asks every student again by itself.
- **A test lists the fields that each feature sends.** A new field fails it until someone has compared the field with the notice.

## Consequences

- The first AI action of a student takes one more press, in each browser they use.
- The check stops mistakes, not a script that sends the header without a student.
- The notice repeats what the providers promise about keeping the data and training with it. When they change their terms, its text has to follow. They were last read on 2026-12-24, at [Anthropic](https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data) and [OpenRouter](https://openrouter.ai/docs/guides/privacy/data-collection).
- A live evaluation sends made-up weeks and agrees by itself (`evaluations/consent.ts`).
