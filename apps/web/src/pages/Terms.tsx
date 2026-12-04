// Public terms of service page.
//
// Rendered at /terms with NO login, NO sidebar and NO app chrome —
// the same pattern as the /privacy page. It is a static legal
// document (English + Bangla), so its text lives in this file
// rather than in the i18n bundles. TikTok (and other platforms)
// require a public terms-of-service URL before they let an app
// connect, which is why this page exists:
// https://social-hub-murex-psi.vercel.app/terms
export function TermsPage() {
  return (
    <div className="min-h-screen bg-slate-50 px-4 py-10 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <main className="mx-auto max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-10 dark:border-slate-800 dark:bg-slate-900">
        <h1 className="text-2xl font-bold">Social Hub — Terms of Service</h1>
        <p className="mt-1 text-sm text-slate-500">
          Last updated: 4 December 2026
        </p>

        <p className="mt-6">
          Social Hub is a free personal social-media dashboard. You bring
          your own accounts and your own free API keys; the app schedules
          and publishes your content to the platforms you connect.
        </p>

        <h2 className="mt-8 text-lg font-semibold">Your accounts and content</h2>
        <ul className="mt-2 list-disc space-y-2 pl-6">
          <li>
            You own your accounts and everything you post. Social Hub only
            acts on your instructions, through the platform accounts you
            connect yourself.
          </li>
          <li>
            You are responsible for what you publish: it must follow each
            platform&apos;s own rules and the law. The app never publishes
            without your approval — publishing approval is on by default.
          </li>
          <li>
            You must not use the app to spam, scrape, mislead people, or
            break a platform&apos;s terms. Accounts that do so can be
            restricted or banned by the platform, and that is the
            platform&apos;s decision, not ours.
          </li>
        </ul>

        <h2 className="mt-8 text-lg font-semibold">The service</h2>
        <ul className="mt-2 list-disc space-y-2 pl-6">
          <li>
            Social Hub is provided free, as-is, with no guarantee of
            uptime or results. Platforms change their APIs and limits; a
            feature can stop working when a platform changes its rules.
          </li>
          <li>
            Some platform features need that platform&apos;s own review or
            audit (for example TikTok&apos;s Content Posting API audit for
            direct posting). Until the audit passes, the app uses the
            draft/inbox mode the platform allows.
          </li>
          <li>No advertising, no selling your data.</li>
        </ul>

        <h2 className="mt-8 text-lg font-semibold">Your data</h2>
        <p className="mt-2">
          What we store and how to delete it is described in the{" "}
          <a className="text-blue-600 underline" href="/privacy">
            Privacy Policy
          </a>
          . You can disconnect any platform at any time from Settings.
        </p>

        <h2 className="mt-8 text-lg font-semibold">Changes</h2>
        <p className="mt-2">
          If these terms change, the new version will be posted here and
          noted in the app&apos;s Updates page. Questions? Email
          bulbulworka1@gmail.com.
        </p>

        <hr className="my-8 border-slate-200 dark:border-slate-800" />

        <h1 className="text-2xl font-bold">Social Hub — ব্যবহারের শর্তাবলি</h1>
        <p className="mt-1 text-sm text-slate-500">
          সর্বশেষ হালনাগাদ: ৪ ডিসেম্বর ২০২৬
        </p>
        <p className="mt-6">
          Social Hub একটি ফ্রি ব্যক্তিগত সোশ্যাল মিডিয়া ড্যাশবোর্ড।
          আপনি নিজের অ্যাকাউন্ট ও নিজের ফ্রি API চাবি ব্যবহার করেন;
          অ্যাপটি আপনার যুক্ত করা প্ল্যাটফর্মে আপনার পোস্ট সাজায় ও
          প্রকাশ করে।
        </p>
        <p className="mt-4">
          আপনার অ্যাকাউন্ট ও আপনার লেখার মালিক আপনিই। অ্যাপটি শুধু
          আপনার নির্দেশে কাজ করে। আপনি যা প্রকাশ করবেন তার দায়িত্ব
          আপনার — তা প্রতিটি প্ল্যাটফর্মের নিয়ম ও আইন মেনে হতে হবে।
          আপনার অনুমোদন ছাড়া অ্যাপ কিছু প্রকাশ করে না। স্প্যাম,
          স্ক্র্যাপিং বা প্ল্যাটফর্মের নিয়ম ভাঙার কাজে অ্যাপটি ব্যবহার
          করা যাবে না; এতে প্ল্যাটফর্ম আপনার অ্যাকাউন্ট সীমিত বা বন্ধ
          করে দিতে পারে।
        </p>
        <p className="mt-4">
          অ্যাপটি ফ্রি ও &ldquo;যেমন আছে&rdquo; ভাবে দেওয়া হয় — আপটাইম
          বা ফলাফলের কোনো গ্যারান্টি নেই। কিছু ফিচারের জন্য
          প্ল্যাটফর্মের নিজের পর্যালোচনা বা অডিট লাগে (যেমন TikTok-এ
          সরাসরি পোস্টের জন্য Content Posting API অডিট); অডিট না হওয়া
          পর্যন্ত অ্যাপ ড্রাফট/ইনবক্স মোড ব্যবহার করে। আমরা বিজ্ঞাপন দিই
          না, আপনার তথ্য বিক্রি করি না।
        </p>
        <p className="mt-4">
          তথ্য সংরক্ষণ ও মুছে ফেলার বিষয়ে গোপনীয়তা নীতিতে বলা আছে।
          যেকোনো প্ল্যাটফর্ম Settings থেকে বিচ্ছিন্ন করা যায়। প্রশ্ন
          থাকলে ইমেইল করুন: bulbulworka1@gmail.com।
        </p>
      </main>
    </div>
  );
}
