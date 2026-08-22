import type { Project } from '../types'
import { Icon } from './Icon'

const cardClass =
  'group relative flex w-full items-center gap-4 rounded-xl bg-white p-4 ring-1 ring-black/5 transition-all hover:ring-black/10 dark:bg-zinc-900 dark:ring-white/5 dark:hover:bg-zinc-850'

export function ProjectCard({ project }: { project: Project }) {
  const body = (
    <>
      {project.icon && (
        <span
          className={`relative flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg ${project.iconOwnBackground ? 'bg-white' : 'bg-zinc-100 dark:bg-white/5'}`}
          style={
            project.accent
              ? {
                  backgroundColor: project.accent,
                }
              : undefined
          }
        >
          {project.icon.startsWith('http') || project.icon.startsWith('/') ? (
            <>
              <img
                src={project.icon}
                alt=""
                width={28}
                height={28}
                loading="lazy"
                className={`${project.iconOwnBackground ? 'h-16 w-16 shrink-0' : 'h-7 w-7'} object-contain${project.iconInvert ? ' brightness-0 invert' : ''} dark:hidden`}
              />
              {project.iconDark && (
                <img
                  src={project.iconDark}
                  alt=""
                  width={28}
                  height={28}
                  loading="lazy"
                  className="hidden h-7 w-7 object-contain dark:block"
                />
              )}
              {!project.iconDark && (
                <img
                  src={project.icon}
                  alt=""
                  width={28}
                  height={28}
                  loading="lazy"
                  className={`hidden ${project.iconOwnBackground ? 'h-16 w-16 shrink-0' : 'h-7 w-7'} object-contain${project.iconInvert ? ' brightness-0 invert' : ''} dark:block`}
                />
              )}
            </>
          ) : (
            <Icon name={project.icon} className="h-5 w-5" />
          )}
          {project.badge && (
            <span
              className="absolute bottom-0 right-0 flex h-4 w-4 items-center justify-center rounded-sm"
              style={project.accent ? { backgroundColor: project.accent } : undefined}
            >
              <Icon name={project.badge} className="h-2.5 w-2.5 text-white" />
            </span>
          )}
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
