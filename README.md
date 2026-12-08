# Reading Companion

A local browser prototype for webcam-aware reading assistance. WebGazer runs in the browser; assistance requests are sent only to a local Ollama instance.

## Run

```bash
npm start
```

Open http://localhost:3000.

The default model is `qwen2.5:7b`. Override it if needed:

```bash
OLLAMA_MODEL=qwen2.5:3b npm start
```

## Privacy

The browser webcam stream is processed by WebGazer locally and is not uploaded by this app. The app sends only the selected passage and assistance mode to `http://127.0.0.1:11434`.

## Prototype Notes

- Webcam sensing is intentionally limited to coarse paragraph-region assistance.
- The app is usable without camera permission: select a paragraph manually.
- The reader includes a fixed sample passage for a stable technical demo.
