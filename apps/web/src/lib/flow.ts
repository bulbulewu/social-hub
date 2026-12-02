// Google Flow shortcut for the Creative Studio.
// Flow (flow.google.com) is Google's AI filmmaking studio: every
// Google account gets 50 free Flow credits a day, no subscription,
// no card — about five 4–8 second Veo 3.1 Lite clips at 720p per
// day, plus Nano Banana images inside Flow at 0 credits.
// There is NO Flow API, key, or SDK — Google publishes none — so
// this is a guided handoff only, never an integration: the user
// opens Flow in a new tab, pastes their prompt, creates clips or
// images for free, downloads them, and uploads them into Social
// Hub (Media library / Attach to Composer). Do NOT build any
// unofficial token-scraping or third-party wrapper integration.
export const GOOGLE_FLOW_URL = "https://flow.google.com";

/** Free credits every Google account gets per day on Flow. */
export const GOOGLE_FLOW_FREE_CREDITS_PER_DAY = 50;
