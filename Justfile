# FlowEcho site tasks. Run `just` to list them. (Install just: brew install just)

# List the recipes
default:
    @just --list

# Install dependencies
install:
    npm install

# Dev server with hot reload: http://localhost:4321 (Crafting at /_crafting/)
dev:
    npm run dev

# Crafting, the local CMS, runs inside the dev server: http://localhost:4321/_crafting/
crafting:
    @echo "Crafting: http://localhost:4321/_crafting/"
    npm run dev

# Production build into dist/
build:
    npm run build

# Serve the production build locally (closest to what visitors get)
preview: build
    npm run preview

# Refresh GitHub data (members' activity, stars, releases); uses your gh login when available
github:
    GITHUB_TOKEN="${GITHUB_TOKEN:-$(gh auth token 2>/dev/null)}" npm run fetch:github

# Fetch link previews for external links in posts; pass --refresh to re-fetch everything
previews *args:
    npm run fetch:previews -- {{args}}

# Everything a release needs: fresh data, previews, then a production build
release: github previews build
