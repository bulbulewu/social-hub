// Public privacy policy page.
//
// Rendered at /privacy with NO login, NO sidebar and NO app chrome —
// the same pattern as the OAuth callback and /share pages. It is a
// static legal document (English + Bangla), so its text lives in this
// file rather than in the i18n bundles. Pinterest (and other platforms)
// require a public privacy-policy URL before they let an app connect,
// which is why this page exists: https://social-hub-murex-psi.vercel.app/privacy
export function PrivacyPage() {
  return (
    <div className="min-h-screen bg-slate-50 px-4 py-10 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <main className="mx-auto max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-10 dark:border-slate-800 dark:bg-slate-900">
        <h1 className="text-2xl font-bold">Social Hub — Privacy Policy</h1>
        <p className="mt-1 text-sm text-slate-500">
          Last updated: 4 December 2026
        </p>

        <p className="mt-6">
          Social Hub is a free personal social-media dashboard. You bring
          your own accounts and your own free API keys; the app itself
          stores only what it needs to schedule and publish your posts.
        </p>

        <h2 className="mt-8 text-lg font-semibold">What we store</h2>
        <ul className="mt-2 list-disc space-y-2 pl-6">
          <li>
            Your workspace content — posts, schedules, queues, analytics
            and settings — in your own Supabase project.
          </li>
          <li>
            Platform connection tokens (for example YouTube, Tumblr,
            Mastodon) on the server side, so scheduled posts can go out.
            They are never shown to anyone else.
          </li>
          <li>
            AI API keys you enter (for example your free Gemini key) are
            kept in your own browser&apos;s local storage on your device.
            They are sent only to the AI provider you chose, never to us
            for any other purpose.
          </li>
        </ul>

        <h2 className="mt-8 text-lg font-semibold">What we do not do</h2>
        <ul className="mt-2 list-disc space-y-2 pl-6">
          <li>No advertising, no selling your data, no tracking you across other sites.</li>
          <li>We do not store your platform passwords. You sign in to each platform yourself.</li>
          <li>We do not publish anything without your approval. Publishing approval is on by default.</li>
        </ul>

        <h2 className="mt-8 text-lg font-semibold">Third-party services</h2>
        <p className="mt-2">
          The app runs on Vercel (hosting), Supabase (database and file
          storage) and Cloudflare Workers (scheduled posting). When you
          connect a platform or an AI provider, your content is shared
          with that service only as needed to carry out your request, under
          that service&apos;s own privacy policy.
        </p>

        <h2 className="mt-8 text-lg font-semibold">Your choices</h2>
        <p className="mt-2">
          You can disconnect any platform at any time from Settings, which
          removes its stored token. You can delete your workspace data
          from Settings. To ask for a copy or deletion of your data, email
          bulbulworka1@gmail.com.
        </p>

        <h2 className="mt-8 text-lg font-semibold">Children</h2>
        <p className="mt-2">
          Social Hub is not directed at children under 13, and we do not
          knowingly collect data from them.
        </p>

        <h2 className="mt-8 text-lg font-semibold">Changes</h2>
        <p className="mt-2">
          If this policy changes, the new version will be posted here and
          noted in the app&apos;s Updates page.
        </p>

        <hr className="my-8 border-slate-200 dark:border-slate-800" />

        <h1 className="text-2xl font-bold">Social Hub — গোপনীয়তা নীতি</h1>
        <p className="mt-1 text-sm text-slate-500">
          সর্বশেষ হালনাগাদ: ৪ ডিসেম্বর ২০২৬
        </p>
        <p className="mt-6">
          Social Hub একটি ফ্রি ব্যক্তিগত সোশ্যাল মিডিয়া ড্যাশবোর্ড। আপনি
          নিজের অ্যাকাউন্ট ও নিজের ফ্রি API চাবি ব্যবহার করেন; অ্যাপটি
          শুধু আপনার পোস্ট সাজানো ও প্রকাশের জন্য যা দরকার তাই সংরক্ষণ
          করে।
        </p>
        <p className="mt-4">
          আপনার কর্মক্ষেত্রের লেখা, সময়সূচি ও সেটিংস আপনার নিজের
          Supabase প্রকল্পে থাকে। প্ল্যাটফর্মের সংযোগ টোকেন সার্ভারে
          থাকে, যাতে নির্ধারিত পোস্ট পাঠানো যায় — অন্য কাউকে তা দেখানো
          হয় না। আপনার দেওয়া AI চাবি (যেমন ফ্রি Gemini চাবি) আপনার
          নিজের ব্রাউজারে থাকে, শুধু আপনার বেছে নেওয়া AI সেবার কাছেই
          পাঠানো হয়। আমরা বিজ্ঞাপন দিই না, আপনার তথ্য বিক্রি করি না,
          আর আপনার অনুমোদন ছাড়া কিছু প্রকাশ করি না।
        </p>
        <p className="mt-4">
          যেকোনো প্ল্যাটফর্ম Settings থেকে বিচ্ছিন্ন করা যায়, তাতে তার
          টোকেন মুছে যায়। তথ্যের অনুলিপি বা মুছে ফেলার অনুরোধের জন্য
          ইমেইল করুন: bulbulworka1@gmail.com।
        </p>
      </main>
    </div>
  );
}
