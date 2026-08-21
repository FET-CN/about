import type { SiteLink } from '../types'
import { Icon } from './Icon'

const cardClass =
  'group flex w-full items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-zinc-100 px-4 py-3 text-zinc-900 transition-colors hover:border-teal-500/40 hover:bg-white dark:border-white/5 dark:bg-[#161616] dark:text-zinc-100 dark:hover:bg-[#1c1c1c]'

export function LinkCard({ link }: { link: SiteLink }) {
  const external = link.href.startsWith('http')
  const anchorProps = external ? { target: '_blank', rel: 'noreferrer' } : {}

  return (
    <a href={link.href} {...anchorProps} className={cardClass}>
      <span className="text-sm font-medium">{link.name}</span>
      <Icon
        name={link.icon}
        className="shrink-0 text-zinc-400 transition-colors group-hover:text-teal-600 dark:text-zinc-500 dark:group-hover:text-teal-400"
      />
    </a>
  )
}
