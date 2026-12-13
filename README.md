# flowecho.org

FlowEcho 在线主页，built on Astro。

## 本地开发

```sh
npm install
npm run dev        # http://localhost:4321
npm run build      # 输出到 dist/
```

## Crafting：本地内容管理

```sh
just dev           # 然后打开 http://localhost:4321/_crafting/
```

Crafting 是站点自带的 CMS 系统，具有如下功能：

- **编辑**：文章、独立页面、成员（含自定义字段和个人空间）、作品的改动自动保存，直接写进 `src/content/`、`src/data/` 里的文件；在编辑器里同时改同一个文件也没关系，Crafting 会发现冲突。
- **个人空间**：成员页上可选的一大段内容，文件是 `src/content/spaces/<GitHub 账号小写>.md`，和文章用同一个编辑器。
- **独立页面**：`src/content/pages/<网址>.md`，出现在 `/<网址>/`（例如 Security、Copying）；`blog`、`assets` 这类网站自己用的网址不能用。
- **资料库**：`public/assets/` 里的所有文件，能看到每个文件被哪些文章、页面、成员资料、作品或站点代码用到。改名或移动时可以顺带改掉内容里的引用（站点代码里的引用要自己改）；还在被用到的文件默认不让删。
- **审阅 → 发布**：审阅页列出和上次发布（git 的 HEAD）相比改了什么，可以逐字段看差异、撤销某个文件。发布就是一次 git 提交，只包含你选中的文件；有检查错误的文章、页面、个人空间，以及不符合规则的成员资料不能发布。
- **推送**：只有仓库配置了远端（`git remote`）时才能顺带推送；推送失败不影响已经完成的提交。
- 新文章和新页面默认是草稿（`draft: true`，正式构建里不出现），写好后取消草稿再发布。
- 删除和撤销的内容会先放进 `.crafting/trash/`，可以找回。

## 更新 GitHub 数据

成员的提交、PR、发布记录和项目的 star 数来自 GitHub，构建时读取 `src/data/github.json`。重新拉取：

```sh
GITHUB_TOKEN=$(gh auth token) npm run fetch:github
```

不带 token 也能跑，但 GitHub 匿名请求每小时只有 60 次。

## 加一个成员

在 `src/data/members.json` 的 `members` 里加一项，只有 `github` 是必填的：

```json
{
  "github": "GitHub 用户名",
  "username": "用户名，主页网址 /~用户名/（不填就用 GitHub 用户名）",
  "name": "昵称，显示在主页和署名上（什么字都行）",
  "avatar": "/assets/members/…/avatar.webp（可选，不填用 GitHub 头像）",
  "tagline": "一句话介绍",
  "facts": [{ "label": "身份", "value": "网页与品牌设计" }, { "label": "所在地", "value": "Amsterdam" }],
  "about": "一段自述",
  "stances": { "indent": "Tab" },
  "works": [{ "name": "作品名", "role": "分工", "detail": "一句说明", "repo": "owner/repo", "url": "https://…" }],
  "links": [{ "label": "个人站点", "url": "https://…" }],
  "pgpKey": "-----BEGIN PGP PUBLIC KEY BLOCK-----\n…",
  "sshKeys": ["ssh-ed25519 AAAA… 你@电脑"]
}
```

公钥会放在好记的地址上：PGP 公钥在 `/~用户名.asc`（同一把也在 `/~用户名.gpg`，和 GitHub 的写法一样），SSH 公钥在 `/~用户名.keys`。别人可以 `curl -sL flowecho.org/~用户名.asc | gpg --import`。成员页上会显示指纹。

改 GitHub 用户名请在 Crafting 的成员页里改：它会一起改个人空间的文件名和这位成员写的文章的 `author`。

`facts` 是成员自己定的资料字段（`label`、`value`，可选 `url`），按顺序显示在主页上，前两项也出现在主页第一屏。想在主页上放更长的内容，写在 `src/content/spaces/<GitHub 用户名小写>.md`，会作为单独一节“个人空间”显示（在 Crafting 的成员页里也能直接写）。

加完后运行一次 `npm run fetch:github`。`"_sample": true` 的成员会在页面上标“示例内容”，填好真实内容后删掉这一项。

## 写一篇博客

在 `src/content/blog/` 新建一个 `.md` 文件，文件名就是网址（`/blog/文件名/`）：

```md
---
title: "标题"
author: 作者的 GitHub 用户名
date: 2026-12-13
summary: "一两句摘要"
cover: 封面图地址（可选）
tags: [PyriteIDE]
---

正文。二级、三级标题会自动生成目录。
```

- `visibility`：`public`（默认，出现在博客列表、首页和作者主页）、`profile`（只出现在作者主页）、`unlisted`（哪里都不列出，只能凭网址访问，也不让搜索引擎收录）。
- `draft: true` 的文章只在本地开发时显示。
- 也可以写 `.mdx`，正文里直接用 `<Callout type="tip" title="…">` 和 `<Figure src alt caption />`，不用 import。
- 支持完整的 GitHub 风格 Markdown：表格、任务列表、删除线、脚注、`> [!NOTE]` 提示块；还有数学公式（`$…$`）、代码块文件名（```` ```py title="main.py" ````）、行高亮（`// [!code highlight]`）和增删行（`// [!code ++]`）。本地开发时打开 `/blog/markdown-guide/` 可以看到每种写法的效果。

### 链接预览

文章里的链接会显示预览：单独占一行的网址展开成卡片，正文里的链接悬停时弹出预览。预览数据需要先抓取一次（写完新文章后运行）：

```sh
GITHUB_TOKEN=$(gh auth token) npm run fetch:previews
```

支持 GitHub（仓库、PR、Issue、Release、用户）、X 的帖子和任意网页。没抓到数据的链接就是普通链接。

## 静态页面

安全说明、版权许可这类长期不变的页面放在 `src/content/pages/<网址>.md`，地址是 `/<网址>/`：

```md
---
title: 安全
description: 一句话说明
updated: 2026-12-13
footer: true   # 在页脚放链接
order: 1       # 页脚里的顺序
draft: false
---
```

`blog`、`assets` 这类已有的路径不能用作网址。

## 项目与素材

首页的项目在 `src/data/projects.json`，图片放在 `public/assets/`。给项目加截图：把图片放进去，再在对应项目里填 `"image": "文件名"`。
