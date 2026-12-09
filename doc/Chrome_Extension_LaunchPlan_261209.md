# EchoLearning Chrome Extension Feasibility & Launch Plan

**Document Date:** 2026-12-09  
**Source Project:** `EchoLearning_WebApp` (React 19 + TypeScript + Tailwind CSS v4 + Node.js/Express + SQLite)  
**Target Product:** **EchoLearning Chrome Extension** (Free download on the Chrome Web Store, powered by **BYOK** — *Bring Your Own Key*, where each user enters their own Google Gemini API key)

---

## 1. Executive Summary

### Bottom Line: **Highly Feasible — and an Even Better Fit Than a Standalone Web App**

Turning `EchoLearning_WebApp` into a free Chrome extension with a user-supplied Gemini API key (**BYOK**) is **very realistic, low-cost to run, and faster to build than a mobile app**. In fact, a Chrome extension solves two of the biggest headaches of a web app:

1. **Zero server bills at launch:** A Chrome extension can talk directly from the user's browser to Google's Gemini API (*Application Programming Interface* — the gateway that lets software talk to Gemini AI). You do **not** need to host or pay for a backend server or database just to launch Version 1.
2. **A smoother YouTube learning experience:** Instead of making learners copy and paste YouTube links into a separate tab, EchoLearning can open inside Chrome's **Side Panel** right next to any YouTube video they are already watching.

| Quick Snapshot | Assessment |
| --- | --- |
| **Overall Feasibility** | **High (9/10)** — ~80%–85% of your existing React UI and acoustic scoring code can be reused |
| **Estimated Build Effort (v1.0)** | **2.5 to 4 weeks** for one developer |
| **Upfront Store Cost** | **$5 USD** (one-time Chrome Web Store developer registration fee) |
| **Monthly Operating Cost (v1.0 Free BYOK)** | **$0/month** (each user uses their own Gemini key; study data stays in their Chrome browser) |
| **Chrome Web Store Revenue Share (Future Paid Tiers)** | **0%** — Google does not take a cut of Chrome extension subscriptions; you use an external payment provider |
| **Main Platform Limitation** | Works on **desktop Chromium browsers** (Chrome, Edge, Brave, Arc, Opera); standard Chrome extensions do **not** run on iPhone/iPad or Chrome for Android |

---

## 2. Proposed Chrome Extension Experience (User Journey)

Instead of running EchoLearning on `localhost:3000` with an embedded YouTube iframe, the Chrome extension lives directly beside YouTube in Chrome's built-in **Side Panel** (*a docked sidebar built into Chrome that stays open alongside any webpage*).

```text
+---------------------------------------------------------------------------------+
|                         Google Chrome Browser Window                            |
|                                                                                 |
|  +-------------------------------------------+  +----------------------------+  |
|  |       Active Tab: youtube.com/watch       |  |   EchoLearning Side Panel  |  |
|  |                                           |  |   (Your React + Tailwind   |  |
|  |   [   Native YouTube Video Player    ]    |  |     Dark Studio UI)        |  |
|  |                                           |  |                            |  |
|  |   Content Script (tiny bridge) reads      |  |  1. Auto-detects current   |  |
|  |   video timestamp & controls play/pause   |<--->   YouTube video URL      |  |
|  |   for exact Listen & Repeat ranges        |  |  2. Interactive Transcript |  |
|  |                                           |  |     + Japanese Furigana    |  |
|  |   - Works even if video blocks embeds!    |  |  3. Click-Word Dictionary  |  |
|  |   - Zero remote iframe scripts needed     |  |  4. Live Mic Waveform &    |  |
|  |                                           |  |     Shadowing Coaching     |  |
|  +-------------------------------------------+  +-------------+--------------+  |
|                                                               |                 |
+---------------------------------------------------------------|-----------------+
                                                                |
                      Direct HTTPS / WebSocket using user's     |  Saved locally in
                      own Gemini API key (NO backend server)    |  Chrome IndexedDB
                                |                               |
                                v                               v
                  +---------------------------+   +---------------------------+
                  |  Google Gemini Cloud API  |   |  Local Browser Storage    |
                  |  - YouTube Transcripts    |   |  - Saved Videos & Vocab   |
                  |  - Dictionary & TTS       |   |  - Practice History       |
                  |  - Live ASR & Coaching    |   |  - User's Gemini API Key  |
                  +---------------------------+   +---------------------------+
```

### First-Time User Onboarding Journey (BYOK)

