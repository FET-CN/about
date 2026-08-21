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
  /** 图标 URL（本地路径如 /logo.svg，或外链）或图标名称 */
  icon?: string
  /** 图标自身已包含背景时，移除外层图标底色 */
  iconOwnBackground?: boolean
  /** 是否将单色图片图标反相为白色 */
  iconInvert?: boolean
  /** 深色模式图标 URL */
  iconDark?: string
  /** 右下角标记图标名称（仅用于显示在主图标右下角的小图标） */
  badge?: string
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
