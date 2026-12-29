# bikinpakeai

A workspace for taking a software project from Planning through Deploy. New projects start blank by default. Choose **Klinik Gigi** on the creation page to explore the optional sample project.

## Modes (what runs where)

- **Manual (default):** project state lives in the browser (IndexedDB + localStorage cache); no backend, database, account, or key. Planning/Tasks can be done fully manually; simulated surfaces are labeled Simulated.
- **Local bridge (optional, operator-run):** `bun bridge/bridge.ts --repo <path>` pairs the workspace to one local repo, read-only by default. Handoff write, verification runner, GitHub/Vercel read-only observation, and the spec assistant (bridge/server key custody, no add-key UI) are separate operator-authorized capabilities, off by default — see `docs/LOCAL-BRIDGE.md`.
- **MCP (optional, trusted-local):** `bun mcp/server.ts` exposes status/routing/advisory-confirmation/handoff/result/evidence to your own harness+model (BYO); it never dispatches, spends, or deploys — see `docs/MCP.md`.
- **CLI (optional, local, read-only):** `bun cli/cli.ts status|task next|validate [path]` reads a local handoff/result/project-snapshot file (or a directory holding the transport files) with no account, server, network, or token; it never writes. Evidence labels stay honest: a result file is Agent reported, never locally verified by reading it.
- **Routing (policy + gate, not a live generation call):** the Plan→Tasks route resolver/labels exist (operator primary model, labeled fallback) but generation is **not wired** — task generation today is the local deterministic breakdown below, and manual planning is the default. Design→Testing execution is by your own harness/model; the app only gates handoff copy/download/write behind explicit in-app confirmation and never dispatches itself. See `docs/ROUTING.md`.

Real-provider enablement and external (G8) validation are open gates, not shipped claims.

After the MVP, trace the six working stages against their stored data and review the schema before deciding whether to redesign it.

## Run locally

With a local Docker Engine and the Compose plugin:

```sh
docker compose up --build --wait dev
```

Open [http://localhost:5173](http://localhost:5173). The Vite server watches `src/`, `public/` and the mounted frontend configuration. These mounts are read-only in the container; edit on the host. Rebuild after changing `package.json` or `bun.lock`. No host Bun, Node, database, or credentials are required.

Use the **same browser profile, scheme, hostname and port** as before to see existing projects. `localhost` and `127.0.0.1` are different origins, as are ports 5173 and 4173. Switching origins does not migrate or erase projects. Shared preview URLs also point to the origin that generated them.

### Check and serve the packaged build

```sh
./scripts/verify.sh
docker compose --profile packaged up --build --wait web
```

The first command requires a POSIX shell, curl and a local Docker socket. It uses a unique Compose project and an ephemeral loopback port, runs the TypeScript and Bun regression tests, builds the site and verifies the actual HTTP responses for the app, favicon and a missing asset. It checks the serving process is non-root and removes its own containers, network and image tags afterward. It is not a browser test or a deployment.

The second command serves the static build at [http://localhost:4173](http://localhost:4173), read-only and without `node_modules` or application source files. `DEV_PORT` and `WEB_PORT` can override the local ports; optional settings are in `env.template`. Use `docker compose --profile packaged down` to stop the local services. There are no database volumes. The first build needs access to Docker Hub and the npm registry.

### Native alternative

Use Bun 1.5.0 (the version pinned in Docker) for this dependency baseline:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run --bun check
bun run --bun dev
```

`bun.lock` is the Docker build input. `package-lock.json` is retained but currently out of sync with `package.json` (missing `@fontsource-variable/dm-sans`, `@fontsource/instrument-serif`, and `playwright-core`), so `npm ci` does not work until the lockfile is regenerated. Fonts are bundled from the Fontsource packages imported in `src/main.tsx`.

## Local CLI

```sh
bun cli/cli.ts status .            # stage + evidence summary (directory or file)
bun cli/cli.ts task next .         # next unfinished task, priority order
bun cli/cli.ts task next . --json --limit 3
bun cli/cli.ts validate bikinpakeai-handoff.v3.json bikinpakeai-result.v3.json
```

`[path]` defaults to the current directory; a directory is read for
`bikinpakeai-handoff.v3.json` / `bikinpakeai-result.v3.json` (legacy v1
only when v3 is absent), and an explicit path may also be a project
snapshot export. Symlinks are refused, reads are size-capped, and
nothing is written. Status counts skipped tasks separately from done.
Handoff/result pairs predating approved-intent binding remain readable
as individual files but are not valid current pairs. Exit codes: 0 ok,
1 validation failed, 2 usage or unreadable input. The package `bin` entry
points at the same file for local linking; it is not published to npm.

## Explore the prototype

- On a fresh browser, create a project from the start page. From an open project, choose **Switch project → Create project**. Select **Blank project** for an empty workspace or **Klinik Gigi** for the sample.
- Follow the six-stage workflow: Planning, Tasks, Design, Development, Testing, and Deploy.
- Explore Planning as a mind map, product document, or detailed plan. All three views share the same data. Select a requirement or add one from a branch to open its contextual editor without leaving the plan.
- Collapse branches, pan and zoom the canvas, or use the detailed plan to review requirements, user flows, and diagrams.
- Generate tasks from your current plan, then review the Kanban board before approving the handoff to Design.
- Drag tasks between columns, use the move menu, or switch to List view. Search, filter, edit priorities, assign owners, and add acceptance checks.
- A saved plan change invalidates the dependent stage approvals. In Tasks, sync the plan to add new work and identify affected tasks without replacing edits or statuses. Review changed links before approving the board again; when a source is removed, you can keep its task as standalone work. Previous releases stay in history.
- Select any of the eight clinic screens, try a device size, or expand the preview.
- Complete the appointment form to see its confirmation and patient dashboard state.
- Add screens, change project colors and typography, or create a design branch.
- Try a design request such as "Use a blue palette". Other feedback is saved in Review notes.
- Select Share to create a self-contained design snapshot. Shared links include the screen definitions and styles, not chat messages or appointment data.
- Create a project via chat Q&A onboarding: five structured questions (what, for whom, core features, platform/stack, constraints) generate a deterministic local draft Planning spec + starter tasks — no AI/provider call or API key. The draft is editable before saving, cancel saves nothing, and saving always creates a new project (it never overwrites an existing/approved spec).
- Arena benchmark kit (`docs/arena/`): a local blind model/harness comparison protocol (identical PRD/prompt, same harness per entry, five-rubric evidence-labeled report) for content and distribution. It runs no model and needs no API key; the bundled dry-run report is labeled Simulated and claims no result.
- Open `?view=examples` for three public read-only example projects (Planning through Deploy, honest evidence labels, no login). Each example can be shared as a snapshot link (`?view=share#…`) or copied into your own browser workspace as a new local project; the example source cannot be edited from the link.

Project edits, plan changes, and task boards are stored in the browser. Task generation is a local, deterministic breakdown of your plan, not an external AI service. Agent replies, implementation progress, test results, and releases are also local prototype interactions. The app does not authenticate real patients or deploy to a hosting provider. Use sample data only.

The application entry point is `src/App.tsx`. Workspace components are in `src/components/`, and responsive styles are in `src/styles/`.
