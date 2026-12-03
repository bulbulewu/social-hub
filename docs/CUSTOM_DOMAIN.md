# Custom domain — নিজের ডোমেইন যুক্ত করা

> **English summary below.** এই ডকুমেন্টে বলা আছে কীভাবে আপনার নিজের ডোমেইন (যেমন `app.apnar-domain.com` বা `apnar-domain.com`) দিয়ে Social Hub অ্যাপটি খোলা যায়।
>
> **গুরুত্বপূর্ণ:** অ্যাপ নিজে কোনো DNS সেটিংস বদলায় না, ডোমেইন কিনে দেয় না, আর এর জন্য অ্যাপের কোডে কোনো পরিবর্তন লাগে না। কাস্টম ডোমেইন একটি **ডেপ্লয়মেন্ট সেটিং** — এটি Vercel ড্যাশবোর্ডে করা হয়। আপনার সেট করা হোয়াইট-লেবেল ব্র্যান্ডিং (অ্যাপের নাম, লোগো, রং) কাস্টম ডোমেইনেও একইভাবে কাজ করবে।

## বর্তমান অবস্থা

| বিষয় | তথ্য |
|---|---|
| অ্যাপটি কোথায় চলে | Vercel (Hobby plan, ফ্রি) |
| Vercel প্রজেক্ট | `social-hub` (GitHub রিপো: `bulbulewu/social-hub`) |
| বর্তমান URL | https://social-hub-murex-psi.vercel.app |
| কাস্টম ডোমেইন | এখনো সেট করা হয়নি — নিচের ধাপগুলো অনুসরণ করুন |

## ধাপ ১ — নিজের ডোমেইন কিনুন / নিজের করুন

- যেকোনো রেজিস্ট্রার থেকে ডোমেইন কিনুন (যেমন Namecheap, GoDaddy, Porkbun, Cloudflare Registrar)।
- ডোমেইনটি আপনার নিজের অ্যাকাউন্টে থাকতে হবে — যেই অ্যাকাউন্ট দিয়ে DNS রেকর্ড বদলানো যায়।
- সাবডোমেইনও ব্যবহার করা যায়, যেমন `app.apnar-domain.com` — এর জন্য আলাদা ডোমেইন কেনা লাগে না, মূল ডোমেইন থাকলেই হয়।

## ধাপ ২ — Vercel-এ ডোমেইনটি যোগ করুন

