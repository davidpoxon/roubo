# Privacy Policy

**Last updated: January 2, 2027**

This Privacy Policy describes how the Roubo OAuth App ("Roubo for Github") and the Roubo desktop application handle your information.

## Summary

Roubo runs entirely on your computer. It has no hosted backend, no analytics, no crash reporting, and no telemetry. The Roubo project does not collect, store, transmit, or have access to any of your data. Your GitHub access token is exchanged only between your machine and GitHub. The GitHub data that Roubo reads stays on your machine, except for what goes to an AI coding agent or a plugin that you use (see [Hosts that you choose](#hosts-that-you-choose)). Roubo also reads public files that GitHub hosts: the updates of the desktop app and the plugin catalog. It sends no data of yours with these requests (see [Updates of the desktop app](#updates-of-the-desktop-app) and [The plugin catalog](#the-plugin-catalog)).

## Who this policy covers

This policy applies to the "Roubo for Github" OAuth App and to the Roubo desktop application that uses it. Roubo is open source software. Throughout this document, "Roubo" or "the Roubo project" refers to the maintainers of the open source repository at [github.com/davidpoxon/roubo](https://github.com/davidpoxon/roubo), and "you" refers to the person installing and using Roubo.

## What Roubo is

Roubo is a local development environment manager. The Roubo application runs as a process on your own computer. The "Roubo for Github" OAuth App exists solely so that the Roubo application on your machine can call the GitHub API on your behalf, using a token issued to you by GitHub.

## Information Roubo collects

We do not collect any information.

There is no Roubo-operated server, database, log sink, analytics provider, error tracker, or other infrastructure that receives data from your installation. The Roubo project has no way to read your token, your code, your repositories, your issues, your pull requests, or any other data on your account. The update feed at `updates.roubo.dev` is a set of public files that GitHub Pages serves, and the Roubo project gets no record of who reads them.

## Information Roubo stores on your computer

When you connect GitHub, Roubo stores your GitHub OAuth access token in the credential store of your operating system: the Keychain on macOS, or the Secret Service (such as GNOME Keyring) on Linux. The entry has the service `roubo-plugins` and the account `github-com/github-token`. The token is sent only in the `Authorization` header of HTTPS requests made by your local Roubo installation to GitHub.

An early version of Roubo kept the token in the file `~/.roubo/auth.json`, with your GitHub username, the granted scopes and the time of the sign-in. At its first start, a later version moves the token to the credential store and deletes that file. When the move fails, it keeps the file and tries again at each start. A token that you put in that file by hand while Roubo runs is copied to the credential store, and the file stays.

Roubo also stores local state about your registered projects, benches, and configuration in `~/.roubo/`, and creates git worktrees under `~/.roubo/workspaces/`. None of this state is transmitted anywhere.

The desktop app keeps the layout of its windows, its update settings, the result of the last update check, and the release notes that it fetched in its own data folder (`~/Library/Application Support/Roubo/` on macOS). On macOS, the files that the updater downloads are in `~/Library/Caches/dev.roubo.desktop/` and `~/Library/Caches/dev.roubo.desktop.ShipIt/`.

## GitHub permissions Roubo requests

When you authorize "Roubo for Github", GitHub will ask you to grant the following OAuth scopes:

- **`repo`**: lets Roubo read and write the issues, pull requests, branches, labels, and metadata of repositories your GitHub account can access. Roubo only ever touches repositories you have explicitly registered as projects in the local app.
- **`read:org`**: lets Roubo read your organization memberships. This is required by GitHub in order to enumerate GitHub Projects (v2) that live under an organization you belong to.
- **`read:project`**: lets Roubo read GitHub Projects (v2), so it can list issues from a linked project and read project metadata such as fields and issue types.
- **`security_events`**: lets Roubo read GitHub code-scanning alerts for the repositories you have registered as projects, so they can be surfaced inside the local app.

Roubo does not request any other scopes (for example, it does not request `delete_repo`, `admin:org`, `user:email`, `workflow`, or any GitHub App equivalents).

## How Roubo uses these permissions

The Roubo application, running on your computer, uses your token to call the GitHub REST and GraphQL APIs at `api.github.com` and `github.com`. Typical calls include:

- Reading metadata for repositories you have registered as projects.
- Listing and reading issues, pull requests, labels, and comments for those repositories.
- Reading GitHub Projects (v2) data linked to those projects.
- Creating or updating issues and pull requests in response to actions you take inside Roubo.

Every API call is initiated by you, either explicitly or through a workflow you have started inside the Roubo application, and goes from your machine to GitHub, with no server of the Roubo project in between. When the environment of Roubo names a proxy (`HTTPS_PROXY`, or `HTTP_PROXY` when that one is not set, unless `NO_PROXY` leaves out the host), the GitHub plugin sends its requests through that proxy, and its operator sees your IP address and the host of each request. The requests of the sign-in do not use this proxy. The Roubo project never sees these requests or their responses.

## Updates of the desktop app

The packaged desktop app on a Mac with Apple silicon keeps itself up to date. No other installation makes these requests. The app contacts these hosts, each over HTTPS:

| Host                                   | What the app gets from it                                                                                                  | When                                                                                                                                                                                                          |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `updates.roubo.dev`                    | The lists of releases, the release notes of a version, and the address of the file of a release. GitHub Pages serves them. | At each start, each hour, and when you check for updates, switch the release channel, open the update page, choose a release or cancel a return. Also when Roubo cannot start and looks for a build that can. |
| `github.com`                           | The download of a release file, which GitHub redirects to the next host.                                                   | When the app downloads an update, or a release that you chose                                                                                                                                                 |
| `release-assets.githubusercontent.com` | The release file itself.                                                                                                   | Right after the redirect                                                                                                                                                                                      |

The app makes the check, and the download of a later release, by itself. It sends neither your GitHub token nor any data about you, your projects or your benches. As with each web request, GitHub sees your IP address and the technical details that the request carries, such as the name of the software that makes it. The requests use the proxy settings of macOS, so the operator of a proxy sees your IP address and the host of each request. GitHub [logs the IP address of each visitor of a GitHub Pages site](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages#data-collection) for security purposes. The Roubo project cannot see those logs. It can see only how many times each release file was downloaded, which GitHub publishes for everyone.

## The plugin catalog

The plugins that the **Marketplace** tab lists come from a public catalog. Each installation of Roubo contacts these hosts for it, over HTTPS:

| Host                                   | What Roubo gets from it                                                                           | When                                                                                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `davidpoxon.github.io`                 | The list of plugins, and the public keys that prove that it is genuine. GitHub Pages serves them. | At each start, and when you open or search the **Marketplace** tab, or install or update a plugin. Roubo keeps the answer for one minute |
| `github.com`                           | The download of a plugin, which GitHub redirects to the next host.                                | When you install or update a plugin of the catalog                                                                                       |
| `release-assets.githubusercontent.com` | The file of the plugin itself.                                                                    | Right after the redirect                                                                                                                 |

The requests hold neither your GitHub token nor any data about you, your projects or your benches, and not what you search for. As for [the updates](#updates-of-the-desktop-app), GitHub sees your IP address and the technical details of the request.

## Hosts that you choose

Roubo contacts other hosts only because of something that you install, add or configure:

- **A plugin** contacts the host of its own service. For example, an integration with an issue tracker contacts the host of that tracker, with the credentials that you gave to the plugin. Each plugin must declare its hosts, and Roubo shows them before it installs or updates the plugin. For an installed plugin that the **Marketplace** tab lists, they are also under **Network access** in its details. A plugin for a server of your own declares `**`, which means any host, and contacts the address that you set in its configuration.
- **An AI coding agent** that you start can get a prompt from Roubo, with the title, the text and the comments of the issue of the bench. The agent contacts the hosts of its own provider, and Roubo does not see what it sends.
- **A plugin source or a Git URL that you add** is read at the address that you gave. The credential that you gave for a source goes only to the address of that source. The files of a plugin can come from another host that the source names.
- **Your repositories**: Roubo runs `git`, which contacts the remote of a registered project and of its submodules, for example when you set up a bench.
- **The commands of your project**: Roubo runs the commands that `roubo.yaml` names, and they can contact any host, such as a package registry.
- **Docker**, when it runs on your computer: Roubo runs plugins in containers where it can, and your project can have container images. Docker gets an image that is not there yet from its registry, which is Docker Hub for the one of the plugins. To limit a plugin to its hosts, Roubo also installs the package `iptables` from the Debian servers into that image. When a plugin does not run in a container, for example without Docker, Roubo checks only the requests that the plugin makes through Roubo.

The privacy policy of each of these services applies to what it receives.

## Third parties

GitHub is the only third party that Roubo contacts by itself, in each installation. It serves the API, the [update files](#updates-of-the-desktop-app) and the [plugin catalog](#the-plugin-catalog). Each other third party is one of the [hosts that you choose](#hosts-that-you-choose). Your interactions with the GitHub API, with GitHub Pages and with the release files are governed by [GitHub's Privacy Statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) and [GitHub's Terms of Service](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service). The Roubo project shares no data with any third party, because it receives none.

## Revoking access

You can revoke Roubo's access to your GitHub account at any time:

- Inside Roubo, open **Configure** of the GitHub plugin and press **Disconnect**. This deletes the token from the credential store of your computer. It does not revoke the token on GitHub, and it does not delete a file `~/.roubo/auth.json` that is still there.
- On GitHub, visit [Settings → Applications → Authorized OAuth Apps](https://github.com/settings/applications), find "Roubo for Github", and revoke it. This invalidates the token immediately on GitHub's side, regardless of any local copy.

For a complete reset, do both in this order, because Roubo shows **Disconnect** only while the connection works. An uninstall of the GitHub plugin or of Roubo does not delete the token, so disconnect before that too. You can also delete the `~/.roubo/` directory at any time to remove your registered projects and bench state. That does not remove the token: disconnect first, or delete the entry `roubo-plugins` from the credential store yourself. To remove the window layout, the update settings, the release notes and the downloaded releases too, delete the data folder of the desktop app and its two folders in `~/Library/Caches/`.

## Security

Your OAuth token is stored in the credential store of your operating system, which normally encrypts it. As with any locally stored credential (such as the keys in `~/.ssh/` or the cache used by your git credential helper), a program that runs as your user account, or anyone with administrative or physical access to your computer, could in principle read it. We recommend keeping disk encryption enabled and following normal account-level security practices on your machine.

If you discover a security issue in Roubo, please do not open a public issue. Email <security@roubo.dev> directly.

## Children's privacy

Roubo is a developer tool and is not directed to children under 13. Because Roubo collects no information of any kind, no children's data is collected.

## Changes to this policy

If this policy changes in a way that affects what data Roubo touches or how it is handled, the "Last updated" date at the top of this document will be revised and the change will be noted in the project's release notes. Material changes will also be summarized in the README and in the "Roubo for Github" OAuth App listing description.

## Contact

For any questions about this Privacy Policy or about Roubo's handling of your data, please open an issue at [github.com/davidpoxon/roubo/issues](https://github.com/davidpoxon/roubo/issues).
