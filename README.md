# DCNet Sidebar Routing

> Fixes Frappe v16 sidebar auto-switching when an entity exists in multiple workspace sidebars. Pure infrastructure — no configuration.

## What it does

Frappe v16 auto-switches the workspace sidebar based on the entity's module's app. This breaks the user's flow when entities are shared across multiple sidebars:

- "Address" exists in both **Buying** and **Selling** sidebars
- User working in **Selling** sidebar (viewing Quotation, Customer) navigates to **Address**
- Frappe auto-switches to **Buying** sidebar — user is teleported out of context

This app keeps the user in their current sidebar whenever it's still viable for the new entity. Just install — no admin setup, no per-user configuration.

## Algorithm

```
Module filter (always first):
  viable = candidates ∩ (all_modules - User.block_modules)

Tier 1  Live/recent context  — keep current sidebar if still in viable
Tier 2  Frappe core fallback — filter_sidebars_from_app + module map
```

Context is tracked via:
- **`this.sidebar_title`** (RAM, soft nav within session)
- **`sessionStorage`** (per-tab, survives F5)
- **`localStorage` with 30-min TTL** (survives tab close briefly)

## Install

```bash
cd <bench-root>
bench get-app https://github.com/goldrag1/dcnet_sidebar_routing
bench --site <your-site> install-app dcnet_sidebar_routing
bench restart
```

Done. No config.

If you ship a custom app with its own Workspace Sidebar that needs sidebar conflict fix, declare:

```python
# yourapp/hooks.py
required_apps = ["frappe", "dcnet_sidebar_routing"]
```

## File layout

```
dcnet_sidebar_routing/
├── boot.py                      # Emits user_allowed_modules + workspace_sidebar_modules
├── hooks.py                     # boot_session + asset bundle
├── public/js/sidebar.bundle.js  # 2-tier resolver + UX patches
└── tests/test_sidebar_routing.py # 3 integration tests
```

Total core code: ~110 LOC.

## Compatibility

- **Frappe 16+** required
- Frappe 15: not supported (Workspace Sidebar architecture differs)
- ERPNext: optional

## Tests

```bash
bench --site <site> console
>>> from dcnet_sidebar_routing.tests.test_sidebar_routing import _run_all
>>> _run_all()
# PASS: 3 tests
```

## License

MIT — see [license.txt](license.txt).

## Version history

- **v0.3.0** (2026-05-02) — Pure context, 2-tier. Removed Layer A app hook (`sidebar_role_defaults`). Apps that need first-touch smart defaults: tell users to click sidebar once, or use Frappe-native Workspace.parent.
- **v0.2.0** — Removed Layer B/C admin UI machinery (Custom Fields + User form). 3-tier with Layer A app hook.
- **v0.1.0** — Initial release with 4-tier (Layer A/B/C + Frappe fallback) + Custom Fields + admin UI.
