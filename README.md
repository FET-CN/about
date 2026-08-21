# FET-CN · About

FlowEcho Team 的主页，视觉风格参照 cocotais.cn 的暗色双栏主页，使用 **React + Vite + Tailwind CSS v4** 构建，部署在 Cloudflare Pages（自定义域名 `flowecho.org`）。

## 快速开始

```bash
bun install
bun run dev      # 本地开发
bun run build    # 构建到 dist/
bun run preview  # 预览构建产物
```

## 可配置项

页面内容全部从配置读取，增删改条目无需改动组件：

- 站点信息：`src/config/site.ts`（名称 / slogan / logo / 标题 / 版权）
- 链接列表：`src/config/links.ts`
- 项目列表：`src/config/projects.ts`

字段说明见 `src/types.ts`。

## 主题

- 默认跟随系统 `prefers-color-scheme`，深浅色双主题。
- 通过 URL 参数强制切换：`?theme=dark` / `?theme=light` / `?theme=system`。

## 部署

```bash
bun run build
bunx wrangler pages deploy dist --project-name <name>
```
