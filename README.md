# Hermes Desktop plugins

A small collection of plugins for [Hermes Desktop](https://github.com/NousResearch/hermes-agent). Each plugin installs on its own from **Settings ▸ Plugins ▸ Install from Git** using the link below, and updates the same way (reinstall with **Force reinstall** under Advanced, then restart Hermes).

None of these plugins download code. A plugin may read its own `VERSION` file here to tell you an update exists; you choose when to install it.

| Plugin | What it does | Install link |
|---|---|---|
| **Project pages** (`hermes-project-hub`) | A sidebar page for every project server you're connected to that offers one, plus a "waiting on you" count. | `https://github.com/OutdoorsyLender/hermes-project-hub` |

The repo is named after its first plugin, which lives at the top level so that its original install link keeps working.

## Adding a plugin to this repo

- Give it its own top-level folder with `plugin.js` and a `VERSION` file. Hermes names the installed plugin after the folder.
- Its install link is `https://github.com/OutdoorsyLender/hermes-project-hub/tree/main/<folder>`. Never point anyone at the repo root for a new plugin: the root installs Project pages.
- If it checks for updates, read `https://raw.githubusercontent.com/OutdoorsyLender/hermes-project-hub/main/<folder>/VERSION`.
- Keep project-specific details (addresses, names, data) on the project's own server, not here. Everything in this repo is public.
- Add a row to the table above.

---

## Project pages (`hermes-project-hub`)

Install it once. Each project server describes its own page (name, icon, content, allowed links). New projects and page changes show up without touching this plugin.

**Install:** Settings ▸ Plugins ▸ Install from Git ▸ paste `https://github.com/OutdoorsyLender/hermes-project-hub` ▸ Review repository ▸ Install. Restart Hermes if the new sidebar rows don't appear within a few seconds.

**Updating:** when the status bar says **Project pages: update ready**, reinstall from the same link with **Force reinstall** turned on, then restart Hermes. This plugin's version is the top-level `VERSION` file.

### How it finds projects

Every 10 minutes it looks at each saved Hermes connection and:

1. reads `GET /api/dashboard/plugins` on that server;
2. for each dashboard plugin whose manifest lists the slot `"project-hub"`, reads `GET /api/plugins/<plugin>/project-hub`;
3. adds one sidebar row, page and status-bar count per project found.

### Adding a project (server side)

In the project's Hermes dashboard plugin:

**`dashboard/manifest.json`**: add `"slots": ["project-hub"]`.

**`dashboard/plugin_api.py`**: add these routes:

| Route | Returns |
|---|---|
| `GET /project-hub` | `{"hub": 1, "slug": "myproj", "label": "My Project", "title": "My Project page", "icon": "car", "prefix": "myproj-hub", "links": [{"origin": "https://example.com", "path": "/"}]}` |
| `GET /bundle` | `{"html": "<page body>", "hub": {…page data…}}`. The page runs in a sandboxed frame with the data at `window.__HUB__`. |
| `GET /waiting` *(optional)* | `{"cards": [{"id": "…", "what": "short text"}]}` for the status-bar count and notifications. |
| `POST /<name>` *(optional)* | Anything the page asks for. See messages below. |

- `slug`: lowercase letters, digits and dashes. The page opens at `/project-<slug>`.
- `icon`: any [codicon](https://microsoft.github.io/vscode-codicons/dist/codicon.html) name, or one of the drawn icons in `plugin.js` (`car`).
- `links`: the only addresses the page may open in the browser. Each must be `https://`, or `http://` on the project server's own host.
- `prefix`: the message prefix the page uses (defaults to the plugin name).

**Messages from the page** (`parent.postMessage`):

- `{type: "<prefix>:call", reqId, name, body}` makes the plugin `POST /api/plugins/<plugin>/<name>` with `body` (a JSON object, at most 32 KB). It replies with `{type: "<prefix>:result", reqId, ok, data, error}`. If the server's answer has `toast`, a short notice is shown. If it has `refresh: true`, the page reloads with fresh data.
- `{type: "<prefix>:open", url}` opens `url` in the system browser if it is on the `links` list.

The page also sees `window.__HUB_PLUGIN__ = {name: "hermes-project-hub", version}`.

### Behaviour

- Background refreshes are silent: a newer copy waits behind a "Show latest" bar instead of reloading the page under you.
- A page can only call its own plugin on its own server. All checks on what a call may do happen on the server.
