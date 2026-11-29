# Prompt template — 30-day content planner (v1)

Version: v1
Used by: `buildPlannerPrompt()` in `src/prompts.ts`
Response: JSON only, `generationConfig.responseMimeType = "application/json"`
with `responseSchema` = `PLAN_JSON_SCHEMA` in `src/planner.ts`
(object `{ days: PlanDay[30] }`, each day
`{ day, date, title, caption, platforms, bestTime }`).

```
Create a 30-day social media content plan.
Niche: {niche}
Audience: {audience}
Goals: {goals}
Platforms: {platforms, comma-separated}
Posting frequency: {frequencyPerWeek} posts per week (spread across the 30 days, one post per day).
Start date: {startDate}. Language: {Bangla | English}.
Reply with JSON only, matching the response schema: an object with a "days" array of exactly 30 items, each { day (1-30), date (YYYY-MM-DD), title, caption, platforms (subset of the given platforms), bestTime (HH:MM, 24h) }.
Vary the post types across the month (tips, story, behind the scenes, offer, question, testimonial, tutorial). Do not invent prices, dates or links.
```

Validation (`parsePlanResponse`): exactly 30 days, day numbers 1–30 in
order, dates YYYY-MM-DD, non-empty title/caption, platforms only from
the requested set, bestTime HH:MM. Any defect rejects the whole plan.
