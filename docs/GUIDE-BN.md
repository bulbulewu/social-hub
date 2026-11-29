# সোশ্যাল মিডিয়া অল-ইন-ওয়ান ফ্রি অ্যাপ: স্ট্রাকচার ও ভাইব কোডিং প্রম্পট গাইড

Nov 28, 2026 · @Bulbul Ahmed

আপনার ডকুমেন্টের ছয়টি টুলের ফিচার মিলিয়ে একটি কোডবেসে ওয়েব, ডেস্কটপ, অ্যান্ড্রয়েড ও ব্রাউজার এক্সটেনশন বানানো সম্ভব। তবে “সব সোশ্যাল মিডিয়া, সারা জীবন ফ্রি” রাখতে হলে BYOK মডেল লাগবে: ইউজার নিজের AI কী ও নিজের প্ল্যাটফর্ম অ্যাকাউন্ট আনবে।

## ১. বাস্তবতা যাচাই: “সারা জীবন ফ্রি” কীভাবে সম্ভব

অ্যাপের কোড, UI, শিডিউলার, ক্যালেন্ডার, RSS, CSV ইমপোর্ট ও অ্যানালিটিক্স সারা জীবন ফ্রি রাখা যায়। কিন্তু AI জেনারেশন, ভিডিও রেন্ডারিং এবং সোশ্যাল প্ল্যাটফর্মের API-তে বাইরের খরচ ও নিয়ম আছে, তাই নিচের ছয়টি বাস্তবতা মেনে ডিজাইন করতে হবে।

| বিষয় | সমস্যা | ফ্রি সমাধান |
| --- | --- | --- |
| AI (ক্যাপশন, ইমেজ, অ্যাভাটার, ভিডিও) | প্রতিটি জেনারেশনে সার্ভার খরচ হয়; সারা জীবন সবার জন্য ফ্রি আনলিমিটেড চালানো যায় না | BYOK: ইউজার নিজের ফ্রি Gemini API কী বসাবে। ইমেজে ফ্রি মডেল/ওপেন সোর্স, অ্যাভাটার ও ভিডিওতে ব্রাউজারে লোকাল রেন্ডার (FFmpeg.wasm) |
| Facebook/Instagram পাবলিশিং ও Comment-to-DM | Meta Graph API ব্যবহারে Meta App Review ও Business Verification লাগে | অ্যাপ ডেভেলপার মোডে নিজের অ্যাকাউন্টে শুরু করুন, পরে রিভিউ জমা দিন। রিভিউ ফি নেই, কিন্তু সময় ও নথি লাগে |
| YouTube | Data API-তে দৈনিক কোটা আছে (ডিফল্ট ১০,০০০ ইউনিট) এবং ভিডিও আপলোড কোটা বেশি খায় | প্রতি ইউজারের নিজের Google Cloud প্রজেক্ট কী (BYOK) অথবা কোটা বাড়ানোর আবেদন |
| X (Twitter) | API-তে পোস্ট করা সাধারণত পেইড বা খুব সীমিত ফ্রি | ফ্রি টিয়ারে সীমিত পোস্ট, নইলে ইউজারের নিজের API কী; ফিচারটি “অপশনাল” রাখুন |
| TikTok | Content Posting API-র জন্য অ্যাপ অডিট লাগে | অডিটের আগে “ড্রাফট আপলোড” মোড; অডিটের পর সরাসরি পোস্ট |
| স্ক্র্যাপিং / ফেক ক্লিক অটোমেশন | প্ল্যাটফর্মের নিয়ম ভাঙে, অ্যাকাউন্ট ব্যান হতে পারে | শুধু অফিসিয়াল API ব্যবহার করুন। এক্সটেনশনে শুধু “সহায়ক” কাজ (পেজ থেকে টেক্সট নেওয়া, দ্রুত শিডিউল বাটন) রাখুন |

হোস্টিং ও পাবলিশ ফি: Android Play Store-এ এককালীন ফি (প্রায় $২৫) এবং Chrome Web Store-এ এককালীন ফি (প্রায় $৫) লাগে, ফি ছাড়া ডিস্ট্রিবিউশন চাইলে GitHub Releases থেকে APK/EXE/DMG দিন। এই অংশের ফি ও কোটার সংখ্যা সময়ের সাথে বদলায়, লঞ্চের আগে প্রতিটি প্ল্যাটফর্মের অফিসিয়াল ডকে মিলিয়ে নিন।

অতএব “সব সোশ্যাল মিডিয়া, সারা জীবন ফ্রি” মানে প্রায়োগিক অর্থে: **অ্যাপ ফ্রি + ইউজার নিজের API কী/অ্যাকাউন্ট কানেক্ট করবে + সার্ভার খরচ প্রায় শূন্য রাখতে ক্লায়েন্ট-সাইড ও ফ্রি-টিয়ার ক্লাউড ব্যবহার।**

## ২. ফিচার ম্যাপ: আপনার ডকুমেন্ট → অ্যাপ মডিউল

২০টির বেশি ফিচারকে ১১টি মডিউলে সাজানো হয়েছে, যাতে প্রতি ফেজে একটি করে বানানো যায়। “ফ্রিতে সম্ভব” কলামে সবুজ = সরাসরি সম্ভব, হলুদ = শর্তসাপেক্ষ (BYOK/অডিট), লাল = সীমিত বা প্রথম সংস্করণে বাদ।

