# Architecture

Full design of `dcnet_sidebar_routing`. For app developers wanting to integrate, see [integration.md](integration.md). For admin use cases, see [admin-guide.md](admin-guide.md).

## Problem statement

Frappe v16 `set_workspace_sidebar()` (in `apps/frappe/frappe/public/js/frappe/ui/sidebar.js`) does:

```
candidates = get_workspace_sidebars(entity)         // all sidebars with Link to entity
sidebars   = filter_sidebars_from_app(candidates, current_app)
// → drops sidebars whose .app != entity's module's app
```

This breaks 3 use cases:
1. **Custom sidebars on shared entities.** "VN Accounting" sidebar (app=vn_accounting) lists Sales Invoice (entity app=erpnext). Filter drops it.
2. **Per-role default.** Sales user wants Selling, kế toán wants VN Accounting, both opening Sales Invoice. Frappe core has no role concept here.
3. **Persistence across F5.** Without state, every page load re-applies the same filter result, losing user choice.

## 5-tier priority chain

```
┌──────────────────────────────────────────────────────────────────────┐
│  Tier            Storage                  Scope               Priority│
├──────────────────────────────────────────────────────────────────────┤
│  1. localStorage  Browser                  1 user × 1 machine  ∞      │
│  2. Layer C       User.default_            1 user × all machines 1010 │
│                   sidebar_overrides (JSON)                            │
│  3. Layer B       Workspace Sidebar.       all users with role  110+  │
│                   default_for_roles                                   │
│  4. Layer A       sidebar_role_defaults    all users with role  10+   │
│                   hook in app hooks.py                                │
│  5. Frappe gốc    filter_sidebars_         (fallback)           —     │
│                   from_app                                            │
└──────────────────────────────────────────────────────────────────────┘
```

Higher priority wins. **Module filter (`viable = candidates ∩ allowed_modules`) runs BEFORE all tiers** — drops sidebars whose module the user has blocked (`User.block_modules`).

If `viable.length === 1` → auto-pick that sidebar without consulting any tier (Tier 2 zero-config — handles ~80% of single-module users).

## Flow diagram

```
User logs in
     │
     ▼
┌─────────────────────────────────────────────────────────────┐
│  boot_session(bootinfo) — server                            │
│  ─────────────────────────────────────                      │
│  for hook in frappe.get_hooks("sidebar_role_defaults"):     │
│      cfg_list = call(hook)                                  │
│      for each cfg with role match → register Layer A        │
│  for sidebar in WS Sidebars with default_for_roles set:     │
│      if user role match → register Layer B (priority +100)  │
│  parse User.default_sidebar_overrides JSON:                 │
│      register Layer C (priority 1010)                       │
│  emit:                                                      │
│    bootinfo.workspace_defaults                              │
│    bootinfo.user_allowed_modules                            │
│    bootinfo.workspace_sidebar_modules                       │
└─────────────────────────────────────────────────────────────┘
     │
     ▼ (sent to browser as window.frappe.boot)
     │
User navigates to /app/sales-invoice
     │
     ▼
┌─────────────────────────────────────────────────────────────┐
│  set_workspace_sidebar(router) — client                     │
│  ─────────────────────────────────────                      │
│  candidates = get_workspace_sidebars("Sales Invoice")       │
│  viable     = candidates ∩ user_allowed_modules             │
│                                                             │
│  Tier 1: localStorage[entity] in viable? → use              │
│  Tier 2: viable.length === 1? → use viable[0]               │
│  Tier 3: workspace_defaults[entity] sorted by priority DESC │
│           first one in viable? → use                        │
│  Tier 4: filter_sidebars_from_app(viable, entity_app)       │
│           → first viable                                    │
└─────────────────────────────────────────────────────────────┘
     │
     ▼
frappe.app.sidebar.setup(picked_sidebar)
```

## Data shapes

### `bootinfo.workspace_defaults`

```json
{
  "Sales Invoice": [
    {"sidebar": "VN Accounting", "priority": 1010, "source": "user"},
    {"sidebar": "Accounting",    "priority": 110,  "source": "db"},
    {"sidebar": "VN Accounting", "priority": 10,   "source": "app"}
  ],
  "Customer": [
    {"sidebar": "Selling", "priority": 10, "source": "app"}
  ]
}
```

### `bootinfo.user_allowed_modules`

```json
["Accounts", "Selling", "Buying", "Stock", "HR", ...]
```

### `bootinfo.workspace_sidebar_modules`

```json
{
  "VN Accounting": "Accounts",
  "Selling": "Selling",
  "Stock": "Stock"
}
```

### `User.default_sidebar_overrides` (JSON column)

