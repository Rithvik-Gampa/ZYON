# ZYON

**See. Remember. Understand.**

Hacknova 2026 · Open Innovation

Zyon is a voice-first AI assistant for people who are blind or have low vision. It describes a camera view, reads labels, helps locate belongings and remembers observations the user chooses to save.

[Try the classroom demo](#try-it-without-a-camera-or-microphone) · [Run locally](#run-locally) · [Explore the API](#api-reference) · [Run the tests](#verification)

![Zyon home screen with voice, camera, upload, typed messages and memory controls](docs/screenshots/home.jpg)

## Where did I leave my backpack?

A student leaves a backpack beside the front desk. When they return, the classroom has been rearranged. A saved note can tell them where they left the bag. To find out whether it’s still there, they need a fresh look at the room.

Zyon can read back the dated note, examine a new image and explain which details appear to have changed. It distinguishes an earlier observation from what the camera shows now. That distinction matters when a similar-looking bag could belong to someone else.

## Try it without a camera or microphone

After [starting Zyon](#run-locally), you can explore the sample photos and try local memory without any cloud keys. Descriptions, text reading and comparisons call the configured AICredits service. **Guide Me** provides a spoken and keyboard-accessible walkthrough.

1. Choose **Try classroom demo** on Home. The visual assistant loads the [first Room 204 photo](src/assets/images/sample_classroom_before_1798291110819.jpg). Use **Describe scene** or **Read visible text**. Try asking “What is near the front desk?” in the message field.
2. Open **Compare → Classroom demo**. Review the earlier note about the blue backpack and the [second photo](src/assets/images/sample_classroom_after_1798291110827.jpg). Choose **Compare now** to request a comparison. This path leaves the memory library unchanged.
3. To try recall independently, open **Memories → Add observation**. Enter a fictional note such as “I left my blue backpack beside the front desk.” Review the destination, check the permission box and choose **Save observation**. Search for “backpack” or choose **Read aloud**.
4. Choose **Compare** on the saved entry and select **Sample after photo** to compare your own note with the second classroom image. You can also use **Upload image** to try a different view.

To try a text-only conversation, choose **Type a Message** on Home and ask “Where did I last see my backpack?” With a saved note and no image selected, Zyon can answer from local memory.

![Classroom comparison showing the earlier note and second classroom photo](docs/screenshots/classroom.jpg)

## What Zyon does

| User goal | How Zyon helps |
| --- | --- |
| Understand a scene | Capture a photo, upload one or use live understanding. Ask about objects, their positions or visible text. Choose concise or detailed answers. |
| Stay hands-free | Start a conversation from the microphone button or enable **Hey Zyon**. Interrupt a reply, pause, resume, repeat, mute or switch to typing. |
| Remember a detail | Review a proposed observation, its source and location before approving it. Browse dated entries by category or source. |
| Check a change | Compare a saved observation or custom note with a fresh image. The result separates visible details, differences, similarities and uncertainty. |
| Customize feedback | Adjust text size, contrast, motion, speech, response length and the frequency of camera announcements. |

### Voice and accessibility

In **Settings → Voice**, enable the voice assistant and opt into **Hey Zyon**. Keep the tab visible and allow microphone access. The wake matcher accepts “Hey Zion” as a pronunciation variant. Try “Hey Zyon, open the camera” or “Hey Zyon, where did I last see my backpack?” A command after the wake phrase can run directly. Saying the name alone starts a listening turn.

- Press **Alt + Shift + C** for keyboard activation. Select **Play introduction** if autoplay is blocked. With voice enabled and permission granted, the introduction supports “Stop” and a short reply window for “Open camera” or “Stop”.
- Use **End conversation** to finish a session. Minimizing keeps the session active. Enabled standby can resume after the session ends. Turn it off in Voice settings to stop wake detection.
- Use **Settings → Accessibility** for high contrast, larger text, reduced motion and screen reader mode. Skip navigation, labeled controls, visible focus, captions and live announcements make interactions available without following the sphere.
- Choose **Sarvam natural voice** to preview a speaker and select **Use this voice**, or choose **Browser voice**. Speech language changes pronunciation. It does not translate the conversation.

## Architecture

The client uses React 19, TypeScript, Vite, Tailwind CSS 4, Lucide icons and locally bundled fonts. Express routes validate requests with Zod. The Node.js server owns provider credentials and the SQLite index.

```mermaid
flowchart TB
    U[Voice, keyboard, camera or upload] --> UI[React app]
    UI <--> Intent[Browser speech recognition and intent routing]
    UI <-->|JSON and audio| API[Express API and Zod validation]
    API <-->|Images, questions and answers| V[AICredits vision model]
    API <-->|History, settings and observation index| DB[(SQLite)]
    API <-->|Approved observations and recall queries| H[Hindsight when configured]
    API <-->|Text and MP3 audio| T[Sarvam when configured]
    UI --> B[Captions and browser speech fallback]
```

### From voice to answer

```mermaid
sequenceDiagram
    actor Person
    participant App as Zyon in the browser
    participant API as Zyon server
    participant Memory as Memory service
    participant Vision as AICredits
    participant Voice as Sarvam
    Person->>App: Voice command or typed question
    App->>App: Recognize intent and select the relevant source
    alt Recall without a current image
        App->>API: Ask where an item was last seen
        API->>Memory: Retrieve matching observations
        Memory-->>API: Earlier observations with timestamps
        API->>API: Form a dated answer or explain no match
    else Check an earlier note against a new image
        App->>API: Send the selected note or memory ID and photo
        API->>Vision: Compare prior text with current visual evidence
        Vision-->>API: Findings and uncertainty
    end
    API-->>App: Return the answer or comparison
    App-->>Person: Show readable text
    opt Speech requested
        alt Sarvam enabled and available
            App->>API: Request speech
            API->>Voice: Synthesize the answer
            Voice-->>API: MP3 stream
            API-->>App: Audio
            App-->>Person: Play reply
        else Browser voice selected or cloud unavailable
            App-->>Person: Use browser synthesis when supported
        end
    end
```

### Vision and live changes

The [vision service](server/services/visionService.ts) uses an AICredits multimodal model for scene analysis, visual questions, text reading and comparison. [Photo preparation](src/services/visionPhoto.ts) can compress large JPEGs for concise answers while preserving the original for detailed text reading. The [live camera engine](src/services/liveCameraEngine.ts) compares small grayscale thumbnails locally. When a sampled view is almost unchanged, it skips the model call. For changes, it sends a compressed frame and prior scene context, then filters spoken updates using the user’s announcement preferences.

### Speech and interruption

[Wake detection](src/services/wakeWordService.ts) and [live conversation](src/services/liveConversationEngine.ts) share microphone capture where supported. A [speech guard](src/services/voiceInputPolicy.ts) suspends wake detection when the assistant reads the wake phrase aloud. The [speech player](src/services/sarvamSpeech.ts) segments long answers, streams or buffers MP3 audio and cancels playback on interruption. A provider failure temporarily switches speech to the browser. Use **Repeat** to replay an interrupted segment.

The [sphere](src/components/ai/IntelligenceSphere.tsx) uses WebGL 2 with a Canvas fallback. It reads microphone levels only during active, unmuted listening. Playback events and available Sarvam output samples drive the speaking state.

### Persistent memory

The [API](server/models/schemas.ts) requires explicit consent before it accepts a new observation. With Hindsight configured, the [memory service](server/services/hindsightService.ts) first confirms the cloud write, then records the document ID and bank in SQLite. Recall merges local matches with Hindsight results. Edits update the local record. A failed or unverified remote deletion keeps its local entry available for retry.

Without Hindsight configuration, SQLite handles storage and search. Local records survive restarts when the app keeps the same data directory. If Hindsight is unreachable, Zyon reports the problem. A question with a photo can still receive a clearly labeled answer based on that photo alone.

## Run locally

Use **Node.js 24** and npm from the directory containing [package.json](package.json). Node provides the built-in SQLite module. On Windows, `npm.cmd` works when PowerShell blocks `npm.ps1`.

1. Install locked dependencies with `npm ci`.
2. For a new installation, copy [.env.example](.env.example) to `.env` if you want cloud features. Keep any existing configuration and database.
3. Start the combined web and API server with `npm run dev`. Open [Zyon on localhost](http://localhost:3000/) and check [API health](http://localhost:3000/api/health).
4. Check **Settings → Services** and **Settings → Voice**. Restart the server and reload the page after environment changes.

For a local production run, execute `npm run build`, set `NODE_ENV` to `production` and run `npm start` from the same directory. Vite preview alone serves only the frontend. Use localhost or HTTPS for camera and microphone access.

### Server environment

| Variable | Purpose |
| --- | --- |
| `AICREDITS_API_KEY` | Enables AI image analysis, text reading, comparison and model-assisted answers. |
| `AICREDITS_BASE_URL`, `AICREDITS_VISION_MODEL` | Optional overrides. The defaults are `https://api.aicredits.in/v1` and `qwen/qwen3-vl-30b-a3b-instruct`. |
| `HINDSIGHT_API_KEY`, `HINDSIGHT_BASE_URL` | Configure both for a Hindsight connection. |
| `HINDSIGHT_BANK_ID` | Overrides the saved bank selection. Preserve an existing bank ID when upgrading. |
| `SARVAM_API_KEY` | Enables server-side speech synthesis for allowed origins. |
| `SARVAM_TTS_MODEL`, `SARVAM_TTS_LANGUAGE`, `SARVAM_TTS_SPEAKER`, `SARVAM_TTS_PACE` | Defaults are `bulbul:v4-flash`, `en-IN`, `simran_en_customer` and `1.0`. Built-in Telugu voices use Bulbul v3. |
| `ZYON_PROTECTED_ORIGIN` | Leave unset for direct localhost use. The speech service checks the origin of browser requests. |
| `PORT`, `NODE_ENV` | Express defaults to port 3000. Production mode serves the compiled `dist/` frontend. |

Keep credentials in the server environment. Never prefix them with `VITE_` or commit `.env`, databases, recordings or personal photos.

## API reference

All paths are relative to `/api`. Use JSON for requests. [Routes](server/routes/api.ts) and [schemas](server/models/schemas.ts) define the complete contract. Image fields accept base64 or image data URLs. Use JPEG, PNG, WebP or GIF and keep uploads below 9 MB before encoding.

| Method and route | Inputs and result |
| --- | --- |
| `GET /health` | Reports storage, provider configuration and model. A configured key alone does not prove a successful upstream call. |
| `POST /vision/analyze` | `imageBase64`, optional `focusPrompt` and `saveToConversation`. Returns structured analysis. |
| `POST /vision/ask` | `question`, optional image, history and memory context. Returns an answer, source, references and any suggested observation. |
| `POST /vision/live-frame` | `imageBase64` and optional previous scene fields. Returns the latest frame analysis and change information. |
| `POST /memory/retain` | `description` and explicit `userConsent: true`. Returns the saved record and provider with HTTP 201. |
| `POST /memory/recall` | `query` and optional `limit` from 1 to 20. Returns a contextual answer and ranked matches. |
| `POST /memory/compare` | `currentImageBase64` plus `memoryId` or `previousObservation`. Optional `focusObject` narrows the comparison. |
| `GET /memory/history` | Lists observations with optional `search`, `category` and `source` filters. |
| `PATCH` or `DELETE /memory/:memoryId` | Edits the local record or removes the selected observation and checks any linked cloud deletion. |
| `GET` or `DELETE /conversation` | Reads recent messages or clears conversation history separately from saved memories. |
| `GET` or `PATCH /settings` | Reads preferences or validates and saves a partial update. |
| `POST /tts` | Same-origin request with `X-Zyon-Voice: 1`, `text` up to 1,200 characters and optional `language`, `speaker` and `pace`. Returns `audio/mpeg` on success. |

A local check that needs no image or external AI key asks Zyon to identify itself. It adds the exchange to conversation history.

```sh
curl -H 'Content-Type: application/json' -d '{"question":"Who are you?"}' http://localhost:3000/api/vision/ask
```

## Verification

```sh
npm test
npm run lint
npm run build
```

**186 tests passed, 0 failed, 0 skipped.** The original baseline was 165 tests. A clean install on Windows with Node.js 24 passed the [test suite](tests/), TypeScript verification and the Vite production build.

| Check | Observed result |
| --- | --- |
| Automated tests | Local HTTP routes, temporary SQLite databases and process restarts ran with Node’s test runner. Simulated recognition events, devices and provider responses covered wake variants, interruption, speech fallback, images, consent and deletion failures. |
| Browser walkthrough | The home screen was checked at 1920 × 1080, 1366 × 768, 768 × 1024, 390 × 844 and 360 × 800. A classroom photo uploaded successfully. A fictional observation saved with consent survived a refresh, appeared in search and produced a dated answer with a warning that the item might have moved. |
| AICredits | The live model read Room 204, identified classroom objects and compared the second photo with the earlier note. An initial comparison missed the gap between bag and desk. After clarifying the note and instructions, a repeat identified the gap and left identity uncertain. Results may vary. |
| Sarvam | A fresh request returned playable MP3 audio. Browser voice remains available when supported. |
| Hindsight | An authenticated read-only recall succeeded. The automated suite uses isolated data and simulated cloud responses for saves and deletions. |

Physical microphone and camera testing, independent screen reader testing and public deployment verification remain open.

## Privacy, safety and limits

- Image analysis sends images and relevant context to AICredits. Live mode sends sampled frames while active. The live-frame route does not save raw frames to the memory library.
- Hindsight receives approved notes and recall queries. Conversation history is stored separately and can include questions, replies and text from images. Clearing a conversation leaves saved observations intact.
- Sarvam receives the text being spoken, potentially including personal observations. Choose **Browser voice** to avoid sending that text to Sarvam. Browser recognition and system voices may use online services.
- Express listens on the local computer at `127.0.0.1`. The app has one SQLite database in `data/` and no per-user sign-in. All local sessions share those records. Keep it off public networks and stop the server before backing up the directory. Public hosting would require authentication, separate visitor storage and durable server-side persistence.
- Wake detection depends on browser support, permissions and a visible tab. Model responses can misread text, miss objects or confuse similar belongings. Use mobility aids and verify critical information independently.

## Future work

Priorities include testing with blind and low-vision users across more devices, improving recognition in noisy spaces and adding durable, authenticated synchronization of settings, history and memory indexes across devices.