```text
User installs EchoLearning (Free) from Chrome Web Store
        |
        v
Clicks EchoLearning icon in Chrome toolbar (or "Practice in EchoLearning" button on YouTube)
        |
        v
Side Panel opens with dark Obsidian welcome screen:
  - Option A: Enter Gemini API Key (with 1-click link to Google AI Studio + "Test Key" check)
  - Option B: Try 1 pre-loaded Demo Lesson (sample English/Japanese lines + local voice scoring,
              no API key needed — also helps Chrome Web Store reviewers verify the app!)
        |
        v
User pastes their Gemini API Key -> Extension runs a quick validation check -> Saved locally
        |
        v
User visits any English or Japanese YouTube video -> Clicks "Generate Learning Transcript"
        |
        v
Full EchoLearning experience unlocked:
  Continuous sentence selection -> Listen & Repeat / Simultaneous Shadowing ->
  Live ASR -> 4-Pillar Acoustic Score + Pitch Chart + Gemini Coaching -> Vocabulary Vault
```

---

## 3. Feasibility & Technical Evaluation (Based on Your Actual Codebase)

Your current `EchoLearning_WebApp` is unusually well-suited for a Chrome extension because:
1. It already uses **Gemini's native YouTube URL understanding** (`server/gemini.ts`) rather than heavy command-line tools like `yt-dlp` or `ffmpeg`, which cannot run inside a browser.
2. Your acoustic pronunciation scorer (`server/acoustics.ts` — 1,256 lines of loudness, silence, pitch contour, and word-alignment math) is written in **pure TypeScript**, so it can run directly inside the browser with almost no changes.
3. Your UI is already built with **React 19, TypeScript, and Tailwind CSS v4** in the new dark studio design, which adapts cleanly to Chrome's Side Panel width.

### 3.1 Codebase Audit: Reuse vs. Modify vs. Rebuild

| Existing File / Module | Status | Effort | What Happens in the Chrome Extension |
| --- | --- | --- | --- |
| `src/components/TranscriptReader.tsx` | **Reuse (~95%)** | Low | Keep continuous sentence selection, Furigana ruby tags, inline editing, auto-sync, and loop buttons; tighten spacing for Side Panel width. |
| `src/components/ShadowingStudio.tsx` | **Reuse (~85%)** | Medium | Keep live 16 kHz microphone capture, Stitch waveform canvas, Listen & Repeat + Simultaneous modes; update WebSocket URL to connect directly to Gemini Live API instead of `/api/shadowing/live`. |
| `src/components/DictionaryPopover.tsx` | **Reuse (~95%)** | Low | Already supports desktop and compact bottom-sheet layouts (ideal for narrow Side Panels!). |
| `src/components/PerformanceReport.tsx` | **Reuse (~95%)** | Low | Keep overall score, 4 skill pillars, 48-bar pitch contour chart, diff tokens, and Phase 2 coaching cards. |
| `src/components/VocabularyAndHistoryViews.tsx` | **Reuse (~90%)** | Low | Keep search, language filters, Anki CSV export, and session replay; read from browser IndexedDB instead of `/api/*`. |
| `src/utils/audio.ts`, `segmentSelection.ts`, `youtube.ts` | **Reuse (100%)** | Minimal | Pure browser utilities — work out of the box. |
| `server/acoustics.ts` | **Reuse (~98%)** | Low | Pure math engine. Replace Node `Buffer` helpers with standard browser `Uint8Array` / `DataView` and run in a browser **Web Worker** (*background browser thread so the UI never freezes*). |
| `server/gemini.ts` | **Modify (~75% reusable)** | Medium | Move into `src/services/geminiClient.ts`. Remove `process.env` reads; pass the user's BYOK key from `chrome.storage.local`. Keep all prompts, schemas, retry logic, and 4-language localization (`en`, `ja`, `zh-Hant`, `zh-Hans`). |
| `server/liveAsr.ts` | **Modify (~60% reusable)** | Medium | Replace Node `ws` server proxy with a direct browser WebSocket connection from the Side Panel to Gemini Live API using the user's key (reduces latency by removing the middle hop!). |
| `src/components/YouTubePlayer.tsx` | **Rebuild Adapter** | Medium–High | **Critical MV3 change:** Cannot load `https://www.youtube.com/iframe_api` remotely. Replace the internal `window.YT.Player` calls with a **Content Script bridge** controlling YouTube's real `<video>` player on the active tab, while keeping the exact same `YouTubePlayerHandle` interface (`playSegmentRange`, `seekTo`, `pause`, etc.). |
| `server/db.ts` + `src/services/storage.ts` | **Rebuild Storage Layer** | Medium | Chrome extensions cannot run `node:sqlite`. Replace SQLite with **IndexedDB** (*built-in browser database*) for materials, segments, vocabulary, history, dictionary/TTS caches, and audio recordings, plus `chrome.storage.local` for settings and API key. Keep JSON Backup/Restore. |
| `server.ts` (Express + MCP Server) | **Remove for Extension** | Low | Not needed in Phase 1 (BYOK runs 100% locally in Chrome). Keep `server.ts` untouched if you want to maintain the standalone web/local version in the same repository. |
| `src/App.tsx` + `index.html` | **Modify** | Medium | Add BYOK Setup / API Key screen, Side Panel responsive layout, Chrome tab YouTube URL detection, and bundle Google Fonts (`Space Grotesk`, `Inter`, `JetBrains Mono`) locally inside the extension package. |

