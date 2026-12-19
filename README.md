<div align="center">

![SilkloraAI Banner](docs/banner.png)

**English** | [Русский](README.ru.md)

</div>

# SilkloraAI

A local-first mobile roleplay client for Android (and modern web browsers), paired with an optional standalone desktop inference server (**SilkloraAI Local AI Hub**) for running local GGUF text, vision, and scene image models over Wi-Fi.

SilkloraAI supports:
- **Local PC Server:** Built-in **SilkloraAI Local AI Hub** (`server/`) with automated setup, `llama-server` (CUDA / Vulkan / CPU), LAN key protection, and QR code pairing, plus Ollama, LM Studio, KoboldCpp, vLLM, or any OpenAI-compatible endpoint.
- **Cloud APIs:** OpenRouter, Google Gemini / Imagen, OpenAI, Groq, Together AI, Mistral, DeepSeek, and custom OpenAI-compatible APIs.

---

## Screenshots

| Connection & Per-Feature Routing | Models & Samplers |
| :---: | :---: |
| ![Connection and Per-Feature Routing](docs/screenshots/settings-routing.png) | ![Models and Samplers](docs/screenshots/settings-models.png) |

---

## Quick Start (v2.1.3)

### 1. Android App (`silklora-ai.apk`)
1. Download `silklora-ai.apk` from [Releases](../../releases).
2. Install the APK on your Android device (versionCode 24; installs cleanly over older releases).
3. Open **Settings -> Connection & routing** to either add a Cloud API key or scan the QR code from your local PC server.

### 2. Local PC Server (`server.zip`)
1. Download `server.zip` from [Releases](../../releases) (or use the `server/` folder from this repository) and extract it on your PC.
2. Run `start-server.bat` (Windows) or `./start-server.sh` (Linux / macOS).
3. On first launch, the launcher installs Python 3.12 (if missing), required packages, the primary `llama-server` engine matched to your GPU/CPU (NVIDIA CUDA, AMD/Intel Vulkan, or CPU), `stable-diffusion.cpp` (`sd-server`/`sd-cli`) for scene images, and (on NVIDIA CUDA GPUs with 6 GB+ VRAM) the LoRA trainer environment.
4. Open the dashboard at `http://localhost:8080`, download a GGUF model in **Models**, load it, and scan the QR code from the phone app.

For detailed server options, environment flags, and troubleshooting, see [`server/README.md`](server/README.md).

---

## Complete Feature Guide

### 1. Characters, Groups, Relationships & Emotions
- **Character Cards:** Create characters manually, generate them with AI, or import/export **SillyTavern V1/V2** cards (PNG and JSON).
- **Folders & Organization:** Group characters into custom folders, search/filter lists, and manage cards with consistent in-app confirmation dialogs.
- **Group Chats:** Create multi-character scenes with per-member participation and turn control.
- **7-Stage Relationship Scale:** Customizable affinity/relationship progression updated automatically after replies (when memory/affinity extraction is enabled).
- **Emotions & Sprites:** Attach static avatars plus emotion sprites rendered below messages with validated emotion tags.
- **Personas:** Configure player personas and switch active persona per chat.

### 2. Lorebooks (World Info)
- **Dedicated Lorebooks Tab:** Create, edit, search, and import/export **SillyTavern-compatible JSON** lorebooks.
- **Keyword Triggering:** Define primary/secondary keys, insertion order, priority, and token budgets.
- **Automatic Context Injection:** Attach lorebooks to individual characters, groups, or globally; active entries are injected dynamically into the prompt when keywords match recent messages.

### 3. Roleplay Chat, Slash Commands & Memory
- **Slash Command Menu:** Type `/` in the message box for quick actions:
  - `/scene` — Generate an image of the current scene based on live `SceneState`.
  - `/state` — Open the interactive **Scene State Tracker** modal to inspect or edit location, time, lighting, outfits, positions, and visual anchor.
  - `/wand` — Reply Assist (ghostwriter) suggesting your persona's next reply.
  - `/continue` — Continue the character's previous message seamlessly.
  - `/summary` — Trigger a rolling summary recap of long chats.
  - `/action` — Insert or guide a narrative action.
  - `/memory` — Inspect and manage extracted memory facts.
  - `/reset` — Reset scene state or start fresh.
- **Context Usage Indicator:** Live token/context budget meter inside the chat header showing how much of the model's context window is used.
- **Thoughts, Style & Directives:** Recency-anchored prompt instructions ensure character `<thought>` blocks, narrative text style, chat directives, and strict **response language lock (RU/EN)** stay honored even in long chats.
- **Anti-Repetition & Reply Guard:** Streaming `replyGuard` prevents meta-leaks and runaway loops, paired with tuned `roleplay` sampler penalties to reduce repeated phrases on smaller models.
- **Knowledge Memory Graph:** Automatic fact extraction with pruning, rollback, and token-budgeted context compression.
- **Local-First Storage:** Everything (characters, personas, chats, lorebooks, scene states, memories) is stored privately on your device in IndexedDB.

