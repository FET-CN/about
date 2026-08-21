import type { Project } from '../types'

// ★ 可配置项：在此增删改项目，页面会自动渲染，无需改动组件。
// icon/cover 填本地路径（如 /logo-tile.png）或外链；accent 填十六进制强调色（如 #2dd4bf）。
export const projects: Project[] = [
  {
    id: 'example-1',
    name: '示例项目',
    tagline: '项目一句话描述，替换成真实内容。',
    icon: '/logo-tile.png',
    href: 'https://github.com/FET-CN',
  },
  {
    id: 'example-2',
    name: 'Example Project',
    tagline: 'A short tagline describing what this project does.',
  },
]