---

### 3.2 Critical Chrome Extension Technical Constraints (Manifest V3)

Chrome requires all new extensions to use **Manifest V3 (MV3)** (*Google's current security standard for Chrome extensions*). Five MV3 rules directly affect EchoLearning — and every one has a clean, proven solution:

| MV3 Constraint | Plain-English Explanation | Impact on EchoLearning | Recommended Solution |
| --- | --- | --- | --- |
| **1. No Remotely Hosted Code (RHC)** | Every line of JavaScript must be bundled inside your `.zip` file. Loading scripts from external URLs at runtime is banned. | `YouTubePlayer.tsx` currently loads `https://www.youtube.com/iframe_api` at runtime, which would be **blocked by Chrome and rejected by the Store**. | Use a **Side Panel + YouTube Content Script** that controls YouTube's native `<video>` tag directly. Zero external scripts required! |
| **2. Strict Content Security Policy (CSP)** | Extension pages block inline `<script>` tags and `eval()` (`script-src 'self'; object-src 'self'`). | Vite's standard build works cleanly, as long as no inline scripts exist in `index.html` and fonts are bundled locally. | Use a Chrome extension Vite bundler such as **CRXJS (`@crxjs/vite-plugin`)** or **WXT** to generate clean MV3-compliant bundles automatically. |
| **3. 30-Second Background Service Worker Timeout** | MV3 replaced always-on background pages with **Service Workers** (*background scripts that Chrome puts to sleep after ~30 seconds of inactivity*). | Generating a long Japanese YouTube transcript with Gemini High Thinking can take **1–4 minutes** — a Service Worker alone could get killed mid-request. | Run Gemini transcript generation and Live ASR WebSockets inside the **open Side Panel page** (which stays alive while visible) or a **Full-Tab Studio view**, with progress saved to IndexedDB. |
| **4. Microphone Permission Inside Side Panel** | `"microphone"` is **not** a manifest permission; extensions request mic access via the standard web API (`getUserMedia`). In some Chrome versions/OS setups, Chrome can silently dismiss the mic prompt inside a Side Panel. | Learners clicking "Record Yourself" for the first time could see a permission error if not handled proactively. | Include a 1-click **"Enable Microphone"** step during onboarding that opens a dedicated extension page (`chrome-extension://<id>/mic-setup.html`), requests mic access cleanly once, and saves the browser grant for the Side Panel permanently. |
| **5. Direct API Calls Without CORS Errors** | Regular websites get blocked by **CORS** (*Cross-Origin Resource Sharing* — a browser rule preventing websites from calling third-party APIs directly). | Normally, calling Gemini REST endpoints directly from frontend JavaScript is blocked by CORS. | **Good news!** Chrome extensions that declare `"host_permissions": ["https://generativelanguage.googleapis.com/*"]` are allowed by Chrome to call the Gemini API directly with **zero CORS errors** and **no proxy server**. |

---

### 3.3 Implementing & Securely Managing BYOK (Gemini API Keys)

Because users are trusting your extension with their personal Gemini API key, security and transparency are essential:

```text
+--------------------------------------------------------------------------+
|                     SAFE BYOK KEY HANDLING BOUNDARY                      |
|                                                                          |
|  TRUSTED ZONE (chrome-extension:// origin only)                          |
|  +--------------------------------------------------------------------+  |
|  |  Side Panel / Options Page / Background Worker                     |  |
|  |  - Reads key from chrome.storage.local                             |  |
|  |  - Sends key ONLY to https://generativelanguage.googleapis.com     |  |
|  |  - Masked input (password field) + "Test Key" + "Delete Key"       |  |
|  |  - Optional local passphrase lock (Web Crypto AES-GCM encryption)  |  |
|  +--------------------------------------------------------------------+  |
|                            |                                             |
|        ONLY sends play/pause/timestamp commands (NEVER the API key!)     |
|                            v                                             |
|  UNTRUSTED ZONE (webpage origin: youtube.com)                            |
|  +--------------------------------------------------------------------+  |
|  |  YouTube Content Script (content-youtube.ts)                       |  |
|  |  - Has ZERO access to the user's Gemini API key                    |  |
|  |  - Only reads video title/time and controls <video> playback       |  |
|  +--------------------------------------------------------------------+  |
+--------------------------------------------------------------------------+
```

#### Security Best Practices to Build In
1. **Store in `chrome.storage.local` — NEVER `chrome.storage.sync` or webpage `localStorage`:**
   * `chrome.storage.local` stays strictly on the user's computer inside the extension's isolated storage area.
   * `chrome.storage.sync` uploads data to Chrome's cloud sync servers and should never hold secret API keys.
   * Never pass the API key to the YouTube content script.
2. **Guided Setup + Instant Key Verification:**
   * Show a clear 3-step guide with a direct link to Google AI Studio (`https://aistudio.google.com/apikey`).
   * Provide a **"Verify & Save Key"** button that makes a lightweight test request to Gemini and tells the user clearly if the key is invalid, restricted, or out of quota.
   * Allow users to select their preferred Gemini models (fast Flash vs. deep thinking model) and clear their key in one click.
3. **Honest User Notice About Local Storage & Billing:**
   * Remind users in plain English: *(a)* their key is stored locally on their computer and sent directly to Google—never to EchoLearning's servers; *(b)* anyone with access to their unlocked Chrome profile could access locally stored browser data; and *(c)* they should set a monthly budget cap inside Google AI Studio / Google Cloud to avoid surprise charges.

---

### 3.4 Required Permissions & Compatibility Matrix

Chrome Web Store reviewers reject extensions that ask for more permissions than they strictly need. Keep `manifest.json` minimal:

| Manifest Field | Exact Value | Why It Is Needed (Reviewer Justification) |
| --- | --- | --- |
| `permissions` | `"sidePanel"` | Opens EchoLearning alongside YouTube videos inside Chrome's Side Panel. |
| `permissions` | `"storage"` | Saves the user's Gemini API key, UI language preference, and model settings locally. |
| `permissions` | `"unlimitedStorage"` | Stores saved YouTube transcripts, vocabulary items, and learner voice recordings in IndexedDB without hitting Chrome's default 10 MB cap. |
| `permissions` | `"tabs"` *(or `"activeTab"`)* | Detects when the user switches to a YouTube video tab so EchoLearning can offer one-click transcript generation. |
| `host_permissions` | `"https://www.youtube.com/*"` | Lets the lightweight Content Script synchronize playback, timestamps, and Listen & Repeat loops with the active YouTube `<video>` player. |
| `host_permissions` | `"https://generativelanguage.googleapis.com/*"` | Lets the extension send transcript, dictionary, TTS, Live ASR, and coaching requests directly to Google's Gemini API using the user's own key. |

> **Important:** Never request `<all_urls>` or `https://*/*`. Limiting host permissions strictly to YouTube and Google's Gemini API speeds up Chrome Web Store review dramatically and builds user trust.

#### Browser Compatibility
* **Fully Supported:** Google Chrome (Windows, macOS, Linux, ChromeOS), Microsoft Edge, Brave, Opera, Arc (all desktop Chromium browsers supporting MV3 + Side Panel).
* **Not Supported:** Safari (requires a separate Safari Web Extension Xcode wrapper), Firefox (uses a slightly different Sidebar API, though portable later), and **Chrome on iOS / Android** (mobile Chrome does not run Chrome Web Store extensions).

---

### 3.5 Realistic Development Estimate (v1.0 Free BYOK Extension)

Assuming you keep your existing React UI, Stitch dark theme, localization, and TypeScript math engine:

| Phase | Scope of Work | Estimated Effort |
| --- | --- | --- |
| **Phase 1: Extension Scaffold & Dual Build** | Configure MV3 `manifest.json`, Vite Chrome extension build (`@crxjs/vite-plugin` or `WXT`), Side Panel entry point, local font bundling, and 16/32/48/128px icons. | **2–3 days** |
| **Phase 2: YouTube Content Script & Player Adapter** | Build `content-youtube.ts` controlling `<video>`, implement message bridge to preserve `YouTubePlayerHandle`, and thoroughly test continuous-range Listen & Repeat + Simultaneous sync on real YouTube videos (including ads/buffering edge cases). | **4–5 days** |
| **Phase 3: Client-Side Gemini + Live ASR + Acoustics Worker** | Port `server/gemini.ts` to client service with BYOK key injection, wire direct Gemini Live WebSocket ASR, port `server/acoustics.ts` into a browser Web Worker, and add the mic-permission helper page. | **4–6 days** |
| **Phase 4: IndexedDB Storage + BYOK Onboarding & Demo Mode** | Replace SQLite calls with IndexedDB (`materials`, `vocabulary`, `history`, `audioBlobs`, `dictCache`), keep JSON backup/restore + Anki CSV, build the BYOK setup wizard, and include 1 built-in demo lesson. | **3–5 days** |
| **Phase 5: QA Testing, Privacy Policy & Store Packaging** | Test across macOS/Windows Chrome, verify MV3 CSP compliance, capture store screenshots & promo tiles, host Privacy Policy page, package `.zip`, and submit to Chrome Web Store. | **2–3 days** |
| **Total Estimate (v1.0 Launch)** | **Full-featured Free BYOK Chrome Extension** | **15–22 working days (~3–4 weeks)** |

---

## 4. Step-by-Step Chrome Web Store Publishing Guide

Follow these steps to publish EchoLearning for free on the Chrome Web Store.

### Step 1: Set Up Your Chrome Web Store Developer Account
1. **Choose the right Google account:** Use a dedicated project/brand Google account (for example, `support@echolearning.app` or a Google Group publisher account) rather than a personal Gmail if you plan to grow EchoLearning into a business. *You cannot easily transfer an extension to a different developer account later without submitting a transfer request.*
2. **Turn on 2-Step Verification (Mandatory):** Google requires 2-Step Verification on your Google account before you can upload or publish any extension.
3. **Register on the Developer Dashboard:** Visit the Chrome Web Store Developer Dashboard, accept the Developer Agreement, and pay the **one-time $5 USD registration fee** (this is not an annual fee and covers up to 20 extensions).
4. **Complete your Trader / Non-Trader Declaration (EU Digital Services Act — DSA):**
   * **For your initial free, hobbyist / non-commercial launch:** You may select **Non-Trader** if you are not yet selling anything or operating as a business. Your personal home address and phone number will **not** be shown publicly (EU users will simply see a standard notice that EU consumer contract rights do not apply).
   * **Important note for the future:** The moment you add paid memberships, subscriptions, or an AI Tutor add-on, you **must switch to Trader status** and verify a public business name, physical address, and phone number (which will appear on your store listing). You can plan ahead by using a business address / virtual office rather than your personal home address once you monetize.

### Step 2: Prepare Your Extension Package (`.zip`) & Store Assets
1. **Build the production bundle:** Run your extension build command so all TypeScript, React, Tailwind CSS, and fonts compile into a clean `dist/` folder with `manifest.json` right at the root of the `.zip`.
2. **Exclude unnecessary files:** Do **not** include `node_modules/`, `.git/`, `server.ts`, `.env`, or raw source files inside the `.zip`.
3. **Prepare Store Listing Images (JPEG or 24-bit PNG, NO transparency on screenshots/promos):**

| Asset | Required Dimensions | Aspect Ratio | Requirement | Tips for EchoLearning |
| --- | --- | --- | --- | --- |
| **Extension Icon** | `128 × 128 px` *(keep main logo inside central 96×96 area)* | 1:1 | **Required** | Use your clean EchoLearning speaking-head icon on an Obsidian `#0c0e17` rounded square or transparent background (also include `16×16`, `32×32`, `48×48` in `manifest.json`). |
| **Screenshots** | `1280 × 800 px` *(preferred)* or `640 × 400 px` | 16:10 | **Required** (1 to 5 images) | Show: (1) YouTube video + EchoLearning Side Panel together, (2) Japanese Furigana + Dictionary popup, (3) Listen & Repeat live waveform, (4) Performance Report + pitch chart, (5) BYOK Setup screen. |
| **Small Promo Tile** | `440 × 280 px` | 11:7 | **Highly Recommended** *(listings without it rank lower in search)* | Clean dark Obsidian visual with your logo + short visual cue (avoid tiny unreadable text). |
| **Marquee Promo Tile** | `1400 × 560 px` | 5:2 | Optional *(required only to be eligible for Chrome Web Store homepage featuring)* | Worth creating once v1.0 is polished! |

### Step 3: Complete Store Listing & Privacy Disclosures
Inside the Chrome Web Store Developer Dashboard (**Add new item** → upload `.zip`):

1. **Store Listing Tab:**
   * Write a clear, honest title and description (up to 16,000 characters) explaining **upfront** that EchoLearning is free to install and requires the user's own Google Gemini API key (BYOK) for AI features.
   * Pick Category: **Education** (or **Productivity**).
   * Add a Support URL or contact email and link to your website/GitHub landing page.
2. **Privacy Practices Tab (Most Important Section for Passing Review!):**
   * **Single Purpose Statement:** Keep it concise and focused — e.g., *"EchoLearning helps users practice English and Japanese shadowing alongside YouTube videos using synchronized transcripts, contextual dictionary lookups, and pronunciation feedback."*
   * **Permission Justifications:** Clearly explain in 1–2 sentences why each permission (`sidePanel`, `storage`, `unlimitedStorage`, `tabs`, and `host_permissions` for YouTube and Gemini) is strictly needed.
   * **Data Usage Disclosures:** Accurately declare what data leaves the browser:
     * Check **Website content** (only the active YouTube URL/video metadata when the user clicks Generate) and **User activity / Audio** (microphone speech recordings sent **directly** to Google's Gemini API using the user's own API key when they practice).
     * Clearly affirm all three **Limited Use** certifications (you do **not** sell user data, do **not** use it for ads, and do **not** use it for creditworthiness).
   * **Privacy Policy URL (Required):** Host a clean, public Privacy Policy page (free via GitHub Pages, Cloudflare Pages, or your website) stating plainly:
     * EchoLearning v1.0 collects **zero personal data** on developer servers.
     * The user's Gemini API key, saved videos, vocabulary, and voice recordings are stored locally in their browser.
     * Audio and text prompts are sent directly from the user's browser to Google's Gemini API under Google's API terms.
3. **Distribution Tab:**
   * Set visibility to **Public** (or **Unlisted** first if you want a private beta test with friends before public launch).
   * Leave payment settings as **Free** for v1.0.

### Step 4: Submit for Review & Publish
1. Click **Submit for review**.
2. **Typical Review Timeline:** Usually **24 hours to 3 business days** for a first-time MV3 extension with narrowly scoped permissions (occasionally up to 5–7 days if manual review is triggered).
3. **How to Avoid Common Review Rejections:**
   * **Include 1 Built-In Demo Lesson** so a reviewer who doesn't enter a Gemini key immediately sees a working transcript, Furigana, dictionary entry, and local scoring — preventing "broken/empty app" rejections.
   * **Do not minify/obfuscate code beyond standard Vite bundling** (standard bundling/minification is fine, deliberate code obfuscation causes instant rejection).
   * **Match screenshots to real UI** — never show mocked features that do not exist yet.
4. Once approved, your extension goes live immediately (or manually if you choose "Deferred publishing") at its permanent Chrome Web Store URL.

### Step 5: Managing Future Updates & Releases
1. Bump `"version"` in `manifest.json` using standard numbering (e.g., `1.0.0` → `1.0.1` for bug fixes, `1.1.0` for new features, `2.0.0` for monetization/AI Tutor).
2. Rebuild and upload the new `.zip` under the **Package** tab in the Developer Dashboard.
3. If a new feature adds a permission or starts sending data to a new server (for example, your future subscription server), update the **Privacy Practices** tab and your public **Privacy Policy** before submitting.
4. Click **Submit for review**. Once approved, Chrome **automatically updates all installed users** within a few hours (or you can use **Partial Rollout**, releasing to 10% → 50% → 100% of users to catch bugs safely).
   * *Heads-up on new permissions:* If an update adds a brand-new host permission, Chrome temporarily disables the extension for existing users until they click "Re-enable" — so design your permissions carefully from Day 1 and use **`optional_host_permissions`** for future add-ons whenever possible!

### Official Chrome Web Store Documentation Links
* **Register Developer Account:** https://developer.chrome.com/docs/webstore/register
* **Publish an Extension (Step-by-Step):** https://developer.chrome.com/docs/webstore/publish
* **Prepare Store Images & Screenshots:** https://developer.chrome.com/docs/webstore/images
* **Chrome Web Store Program Policies (Single Purpose, Privacy, Payments):** https://developer.chrome.com/docs/webstore/program-policies
* **User Data & Privacy Requirements:** https://developer.chrome.com/docs/webstore/program-policies/privacy
* **Updating Your Extension:** https://developer.chrome.com/docs/webstore/update
* **Chrome Side Panel API (Manifest V3):** https://developer.chrome.com/docs/extensions/reference/api/sidePanel
* **Manifest V3 Content Security Policy:** https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy

---

## 5. Future Monetization & In-App Purchases Plan

Once EchoLearning gains users as a free BYOK Chrome extension, you can smoothly add paid tiers — such as a **Pro Membership**, a **separately purchasable AI Tutor**, or a **"No API Key Needed" Managed AI Plan**.

### 5.1 Chrome Web Store Payment Rules (Important Policy Facts)

Good news first: **Google shut down its built-in Chrome Web Store Payments system.** Unlike Apple's App Store (which takes 15%–30% and forces In-App Purchases), Google lets Chrome extension developers use **any external payment provider** and takes **0% revenue share**.

However, you **must** follow Google's *"Accepting Payment From Users"* policy rules when you start charging:

1. **Declare "Contains in-app purchases":** In the Developer Dashboard under **Payments & distribution**, enable the setting indicating your extension offers paid upgrades/subscriptions (this displays a clear disclosure badge on your store listing).
2. **Upfront Transparency:** Clearly state in your Chrome Web Store description what is **Free forever** (BYOK core shadowing) vs. what requires a **Paid plan or add-on**. Never surprise users with hidden paywalls.
3. **Identify Yourself as the Seller & Post Refund Terms:** Clearly state on your checkout and pricing page that *you* (not Google) are the seller, and publish clear Terms of Sale and Refund/Cancellation policies.
4. **Switch to "Trader" Account Status:** Under EU Digital Services Act (DSA) rules, selling subscriptions or add-ons makes you a commercial **Trader**, which requires verifying your business identity, address, and phone number in your Chrome Web Store Developer Account.
5. **Never Handle Raw Credit Cards Inside the Extension:** Always send users to a secure hosted checkout page (operated by Stripe, Lemon Squeezy, or Paddle) so you stay **PCI-compliant** (*Payment Card Industry security standard*) with zero credit-card risk.

---

### 5.2 Comparing External Payment Providers

A key decision when selling globally is whether to use a **Merchant of Record (MoR)** (*a company that acts as the official reseller, automatically collecting and filing international sales tax / VAT / GST for you in 100+ countries*) or a standard **Payment Processor** (*where you are legally responsible for registering and filing taxes worldwide*).

| Provider | Type | Typical Fees | Global Tax / VAT Handled? | Best For EchoLearning? |
| --- | --- | --- | --- | --- |
| **Lemon Squeezy** | **Merchant of Record (MoR)** | ~5% + $0.50 per transaction | **Yes — 100% automated** | **Top Recommendation** for launching Pro Membership & AI Tutor add-on quickly without international tax headaches. |
| **Paddle** | **Merchant of Record (MoR)** | ~5% + $0.50 per transaction | **Yes — 100% automated** | Strong alternative, especially if you later sell to schools, universities, or corporate language teams needing formal B2B invoices. |
| **Stripe (+ Stripe Tax)** | Payment Processor | ~2.9% + $0.30 *(+ Stripe Tax fee)* | Calculates tax, but **you** must register & file in each region | Best later on if you grow to high volume ($10k+/month) and have an accountant/entity handling global tax filings. |
| **ExtensionPay** | Chrome Extension Wrapper (uses Stripe) | Free to start / ~5% fee | No (you still own tax compliance via Stripe) | Good only for very simple 1-tier extensions; **too limited** for separate add-ons like an AI Tutor + Membership + Cloud Sync. |

---

### 5.3 How Paid Features, Subscriptions & the AI Tutor Work Technically

**Golden Rule of Extension Security:** Because anyone can inspect the JavaScript files inside a Chrome extension, **never trust a local flag like `isPro = true` stored in `chrome.storage.local` by itself** for expensive or server-powered features. Always verify entitlements on a lightweight backend server!

```text
+------------------------------------------------------------------------------+
|                  FUTURE MONETIZATION ARCHITECTURE (v2.0+)                    |
|                                                                              |
|  1. User clicks "Upgrade to Pro" or "Buy AI Tutor" inside EchoLearning       |
|                                    |                                         |
|                                    v                                         |
|  2. Opens Hosted Checkout Page (Lemon Squeezy / Paddle) in a browser tab     |
|     - Handles Credit Card, Apple Pay, PayPal, and global VAT/Sales Tax       |
|                                    |                                         |
|                  Payment succeeds  |  Sends signed Webhook                   |
|                                    v                                         |
|  3. Lightweight Entitlement & AI Backend (e.g., Cloudflare Workers/Supabase) |
|     - Updates user's account record:                                         |
|       { plan: "pro", addons: ["ai_tutor"], status: "active", expiresAt }     |
|     - Hosts server-side paid features (Cloud Sync, Managed AI, AI Tutor)     |
|                                    |                                         |
|                  User signs in     |  Returns signed JWT session token       |
|                  (or enters key)   |  with active entitlements               |
|                                    v                                         |
|  4. EchoLearning Chrome Extension unlocks Pro UI & AI Tutor Side Panel tab!  |
|     - Free BYOK features continue working 100% locally with zero lock-in     |
+------------------------------------------------------------------------------+
```

### 5.4 Smart Product Packaging: Free BYOK vs. Paid Add-Ons

To keep free users happy while giving learners compelling reasons to upgrade, separate **local BYOK features** from **high-value cloud & tutoring features**:

| Feature Tier | Pricing Idea | What Users Get | Why Users Will Pay (Even When BYOK Is Free) |
| --- | --- | --- | --- |
| **Free (BYOK Core)** | **$0 forever** | Bring your own Gemini API key; unlimited YouTube transcripts, Furigana, Dictionary, Listen & Repeat / Simultaneous Shadowing, local 4-pillar scoring, Anki CSV & JSON backup. | Builds trust, word-of-mouth growth, and 5-star Chrome Web Store reviews! |
| **EchoLearning Pro (Membership)** | **$5–$9 / month** *(or $49/year)* | Cross-device cloud sync (study history & vocabulary synced across laptop/desktop/future mobile app), spaced-repetition flashcard review scheduler, progress analytics dashboard, batch playlist imports, priority templates. | Solves convenience, backup, and long-term study tracking without needing a complicated setup. |
| **AI Tutor (Separate Add-On)** | **$9–$15 / month** *(or one-time credit packs)* | Interactive conversational AI Tutor that remembers your past pronunciation errors, runs live spoken role-play dialogues based on the YouTube video you just watched, builds custom weekly drill plans, and explains grammar nuances interactively. | **Server-powered value** (memory, structured curriculum, guided speaking practice) that is far harder to copy and naturally protected by your backend! |
| **All-Access / No-API-Key Tier** *(Optional Phase 3)* | **$14–$19 / month** | Everything in Pro + AI Tutor + **Managed Gemini AI included** (zero API key setup required, with fair monthly usage caps). | Removes the #1 friction point for non-technical language learners who don't want to touch Google AI Studio or API keys! |

### 5.5 Delivering Paid Features Through Future Extension Updates
1. **Keep Free BYOK Untouched:** When releasing v2.0 (Pro Membership) or v2.1 (AI Tutor), never take away features that v1.0 users already had for free — that protects your Chrome Web Store star rating.
2. **Ship UI & Feature Gates Together:** In your v2.0 update, add a clean **Account / Upgrade** tab, login flow (e.g., Google Sign-In or Magic Email Link via Supabase/Firebase Auth), and your new **AI Tutor** panel that calls your authenticated backend API.
3. **Update Store Compliance in the Same Release:**
   * Switch your Developer Account to **Trader** (if not already done).
   * Check **"Contains in-app purchases"** in the Chrome Web Store Dashboard.
   * Update your **Privacy Practices** tab & public Privacy Policy to disclose user email/account ID and payment processor (Lemon Squeezy / Paddle).
   * Add your new backend domain (`https://api.echolearning.app/*`) to `host_permissions` (or keep it optional if possible).

---

## 6. Recommended Phased Launch Roadmap

```text
STAGE 1 (Weeks 1–4)                STAGE 2 (Months 2–3)              STAGE 3 (Months 4–6)
Free BYOK Chrome Extension         Growth + Pro Membership           AI Tutor + No-Key Tier
+----------------------------+     +----------------------------+    +----------------------------+
| - MV3 Side Panel + YouTube |     | - Add lightweight backend  |    | - Launch standalone AI     |
|   Content Script bridge    | --> |   (Auth + Cloud Sync)      | -->|   Tutor add-on (roleplay + |
| - BYOK Gemini Key wizard   |     | - Integrate Lemon Squeezy  |    |   error-memory drills)     |
| - IndexedDB local storage  |     |   (Merchant of Record)     |    | - Optional "No API Key     |
| - 1 Built-in Demo Lesson   |     | - Switch CWS account to    |    |   Needed" All-Access plan  |
| - Publish FREE on Chrome   |     |   Trader + IAP badge       |    | - Share Cloud Sync with    |
|   Web Store ($0 server)    |     | - Launch Pro Membership    |    |   future iOS/Android app   |
+----------------------------+     +----------------------------+    +----------------------------+
```

### Final Practical Recommendations
1. **Launch Stage 1 as a 100% Free, Zero-Backend BYOK Extension first.** This validates real learner demand on YouTube with almost zero financial risk ($5 one-time store fee, $0 monthly hosting).
2. **Build around Chrome's Side Panel + YouTube Content Script** instead of trying to force YouTube's remote iframe API inside an extension page. It is cleaner, complies 100% with Manifest V3, and creates a genuinely superior language-learning workflow.
3. **Include a 1-lesson Built-In Demo Mode** so both first-time users and Chrome Web Store reviewers can experience EchoLearning immediately before creating a Gemini API key.
4. **Use Lemon Squeezy (or Paddle)** when you are ready for Stage 2 & Stage 3 monetization so global VAT/sales tax is handled automatically while you keep 100% of your revenue after standard payment processing fees (0% Chrome Web Store cut).
5. **Keep your React UI and acoustic engine modular** so the exact same study views, dark studio theme, and future Cloud Sync backend can later power both your Chrome Extension and your planned iOS/Android apps seamlessly.