| # | মডিউল | ফিচার (উৎস টুল) | ফ্রিতে সম্ভব? | ফেজ |
| --- | --- | --- | --- | --- |
| 1 | Core Scheduler | মাল্টি-প্ল্যাটফর্ম শিডিউলিং (সবগুলো); কিউ (SocialBu); মিনিমালিস্ট UI (AdaptlyPost) | সবুজ (প্ল্যাটফর্ম API সীমা সাপেক্ষে) | ২–৩ |
| 2 | Visual Calendar | সাপ্তাহিক/মাসিক ভিউ, ড্র্যাগ-অ্যান্ড-ড্রপ (সবগুলো) | সবুজ | ২ |
| 3 | Bulk & RSS | CSV ইমপোর্ট, RSS অটো-পোস্ট (সবগুলো, SocialBu) | সবুজ | ৩ |
| 4 | Workspaces & Team | মাল্টি-ব্রান্ড/ক্লায়েন্ট, অ্যাপ্রুভাল ফ্লো, হোয়াইট-লেবেল (ViralDashboard, RobinReach) | সবুজ (Supabase ফ্রি টিয়ারে ছোট টিম) | ৪ |
| 5 | AI Studio (লেখা) | ক্যাপশন, হ্যাশট্যাগ, ৩০-দিনের কন্টেন্ট প্ল্যানার, Ask-Your-Data | হলুদ (ইউজারের ফ্রি Gemini কী) | ৫ |
| 6 | Creative Studio | লেয়ার ডিজাইন এডিটর, ব্রান্ড কিট, স্টক ফটো (ViralDashboard); AI ইমেজ (RobinPixel) | হলুদ (এডিটর ফ্রি; স্টক = Unsplash/Pexels ফ্রি API; AI ইমেজ = ফ্রি মডেল) | ৬ |
| 7 | Video & Avatar | রিল/শর্টস টেমপ্লেট, ভিডিও এডিটর (Followr); অ্যাভাটার কথা বলা ভিডিও | হলুদ (টেমপ্লেট/এডিটিং ফ্রি; অ্যাভাটার = লাল, পরে BYOK) | ৭ |
| 8 | Inbox & Automation | ইউনিফাইড ইনবক্স, Comment-to-DM (RobinReach), If/Then রুলস (SocialBu), AI সেলস এজেন্ট (DM Champ) | হলুদ (Meta অ্যাপ রিভিউ লাগে; ওয়েবহুকের জন্য Cloudflare Worker) | ৮ |
| 9 | Analytics & Listening | ইউনিফাইড অ্যানালিটিক্স, কিওয়ার্ড মনিটরিং, AI কমেন্ট (BizReply, ConnectSafely) | হলুদ (প্ল্যাটফর্ম API কোটা); স্প্যাম-কমেন্ট বন্ধ রাখা উচিত | ৯ |
| 10 | Extras | লিঙ্ক-ইন-বায়ো পেজ + QR (Traffic Grow); WordPress/Blogger/Medium পাবলিশিং; MCP সার্ভার (Claude/ChatGPT কন্ট্রোল) | সবুজ (আপনার নিজের সাইটে হোস্ট, MCP লোকাল) | ৫–৯ |
| 11 | Update Center | অ্যাপ আপডেট + প্ল্যাটফর্ম পরিবর্তন নোটিফিকেশন (আপনার নতুন চাহিদা) | সবুজ | ৪–৫ |

কোন অ্যাপে কী আসবে: **ওয়েব** = সব মডিউল · **ডেস্কটপ** = ওয়েব + সিস্টেম ট্রে, নোটিফিকেশন, ফাইল সিলেক্ট · **অ্যান্ড্রয়েড** = ওয়েব + পুশ নোটিফিকেশন, ক্যামেরা, শেয়ার-টু · **এক্সটেনশন** = পেজ থেকে দ্রুত শিডিউল, AI ক্যাপশন সাইডবার, আপডেট ব্যাজ।

## ৩. আর্কিটেকচার ও ফ্রি টেক স্ট্যাক

একটি TypeScript কোডবেস চার অ্যাপে চলে; ব্যাকএন্ড শুধু ফ্রি টিয়ারে।

&#91;embedded content: আর্কিটেকচার · ৪টি অ্যাপ, ১টি শেয়ার্ড কোর\]

এক জায়গায় লেখা কোড ওয়েব, Tauri ও Capacitor-এ হুবহু চলে; এক্সটেনশন শেয়ার্ড কোর থেকে API ও AI কোড নেয়।

| স্তর | টুল | কারণ |
| --- | --- | --- |
| ফ্রন্টএন্ড | React + Vite + TypeScript + Tailwind | সব অ্যাপে একই UI |
| ডেস্কটপ | Tauri 2 | ছোট ইনস্টলার, বিল্ট-ইন আপডেটার |
| অ্যান্ড্রয়েড | Capacitor | ওয়েব অ্যাপকে APK-তে মোড়ায়; পুশ নোটিফিকেশন প্লাগইন আছে |
| এক্সটেনশন | WXT (Manifest V3) | Chrome, Edge, Firefox একসাথে |
| ব্যাকএন্ড | Supabase + Cloudflare Workers | ফ্রি টিয়ার, ক্রন ও ওয়েবহুক |
| AI | Gemini API (ইউজারের নিজের কী) | সার্ভার খরচ শূন্য |
| ভিডিও | FFmpeg.wasm | ব্রাউজারেই রেন্ডার, সার্ভার লাগে না |
| বিল্ড | GitHub Actions | অটো বিল্ড ও রিলিজ |

ফ্রি টিয়ারের সীমা বদলায়, শুরুর আগে প্রতিটির বর্তমান সীমা দেখে নিন।

## ৪. ফোল্ডার স্ট্রাকচার (মনোরেপো)

একটি GitHub রিপোজিটরিতে সব কিছু রাখুন; AI-কে প্রথম প্রম্পটেই এই ফোল্ডার দিন, তাহলে পরের প্রম্পটগুলোর ফাইলের জায়গা বদলাবে না।

