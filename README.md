# DCNet Sidebar Routing

> Module-aware role-gated workspace sidebar router for Frappe v16. Lets multiple custom apps share Frappe Desk without sidebar conflicts.

## What it solves

Frappe v16's `set_workspace_sidebar()` runs `filter_sidebars_from_app()` — drops custom-app sidebars when user views entities of other apps. Symptoms:

- Custom sidebar (e.g., "VN Accounting") disappears when opening Sales Invoice (an erpnext entity), even though it has a Link item to Sales Invoice
- Every role wants a different sidebar default (kế toán → VN Accounting, sales → Selling) — no built-in mechanism
- F5 / page refresh resets sidebar back to whatever Frappe filter picks

This app fixes all three with a **4-layer priority system + module filter** that wraps Frappe's sidebar selection logic. Apps register their preferred sidebar defaults via a hook; admins override per-role or per-user via UI; users get the right sidebar zero-config when they only have access to one module.

## Quick start

### Install

```bash
cd <bench-root>
bench get-app https://github.com/dcnet-cloud/dcnet-sidebar-routing
bench --site <your-site> install-app dcnet_sidebar_routing
bench --site <your-site> migrate
bench build --app dcnet_sidebar_routing
bench restart
```

After install + login, no behavior change yet — Layer A (app defaults) is empty until apps register hooks.

### Register sidebar defaults from your app

In your app's `hooks.py`:

```python
sidebar_role_defaults = "myapp.sidebar_defaults.get_defaults"
```

In `myapp/sidebar_defaults.py`:

```python
def get_defaults():
    return [
        {
            "sidebar": "My Custom Sidebar",  # Workspace Sidebar.name
            "roles": ["My Manager", "My User"],
            "priority": 10,  # higher = wins when multiple apps target same entity
        },
    ]
```

After `bench restart`, users with role `My Manager` or `My User` will automatically see "My Custom Sidebar" when opening any entity that sidebar links to (Sales Invoice, Customer, etc.).

That's it. No DB migration, no JS, no UI work needed from your app.

## Architecture in one paragraph

When a user opens an entity (e.g., Sales Invoice), there are usually multiple Workspace Sidebars containing it. We compute a `viable` set by filtering `candidates ∩ (all_modules - User.block_modules)`. If `viable.length === 1`, auto-pick (zero config — covers ~80% of single-module users). Otherwise sort registered defaults by priority — Layer C user override (priority 1010) > Layer B admin per-role (priority 110) > Layer A code per-app (priority 10) > Frappe fallback. User's last explicit click is remembered in localStorage (Tier 1 — highest, per-machine).

Full architecture diagram: [docs/architecture.md](docs/architecture.md).

## What you get

| Feature | Where | Notes |
|---|---|---|
| Per-app sidebar default registration | `sidebar_role_defaults` hook | Add 1 dict to your app's hooks.py |
| Per-role admin override | Workspace Sidebar form → "Default for Roles" + "Default Priority" | Custom Field, MultiSelect Role |
| Per-user admin override | User form → Settings tab → "Default Sidebars" | Button-toggle UI for each conflicting entity |
| User last-click memory | Browser localStorage | Per-machine, automatic |
| Module-based zero-config | `User.block_modules` | Frappe-native, no extra setup |

## Audience

- **App developers** — read [Integration Guide](docs/integration.md) to register your app's sidebar defaults
- **Frappe admins** — read [Admin Guide](docs/admin-guide.md) for use cases (per-role / per-user override, debugging stuck sidebars)
- **End users** — click sidebar in desk, it's remembered. No setup needed.

## File layout

```
dcnet_sidebar_routing/
├── boot.py                          # Server: builds workspace_defaults at login
├── api.py                           # Whitelisted methods for User form UI
├── hooks.py                         # boot_session + asset bundles
├── public/
│   ├── js/
│   │   ├── sidebar.bundle.js        # Override frappe.ui.Sidebar (4-tier resolver)
│   │   └── user_form.bundle.js      # Render Default Sidebars UI on User form
│   └── css/user_form.bundle.css
├── fixtures/custom_field.json       # 5 Custom Fields (WS Sidebar + User)
├── tests/test_sidebar_routing.py    # 11 integration tests
└── docs/
    ├── architecture.md              # Full design + algorithm
    ├── integration.md               # For app developers
    └── admin-guide.md               # For Frappe admins
```

## Compatibility

- **Frappe 16+** — uses v16 Workspace Sidebar DocType + `frappe.ui.Sidebar.set_workspace_sidebar` API
- **Frappe 15** — not supported. Workspace Sidebar architecture differs significantly.
- **ERPNext** — optional. App works on plain Frappe sites.

## Tests

```bash
bench --site <site> console
>>> from dcnet_sidebar_routing.tests.test_sidebar_routing import _run_all
>>> _run_all()
# PASS: 11 tests
```

Tests are integration-style (hit real DB, create test users). Stub-based unit tests not feasible since logic depends on `Workspace Sidebar` queries.

## Contributing

PRs welcome. For new features, open an issue first to discuss. Code style:

- Python: tabs (Frappe convention), follow `frappe`/`erpnext` style
- JS: tabs, match Frappe core
- Markdown: 80-char preferred, max 120

## License

MIT — see [license.txt](license.txt).

## See also

- [Frappe Workspace docs](https://docs.frappe.io/framework/user/en/desk/workspaces)
- Companion app: [dcnet_workspace_charts](https://github.com/dcnet-cloud/dcnet-workspace-charts) (planned)
