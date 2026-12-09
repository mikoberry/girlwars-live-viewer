# Girl Wars Live Viewer

> [English](./README.md) · [中文](./README.zh-CN.md)

**[Live Demo → https://girlwars-live-viewer.pages.dev/](https://girlwars-live-viewer.pages.dev/)**

A lightweight browser-based viewer for Girl Wars Live2D and Spine assets. No backend needed — pick a character and start playing.

## What it does

- Browse characters and backgrounds in the sidebar; search by name or ID
- Play Live2D and Spine animations with adjustable model scale and playback controls
- Show a random dialogue line from the bottom bar
- Auto-composite layered Spine portraits from `_Back` / main / `_Front`, with a toggle
- Switch backgrounds, adjust the framing box, and set a custom background color
- Export WebM / MP4 videos with framing controls
- Drop local model files into the page for instant preview
- Switch between Chinese, English, and Japanese

## Tech stack

React 18 + Vite 5, PixiJS 6 + pixi-live2d-display for Live2D, vendored Spine WebGL runtime for Spine, mp4-muxer / WebCodecs for video export. Plain CSS, no UI framework.

## Run locally

```bash
npm install
npm run dev
```

The dev server starts at http://127.0.0.1:12131/. Local asset paths are configured through `.env` — see `.env.example` if one is provided, or ask the maintainer for the required variables.