```text
social-hub/
├─ apps/
│  ├─ web/                 # React + Vite PWA (মূল UI)
│  ├─ desktop/             # Tauri 2 (src-tauri/ + web কে লোড করে)
│  ├─ android/             # Capacitor (android/ ফোল্ডার সহ)
│  └─ extension/           # WXT: popup, sidepanel, content scripts
├─ packages/
│  ├─ core/                # বিজনেস লজিক: শিডিউলার, কিউ, রিট্রাই
│  ├─ ui/                  # শেয়ার্ড কম্পোনেন্ট, থিম, বাংলা/ইংরেজি i18n
│  ├─ providers/           # প্ল্যাটফর্ম অ্যাডাপ্টার: facebook, instagram, youtube, tiktok, x, linkedin, wordpress...
│  ├─ ai/                  # Gemini ক্লায়েন্ট (BYOK), প্রম্পট টেমপ্লেট
│  ├─ media/               # ইমেজ/ভিডিও এডিটর, FFmpeg.wasm
│  └─ update-client/       # ভার্সন চেক, changelog দেখানো, আপডেট ব্যানার
├─ backend/
│  ├─ supabase/            # migrations, RLS policies, seed
│  └─ workers/             # Cloudflare Workers: webhook, cron, token-proxy, api-watch
├─ release/
│  ├─ version.json         # সর্বশেষ ভার্সন + ন্যূনতম সাপোর্টেড ভার্সন
│  ├─ changelog.json       # প্রতি ভার্সনে কী বদলেছে (বাংলা + English)
│  └─ platform-status.json # প্ল্যাটফর্ম API পরিবর্তনের রেকর্ড
├─ docs/                   # PRD.md, ARCHITECTURE.md, API_NOTES.md, CHANGELOG.md
├─ .github/workflows/      # ci.yml, release-desktop.yml, release-android.yml, api-watch.yml
├─ AGENTS.md               # AI এজেন্টের জন্য নিয়ম (ভাইব কোডিংয়ের মেরুদণ্ড)
└─ package.json            # pnpm workspaces + turbo
```

## ৫. আপডেট ও নোটিফিকেশন সিস্টেম

Facebook বা YouTube নিজে আপনাকে কোনো নোটিস পাঠাবে না, তাই পরিবর্তন ধরতে দুটি স্তর বানাতে হবে: ১) অ্যাপের নিজস্ব আপডেট, ২) প্ল্যাটফর্মের API পরিবর্তন নজরদারি। দুটির ফলাফল একই “আপডেট সেন্টার”-এ দেখায়।

### স্তর ১: অ্যাপের নিজস্ব আপডেট

| প্ল্যাটফর্ম | কীভাবে আপডেট হয় | সর্বজনীন করতে কী লাগে |
| --- | --- | --- |
| ওয়েব (PWA) | Service Worker নতুন ভার্সন ডিটেক্ট করে “আপডেট আছে, রিলোড করুন” দেখায় | কিছু না, ডিপ্লয়ের সাথে অটো |
| ডেস্কটপ | Tauri Updater প্লাগইন: সাইনড আপডেট GitHub Releases থেকে ডাউনলোড ও ইনস্টল | আপডেট সাইনিং কী (ফ্রি, নিজে বানান); Windows কোড সাইনিং করলে SmartScreen সতর্কতা কমে (পেইড) |
| অ্যান্ড্রয়েড | Play Store হলে In-App Updates; না হলে অ্যাপ version.json চেক করে GitHub-এর APK লিঙ্ক দেখায় | APK সাইনিং কী (ফ্রি); Play Store-এ এককালীন ফি |
| এক্সটেনশন | Chrome/Edge/Firefox স্টোর অটো-আপডেট; অ্যাপের ভেতরে version.json দেখে “নতুন ভার্সন রিভিউতে” ব্যানার | স্টোর রিভিউ (১–৩ দিন), Chrome Web Store-এ এককালীন ফি |

### স্তর ২: প্ল্যাটফর্ম API পরিবর্তন নজরদারি

1. **সোর্স তালিকা:** Meta Graph API changelog, YouTube Data API revision history, TikTok/X/LinkedIn developer changelog-এর অফিসিয়াল পেজ ও RSS (থাকলে)।
2. **অটো চেক:** GitHub Actions-এর দৈনিক ক্রন ডকগুলোর হ্যাশ/টেক্সট তুলনা করে পরিবর্তন ধরে এবং GitHub Issue খুলে।
3. **Canary টেস্ট:** Cloudflare Worker প্রতিঘন্টায় প্রতিটি প্রোভাইডারের হালকা রিড-অনলি API কল করে; ব্যর্থ হলে স্ট্যাটাস “degraded” লেখে platform-status.json-এ।
4. **ব্যাখ্যা:** AI changelog পড়ে বাংলায় লেখে “কী বদলেছে, কোন ফিচারে প্রভাব, আপনাকে কী করতে হবে”; আপনি (ডেভেলপার) রিভিউ করে changelog.json-এ পাবলিশ করেন।
5. **ইউজারকে জানানো:** অ্যাপের আপডেট সেন্টার ব্যাজ, ওয়েব পুশ/ইমেইল (ফ্রি টিয়ারে), ডেস্কটপ ট্রে নোটিফিকেশন, অ্যান্ড্রয়েড FCM পুশ।

নিচের ফরম্যাটে প্রতিটি রিলিজ ও প্ল্যাটফর্ম পরিবর্তন লিখলে ইউজার স্পষ্টভাবে জানতে পারবে কী আপডেট করতে হবে:

