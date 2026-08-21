import { site } from '../config/site'

export function SiteLogo() {
  return (
    <div className="flex items-center gap-3">
      {/* 品牌标志为单色白色图形，用 mask 染成随主题变化的文字色（浅色 zinc-900 / 深色 zinc-100） */}
      <div
        aria-hidden
        className="h-11 w-11 shrink-0 bg-zinc-900 dark:bg-zinc-100"
        style={{
          WebkitMask: `url(${site.logo}) center / contain no-repeat`,
          mask: `url(${site.logo}) center / contain no-repeat`,
        }}
      />
      <span className="font-display text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
        {site.name}
      </span>
    </div>
  )
}
