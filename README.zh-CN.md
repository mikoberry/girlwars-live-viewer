# Girl Wars Live Viewer

> [English](./README.md) · [中文](./README.zh-CN.md)

**[在线预览 → https://girlwars-live-viewer.pages.dev/](https://girlwars-live-viewer.pages.dev/)**

一个轻量级的浏览器端 Girl Wars Live2D / Spine 立绘查看器。无需后端，选中角色即可开始播放。

## 功能

- 侧边栏浏览角色与背景，支持按名字或 ID 搜索
- 播放 Live2D 与 Spine 动画，可调整模型大小和播放控制
- 底部栏随机显示角色台词
- Spine 人物立绘自动合并 `_Back` / 人物 / `_Front` 三层，可手动开关
- 切换背景、调整取景框、设置自定义背景色
- 带取景控制的 WebM / MP4 视频导出
- 拖入本地模型文件直接预览
- 中 / 英 / 日三语言界面

## 技术栈

React 18 + Vite 5；Live2D 用 PixiJS 6 + pixi-live2d-display，Spine 用内置 Spine WebGL runtime，视频导出用 mp4-muxer / WebCodecs。原生 CSS，无 UI 框架。

## 本地运行

```bash
npm install
npm run dev
```

开发服务器启动在 http://127.0.0.1:12131/。本地资源目录通过 `.env` 配置——如项目提供了 `.env.example` 请参考，或向维护者询问所需变量。