```json
{
  "latest": "1.4.0",
  "minSupported": "1.2.0",
  "releases": [{
    "version": "1.4.0",
    "date": "2026-12-10",
    "type": "platform-change",
    "severity": "required",
    "platform": "youtube",
    "title_bn": "YouTube আপলোড API পরিবর্তন",
    "what_changed_bn": "YouTube নতুন কোটা নিয়ম চালু করেছে",
    "what_to_do_bn": ["অ্যাপটি ১.৪.০-এ আপডেট করুন", "সেটিংস → YouTube → পুনরায় লগইন করুন"],
    "affects": ["youtube"],
    "download": { "windows": "...", "android": "...", "extension": "..." }
  }]
}
```

`severity` ২টি মান: `optional` (সুপারিশ) ও `required` (আপডেট না করলে সেই প্ল্যাটফর্মের পোস্ট বন্ধ থাকবে)। `minSupported`-এর চেয়ে পুরনো ভার্সনে অ্যাপ ব্লক হয়ে আপডেট স্ক্রিন দেখাবে। (উদাহরণের তারিখ ও নম্বর কাল্পনিক।)

## ৬. ভাইব কোডিং ওয়ার্কফ্লো: কোথায় কোন টুল

প্রোটোটাইপ AI Studio-তে, পুরো মনোরেপো ও নেটিভ বিল্ড Antigravity-তে করলে সবচেয়ে সহজ। কোনো টুলের ফ্রি লিমিট বদলাতে পারে, তাই প্রথমে নিজের অ্যাকাউন্টে সীমা দেখে নিন।

| কাজ | ব্যবহারের টুল | কেন |
| --- | --- | --- |
| প্রোডাক্ট স্পেক ও প্ল্যান (PRD) | Gemini/Claude চ্যাট | কোড লেখার আগে স্পষ্ট স্কোপ |
| ওয়েব UI প্রোটোটাইপ | Google AI Studio (Build মোড) | দ্রুত প্রিভিউ ও পরিবর্তন |
| মনোরেপো, ব্যাকএন্ড, Tauri, Capacitor, এক্সটেনশন | Antigravity (এজেন্ট-ফার্স্ট IDE) | টার্মিনাল, বিল্ড ও ব্রাউজার টেস্টিং এক জায়গায় |
| বাগ ফিক্স ও রিভিউ | যে কোনো বড় মডেল (Gemini, Claude ইত্যাদি) | দ্বিতীয় মতামত |
| সোর্স কন্ট্রোল | GitHub | প্রতি ধাপে কমিট; ভুল হলে ফিরে যাওয়া |

### ১০টি নিয়ম (AGENTS.md-এও ঢোকান)

1. একটি প্রম্পট = একটি ফিচার। পুরো অ্যাপ এক প্রম্পটে চাইবেন না।
2. কোড লেখার আগে প্ল্যান চান: “আগে প্ল্যান দাও, আমি হ্যাঁ বললে কোড করো”।
3. প্রতি প্রম্পটের শেষে বিল্ড/টেস্ট চালান, তারপর `git commit`।
4. কোনো API কী, টোকেন বা পাসওয়ার্ড কোডে নয়, শুধু `.env` বা সিক্রেট ম্যানেজারে। `.env` কখনো GitHub-এ নয়।
5. প্ল্যাটফর্মের অফিসিয়াল ডকের লিঙ্ক প্রম্পটে দিন; AI কোনো API মেথড অনুমান করে লিখলে ভুল হয়।
6. সব বাংলা/English টেক্সট i18n ফাইলে, হার্ডকোড নয়।
7. প্রতিটি প্ল্যাটফর্ম অ্যাডাপ্টারের আলাদা টেস্ট থাকবে, ভুয়া API কল দিয়ে (mock)।
8. AI যা বানিয়েছে তা চালিয়ে দেখুন, শুধু “সফল” বার্তা বিশ্বাস করবেন না।
9. কোনো কাজ দুই বার ব্যর্থ হলে নতুন চ্যাট খুলে সমস্যার সারসংক্ষেপ + শেষ কার্যকর কোড দিন।
10. প্রতি ফেজের শেষে `docs/PROGRESS.md` আপডেট করান, নতুন চ্যাটে পরিস্থিতি বোঝাতে এটি পড়ানোর কথা বলুন।

### প্রম্পট কাঠামো (সব প্রম্পটে একই)

```text
CONTEXT: <কী বানাচ্ছি, আগের কোন কাজ শেষ>
GOAL: <এই ধাপের একটি ফলাফল>
CONSTRAINTS: <টেক স্ট্যাক, ফ্রি-টিয়ার সীমা, যা ছুঁতে না বলা হয়>
DONE WHEN: <যাচাইযের শর্ত, যেমন "npm test পাস, প্রিভিউতে X দেখা যায়">
FIRST: Show a short plan and wait for my OK before writing code.
```

## ৭. ধাপে ধাপে প্রম্পট: ফেজ ০–২ (ভিত্তি, ওয়েব শেল, শিডিউলার)

প্রম্পটগুলো ইংরেজিতে রাখা হয়েছে (AI বেশি নির্ভুল বোঝে), আপনি হুবহু কপি করে বসান। `<…>` অংশ নিজে বদলাতে হবে।

### ফেজ ০: প্রোডাক্ট স্পেক ও রিপো সেটআপ (টুল: চ্যাট এবং Antigravity)

**প্রম্পট ০.১ — PRD বানান (Gemini/Claude চ্যাটে আপনার Word ডকুমেন্ট আপলোড করে)**