```json
{"Sales Invoice": "Accounting", "Journal Entry": "VN Accounting"}
```

### Hook contract `sidebar_role_defaults`

```python
def get_defaults() -> list[dict]:
    """Return list of sidebar default configs for THIS app.

    Each config:
    - sidebar (str, required): exact Workspace Sidebar.name to use
    - roles (list[str], required): user must have ≥1 of these roles for this default
    - priority (int, optional, default 10): when multiple apps target same entity,
        higher priority wins. Convention: 10=general, 20=specialized.
    """
    return [
        {"sidebar": "VN Accounting", "roles": ["Accounts User", "Accounts Manager"], "priority": 10},
    ]
```

## Module filter rationale

Without module filter, an admin (no `block_modules`) opening Sales Invoice would see all 4+ candidates win/lose based purely on priority. Most users want different behavior:
- Sales user (block: Accounts, Stock, HR…) → Sales Invoice viable=[Selling] → auto-pick zero config
- Stock user (block: Accounts, Selling, HR…) → Sales Invoice viable=[Stock] → auto-pick zero config
- Kế toán (block: Stock, HR; not Accounts/Selling/Buying) → Sales Invoice viable=[Accounting, VN Accounting, Selling] → priority decides

The 80/20 rule: most users have narrow module access → conflict reduces to 0 or 1 sidebar → zero config.

## Custom Fields shipped

| DocType | Field | Type | Purpose |
|---|---|---|---|
| Workspace Sidebar | `default_for_roles` | Table MultiSelect → Has Role | Layer B opt-in |
| Workspace Sidebar | `default_priority` | Int (default 10) | Layer B priority within DB |
| User | `default_sidebars_section` | Section Break (label "Default Sidebars") | UI container |
| User | `default_sidebars_html` | HTML | UI render target |
| User | `default_sidebar_overrides` | Long Text (hidden) | Layer C JSON storage |

All under `module = "DCNet Sidebar Routing"` for fixture export.

## Tab placement note (Frappe v16 quirk)

Custom Field `insert_after = "home_settings"` puts the "Default Sidebars" section in **Settings tab**, not Roles & Permissions. This is because Frappe's Custom Field `idx` algorithm assigns idx past the next Tab Break(s) when anchor is at the end of a non-last tab.

Settings tab placement is semantically reasonable — sidebar preference sits with `default_workspace`, `home_settings`, `theme` (all UI prefs). If strict Roles tab placement is required, options:

- Property Setter to bump `short_bio` and `settings_tab` Tab Break `idx` higher (frees idx range)
- Direct SQL update of Custom Field `idx` after migrate
- Use `insert_after` pointing to a field NOT at end of target tab (splits existing section — not recommended)

Current implementation accepts Settings tab placement.

## Performance

- Boot adds ~50ms for users with no role gates, ~150ms for users with full role+app+block_modules combinations (mostly DB queries on Workspace Sidebar)
- JS sidebar selection runs once per route change, ~5ms
- No worker queues, no background jobs

For huge sites (1000+ Workspace Sidebars) — consider caching at boot in Redis. Not done yet (optimize when measured).

## Security

- `get_user_sidebar_conflicts` and `save_user_sidebar_overrides` whitelisted, but check permission: only the user themselves OR System Manager can read/write.
- No SQL injection risk — all queries use Frappe ORM with parameterized values.
- `User.default_sidebar_overrides` is a Long Text JSON field — validated before save (must be dict, drop empty values).
- Custom Field `module` set to "DCNet Sidebar Routing" — `bench export-fixtures` only exports fields owned by this app.

## Known limitations

1. **Frappe boot cache.** Changes to `User.block_modules` or `Workspace Sidebar.default_for_roles` require user logout/login. Frappe caches `bootinfo` in Redis per session.
2. **Settings tab placement** — see "Tab placement note" above.
3. **localStorage per-machine.** User changing default via desk click (Tier 1) is per-browser. Use Layer C (Default Sidebars UI on User form) for cross-device defaults.
4. **No conflict resolution UI for multi-role users.** If a user has Accounts User + Sales User, they see whatever the highest-priority default returns. UI shows resolved auto-default but user can override per-entity.

## Versioning

Semantic versioning. v0.x = pre-1.0 unstable. Breaking changes possible until 1.0.

Changes that bump major:
- Hook signature change (`sidebar_role_defaults` callable contract)
- bootinfo key removal/rename (`workspace_defaults`, `user_allowed_modules`)
- Custom Field DocType-level rename

Changes that bump minor:
- New tier added
- New API method whitelisted
- New Custom Field added
- Layer A semantic enhancement (still backward-compatible)

Changes that bump patch:
- Bug fix
- Doc update
- Internal refactor with same external contract
