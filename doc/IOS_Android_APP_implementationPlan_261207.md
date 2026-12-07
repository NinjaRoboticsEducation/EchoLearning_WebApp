# EchoLearning Cross-Platform App Plan (Android, iOS, Tablet & Desktop) with Multi-Provider AI Adapter & BYOK

**Document Date:** 2026-12-07  
**Target App:** `EchoLearning_WebApp` → Android (Phone & Tablet), Apple iOS (iPhone & iPad), and Desktop (macOS, Windows, Linux)  
**Core Concept:** Replace the developer's single built-in Google Gemini key with a **Multi-Provider AI Adapter** and **BYOK** (*Bring Your Own Key* — a setup where each user enters their own personal AI account key from Google, OpenAI, or Anthropic and chooses which AI models to run).

---

## 1. Executive Summary: Why BYOK Changes the Game

Moving from a single shared developer key to a **BYOK** (*Bring Your Own Key*) model is actually a major strategic advantage for turning EchoLearning into a public mobile, tablet, and desktop app:

* **Zero AI bills for you:** Instead of you paying Google every time thousands of learners analyze a recording, each user pays their own AI provider directly based on their own usage.
* **No mandatory cloud server or user accounts:** Because each user brings their own key and stores their own videos, vocabulary, and voice recordings **directly on their own device**, you do not need to pay for a central cloud database, cloud audio storage, or login servers just to launch.
* **Much stronger user privacy:** Users' API keys (*Application Programming Interface keys* — secret access passwords for AI services) and voice recordings stay encrypted on their own phone, tablet, or computer and go directly to the AI provider they chose.
* **Freedom of choice:** Learners who already pay for OpenAI, Anthropic (Claude), or Google AI Studio can reuse the provider and models they prefer.

At the same time, supporting **Google, OpenAI, and Anthropic** inside a language-shadowing app has **important capability differences** (especially for YouTube audio and real-time voice recognition) and **strict Apple/Google App Store review rules** for BYOK apps. This plan lays out every detail honestly so there are no surprises.

---

## 2. Feasibility Evaluation

### 2.1 Overall Verdict: **Highly Feasible — With Smart Feature Routing**

You can reuse **80%–90%** of your existing React + Tailwind interface (`EchoLearning_WebApp`) across Android, iOS, tablets, and desktops. Better yet, your deterministic acoustic pronunciation engine (`server/acoustics.ts` — the math engine that measures pitch, loudness, pauses, speed, and word differences) is already written in standard **TypeScript** (*a stricter, safer version of JavaScript*) and can be moved directly onto the user's device so it works **100% offline with zero AI cost**, no matter which AI provider the user picks.

However, **not all three AI providers support the same audio and video features**. Understanding these differences upfront is the key to a smooth design.

### 2.2 AI Provider Capability Comparison (Honest Matrix)

EchoLearning currently relies on **six** AI-powered tasks. Here is what Google, OpenAI, and Anthropic can and cannot do today:

| EchoLearning Feature | Google (Gemini) | OpenAI (GPT / Whisper) | Anthropic (Claude) | How EchoLearning Adapts |
| --- | --- | --- | --- | --- |
| **1. Multi-Lingual Live Dictionary** | ✅ Fully supported | ✅ Fully supported | ✅ Fully supported | Works natively on all 3 providers using structured JSON (*standardized text data format*). |
| **2. Fast Telemetry Coaching (`> 5 min` takes & fallback)** | ✅ Fully supported | ✅ Fully supported | ✅ Fully supported | Uses your local acoustic numbers + word differences as text, so **all 3 providers** deliver rich multi-lingual coaching! |
| **3. Native Audio Coaching (`<= 5 min` direct listening)** | ✅ Fully supported | ✅ Supported (on OpenAI audio-capable models) | ❌ Not supported (Claude does not accept audio input) | Automatically falls back to **Fast Telemetry Coaching** when the user selects Anthropic (or a text-only OpenAI model). |
| **4. Post-Recording Speech-to-Text (STT)** *(turning recorded speech into words)* | ✅ Fully supported | ✅ Fully supported (`gpt-4o-transcribe` / `whisper-1`) | ❌ Not supported (Claude has no speech-to-text model) | For Anthropic users: use the **phone/computer's built-in on-device speech recognition** (free!) OR let the user optionally add a Google/OpenAI key just for speech recognition. |
| **5. Real-Time Live Speech-to-Text** *(for Simultaneous Shadowing)* | ✅ Supported (Gemini Live WebSocket) | ✅ Supported (OpenAI Realtime WebSocket) | ❌ Not supported | For Anthropic users (and as an offline fallback for everyone): use **native on-device live speech recognition** (Apple Speech Framework on iOS, Android SpeechRecognizer on Android). |
| **6. Direct YouTube URL Audio Import** | ✅ Supported (Gemini reads YouTube URLs directly) | ❌ Cannot open YouTube URLs directly | ❌ Cannot open YouTube URLs directly | Add a **YouTube Caption / Transcript Importer** (pulls existing YouTube captions when available and sends the text to OpenAI/Anthropic for Furigana, translation, and key vocabulary) + manual transcript paste / local audio upload. |
| **7. Word Pronunciation Audio (TTS)** *(Text-to-Speech)* | ✅ Supported (Gemini TTS) | ✅ Supported (`gpt-4o-mini-tts` / `tts-1`) | ❌ Not supported | For Anthropic users (and offline mode): automatically use the device's **built-in high-quality OS voices** (Apple Siri/System voices on iPhone/iPad/Mac, Google voices on Android). |