```text
I uploaded a feature-comparison doc of 6 social media scheduling tools. Act as a senior product manager.
Create PRD.md for ONE free-forever app (web, desktop, Android, browser extension) that combines these features:
scheduler + visual calendar, bulk CSV/RSS, workspaces + approvals, AI writer (BYOK Gemini), creative studio, short video templates, unified inbox + comment-to-DM, analytics + social listening, link-in-bio, update center.
Rules: zero server cost (free tiers only), users bring their own API keys / platform accounts, official platform APIs only (no scraping).
Output: personas, user stories per module, MVP vs later, non-goals, free-tier risks, and 'what to cut if a platform API is unavailable'.
Keep it under 4 pages.
```

**প্রম্পট ০.২ — রিপো ও নিয়ম-ফাইল (Antigravity)**

```text
Create a pnpm + turborepo monorepo named social-hub with this exact structure: <পুরো ফোল্ডার গাছ পেস্ট করুন (সেকশন ৪)>.
Add empty placeholder packages with package.json + tsconfig. Add docs/PRD.md (paste from <PRD>).
Create AGENTS.md containing these rules: <সেকশন ৬-এর ১০টি নিয়ম পেস্ট করুন>. Add .gitignore (include .env, *.keystore, *.pem).
Initialise git and make the first commit. Do not install app frameworks yet.
DONE WHEN: `pnpm install` and `pnpm -r typecheck` pass.
```

### ফেজ ১: ওয়েব অ্যাপ শেল (টুল: AI Studio Build, পরে Antigravity-তে মনোরেপোতে আনুন)

**প্রম্পট ১.১ — UI শেল**

```text
Build a responsive web app (React + Vite + TypeScript + Tailwind) called 'Social Hub'.
Layout: left sidebar (Dashboard, Composer, Calendar, Inbox, Media, Analytics, Automations, Settings, Updates), top bar with workspace switcher and a bell icon.
Features now: dark/light theme, Bangla/English toggle using an i18n file (default Bangla), empty-state screens for each page, installable PWA with offline shell.
Use a clean modern design, mobile-first, keyboard accessible. Use mock data only, no backend yet.
FIRST show a short plan and wait for my OK.
```

**প্রম্পট ১.২ — অথ ও ওয়ার্কস্পেস (টুল: Antigravity; Supabase প্রজেক্ট আগে বানিয়ে URL/anon key `.env`-এ রাখুন)**

```text
In apps/web, integrate Supabase Auth (email + Google login). Create SQL migrations in backend/supabase/migrations for tables:
profiles, workspaces, workspace_members(role: owner|editor|approver|viewer), social_accounts(provider, display_name, encrypted_token_ref, status),
posts(workspace_id, body, media[], status: draft|pending_approval|scheduled|published|failed, scheduled_at, created_by), post_targets(post_id, social_account_id, status, error).
Enable Row Level Security so users only see rows of workspaces they belong to; write the policies and one SQL test per table.
Build UI: sign up, create workspace, switch workspace, invite member by email.
CONSTRAINTS: never store plaintext platform tokens in the client; read keys only from .env.
DONE WHEN: two test users cannot read each other's workspace data.
```

### ফেজ ২: শিডিউলার, ক্যালেন্ডার, প্রোভাইডার অ্যাডাপ্টার (Antigravity)

**প্রম্পট ২.১ — প্রোভাইডার ইন্টারফেস**

```text
In packages/providers define a TypeScript interface SocialProvider { id; connect(); refreshToken(); publish(post: PostInput): Promise<PublishResult>; getMetrics(externalId); capabilities: { text, image, video, carousel, schedulingNative } }.
Implement MockProvider that simulates success/failure/rate-limit. Add a provider registry and unit tests (vitest).
Do NOT call any real platform API yet.
```

**প্রম্পট ২.২ — কম্পোজার + ক্যালেন্ডার**

```text
Build the Composer page: rich text box, per-platform preview cards (character limits for X/LinkedIn/Facebook/Instagram/YouTube/TikTok), media upload to Supabase Storage, platform checkboxes, 'Save draft', 'Schedule' with timezone picker (default Asia/Dhaka).
Build the Calendar page: week and month views, posts as colored chips by status, drag-and-drop to reschedule, click to edit.
Store everything in the posts/post_targets tables. Add an approval step: editors submit, approvers approve.
DONE WHEN: I can create, drag, approve and see a post on the calendar after reload.
```

**প্রম্পট ২.৩ — সার্ভার-সাইড শিডিউলার (বন্ধ করা অ্যাপেও পোস্ট যাবে)**

```text
Create a Cloudflare Worker in backend/workers with a Cron Trigger (every minute) that selects due posts (status=scheduled, scheduled_at<=now), calls the matching provider's publish() with retry + exponential backoff, and updates post_targets status/error.
Use Supabase service role key from Worker secrets (never in repo). Add idempotency so a post is never published twice. Add a dry-run flag for tests.
DONE WHEN: with MockProvider, 20 due posts publish exactly once each, including when the cron fires twice.
```

## ৮. ধাপে ধাপে প্রম্পট: ফেজ ৩–৫ (আসল প্ল্যাটফর্ম, প্যাকেজিং, AI)

### ফেজ ৩: আসল প্ল্যাটফর্ম কানেক্শন + Bulk/RSS

প্রতিটি প্রম্পটের আগে ওই প্ল্যাটফর্মের **বর্তমান অফিসিয়াল ডকের পেজটির টেক্সট** প্রম্পটে পেস্ট করুন (প্ল্যাটফর্ম API স্থির থাকে না, AI-এর মেমরির পুরনো তথ্য ভুল হতে পারে)।

**প্রম্পট ৩.১ — Facebook Pages + Instagram**

