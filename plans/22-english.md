# 22 — English beside Arabic

Status: proposal, 2026-12-05. Open decisions are marked **[decide]**.

**Built (2026-12-05):** steps 1, 2 and 5, and most of 3 and 4. Each person picks Arabic or English (`users.lang`, `workspaces.defaultLang`); every screen uses the dictionaries (`app/src/i18n/`); server text in the chat and notifications travels as `{ key, values }` (`i18n/msg.ts`); the assistant answers in the language of the question. "OneSpace" is used as the English name for now.

**Not built:** about 330 other server refusals, tool result and proposal display lines, the other prompt rules in English, and an evaluation run in both languages.

## Why

- The app is Arabic only. `index.html` is fixed to `lang="ar" dir="rtl"`, and the text is written inside the screens.
- Entities and companies have staff who work in English, and outside the Arabic market the product can't be shown at all.

## How much there is

Counted on 2026-12-05:

| Where | Lines holding Arabic text |
|---|---|
| Screens (`app/src`, 47 files) | about 1,970 |
| Server (`app/onebase`: refusals, labels, notices, prompts) | about 1,450 |

- The system prompt tells the model to answer in Arabic (`chat.ts`, «أجب بالعربية»).
- The layout already follows the reading direction (`ms-`, `me-`, `ps-`, `pe-`, `start-`, `end-`: 96 uses). No class names a physical side; three inline styles do.

## What

1. **A language per person:** Arabic or English, in their settings, with a workspace default. The page's `lang` and `dir` follow it.
2. **One dictionary per language,** keyed by a name. A screen asks for a key and never holds the sentence. A key missing in English shows the Arabic and is listed by a test, so nothing ships half-translated without us knowing.
3. **Server text.** A refusal or a notice carries a key and its values, and the screen words it in the reader's language. A notification kept in the database is worded when read, not when written, because the writer and the reader may differ.
4. **The assistant answers in the language of the question.** The fixed rules in the prompt are written once in English; the person's language is given as a fact («يكتب هذا الموظف بالعربية»). Tool labels («يبحث في المستندات…») come from the dictionary.
5. **What people wrote stays as written.** Space names, instructions, skills, memory, lists and outputs are not translated. A document's direction follows its own text, not the reader's language.
6. **Dates and digits** follow the person's language and their Hijri or Gregorian choice.
7. **Exports and official templates** keep the language of the document.

## Steps

1. The language setting, `lang` and `dir`, the dictionary, and the shell: sign-in, navigation, the chat.
2. The remaining screens, one area at a time (spaces and files, tasks and lists, outputs, admin console).
3. Server refusals, notices and tool labels as keys.
4. The prompt rules and the answer language; an evaluation run of the same questions in both languages.
5. Every screen checked in a browser in both directions, and the three inline styles fixed.

## Tests

- In English, no screen shows an Arabic character except content people wrote. A scan of the rendered pages checks this.
- Every key exists in both dictionaries.
- A notice written while its author used Arabic reads in English for an English reader.
- A question in English is answered in English, and in Arabic in Arabic, for the same person.

## Open decisions

- **[decide]** Does the workspace default follow the first admin's language, or is it always Arabic?
- **[decide]** The product's English name: OneSpace, or Masaha.
- **[decide]** Whether the help center is translated in step 2 or later.
