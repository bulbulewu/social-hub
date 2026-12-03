# Prompt template — caption translation (v1)

Version: v1
Used by: `buildTranslatePrompt()` in `src/prompts.ts`
Target languages: `SUPPORTED_TRANSLATION_LANGUAGES` in `src/translate.ts` (30 languages)

Rules sent to the model:
- Translate into the named target language, keeping the meaning and tone.
- Keep every hashtag exactly as written — do not translate hashtag words.
- Keep person, brand and place names unchanged.
- Keep emojis as they are.
- Reply with only the translated caption, no explanation.

```
Translate the following social media caption into {Target language}.
Keep the meaning and the tone of the original.
Keep every hashtag exactly as written — do not translate hashtag words.
Keep person, brand and place names unchanged.
Keep emojis as they are.
Reply with only the translated caption, no explanation.
Text:
{text}
```

No-key behaviour: `translateCaption()` throws `GeminiError("no_key")` —
translation is never faked with a demo text, because there is no local
translation engine in the app.