```text
Implement FacebookProvider and InstagramProvider in packages/providers using the official Meta Graph API only. I am pasting the current official docs below: <docs paste>.
Flow: OAuth login for the user's own Meta app (app id/secret from env), exchange for long-lived token, store the token ONLY server-side (Supabase, encrypted) and let the client call a Worker route /api/publish.
Support: text, single image, video/Reels, scheduled publish. Handle token expiry with a 'reconnect needed' status.
Write integration tests with recorded fixtures. Add docs/API_NOTES.md listing every permission requested and why (needed for Meta App Review).
DONE WHEN: publishing to a test Page from the web app works in Development mode.
```

**প্রম্পট ৩.২ — YouTube**

```text
Implement YouTubeProvider using YouTube Data API v3 (official docs pasted: <docs paste>). Google OAuth with the user's own Google Cloud client id. Resumable video upload with progress, title/description/tags/thumbnail/Shorts flag, scheduled publish via publishAt.
Show a quota meter in Settings (units used today vs the daily limit) and block uploads with a clear Bangla message when the quota is nearly used.
DONE WHEN: a test video uploads as private/scheduled and the quota meter updates.
```

**প্রম্পট ৩.৩ — X, LinkedIn, TikTok (অপশনাল প্লাগইন)**

```text
Implement XProvider, LinkedInProvider, TikTokProvider using each platform's official API and pasted docs <docs paste each>.
Each provider must expose capabilities and a clear 'requires paid/audited access' flag. If the user has no key/approval, the UI shows a disabled card with step-by-step setup instructions instead of failing.
TikTok: support draft/inbox upload mode until the app is audited.
```

**প্রম্পট ৩.৪ — Bulk CSV + RSS**

```text
Add Bulk Import: upload CSV (columns: date,time,timezone,platforms,text,media_url), preview table with row-level validation errors, import as scheduled posts. Provide a downloadable CSV template.
Add RSS Auto-post: user adds feed URLs, picks a template ({title} {link} {summary}), frequency, target accounts. Worker cron fetches feeds, dedupes by guid, creates draft or scheduled posts.
DONE WHEN: 100-row CSV imports with 3 intentionally bad rows flagged; RSS creates no duplicates on two runs.
```

### ফেজ ৪: ডেস্কটপ + অ্যান্ড্রয়েড + এক্সটেনশন + আপডেট সেন্টার

**প্রম্পট ৪.১ — আপডেট ক্লায়েন্ট (আগে এটি করুন, বাকি তিন অ্যাপে লাগবে)**

```text
Create packages/update-client. It fetches release/version.json (raw GitHub URL, with ETag caching) on app start and every 6 hours, compares semver with the installed version, and returns { updateAvailable, severity, releases[] since current }.
UI: an Updates page + a bell badge. Each release card shows: type (app/platform-change), affected platforms, 'what changed' and 'what you need to do' lists (Bangla/English), and a Download/Update button.
'required' severity shows a blocking banner only on affected platform accounts; below minSupported blocks the whole app with an Update screen.
Use the JSON schema from docs/ARCHITECTURE.md. Add tests for semver edge cases and offline behavior.
```

**প্রম্পট ৪.২ — ডেস্কটপ (Tauri 2)**

```text
Create apps/desktop with Tauri 2 that loads apps/web. Add: system tray, native notifications, single-instance lock, auto-start option, deep link for OAuth callback (socialhub://auth).
Add tauri-plugin-updater pointing at GitHub Releases latest.json. Write .github/workflows/release-desktop.yml that builds Windows (.msi/.exe), macOS (.dmg) and Linux (.AppImage) on tag v*, signs updater artifacts with TAURI_SIGNING_PRIVATE_KEY from repo secrets, and uploads to the release.
DONE WHEN: installing v0.1.0 then publishing v0.1.1 shows an in-app update prompt and installs it.
```

**প্রম্পট ৪.৩ — অ্যান্ড্রয়েড (Capacitor)**

```text
Create apps/android using Capacitor wrapping apps/web. Add plugins: push notifications (FCM), local notifications, share-target (receive text/images shared from other apps into the Composer), camera/gallery picker, and App Links for OAuth callback.
Write .github/workflows/release-android.yml that builds a signed release APK/AAB from secrets and attaches the APK to the GitHub Release.
In-app update: if installed from Play Store use in-app updates, otherwise show the GitHub APK link from version.json.
DONE WHEN: APK installs, receives a test push, and shows the update card.
```

**প্রম্পট ৪.৪ — ব্রাউজার এক্সটেনশন (WXT, MV3)**

```text
Create apps/extension with WXT (Manifest V3, Chrome + Edge + Firefox). Popup = quick composer; side panel = calendar + inbox summary; content script adds a 'Share to Social Hub' button/context-menu on any page (grabs title, URL, selected text, main image).
Permissions: minimal (storage, activeTab, contextMenus, alarms, notifications). No remote code, no scraping of social feeds.
Use chrome.alarms to poll version.json and show a badge + notification when a new version or platform-change exists.
Auth: reuse the web session via the Supabase client. Provide a build script that outputs store-ready zips.
```

### ফেজ ৫: AI রাইটার (BYOK Gemini)

**প্রম্পট ৫.১ — AI ক্লায়েন্ট ও ক্যাপশন**

```text
Create packages/ai with a Gemini client where the user pastes their own free API key in Settings (stored locally, encrypted, never sent to our servers; call the API directly from the client).
Features in Composer: generate caption per platform (tone, length, language Bangla/English), hashtag suggestions, rewrite/shorten, idea generator from a topic.
Handle 429/quota errors with a friendly retry message. Put prompt templates in packages/ai/prompts as versioned files.
```

**প্রম্পট ৫.২ — ৩০-দিনের প্ল্যানার + Ask-Your-Data**

