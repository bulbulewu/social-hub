# Prompt template — caption (v1)

Version: v1
Used by: `buildCaptionPrompt()` in `src/prompts.ts`
Model: gemini-3.8-flash (default) via `generateContent`

```
Write a social media caption for {platform}.
Topic: {topic}
Context / draft: {context}          # optional
Tone: {tone}. Length: {length guide}.
Language: {Bangla | English}.
Write only the caption, no explanation. Add 2–3 relevant emojis at most.
Do not invent facts, prices, dates or links that were not given.
```

Length guides: short = "1–2 short sentences", medium = "3–5 sentences",
long = "a longer post, 6–10 sentences with a clear structure".
Tones: friendly | professional | funny | inspirational.
