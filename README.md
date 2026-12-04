# Project pages for Hermes Desktop

A [Hermes Desktop](https://github.com/NousResearch/hermes-agent) plugin that adds a sidebar page for every project server you're connected to that offers one, plus a "waiting on you" count in the status bar.

Install it once. Each project server describes its own page (name, icon, content, allowed links). New projects and page changes show up without touching this plugin.

## Install

1. In Hermes Desktop, open **Settings ▸ Plugins ▸ Install from Git**.
2. Paste `https://github.com/OutdoorsyLender/hermes-project-hub` and install.
3. Restart Hermes if the new sidebar rows don't appear within a few seconds.

**Updating:** when the status bar says **Project pages: update ready**, open Settings ▸ Plugins, reinstall this plugin from the same address with **force reinstall** turned on, then restart Hermes.

The plugin never downloads code. It only reads the `VERSION` file in this repo to tell you an update exists. You choose when to install it.

## How it finds projects

Every 10 minutes it looks at each saved Hermes connection and:

1. reads `GET /api/dashboard/plugins` on that server;
2. for each dashboard plugin whose manifest lists the slot `"project-hub"`, reads `GET /api/plugins/<plugin>/project-hub`;
3. adds one sidebar row, page and status-bar count per project found.

## Adding a project (server side)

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

## Behaviour

- Background refreshes are silent: a newer copy waits behind a "Show latest" bar instead of reloading the page under you.
- A page can only call its own plugin on its own server. All checks on what a call may do happen on the server.
