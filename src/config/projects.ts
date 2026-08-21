import type { Project } from '../types'

// ★ 可配置项：在此增删改项目，页面会自动渲染，无需改动组件
// icon/cover 填本地路径（如 /logo-tile.png）或外链；accent 填十六进制强调色（如 #2dd4bf）
export const projects: Project[] = [
  {
    id: 'pyrite-ide',
    name: 'PyriteIDE',
    tagline: '跨平台 MicroPython IDE',
    icon: '/pyrite-ide-icon.webp',
    iconOwnBackground: true,
    href: 'https://github.com/pyrite-project/pyrite-ide',
  },
  {
    id: 'meowpy',
    name: 'MeowPy',
    tagline: 'MicroPython 技术讨论区',
    icon: '/meowpy-light.svg',
    iconDark: '/meowpy-dark.svg',
    href: 'https://meow.flowecho.org/',
  },
  {
    id: 'pyrite-sdk',
    name: 'PyriteSDK',
    tagline: '用 Python 为 PyriteIDE 编写扩展',
    icon: '/pyrite-logo.svg',
    iconInvert: true,
    badge: 'pencil',
    href: 'https://github.com/pyrite-project/pyrite-sdk',
    accent: '#ed5126',
  },
  {
    id: 'pyrite-cli',
    name: 'PyriteCLI',
    tagline: '专注于 MicroPython 开发板的命令行工具',
    icon: '/pyrite-logo.svg',
    iconInvert: true,
    badge: 'terminal',
    href: 'https://github.com/pyrite-project/pyrite-cli',
    accent: '#ed5126',
  },
  {
    id: 'mpython3-ide-enhanced',
    name: 'mPython3 IDE Enhanced',
    tagline: '为 mPython3 IDE 实现 Agent 集成与若干优化',
    href: 'https://github.com/FET-CN/mPython3-IDE-Enhanced',
    accent: '#10b981',
  },
]