### 4. Scene Image Generation & AI Autopilot
- **Persistent Scene State (`SceneState`):** Tracks location, lighting, outfits, positions, and visual anchors across camera angles.
- **Front-Loaded Action Rendering:** Emphasizes the immediate latest moment and concrete hand/object actions from the chat text so small gestures and props render clearly.
- **Local PC Scene Engine (`sd-server` / `sd-cli`):** Built-in `stable-diffusion.cpp` integration with sampler validation/normalization, companion bundles (`VAE`/`CLIP`/`T5`), and real CLI error reporting.
- **AI-Managed Image Generation (Autopilot):** Toggle in **Settings -> Models & samplers -> Scene Image Generation**. When enabled, manual dropdowns are replaced by a streamlined interface where the AI checks your PC hardware and free disk space (preserving a 5 GB safety buffer), searches Hugging Face, downloads models/companions, sets up `sd-server` or the LoRA trainer, and prepares character LoRAs from 1-4 reference photos.
  - **Confirm Heavy Actions:** Enabled by default so downloads over 1 GB, engine/trainer installs, LoRA training, and deletions ask for confirmation first.
  - **Persistent AI Hub Console:** Keeps conversation history across sessions with a dedicated clear button.
  - **Pre-Flight Check for `/scene`:** Verifies hub readiness before generating a scene image and repairs missing files automatically.
- **Cloud Image Generation:** Dedicated adapters for Google Gemini, Imagen, OpenRouter, and OpenAI image models, with a **dedicated API key selector** in Settings.

### 5. Per-Feature AI Routing
- Configure **Cloud API** vs **Local PC** independently for every task in **Settings -> Connection & routing**:
  - Roleplay replies
  - Reply Assist (`/wand`)
  - Memory and affinity extraction
  - Summaries
  - Character and group generators
  - Scene prompt assistant (with visible provider & model label)
  - Image/vision analysis
  - Scene image generation
- **Bulk Switch:** Toggle every feature at once with **All Cloud** / **All Local** buttons.

### 6. Appearance, Typography & Global Controls
- **Zero-Neon Matte & OLED Themes:** Pure `#000000` OLED and Pixel Monochrome default design with no distracting gradients or system-gray popups.
- **4 Global Fonts:** Includes a full-Cyrillic & Latin pixel font plus readable sans/mono/serif options.
- **Global Corner Radius:** Controls `--ui-radius` and `--ui-control-radius` uniformly across cards, inputs, buttons, modals, and lorebooks.
- **Custom In-App Dialogs:** All confirmations and alerts use themed `AppDialog` modals instead of browser-native dialogs.
- **Bilingual UI:** Complete English and Russian localization.

### 7. Backups, Storage & Updates
- **Streaming `.zip` Backups:** Export/import full workspace backups with optional secret stripping (API keys excluded when desired).
- **WebP Scene Compression & Storage Cleanup:** Automatic/manual image optimization and storage usage breakdown.
- **GitHub Update Checker:** Check for new releases directly from **Settings -> System & updates** (mobile and desktop responsive layout).

### 8. SilkloraAI Local AI Hub (`server/`)
- **Multi-Backend Inference:** Primary `llama-server` (NVIDIA CUDA, AMD Radeon / Intel Arc via Vulkan, CPU) with `llama-cpp-python` fallback.
- **UTF-8 SSE Streaming:** Explicit UTF-8 stream decoding prevents mojibake on Cyrillic and multilingual models.
- **Vision Pairing (`mmproj`):** Automatic companion download and pairing for multimodal GGUF models.
- **Hardware-Aware Hugging Face Search & AI Model Finder:** Filters models by your VRAM/RAM and offers 1-click optimal quantization bundles.
- **LAN Access Protection (Enabled by Default):** Protects `/v1/*` endpoints on your Wi-Fi network with a 12-character key (`XXXX-XXXX-XXXX`). Scanning the dashboard QR code fills both URL and key automatically.
- **Remote Image Admin API (`/v1/images/admin/*`):** Powers the mobile AI Image Autopilot; gated by both LAN protection and an explicit switch on the PC dashboard **System** tab.

---

## Local Development & Building

### Requirements
- Node.js 18+
- JDK 17
- Android SDK (platform `android-34`, build-tools `34.0.0`)
- Python 3.10-3.13 (optional; for server unit tests)

### Run Web App & Tests
```bash
npm install
npm test
npm run dev
```

### Run Server Tests
```bash
python -m unittest discover -s server/tests -p 'test_*.py'
```

### Build Android APK
```bash
./build-apk.sh
```

---

## Authors

- **[Liedety](https://github.com/Liedety)** — project creator, concept, design & testing
- **Gemini** (Google DeepMind / Antigravity) — code architecture & development

---

## License

[MIT](LICENSE) © 2026 Liedety
