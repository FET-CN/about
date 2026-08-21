import type { SiteLink } from '../types'

// ★ 可配置项：在此增删改链接，页面会自动渲染，无需改动组件。
// 新增一条即可：{ id: 'xxx', name: '名称', icon: '图标键', href: 'https://...' }
// 可用图标键：github / globe / mail / chat / heart / link（见 components/Icon.tsx）
export const links: SiteLink[] = [
  { id: 'github', name: 'GitHub', icon: 'github', href: 'https://github.com/FET-CN' },
  { id: 'website', name: 'flowecho.org', icon: 'globe', href: 'https://flowecho.org' },
]
