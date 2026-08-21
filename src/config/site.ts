import type { SiteConfig } from '../types'

export const site: SiteConfig = {
  name: 'FlowEcho Team',
  slogan: 'Crashing Tide, Echoing Surge.',
  // logo 须为单色透明底图形：SiteLogo 用 CSS mask 将其染成随主题变化的文字色。
  // 若换成彩色图片标志，需把 SiteLogo 里的 mask 渲染改回 <img>。
  logo: '/logo-bar.webp',
  linksTitle: 'Links',
  projectsTitle: 'Projects',
  copyright: 'All Rights Reserved.',
}
