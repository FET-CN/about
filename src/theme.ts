export type Theme = 'light' | 'dark' | 'system'

const LIGHT = '#ffffff'
const DARK = '#0d0d0d'

function systemPrefersDark(): boolean {
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

/** 依据 ?theme= 参数（缺省/非法值 → 跟随系统）解析出实际主题 */
export function resolveTheme(param: string | null): 'light' | 'dark' {
  if (param === 'light' || param === 'dark') return param
  return systemPrefersDark() ? 'dark' : 'light'
}

/** 将解析后的主题写入 <html> 与 theme-color */
export function applyTheme(resolved: 'light' | 'dark'): void {
  const root = document.documentElement
  root.classList.toggle('dark', resolved === 'dark')
  root.style.colorScheme = resolved
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', resolved === 'dark' ? DARK : LIGHT)
}

/** 应用初始主题；未显式指定时监听系统主题变化 */
export function initTheme(): void {
  const param = new URLSearchParams(window.location.search).get('theme')
  applyTheme(resolveTheme(param))

  if (param !== 'light' && param !== 'dark') {
    window
      .matchMedia('(prefers-color-scheme: dark)')
      .addEventListener('change', (e) => applyTheme(e.matches ? 'dark' : 'light'))
  }
}
