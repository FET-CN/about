import type { Project } from '../types'

const cardClass =
  'group flex w-full items-center gap-4 rounded-xl border border-zinc-200 bg-zinc-100 p-4 transition-colors hover:border-teal-500/40 hover:bg-white dark:border-white/5 dark:bg-[#161616] dark:hover:bg-[#1c1c1c]'

export function ProjectCard({ project }: { project: Project }) {
  const body = (
    <>
      {project.icon && (
        <span
          className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-zinc-200/70 dark:bg-white/5"
          style={project.accent ? { backgroundColor: `${project.accent}1a` } : undefined}
        >
          <img
            src={project.icon}
            alt=""
            width={28}
            height={28}
            loading="lazy"
            className="h-7 w-7 object-contain"
          />
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-display text-base font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          {project.name}
        </span>
        <span className="text-pretty text-sm text-zinc-600 dark:text-zinc-400">
          {project.tagline}
        </span>
      </span>
      {project.href && (
        <svg
          viewBox="0 0 24 24"
          width="18"
          height="18"
          aria-hidden="true"
          className="shrink-0 text-zinc-400 transition-colors group-hover:text-teal-600 dark:text-zinc-500 dark:group-hover:text-teal-400"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M7 17 17 7M9 7h8v8" />
        </svg>
      )}
    </>
  )

  if (project.href) {
    const external = project.href.startsWith('http')
    const anchorProps = external ? { target: '_blank', rel: 'noreferrer' } : {}
    return (
      <a href={project.href} {...anchorProps} className={cardClass}>
        {body}
      </a>
    )
  }

  return <div className={cardClass}>{body}</div>
}
