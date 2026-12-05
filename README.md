# KHAN Chat

An installable chat app for many AI providers, using your own API keys. No server and no build step.

## Publish on GitHub Pages
1. Create a repository and upload everything in this folder to its root.
2. Go to **Settings → Pages → Source: Deploy from a branch**, pick `main` and `/ (root)`, then Save.
3. After a minute or two, open `https://YOUR-USERNAME.github.io/REPO-NAME/`.

## First visit
The app asks for a profile name and an optional picture. Both stay on your device. Tap your name in the sidebar to change them.

## Install
- **Android / desktop Chrome or Edge:** use "Install app" or the install icon in the address bar.
- **iPhone / iPad:** open in Safari, tap Share, then Add to Home Screen.

## Run locally
`python3 -m http.server 8000`, then open http://localhost:8000

## Privacy and security
- Chats, settings and keys stay in your browser (IndexedDB). Keys are not encrypted and are not part of exports.
- All sites under `YOUR-USERNAME.github.io` share browser storage. Only publish pages you trust there, or use a custom domain.
- Never commit an API key to this repository.
- Set a spending limit on each provider key.

## Provider notes
Some providers may block calls made directly from a browser. If one fails with a connection error, use it through
OpenRouter, or enter your own proxy address in Settings. A proxy sees your key, so only use one you control.

## Roadmap
- [x] Core: streaming chat, Markdown and code, model picker, history, edit and regenerate, export and import
- [ ] Multimodal: image and file uploads, image generation, voice
- [ ] Advanced: web search and tools, artifact preview, projects, memory, model comparison, cost counter
