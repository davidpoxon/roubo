# Roubo Transparency Disclosures

## Architecture and security

Roubo is open-source software that runs entirely on the developer's local machine. There is no Roubo-operated backend, database, log sink, telemetry pipeline, or hosted inference service. The update feed and the plugin catalog are static public files that GitHub Pages serves (see [Update hosts](#update-hosts) and [Plugin hosts](#plugin-hosts)). The "Roubo for Github" OAuth App exists only so the local app can call the GitHub API on the user's behalf.

- The OAuth token is stored in the credential store of the operating system (the Keychain on macOS, the Secret Service on Linux), and a disconnect in Roubo deletes it there. An early version kept it in `~/.roubo/auth.json`; a later version moves it and deletes that file.
- All GitHub API traffic goes from the user's machine to `api.github.com` over HTTPS, with no server of the Roubo project in between. When the environment of Roubo names a proxy (`HTTPS_PROXY`, or `HTTP_PROXY` when that one is not set, unless `NO_PROXY` leaves out the host), the requests of the GitHub plugin go through it. The requests of the sign-in, which also contact `github.com`, do not.
- No code, repository content, issue or PR data, or token material is transmitted to the Roubo project, which runs no endpoint that could receive it. A request for an update or for the plugin catalog carries none of these.
- Full source is auditable at github.com/davidpoxon/roubo.

## Update hosts

The packaged desktop app on a Mac with Apple silicon checks for an update at each start and each hour, and downloads a later release by itself. It contacts only these hosts for that, over HTTPS and without the OAuth token:

- `updates.roubo.dev`: the list of releases, the release notes, and the address of each release file. The files are on GitHub Pages.
- `github.com`: the download address of a release file, which redirects to the next host.
- `release-assets.githubusercontent.com`: the release file itself.

GitHub sees the IP address of each request. When macOS uses a proxy, these requests go through it. [PRIVACY.md](PRIVACY.md#updates-of-the-desktop-app) says when the app contacts each host and what GitHub records.

## Plugin hosts

Each installation reads the plugin catalog over HTTPS and without the OAuth token:

- `davidpoxon.github.io`: the list of plugins and the public keys of its signature, at each start, and when the user opens or searches the **Marketplace** tab or installs or updates a plugin. The files are on GitHub Pages.
- `github.com` and `release-assets.githubusercontent.com`: the file of a plugin that the user installs or updates.

A plugin contacts the host of its own service, such as the one of an issue tracker. It must declare its hosts. Roubo shows them before it installs or updates the plugin, and, for a plugin that the **Marketplace** tab lists, under **Network access** in its details there. A plugin for a server of the user declares `**`, which means any host, and contacts the address that the user sets. [PRIVACY.md](PRIVACY.md#hosts-that-you-choose) says what else contacts a host because of a choice of the user: AI coding agents, plugin sources and Git URLs, git remotes, the commands of a project, and Docker.

## OAuth scope minimisation

Roubo requests only `repo`, `read:org`, `read:project`, and `security_events`. It does not request `delete_repo`, `admin:org`, `user:email`, `workflow`, or other administrative scopes. Scopes are used only to read and update issues, pull requests, branches, labels, and Projects (v2), and to read code-scanning alerts, for repositories the user has registered as projects.

## Risk management and safety

Roubo can launch AI coding agents inside isolated git worktrees ("benches") locally. Safety controls:

- Per-project tool permission lists, defined by the user and injected into each bench at creation.
- Worktree isolation: agent activity is confined to a dedicated worktree, not the main checkout.
- Local-only execution: agent processes, file writes, and shell commands run under the user's OS account.
- Explicit user initiation: every GitHub-affecting action is initiated by the user; Roubo never acts autonomously on a schedule, apart from the hourly check for an update and its download, which read public files and change nothing on GitHub.

## Data governance

Because no personal data is collected, transmitted, or stored by the Roubo project, no controller-processor relationship arises under GDPR, CCPA, or analogous regimes. The user remains the sole controller of any data on their machine and of any data exchanged with GitHub, including the requests for an update and for the plugin catalog (governed by GitHub's Privacy Statement).

## EU AI Act classification

Roubo is not itself an AI system within the meaning of Article 3 of the EU AI Act; it is a local orchestrator that the user may configure to launch third-party AI coding agents. It performs no profiling, biometric identification, employment, education or law-enforcement decisioning, critical-infrastructure control, or any other use case listed in Annex III. Roubo is therefore not "high-risk" under Article 6, and the obligations in Articles 8 to 17 do not apply. Obligations on any third-party AI coding agent rest with its provider; Roubo passes the user's permission rules to the agent unmodified.

## Compliance certifications

The Roubo project holds no formal third-party certifications (SOC 2, ISO 27001, HIPAA, FedRAMP, etc.), reflecting the architecture: there is no hosted service to certify. The full source, including the OAuth flow and token-handling code, is publicly auditable.

## Contact

Security or compliance questions: github.com/davidpoxon/roubo/issues