1. [Vercel ড্যাশবোর্ডে](https://vercel.com/dashboard) লগইন করুন (যেই অ্যাকাউন্টে `social-hub` প্রজেক্ট আছে)।
2. **`social-hub` প্রজেক্টটি খুলুন → Settings → Domains**-এ যান।
3. ডোমেইনটি লিখুন (যেমন `app.apnar-domain.com` বা `apnar-domain.com`) এবং **Add** চাপুন।
4. Vercel আপনাকে DNS রেকর্ড দেখাবে — সাধারণত এরকম একটি:
   - **Apex ডোমেইনের জন্য** (`apnar-domain.com`): একটি **A রেকর্ড** — Vercel যে IP দেখায় সেটি বসান।
   - **সাবডোমেইনের জন্য** (`app.apnar-domain.com`): একটি **CNAME রেকর্ড** — মান (value) হবে `cname.vercel-dns.com`।
   - Vercel যা দেখায়, **হুবহু সেটাই** বসান — নিজে থেকে IP বা মান আন্দাজ করবেন না।

## ধাপ ৩ — আপনার রেজিস্ট্রারে DNS রেকর্ড যোগ করুন

1. আপনার ডোমেইন রেজিস্ট্রারের ড্যাশবোর্ডে যান → **DNS / DNS Management** খুলুন।
2. Vercel-এর দেখানো রেকর্ডটি যোগ করুন (ধাপ ২-এর A বা CNAME)।
3. পুরোনো কোনো একই নামের A/CNAME রেকর্ড থাকলে সেটি মুছে ফেলুন বা বদলে দিন — নইলে দ্বন্দ্ব (conflict) হবে।
4. সংরক্ষণ (Save) করুন।

## ধাপ ৪ — অপেক্ষা করুন: DNS প্রোপাগেশন + HTTPS

- DNS বদল সারা বিশ্বে ছড়াতে **কয়েক মিনিট থেকে ৪৮ ঘণ্টা পর্যন্ত** লাগতে পারে — সাধারণত ১ ঘণ্টার মধ্যেই হয়ে যায়।
- Vercel ড্যাশবোর্ডের Domains পাতায় ডোমেইনটির পাশে **Valid Configuration** দেখা গেলে বুঝবেন DNS ঠিক হয়েছে।
- HTTPS সার্টিফিকেট Vercel **স্বয়ংক্রিয়ভাবে** বানিয়ে দেয় — আলাদা কিছু করতে হয় না। প্রথমবার সার্টিফিকেট আসতে কয়েক মিনিট লাগতে পারে।

## ধাপ ৫ — যাচাই করুন

1. ব্রাউজারে আপনার নতুন ডোমেইনটি খুলুন (যেমন `https://app.apnar-domain.com`)।
2. Social Hub-এর লগইন পাতা খুললে এবং ঠিকানা বারে **🔒 তালা (HTTPS)** দেখালে সেটআপ সম্পূর্ণ।
3. আপনার সেট করা ব্র্যান্ড নাম/লোগো দেখাচ্ছে কিনা দেখুন — দেখালে হোয়াইট-লেবেল ব্র্যান্ডিং ঠিকমতো কাজ করছে।

## কাজ না করলে কী দেখবেন

| সমস্যা | কী করবেন |
|---|---|
| Vercel-এ **Invalid Configuration** দেখায় | Vercel-এর দেখানো DNS রেকর্ডটি হুবহু বসিয়েছেন কিনা আবার দেখুন; পুরোনো একই নামের রেকর্ড মুছে ফেলুন। |
| ডোমেইন খুলছে না / পুরোনো সাইট দেখায় | DNS প্রোপাগেশন এখনো শেষ হয়নি — কয়েক ঘণ্টা অপেক্ষা করুন; [dnschecker.org](https://dnschecker.org)-এ ডোমেইনটি দিয়ে দেখুন রেকর্ড ছড়িয়েছে কিনা। |
| **SSL / সার্টিফিকেট** ত্রুটি | DNS ঠিক হওয়ার পর Vercel কয়েক মিনিটে সার্টিফিকেট বানায় — একটু অপেক্ষা করে আবার চেষ্টা করুন। না হলে Vercel-এ ডোমেইনটি Remove করে আবার Add করুন। |
| ডোমেইন অন্য প্রজেক্টে যুক্ত আছে বলে | একই ডোমেইন একসাথে একটাই Vercel প্রজেক্টে থাকতে পারে — আগের প্রজেক্ট থেকে সরিয়ে নিন। |
| লগইন/OAuth কাজ করছে না | ডোমেইন বদলের পর YouTube/Google-সহ যেসব প্ল্যাটফর্মে redirect URL রেজিস্টার করা, সেখানে নতুন ডোমেইনের callback URL (`https://আপনার-ডোমেইন/auth/<platform>/callback`) যোগ করতে হতে পারে। |

## অ্যাপটি যা করে না (What the app does NOT do)

- ❌ DNS রেকর্ড বদলানো বা সেট করা — এটি আপনার রেজিস্ট্রারে আপনাকেই করতে হয়।
- ❌ ডোমেইন কেনা — ডোমেইন আপনার নিজের রেজিস্ট্রার থেকে কিনতে হয়।
- ❌ অ্যাপের কোডে কোনো পরিবর্তন — কাস্টম ডোমেইন শুধু Vercel-এর সেটিং; অ্যাপের কোড একই থাকে।
- ❌ একাধিক ক্লায়েন্টের জন্য আলাদা আলাদা ডোমেইন — ব্র্যান্ডিং সিঙ্গেল-ইনস্ট্যান্স: একটি ইনস্টলে একটি ব্র্যান্ড, একটি ডোমেইন।
- ❌ স্বয়ংক্রিয় ডোমেইন সংযোগ UI — Settings-এ শুধু এই নির্দেশনা দেখানো হয়।

## খরচ

- Vercel Hobby plan-এ কাস্টম ডোমেইন যোগ করা **ফ্রি**।
- ডোমেইনের দাম রেজিস্ট্রার ও নামের ওপর নির্ভর করে (সাধারণত বছরে ~$10–$15)।

---

## English summary

To use your own domain (e.g. `app.your-domain.com`) for Social Hub:

1. **Own a domain** from any registrar (or use a subdomain of a domain you own).
2. In the **Vercel dashboard → the `social-hub` project → Settings → Domains**, add the domain.
3. Add the **DNS record Vercel shows you** (an A record for an apex domain, a CNAME to `cname.vercel-dns.com` for a subdomain) at your registrar.
4. Wait for **DNS propagation** (minutes to 48 hours, usually under an hour) and for Vercel to issue the **HTTPS certificate automatically**.
5. Open `https://your-domain` and check the login page loads with 🔒 HTTPS.

The app itself needs **no code change** and performs **no DNS automation** — a custom domain is a deployment setting in Vercel. Your white-label branding (app name, logo, color) applies on the custom domain exactly as on the default URL. The Settings page shows the current app URL and links to this guide.
