# SilkloraAI Local AI Hub

Local inference server for the SilkloraAI phone app. It runs language and vision models (GGUF) on your computer and serves them to the phone over Wi-Fi.

## Start

The launcher does the whole setup itself. You only need to run one file:

- **Windows:** `start-server.bat`
- **Linux and macOS:** `./start-server.sh`

On the first run it:

1. Finds Python 3.10 to 3.13. If none is found, it downloads Python 3.12 with the small `uv` tool into `python_runtime\` (about 30 MB, one time). Linux and macOS do the same without the `uv` tool being installed by hand.
2. Creates a private environment in `venv\` and installs all packages (including `Pillow`) into it.
3. Installs the primary inference engine (`llama-server` binaries from `ggml-org/llama.cpp`, with `llama-cpp-python` as fallback), supporting NVIDIA CUDA, AMD Radeon / Intel Arc GPUs via Vulkan, and CPU, plus the persistent scene image engine (`stable-diffusion.cpp` `sd-server` and `sd-cli` into `bin\sdcpp\`), and on NVIDIA CUDA GPUs with 6 GB+ VRAM a dedicated `venv_trainer\` environment for local LoRA training.
4. Opens the network port (8080 and up) for the phone in the Windows firewall (one administrator prompt).
5. Starts the server and opens the dashboard at `http://localhost:8080`.

Later runs skip what is already installed and start in a few seconds.

Options:

- `start-server.bat install` installs everything and exits without starting the server. Use it to prepare the computer in advance.
- `start-server.bat --repair` runs the engine selection again from the start: it tries the newest GPU builds first and checks each one. Use it after a model fails to load with an engine error.
- `--no-browser` does not open the dashboard automatically.

The launcher needs internet access once for the setup (Python, packages, engine). Later starts work without it.

If your PC has an AMD or Intel discrete GPU, `llama-server` uses **Vulkan** automatically. Integrated GPUs default to CPU to protect shared system memory; you can opt in via the **Allow integrated GPU (experimental)** switch on the System tab.

If the computer has an NVIDIA graphics card but the engine runs on the processor, the server tries the GPU builds on its next start by itself. The System tab shows the active inference backend (`llama-server` or `llama-cpp-python`), detected devices, and diagnostic logs. A driver update or `--repair` starts the probe again.

## Vision models (photos in chat)

An image-capable model needs two files: the model and its projector (`mmproj`). The dashboard downloads them together and pairs them automatically. Load the model from the Models tab, choose "With images". Without a projector the server answers photos with the error `vision_unavailable` instead of ignoring them.

## Using the dashboard

- **Home**: active text LLM and scene image model selectors, GPU status, QR code for the phone, quick chat test.
- **Models**: curated recommendations for your GPU, 1-click Hugging Face search bundles (automatically pairing `mmproj` or `VAE/CLIP/T5` companions), scene image bundles, and LoRA manager.
- **AI Model Finder**: hardware-aware model recommendations (works out of the box, via your local LLM, or via Cloud API) with 1-click download cards.
- **System**: 3 plain-language controls up front (auto-load last model, scene image speed/quality, external image engine URL) plus collapsible expert parameters and diagnostic logs.

Connecting the phone: put the phone on the same Wi-Fi, open the app, Settings, Local AI, Scan QR.

## LAN access protection (401 troubleshooting)

LAN protection is **enabled by default** (`data/auth.json`). While the local dashboard (`/` and `/api/*`) and loopback (`127.0.0.1`) requests never require a key, phone requests to `/v1/*` on your local Wi-Fi network must present the 12-character access key (`XXXX-XXXX-XXXX`).

- Scanning the dashboard QR code fills both the server URL and access key automatically (`http://IP:PORT/v1?key=...`).
- You can also enter or paste the 12-character key manually in the app under Settings -> Connection -> Access Key, or copy/reset/toggle protection from the Phone Connection card on the Home tab.
- Resetting the key invalidates all previously issued keys; re-scan the new QR code on your phone if you see an HTTP 401 error.

## Models are chosen by your hardware

No model names are built in. The server measures video memory, RAM and CPU, then queries Hugging Face live and shows models whose size fits, grouped as best balance, lighter and faster, or larger and slower. For every repository it picks the quantization that fits your memory. Models whose architecture the installed engine cannot run are filtered out. One click downloads and starts a model, together with its image projector when it has one.

You can also search by name, paste a Hugging Face link, or copy any `.gguf` file into `models/`.

## Context length and long chats

- The server reads the model header and plans memory itself: context length (up to 32k by default), how many layers go to the graphics card, and a compressed context cache when it is safe. Override these in System if needed.
- The server reports the loaded context and a recommended prompt size at `/v1/models`. The app fits its prompt to that budget: newest messages word for word, older ones in a rolling summary, with no uncovered gap in between.
- As a safety net the server counts real tokens for every request. If a request is still too long it trims the oldest turns and keeps a short digest of them, so a chat never fails with a context error.

## Folder layout

```
start-server.bat / start-server.sh   single launchers
bootstrap.py                         setup and start
server.py                            entry point
hub/                                 server code
web/                                 dashboard
models/                              GGUF files
data/                                settings and logs
tests/                               unit tests (python -m unittest discover -s tests)
```

## API

OpenAI-compatible: `POST /v1/chat/completions` (streaming and images), `GET /v1/models`, `GET /v1/health`. Management endpoints under `/api/` and the dashboard are available only on the computer running the server.

## Updating

Extract the new files over the old folder. `models/`, `data/` and the Python runtime are kept.