**Key Takeaway from the Feasibility Check:**
* **Google Gemini** unlocks 100% of EchoLearning's features with a single API key.
* **OpenAI** unlocks nearly all features (except direct YouTube URL watching, which is solved via caption import or local audio upload).
* **Anthropic (Claude)** excels at the Live Dictionary, Japanese Furigana/translations, and Shadowing Coaching, and works smoothly when paired with **free on-device speech recognition and on-device TTS voices** (or an optional secondary speech key).

### 2.3 Key Technical & Policy Risks to Plan For

1. **iPhone Simultaneous Audio + Microphone Rule (Biggest Technical Risk):**
   * On iPhones and iPads, Apple's audio manager (**AVAudioSession** — the part of iOS that controls speakers and microphones) often pauses or lowers the volume of a YouTube video the moment the microphone turns on.
   * **Fix:** Configure native iOS audio settings (`playAndRecord` with `defaultToSpeaker` and `allowBluetooth`) and test thoroughly on real iPhones with both speakers and Bluetooth earbuds.
2. **Browser Security Blocks (**CORS**) When Calling OpenAI or Anthropic Directly:**
   * **CORS** (*Cross-Origin Resource Sharing* — a web browser security rule that blocks websites from calling certain outside servers directly) normally blocks standard web browsers from sending requests straight to OpenAI or Anthropic.
   * **Fix:** On **Android, iOS, and Desktop apps**, use the native networking layer (such as Capacitor's native HTTP plugin or Tauri/Electron's built-in network client), which **bypasses browser CORS completely** so requests go straight from the user's device to Google/OpenAI/Anthropic with no middleman server!
3. **Apple & Google App Store Rejection Risk for BYOK Apps:**
   * If a store reviewer opens your app and immediately hits a locked "Enter your API Key to continue" wall, **Apple will almost certainly reject the app** for being incomplete.
   * **Fix (Essential):** Include a **Built-In Demo Mode** (pre-loaded sample English & Japanese clips, sample cached transcripts/dictionary entries, and local on-device acoustic scoring that works immediately with **no API key**), AND provide a temporary capped **Reviewer Test Key** privately in the App Review notes.
