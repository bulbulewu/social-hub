# Prompt template — rewrite / shorten / expand (v1)

Version: v1
Used by: `buildRewritePrompt()` in `src/prompts.ts`

Modes:
- rewrite: "Rewrite the text in fresh words, keeping the same meaning and tone."
- shorten: "Rewrite the text shorter, keeping the main point and the call to action."
- expand: "Expand the text with one concrete example and a call to action, keeping the same meaning."

```
{mode instruction}
Language: {Bangla | English}.
Write only the rewritten text, no explanation.
Text:
{text}
```
