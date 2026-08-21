export interface SiteLink {
  id: string
  name: string
  /** 图标键，见 components/Icon.tsx */
  icon: string
  /** 跳转地址 */
  href: string
}

export interface Project {
  id: string
  name: string
  tagline: string
  /** 图标 URL（本地路径如 /logo.svg，或外链） */
  icon?: string
  /** 封面/背景图 URL */
  cover?: string
  /** 点击跳转地址 */
  href?: string
  /** 可选强调色（十六进制，用于图标底色） */
  accent?: string
}

export interface SiteConfig {
  name: string
  slogan: string
  logo: string
  linksTitle: string
  projectsTitle: string
  copyright: string
}
