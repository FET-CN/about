import { site } from './config/site'
import { links } from './config/links'
import { projects } from './config/projects'
import { SiteLogo } from './components/SiteLogo'
import { LinkCard } from './components/LinkCard'
import { ProjectCard } from './components/ProjectCard'

function App() {
  const year = new Date().getFullYear()

  return (
    <div className="relative flex min-h-dvh flex-col overflow-hidden">
      <main className="relative mx-auto my-auto grid w-full max-w-5xl gap-14 px-6 py-16 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] md:gap-20 md:px-10 md:py-24">
        <section className="flex flex-col gap-10">
          <div className="flex flex-col gap-3">
            <SiteLogo />
            <p className="font-mono text-xs tracking-wide text-zinc-500 dark:text-zinc-400">
              {site.slogan}
            </p>
          </div>

          <div className="flex flex-col gap-3">
            <h2 className="text-balance font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
              {site.linksTitle}
            </h2>
            <div className="flex flex-col gap-2">
              {links.map((link) => (
                <LinkCard key={link.id} link={link} />
              ))}
            </div>
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="text-balance font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
            {site.projectsTitle}
          </h2>
          <div className="flex flex-col gap-3">
            {projects.map((project) => (
              <ProjectCard key={project.id} project={project} />
            ))}
          </div>
        </section>
      </main>

      <footer className="relative mx-auto w-full max-w-5xl px-6 pb-10 md:px-10">
        <p className="text-sm text-zinc-500 dark:text-zinc-500">
          © {year} {site.name}. {site.copyright}
        </p>
      </footer>
    </div>
  )
}

export default App
