# Prompt template — hashtags (v1)

Version: v1
Used by: `buildHashtagPrompt()` in `src/prompts.ts`

```
Suggest 10 hashtags for a {platform} post about: {topic}
Language: {Bangla | English} (mix Bangla and English hashtags when the language is Bangla).
Reply with only the hashtags, one per line, each starting with #.
Do not invent a brand or location that was not given.
```