4. **Mac Computer Requirement for Apple App Store:**
   * Building and submitting the iOS/iPadOS app requires **Xcode** (*Apple's Mac-only app builder*). If you do not own a Mac, you can use a cloud Mac build service (like **Codemagic** or **GitHub Actions macOS runners**).

---

## 3. Target Cross-Platform Architecture

Instead of running a separate backend server (`server.ts`) on a remote cloud machine, the **BYOK Local-First Architecture** moves the core logic directly inside the user's app across all four device types:

```text
+-----------------------------------------------------------------------------+
|             Single Shared App Codebase (React + Tailwind CSS)               |
|  - YouTube Player & Continuous Sentence Selector                            |
|  - Listen & Repeat + Simultaneous Shadowing Studio                          |
|  - Multi-Lingual Live Dictionary & Shadowing Performance Report             |
|  - Provider & Model Setup Wizard (Google / OpenAI / Anthropic)              |
+--------------------------------------+--------------------------------------+
                                       |
      +--------------------------------+--------------------------------+
      |                                |                                |
      v                                v                                v
+--------------------+     +-----------------------+     +--------------------+
| On-Device Core     |     | AI Provider Adapter   |     | Secure Local Data  |
| - 4-Pillar DSP     |     | (Unified Interface)   |     | - Encrypted Key    |
|   Acoustics Engine |     |  ├─ Google Adapter    |     |   Vault (Keychain/ |
| - Banded DP Diff   |     |  ├─ OpenAI Adapter    |     |   Keystore)        |
| - On-Device STT &  |     |  └─ Anthropic Adapter |     | - Local SQLite DB  |
|   OS TTS Fallbacks |     |  (Native HTTP / WS)   |     | - Local Audio Clips|
+--------------------+     +-----------+-----------+     +--------------------+
                                       |
               Direct Encrypted HTTPS / WebSocket Calls
            (Using User's Own Key — Never Touches Your Server)
                                       |
      +--------------------------------+--------------------------------+
      v                                v                                v
[ Google Gemini API ]          [ OpenAI API ]                [ Anthropic API ]
```

### How Each Platform Runs This Single Codebase

* **Android Phones & Tablets:** Packaged with **Capacitor** (*a tool that wraps your web app into a real native Android/iOS app with full hardware access*).
* **Apple iPhones & iPads:** Packaged with **Capacitor** (same codebase, tuned with iOS audio session and safe-area screen spacing).
* **Desktop (macOS, Windows, Linux):** Packaged with **Tauri** (*a lightweight tool that turns web apps into fast, tiny native desktop apps with built-in secure key storage and native networking*) or **Electron** (*a widely used desktop wrapper used by apps like VS Code and Slack*). You can also keep a web version running as a **PWA** (*Progressive Web App* — a website users can "Install" from Chrome/Safari).

---

## 4. Detailed Implementation & Modification Plan

Below is the step-by-step roadmap to transform the current `EchoLearning_WebApp` into this BYOK, multi-provider, cross-platform application.

---

### Phase 1: Design & Build the Multi-Provider AI Adapter Layer

**Goal:** Replace direct Google-only calls (`server/gemini.ts`) with a clean **AI Provider Adapter** (*a translator layer that lets EchoLearning ask for "dictionary lookup" or "shadowing coaching" in one standard format, while translating that request into Google, OpenAI, or Anthropic's specific API format behind the scenes*).

1. **Define a Standard Provider Contract (`src/services/ai/types.ts`):**
   * Create a unified interface covering every AI task:
     * `validateKey(apiKey)` — Tests if the user's key works and fetches/verifies available models.
     * `listCapabilities()` — Reports what the chosen provider/model supports (e.g., `supportsDirectYouTube`, `supportsNativeAudioCoaching`, `supportsLiveAsr`, `supportsTts`).
     * `lookupDictionary(word, sentence, language, uiLocale)`
     * `generateShadowingCoaching(report, audioBlob?, uiLocale)`
     * `transcribeAudio(audioBlob, language)` *(optional — falls back to on-device STT if unsupported)*
     * `importYouTubeTranscript(url, language, thinkingLevel)` *(Google direct audio; OpenAI/Anthropic caption enrichment)*
     * `synthesizeSpeech(text, language)` *(optional — falls back to OS voices if unsupported)*
2. **Build the Three Provider Adapters:**
   * **Google Gemini Adapter (`src/services/ai/googleAdapter.ts`):** Ports your existing logic from `server/gemini.ts` and `server/liveAsr.ts` (supports direct YouTube URL audio import, Live WebSocket ASR, batch ASR, `<= 5 min` native audio coaching, `> 5 min` telemetry coaching, dictionary, and Gemini TTS).
   * **OpenAI Adapter (`src/services/ai/openaiAdapter.ts`):** Connects to OpenAI's REST (*standard web request*) and Realtime WebSocket endpoints for dictionary (structured JSON), telemetry & audio coaching, batch speech-to-text (`gpt-4o-transcribe` / `whisper-1`), live speech-to-text, OpenAI TTS, and transcript cleanup/Furigana generation from YouTube captions.
   * **Anthropic Adapter (`src/services/ai/anthropicAdapter.ts`):** Connects to Anthropic's Messages API (`claude-sonnet-*`, `claude-haiku-*`) for high-quality multi-lingual dictionary definitions, Japanese Furigana/translations, and fast telemetry shadowing coaching. Automatically delegates speech-to-text and TTS to the device's built-in speech engines (or an optional secondary provider configured by the user).
3. **Build Smart Model Selection & Capability Badges (`src/services/ai/registry.ts`):**
   * Let users pick a **Primary Provider** (Google, OpenAI, or Anthropic) and choose specific models from curated, up-to-date dropdown presets **plus** a "Custom Model ID" field (so users aren't stuck if a provider releases a newer model next month).
   * Support an optional **"Advanced: Mix & Match by Task"** toggle (for example: use Anthropic Claude for Dictionary & Coaching, while using Google Gemini for YouTube Audio Import).
   * Automatically route tasks using the provider's capability flags (for example, if Anthropic is selected, Phase 2 shadowing coaching cleanly uses Fast Telemetry mode without failing on audio upload).

---

### Phase 2: Build the BYOK Onboarding, Encrypted Key Vault & Demo Mode

**Goal:** Give first-time users a friendly, secure way to enter their API keys while keeping the app immediately usable for both new learners and App Store reviewers.

1. **Create a Secure On-Device Key Storage Layer (`src/services/secureVault.ts`):**
   * **Never** store API keys in plain browser `localStorage` on mobile/desktop apps.
   * Use native encrypted storage automatically based on the device:
     * **iOS / iPadOS:** **Apple Keychain** (Apple's hardware-backed encrypted password vault, via Capacitor Secure Storage plugin).
     * **Android:** **Android Keystore** (Google's hardware-backed encrypted vault, via Capacitor Secure Storage plugin).
     * **Desktop (Tauri/Electron):** Native OS Credential Manager (macOS Keychain, Windows Credential Vault, Linux Secret Service).
   * Mask keys in the UI (`AIza••••••••3x9Q`), allow one-tap **Test Connection**, **Edit Key**, and **Delete Key** at any time, and never print keys to diagnostic logs.
2. **Build a Friendly First-Run Setup Wizard (`src/components/ProviderSetupModal.tsx`):**
   * When the app opens for the first time, present two clear choices:
     * **"Set Up Your AI Key"** → Pick Google, OpenAI, or Anthropic → clear 3-step plain-English guide explaining where to get a key → paste key → click **Verify & Save** → pick models.
     * **"Try Demo Mode First (No Key Required)"** → Lets users (and App Store reviewers!) immediately open pre-loaded English & Japanese practice lessons, test the Listen & Repeat player, record their voice, see real 4-pillar acoustic scores + word-by-word comparison, and tap pre-cached dictionary words.
3. **Add Clear Cost & Quota Transparency:**
   * Show clear, friendly error messages when a user's key hits its own rate limit (**HTTP 429** — too many requests), runs out of credit (**Insufficient Quota**), or is invalid (**HTTP 401**), with a direct button to open Provider Settings.
   * Keep your existing persistent **Dictionary Cache** and **TTS Audio Cache** on-device so users never pay twice to look up or hear the same word!

---

### Phase 3: Move Acoustic Scoring & Persistence On-Device (Local-First Refactor)

**Goal:** Eliminate the dependency on a local Node.js Express server (`server.ts`) so the mobile/tablet/desktop app works completely standalone.

1. **Move Deterministic DSP Acoustics to Shared Client Code:**
   * Copy `server/acoustics.ts` (your 16 kHz PCM acoustic pitch/energy/pause analyzer, memory-bounded banded DP word aligner, hard validation gates, and 4-locale feedback generator) into `src/services/acoustics.ts`.
   * Because it is pure TypeScript with zero Node-only dependencies, it runs directly on the user's phone, tablet, or computer in milliseconds.
2. **Replace Server SQLite (`server/db.ts`) with On-Device Storage (`src/services/localDb.ts`):**
   * **Android & iOS:** Use `@capacitor-community/sqlite` (a real native SQLite database stored privately inside the app on the phone/tablet) + `@capacitor/filesystem` to save recorded `.webm`/`.m4a`/`.wav` clips privately on the device.
   * **Desktop (Tauri/Electron):** Use native SQLite + local app data folder.
   * **Web Fallback:** Keep `IndexedDB` (*browser's built-in structured database*) so web preview continues to work seamlessly.
   * Keep the exact same 7-table schema (`materials`, `segments`, `vocabulary`, `history_reports`, `dictionary_cache`, `tts_cache`, `settings`) so data export/import stays compatible.
   * Add a **"Backup & Restore Data (Export/Import ZIP/JSON)"** button in Settings so users can safely transfer their vocabulary and progress when changing phones (without needing you to host a cloud database).
3. **Replace `/api/*` `fetch()` Calls with Direct Service Calls (`src/services/appEngine.ts`):**
   * Refactor `App.tsx`, `ShadowingStudio.tsx`, `DictionaryPopover.tsx`, and `PerformanceReport.tsx` so instead of calling `fetch('/api/dictionary/lookup')`, they call `appEngine.lookupDictionary(...)`, which checks the local SQLite cache first and then invokes the active AI Provider Adapter using the user's stored key.
4. **Add On-Device Speech Recognition & YouTube Caption Importer:**
   * Integrate a native speech-to-text plugin (such as `@capacitor-community/speech-recognition`) for Anthropic users and offline fallback.
   * Add a YouTube transcript/caption importer + manual script paste option so OpenAI and Anthropic users can easily build lessons from any video or text.

---

### Phase 4: Mobile, Tablet & Desktop Responsive UX Polish

**Goal:** Make EchoLearning feel genuinely built for phones, tablets, and desktops—not like a squeezed web page.

1. **Safe-Area & Notch Support:**
   * Add `viewport-fit=cover` in `index.html` and CSS safe-area insets (`env(safe-area-inset-top)`, `env(safe-area-inset-bottom)`) so nothing overlaps iPhone notches, Dynamic Island, or Android navigation bars.
2. **Responsive Layouts by Screen Size:**
   * **Phones (Portrait):** Sticky compact YouTube player at the top, scrollable transcript underneath, thumb-friendly bottom recording dock, and slide-up bottom sheet for the Live Dictionary popover (already partially built in `DictionaryPopover.tsx`).
   * **Tablets (iPad / Android Tablets) & Desktops:** Clean two-column studio layout (Video + Recording Studio on the left; Interactive Transcript & Performance Report on the right).
3. **Mobile Audio & Hardware Details:**
   * Ensure inline YouTube playback on iOS (`playsinline=1` in the YouTube IFrame configuration) so tapping Play does **not** force full-screen video takeover.
   * Handle phone interruptions gracefully: if an incoming phone call arrives or the user switches apps mid-recording, safely save or pause the recording instead of crashing.
   * Add clear offline status banners so the user knows when they can still review saved vocabulary and cached transcripts without internet.

---

### Phase 5: Package for Android, iOS & Desktop

#### 5A. Android & iOS Packaging (via Capacitor)
1. **Install Capacitor & Native Plugins:**
   * `@capacitor/core`, `@capacitor/cli`, `@capacitor/android`, `@capacitor/ios`
   * Native plugins for: Secure Key Storage (Keychain/Keystore), Native SQLite, Filesystem, Native HTTP (bypasses CORS), Speech Recognition, Text-to-Speech, App Lifecycle, and Status Bar.
2. **Generate Native Projects:**
   * Run `npx cap init` (set App Name `EchoLearning` and permanent unique **App ID** like `com.yourbrand.echolearning`).
   * Run `npx cap add android` and `npx cap add ios`.
3. **Configure Native Permissions:**
   * **Android (`android/app/src/main/AndroidManifest.xml`):**
     * `android.permission.INTERNET`
     * `android.permission.RECORD_AUDIO`
     * `android.permission.MODIFY_AUDIO_SETTINGS`
   * **iOS (`ios/App/App/Info.plist`):**
     * `NSMicrophoneUsageDescription`: *"EchoLearning uses your microphone to record your speech during shadowing practice and calculate pronunciation feedback."*
     * `NSSpeechRecognitionUsageDescription` *(if using Apple on-device STT for Anthropic/fallback)*: *"EchoLearning uses speech recognition to compare your spoken words against the lesson transcript."*
4. **Configure iOS Simultaneous Audio Session (Critical):**
   * In the native iOS startup code (`AppDelegate.swift` or a small Capacitor audio plugin), configure `AVAudioSession` with category `.playAndRecord` and options `[.defaultToSpeaker, .allowBluetooth, .mixWithOthers]` during active shadowing sessions. This prevents iOS from silencing the embedded YouTube player when the microphone starts.
5. **Create Icons & Splash Screens:**
   * Generate properly sized adaptive icons for Android and App Store icons (1024×1024 PNG without transparency) for iOS using `@capacitor/assets`.

#### 5B. Desktop Packaging (macOS, Windows, Linux)
* **Recommended Tool: Tauri** (produces very small ~10–15 MB installers and uses the OS's built-in secure key storage and native HTTP client without CORS limits).
* **Alternative: Electron** (larger ~100 MB installers, but bundles a consistent Chromium browser engine so audio recording behaves identically across Windows, macOS, and Linux).
* **Bonus:** Keep the **PWA** manifest configured so users can also run EchoLearning directly in a desktop browser with Google Gemini (or via an optional self-hosted relay).

---

### Phase 6: Real-Device Testing Checklist (Before Store Submission)

Never rely only on desktop browsers or phone emulators—emulators cannot reliably test real microphones + YouTube audio together. Test every item below on **at least one physical iPhone, one iPad, one Android phone, and one desktop**:

* [ ] **Demo Mode (No API Key):** Opens cleanly on first launch; sample English & Japanese lessons play, record, score locally, and show dictionary entries without errors.
* [ ] **BYOK Setup & Key Persistence:** Entering Google, OpenAI, and Anthropic keys works, validates immediately, survives closing/reopening the app, and can be deleted completely.
* [ ] **Listen & Repeat Flow:** Selecting continuous sentences → tapping "Record Yourself" → video jumps to exact start → stops cleanly at exact end → microphone starts automatically without permission errors.
* [ ] **Simultaneous Shadowing (Short & 5+ Min):** Plays YouTube audio while recording user voice cleanly over speakers AND over Bluetooth earbuds (AirPods / Android buds); triggers Phase 1 instant score and Phase 2 coaching properly for each provider.
* [ ] **Multi-Lingual Consistency:** Switching between English, Japanese, Traditional Chinese, and Simplified Chinese updates UI chrome, Live Dictionary, and Shadowing Report across all 3 providers.
* [ ] **Interruptions & Edge Cases:** Incoming phone call mid-recording, airplane mode / lost Wi-Fi, invalid/expired API key, and revoking microphone permission in phone Settings all show clean recovery messages.

---

## 5. Summary of Code Modifications Needed in `EchoLearning_WebApp`

| Existing File / Area | Modification Required |
| --- | --- |
| `server/gemini.ts` & `server/liveAsr.ts` | Refactor into modular client-side adapters (`src/services/ai/googleAdapter.ts`, `openaiAdapter.ts`, `anthropicAdapter.ts`) using native HTTP/WebSocket calls with user-supplied keys. |
| `server/acoustics.ts` | Move to `src/services/acoustics.ts` so all 4-pillar deterministic scoring and banded DP word diffing run locally on the user's device. |
| `server/db.ts` | Replace Node `node:sqlite` calls with a cross-platform storage layer (`src/services/localDb.ts`) supporting Capacitor SQLite (mobile), Tauri/Electron SQLite (desktop), and IndexedDB (web). |
| `server.ts` & `server/config.ts` | No longer required inside the packaged mobile/desktop apps (can remain optional only for web preview or a stateless CORS helper). |
| `src/types.ts` | Add types for `AiProvider` (`'google' | 'openai' | 'anthropic'`), `ProviderConfig`, `ModelPreset`, `ProviderCapabilities`, and task-level model routing. |
| `src/App.tsx` | Replace `/api/*` calls with `appEngine`; replace Gemini-only status modal with the **AI Provider & BYOK Settings Wizard**; bundle **Demo Mode** sample lessons; add Data Export/Import. |
| `src/components/ShadowingStudio.tsx` | Route live & batch transcription through the AI Provider Adapter (with native on-device STT fallback for Anthropic); use native mic audio session hooks on iOS/Android. |
| `src/components/YouTubePlayer.tsx` | Enforce iOS `playsinline=1` and coordinate cleanly with iOS `AVAudioSession` during Listen & Repeat and Simultaneous playback. |
| `src/components/DictionaryPopover.tsx` & `PerformanceReport.tsx` | Route lookups, coaching, and TTS through `appEngine` (displaying which provider/model generated the feedback, e.g., *Claude*, *GPT*, or *Gemini*, and falling back smoothly to OS TTS voices when needed). |
| `index.html` & `src/index.css` | Add `viewport-fit=cover` and CSS safe-area insets for notches/home bars and polished tablet two-column layouts. |
| **New Native Folders** | Add `capacitor.config.ts`, `android/`, `ios/` (for mobile/tablet), and `src-tauri/` (or `electron/`) for desktop builds. |

---

## 6. Step-by-Step Publishing Guide: Google Play & Apple App Store

### 6.1 Shared Preparation (Required by Both Stores)

Before submitting to either store, prepare these four mandatory items:

1. **Public Privacy Policy Webpage:**
   * Must be hosted on a live public URL (even a clean GitHub Pages site works).
   * Clearly state in plain language:
     * EchoLearning stores study history, voice recordings, and user API keys **locally on the user's device**.
     * When the user runs an AI feature, their text or audio is sent directly to the AI provider they chose (**Google**, **OpenAI**, or **Anthropic**) under that provider's privacy terms.
     * You (the developer) do **not** collect, sell, or store their API keys or voice recordings on your own servers.
     * Users can delete all recordings, history, and keys at any time inside the app or by uninstalling.
2. **Public Support Page / Email:** A working support email address or webpage for user help.
3. **Store Visuals & Copy:**
   * App Icon, App Name, Short & Long Descriptions (clearly explaining that EchoLearning includes a free Demo Mode and uses **BYOK** — users plug in their own Google, OpenAI, or Anthropic API key for unlimited custom lessons).
   * Clean screenshots for Phone sizes, Tablet/iPad sizes, and (for Google Play) a 1024×500 Feature Graphic.
4. **Reviewer Test Instructions & Temporary Test Key:**
   * Both Google Play and Apple App Store let you enter private **App Review Notes** visible only to the human reviewer.
   * Provide a temporary, budget-capped API key (for example, $5 spending cap) in those private review notes along with a 3-step walkthrough so the reviewer can test both Demo Mode AND live AI features without needing to sign up for their own API key. *(Revoke or rotate this test key after approval.)*

---

### 6.2 Publishing to Google Play Store (Android Phones & Tablets)

1. **Register a Google Play Console Account:**
   * Sign up at `play.google.com/console` (**$25 one-time registration fee**) and complete Google's identity verification.
2. **Create a Signing Keystore & Build the Release AAB:**
   * Open the `android/` project in **Android Studio** (*Google's free official Android app builder*).
   * Generate a **Keystore** (*a private digital signature file proving future app updates genuinely come from you — back this up securely in multiple places!*).
   * Enable **Play App Signing** and export a signed **AAB** (*Android App Bundle* — Google Play's required upload file format).
3. **Fill Out the Play Console Store & Compliance Forms:**
   * Upload screenshots, Feature Graphic, App Icon, and descriptions (including tablet screenshots so the app looks great on Android tablets).
   * **Data Safety Form:** Accurately declare whether audio/text is transmitted to third-party AI APIs chosen by the user and confirm all transmissions are encrypted via **HTTPS**.
   * **Content Rating & Target Audience:** Complete the short questionnaire (typically rated Everyone / Teen depending on YouTube access; do **not** target children under 13 unless you implement strict child-privacy compliance).
   * **Privacy Policy URL:** Paste your public Privacy Policy link.
4. **Complete Closed Testing (For New Personal Developer Accounts):**
   * If you register as an **Individual (Personal) Account** (created after Nov 2023), Google requires a **Closed Test** where at least **12 testers actively opt in for 14 consecutive days** before you can unlock public publishing. *(Tip: invite 15–16 testers so you stay above 12 if anyone drops out.)*
   * *(Note: If you register as a **Company / Organization Account** with a free business **D-U-N-S number**, Google exempts you from this 12-tester requirement.)*
5. **Apply for Production & Submit for Review:**
   * Upload your tested AAB to the **Production** track, include your Reviewer Test Key in the App Access instructions, and submit. Review typically takes **1 to 7 days**.

---

### 6.3 Publishing to Apple App Store (iPhone & iPad)

1. **Join the Apple Developer Program:**
   * Enroll at `developer.apple.com` (**$99 per year**). Identity verification usually takes 24–48 hours.
2. **Create the App Record in App Store Connect:**
   * Log in to **App Store Connect** (*Apple's web dashboard for publishing apps*), click **My Apps → + → New App**, choose **iOS**, and set your app name, primary language, and matching **Bundle ID** (`com.yourbrand.echolearning`).
3. **Archive & Upload via Xcode (on a Mac or Cloud Mac):**
   * Open `ios/App/App.xcworkspace` in **Xcode**.
   * Sign in with your Apple Developer account under *Signing & Capabilities* so Xcode handles signing certificates automatically.
   * Set the target device to *Any iOS Device (arm64)*, click **Product → Archive**, and once built, click **Distribute App → App Store Connect** to upload your build.
4. **Beta Test with TestFlight:**
   * In App Store Connect, open **TestFlight** (*Apple's official beta testing tool*) and install the uploaded build on your real iPhone and iPad.
   * Verify microphone permission popups, YouTube Listen & Repeat, Simultaneous Shadowing with AirPods, and BYOK key saving in this real TestFlight build.
5. **Complete App Store Connect Forms:**
   * Upload iPhone and iPad screenshots, descriptions, keywords, Support URL, and Privacy Policy URL.
   * **App Privacy ("Privacy Nutrition Labels"):** Answer honestly based on local-first BYOK storage (if no data is sent to *your* servers, explain clearly in your privacy policy how user-configured third-party AI APIs are used).
   * **Export Compliance:** Declare standard **HTTPS** encryption (exempt from special export filings in most regions).
   * **App Review Information:** Provide clear reviewer instructions + your temporary capped test API key so Apple's reviewer can test both Demo Mode and Live AI coaching immediately.
6. **Submit for Apple App Review:**
   * Click **Add for Review → Submit**. Apple typically responds within **24–48 hours**.
   * **How to Avoid Common Apple Rejections for BYOK Apps:**
     * ✅ Make sure **Demo Mode** works cleanly with zero setup.
     * ✅ Do **not** include links to buy API credits directly inside your app UI as a way around Apple's In-App Purchases — keep instructions purely informational (*"Paste your existing developer API key from Google, OpenAI, or Anthropic"*).
     * ✅ Ensure microphone permission text explains *why* access is needed in clear plain language.
     * ✅ Make sure the UI feels responsive and native on both iPhone and iPad (avoid desktop-only hover menus or broken scrollbars).

---

### 6.4 Distributing the Desktop App (Optional Bonus Track)

Because the same codebase also runs on desktop via **Tauri** or **Electron**:
* **Direct Website Download:** Publish signed installers (`.dmg` for macOS, `.exe`/`.msi` for Windows, `.AppImage`/`.deb` for Linux) directly on your website or GitHub Releases.
* **Desktop Stores (Optional):** You can also publish to the **Mac App Store** (included in your existing $99/year Apple Developer membership) and the **Microsoft Store** (Windows).

---

## 7. Quick Glossary of Technical Terms Used in This Plan

| Term / Abbreviation | Plain-English Meaning |
| --- | --- |
| **AAB** (*Android App Bundle*) | The official packaged file format required when uploading an Android app to Google Play. |
| **API / API Key** | A doorway allowing two software programs to talk (**API**), and the personal secret password (**API Key**) that authorizes your app to use Google, OpenAI, or Anthropic's AI. |
| **AVAudioSession** | Apple's built-in iPhone/iPad sound controller that decides how video playback and microphone recording share speakers and Bluetooth earbuds. |
| **BYOK** (*Bring Your Own Key*) | A design where each user enters their own personal AI provider key rather than sharing the developer's key. |
| **Capacitor** | A popular open-source bridge that wraps an existing web app (like React) into real Android and iOS apps with access to native phone hardware. |
| **CORS** (*Cross-Origin Resource Sharing*) | A web browser security rule that blocks web pages from calling certain outside servers directly; bypassed cleanly by native mobile/desktop networking. |
| **DSP** (*Digital Signal Processing*) | Mathematical analysis of raw sound waves (measuring voice pitch, loudness, pauses, and speed) directly on the device without needing AI. |
| **HTTPS / WSS** | Encrypted internet connections for normal requests (**HTTPS**) and live two-way audio streaming (**WSS** / secure WebSockets). |
| **Keychain / Keystore** | Built-in encrypted password vaults inside Apple devices (**Keychain**) and Android devices (**Keystore**) used to store secret keys safely. |
| **PWA** (*Progressive Web App*) | A website that behaves like an app and can be pinned/installed directly from a browser without visiting an app store. |
| **SQLite** | A fast, reliable, self-contained database stored as a single file directly on the user's phone, tablet, or computer. |
| **STT / ASR** (*Speech-to-Text / Automatic Speech Recognition*) | Technology that listens to spoken audio and turns it into written text. |
| **Tauri / Electron** | Tools that package a web app into a real downloadable desktop program for macOS, Windows, and Linux. |
| **TestFlight** | Apple's official app for installing and testing beta versions of your iPhone/iPad app before public App Store release. |
| **TTS** (*Text-to-Speech*) | Technology that reads written words aloud in a natural human-like voice. |
| **WebView** | A hidden built-in browser component inside a native mobile app that displays your React screens. |
| **Xcode** | Apple's official (Mac-only) software required to compile, sign, and upload apps to the Apple App Store. |