```text
Add a 30-day Content Planner wizard: ask 5 questions (niche, audience, goals, platforms, posting frequency), call Gemini with a JSON schema response, show a 30-day calendar preview the user can edit, then 'Create all as drafts'.
Add 'Ask Your Data': a chat panel that answers questions about the user's analytics using function-calling over a fixed set of read-only queries (top posts, best time, growth). The model never gets raw SQL access.
DONE WHEN: a 30-day plan creates 30 drafts; 'what was my best post last month?' answers from real rows.
```

## ৯. ধাপে ধাপে প্রম্পট: ফেজ ৬–৯ (স্টুডিও, ভিডিও, ইনবক্স, অ্যানালিটিক্স, প্ল্যাটফর্ম ওয়াচার)

### ফেজ ৬: Creative Studio

```text
Create packages/media with a layer-based canvas editor (Fabric.js or Konva): text, shapes, images, drag/resize/rotate, undo/redo, alignment guides, export PNG/JPG at platform presets (IG 1080x1350, Story 1080x1920, YouTube thumbnail 1280x720, X 1600x900).
Add Brand Kit (logo, 3 colors, 2 fonts per workspace), template gallery (start with 12 JSON templates), and stock search via Unsplash/Pexels free APIs (user's own key) with attribution kept.
Add 'Generate image' button that calls a free image model through the user's own key; show a clear label when quota is exceeded.
DONE WHEN: I can design a post from a template, export it, and attach it directly into the Composer.
```

### ফেজ ৭: শর্ট ভিডিও ও অ্যাভাটার

বাস্তবতা: Followr-এর মতো কথা বলা অ্যাভাটার বন্ধবস্তুর মতো সস্তা নয়, তাই প্রথমে “স্লাইড + ভইসওভার + ক্যাপশন” ধরনের ফেসলেস ভিডিও বানান; অ্যাভাটার পরে ইউজারের নিজের প্রোভাইডার কী দিয়ে যোগ করুন।

```text
Add a Video Studio in packages/media using FFmpeg.wasm (runs in the browser, no server): timeline with clips, images, text overlays, auto-captions (word timing from a free speech-to-text via user's key or on-device model), background music, aspect presets 9:16/1:1/16:9, export MP4.
Add 10 viral-style Reels/Shorts templates (hook text, 3 scenes, CTA) as JSON. Add a text-to-speech voiceover using the browser/OS voices first.
Add an AvatarProvider interface with a 'bring your own key' adapter stub for a third-party avatar API; the UI shows 'Add your key to enable'.
DONE WHEN: a 30-second 9:16 video with captions and voiceover exports on a mid-range laptop and on the Android app (note limits if it is too heavy).
```

### ফেজ ৮: ইনবক্স, Comment-to-DM, অটোমেশন রুলস

```text
Build a Unified Inbox: comments and messages from connected Pages/Instagram via official webhooks received by a Cloudflare Worker (verify signatures), stored in Supabase, shown in one threaded UI with reply, assign, mark done, and saved replies.
Build Automation Rules (SocialBu-style): trigger (new comment containing keyword X, new post published, schedule), conditions (platform, account, text contains), actions (send DM reply, add tag, repost to queue, notify me). Include a visual rule builder and a run log.
Comment-to-DM: on a keyword comment, send ONE DM via the official API; respect platform messaging-window rules, add per-user rate limiting, an opt-out keyword, and a daily cap. No bulk unsolicited messaging.
Optional AI reply: draft with Gemini, require human approval by default.
DONE WHEN: a test comment triggers exactly one DM in a test account, and the run log shows it.
```

### ফেজ ৯: অ্যানালিটিক্স, লিসনিং, এক্সট্রাস ও প্ল্যাটফর্ম ওয়াচার

**প্রম্পট ৯.১ — অ্যানালিটিক্স ও লিসনিং**

```text
Create nightly Worker jobs that pull post metrics from each provider's getMetrics() into a metrics table. Dashboard: reach, engagement, best time heatmap, top posts, per-platform comparison, CSV/PDF export.
Add Keyword Monitoring using only official search/mention endpoints where they exist (e.g., YouTube search, Reddit-style public APIs); alert in the inbox. No scraping and no auto-commenting on third-party posts.
```

**প্রম্পট ৯.২ — Link-in-Bio, QR, ব্লগ পাবলিশিং**

```text
Add Bio Pages: a drag-and-drop link page builder published as static pages on Cloudflare Pages under the user's subdomain, with click counters and QR code generator (PNG/SVG).
Add Blog providers: WordPress (REST API + application password), Blogger and Medium-compatible export. Post a Composer draft as an article with featured image and tags.
```

**প্রম্পট ৯.৩ — MCP সার্ভার (Claude/ChatGPT থেকে কন্ট্রোল)**

```text
Create packages/mcp-server exposing tools: create_draft, schedule_post, list_scheduled, get_metrics, reschedule, publish_now (confirmation required). Local stdio transport first, authenticated with a personal access token generated in Settings.
Write a README showing how to connect it to Claude Desktop. Rate-limit and log every tool call.
```

**প্রম্পট ৯.৪ — প্ল্যাটফর্ম পরিবর্তন ওয়াচার (আপনার “আপডেট নোটিফিকেশন”-এর আসল প্রধান অংশ)**

```text
Create backend/workers/api-watch plus .github/workflows/api-watch.yml (daily). Config file lists official changelog URLs for Meta Graph API, YouTube Data API, TikTok, X, LinkedIn.
Job: fetch each page, extract main text, hash it, compare with the last stored hash. On change: open a GitHub Issue with a diff and ask Gemini to write a draft entry for release/changelog.json in Bangla + English with fields: what_changed, affected_features, what_to_do, severity (optional|required).
Also run canary checks every hour: a cheap read-only call per provider using a test account; if it fails, set that provider to 'degraded' in release/platform-status.json.
Never auto-publish the changelog; a human approves the PR. The app's Update Center reads platform-status.json and changelog.json.
DONE WHEN: simulating a changed page opens an issue with a draft entry, and the app shows the new card after I merge.
```

**প্রম্পট ৯.৫ — সিকিউরিটি ও QA (লঞ্চের আগে)**

```text
Audit the whole repo: (1) search for hardcoded secrets/tokens, (2) review all Supabase RLS policies for leaks, (3) check Worker routes for auth and CORS, (4) check the extension manifest for over-broad permissions, (5) check dependency vulnerabilities (pnpm audit), (6) list features that violate platform rules (spam automation, scraping).
Output a prioritized fix list and apply the critical fixes. Add Playwright end-to-end tests for: signup, connect mock account, create/schedule/publish a post, update banner.
```

## ১০. ফ্রি ডিস্ট্রিবিউশন ও লঞ্চ চেকলিস্ট

সবচেয়ে সস্তা পথ: GitHub Releases + Cloudflare Pages দিয়ে শুরু করুন (খরচ শূন্য), পরে স্টোরে দিন।

- [ ] ওয়েব: Cloudflare Pages-এ ডিপ্লয় (GitHub থেকে অটো), কাস্টম ডোমেইন ওপশনাল
- [ ] ডেস্কটপ: GitHub Releases থেকে .msi/.dmg/.AppImage; Windows SmartScreen সতর্কতা README-তে লিখুন
- [ ] অ্যান্ড্রয়েড: প্রথমে GitHub APK; পরে Play Console (এককালীন ফি, প্রাইভেসি পলিসি, Data Safety ফরম, ক্লোজড টেস্টিং শর্ত দেখে নিন)
- [ ] এক্সটেনশন: Chrome Web Store (এককালীন ফি), Edge Add-ons, Firefox Add-ons (ফ্রি); প্রতিটি permission-এর কারণ লিখুন
- [ ] Meta: প্রাইভেসি পলিসি ও Terms পেজ, Data Deletion URL, App Review-এ স্ক্রিন রেকর্ডিং জমা
- [ ] Google: OAuth consent screen verification (YouTube স্কোপ সংবেদনশীল)
- [ ] TikTok/X/LinkedIn: প্রতিটির ডেভেলপার পোর্টালে সর্বশেষ নিয়ম ও ফি পড়ে নিন
- [ ] version.json + changelog.json প্রথম রিলিজের আগে পাবলিশ ও আপডেট ফ্লো টেস্ট (v0.1.0 → v0.1.1)
- [ ] বাংলা ও ইংরেজি ওয়ান-পেজার ও সেটআপ গাইড (কীভাবে নিজের API কী বানাতে হয়, স্ক্রিনশট সহ)
- [ ] কোড ও লাইসেন্স (MIT/AGPL) সিদ্ধান্ত নিন; তৃতীয় পক্ষের লাইব্রেরির শর্ত মিলিয়ে নিন

## ১১. ঝুঁকি ও সতর্কতা

সবচেয়ে বড় তিনটি ঝুঁকি: প্ল্যাটফর্মের অনুমোদন দেরি, ফ্রি সীমা বদলানো, আর অতিরিক্ত অটোমেশনে অ্যাকাউন্ট ব্যান।

| ঝুঁকি | কী ঘটতে পারে | প্রতিকার |
| --- | --- | --- |
| প্ল্যাটফর্ম অ্যাপ রিভিউ অসম্মত | পাবলিক ইউজারের জন্য Facebook/TikTok পোস্টিং কাজ করবে না | প্রতি ইউজার নিজের ডেভেলপার অ্যাপ বানান (গাইড সহ) অথবা ড্রাফট/শেয়ার মোড |
| ফ্রি API সীমা বদলায় / পেইড হয় | প্রথমে ফ্রি, পরে প্ল্যাটফর্মের খরচ বাড়লে ফিচার বন্ধ | প্লাগইন আর্কিটেকচার + api-watch ওয়াচার + “ফিচার বন্ধ” বার্তা আগে থেকে লেখা |
| অটোমেশন থেকে স্প্যাম লাগা | অ্যাকাউন্ট রিস্ট্রিক্ট/ব্যান | রেট লিমিট, অপট-আউট, স্প্যাম কমেন্ট বন্ধ, হিউম্যান অ্যাপ্রুভাল ডিফল্ট |
| টোকেন/কী ফাঁস | ইউজারের অ্যাকাউন্ট হ্যাক | সার্ভারে এনক্রিপ্টেড টোকেন, RLS, কোডে কোনো সিক্রেট নয়, ফাঁস হলে টোকেন রিভোক বাটন |
| ফ্রি সার্ভার খরচ বাড়লে | ইউজার বাড়লে Supabase/Workers সীমা ছাড়াবে | সেলফ-হোস্টিং অপশন (ইউজার নিজের Supabase প্রজেক্টে রান করবে) |

আলাদা করে বলা দরকার: আপনার ডকের “DM Champ” ও “BizReply/ConnectSafely” অ্যাপগুলোর কাজ (বাস্তবে অটো-কমেন্ট ও সেলস DM) প্ল্যাটফর্ম ব্যানের সবচেয়ে বড় কারণ। ওই অংশ আমি সীমিত ও অ্যাপ্রুভাল-সাপেক্ষে ডিজাইন করেছি। আর প্ল্যাটফর্মের নিয়ম-কানুন দেশ ও সময়ের সাথে বদলায়, লঞ্চের আগে প্রতিটি অফিসিয়াল নীতিমালা নিজে পড়ে নিন।
