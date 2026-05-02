# Architecture (v0.2.0)

Context-primary 3-tier sidebar resolver for Frappe v16. For app developer integration, see [integration.md](integration.md).

## Problem

Frappe v16 `set_workspace_sidebar()` runs `filter_sidebars_from_app()` — drops sidebars whose `app` ≠ entity's module's app. Two consequences:

1. **Custom sidebars on shared entities.** "VN Accounting" sidebar (`app=vn_accounting`) lists Sales Invoice (`app=erpnext`). Filter drops it → user sees ERPNext "Accounting" sidebar instead.
2. **Auto-switch on multi-sidebar entities.** Address exists in both Buying and Selling sidebars. User actively working in Selling, navigates to Address → Frappe picks Buying (or whichever is first) → user is teleported out of their workflow context.

## Design philosophy

**Context wins.** When user actively works in a sidebar (clicking items, navigating within), every subsequent navigation should respect that context if at all viable. The user's CURRENT activity is the strongest signal of their intent.

App-shipped defaults exist only for "first-touch" UX (fresh login, never navigated before). Frappe core fallback handles anything not covered by Layer A.

No admin UI. No per-user database overrides. Just: context primary, app hooks for first-touch defaults, Frappe core for the rest.

## 3-tier algorithm

```
Module filter (always first):
  viable = candidates ∩ (all_modules - User.block_modules)

Tier 1  Live/recent context  — keep current sidebar if still in viable
Tier 2  Layer A app defaults  — first-touch from sidebar_role_defaults hooks
Tier 3  Frappe core fallback  — filter_sidebars_from_app + module map
```

### Module filter

Drops sidebars whose `module` is in `User.block_modules`. For single-module users (e.g., Sales User who only has Selling module), this naturally collapses `viable` to 1 → no conflict to resolve. ~80% of users hit this path.

Sidebars with no `module` field set are treated as universally viable (don't filter out).

### Tier 1 — Live/recent context

```javascript
const ctx = this.sidebar_title || _getContext();
if (ctx && viable.includes(ctx)) {
    if (this.sidebar_title !== ctx) frappe.app.sidebar.setup(ctx);
    _saveContext(ctx);
    return;
}
```

`this.sidebar_title` = current rendered sidebar (RAM, instance state on `frappe.ui.Sidebar`). Set every time `frappe.app.sidebar.setup(name)` is called.

`_getContext()` reads context with hybrid storage:
1. `sessionStorage[workspace_context]` — current tab session
2. Fallback: `localStorage[workspace_context]` with 30-min TTL

```javascript
function _getContext() {
    const sess = sessionStorage.getItem(CONTEXT_KEY);
    if (sess) return sess;
    const raw = localStorage.getItem(CONTEXT_KEY);
    if (!raw) return null;
    const { value, savedAt } = JSON.parse(raw);
    if (Date.now() - savedAt > 30 * 60 * 1000) return null;
    return value;
}

function _saveContext(name) {
    sessionStorage.setItem(CONTEXT_KEY, name);
    localStorage.setItem(CONTEXT_KEY, JSON.stringify({
        value: name, savedAt: Date.now()
    }));
}
```

**Why hybrid storage:**
- sessionStorage: per-tab independence (multi-tasking with multiple tabs in different workspaces)
- localStorage TTL: survives accidental tab close + brief breaks (≤30 min)

Context is auto-saved EVERY time a sidebar is picked (any tier), so it always reflects user's current activity.

### Tier 2 — Layer A app defaults

`bootinfo.workspace_defaults[entity]` is a list of candidate sidebars from `sidebar_role_defaults` hooks across all installed apps. Sorted by priority desc, first match in `viable` wins.

Apps register defaults via:
```python
# myapp/hooks.py
sidebar_role_defaults = "myapp.sidebar_defaults.get_defaults"

# myapp/sidebar_defaults.py
def get_defaults():
    return [{
        "sidebar": "My Sidebar",
        "roles": ["My Manager", "My User"],
        "priority": 10,
    }]
```

Boot collects from all hooks at login, filters by user roles, registers each Link item in the sidebar.

Layer A only kicks in when user has no context (fresh login, hard refresh after >30 min, fresh tab). After picking, context is set → subsequent navs use Tier 1.

### Tier 3 — Frappe core fallback

Calls Frappe's existing `filter_sidebars_from_app` + `get_workspace_for_module`. Handles:
- Entities not covered by any Layer A hook
- Default mapping for module → sidebar (when working.length > 1)
- Fallback when nothing else matches

## Flow diagram

```
User logs in
     │
     ▼
boot_session(bootinfo) — server
  ├─ Collect hooks: sidebar_role_defaults from installed apps
  ├─ For each hook → call get_defaults() → filter by user roles
  ├─ For each match → register sidebar's Link items in defaults map
  ├─ Compute user_allowed_modules = all_modules - User.block_modules
  └─ Build workspace_sidebar_modules = {sidebar: module} map
                │
                ▼ sent to browser as window.frappe.boot
                │
User navigates to /app/<entity>
                │
                ▼
set_workspace_sidebar(router) — client
  ├─ candidates = get_workspace_sidebars(entity)
  ├─ viable = candidates filtered by user_allowed_modules
  │
  ├─ Tier 1: this.sidebar_title || sessionStorage → localStorage TTL
  │     if ctx in viable → use it, save context, return
  │
  ├─ Tier 2: workspace_defaults[entity] sorted by priority desc
  │     first one in viable → use it, save context, return
  │
  └─ Tier 3: Frappe core
        filter_sidebars_from_app + get_workspace_for_module
        → use, save context
```

## Data shapes

### `bootinfo.workspace_defaults`

```json
{
  "Sales Invoice": [
    {"sidebar": "VN Accounting", "priority": 10, "source": "app"}
  ],
  "Customer": [
    {"sidebar": "Selling", "priority": 10, "source": "app"}
  ]
}
```

Priority comes directly from app hook config. No DB layer adding +100, no user override layer adding +1000 (those were Layer B/C in v0.1.0, removed).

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

### `sidebar_role_defaults` hook contract

```python
def get_defaults() -> list[dict]:
    """Return list of sidebar default configs for this app.

    Each config dict:
    - sidebar (str, required): exact Workspace Sidebar.name
    - roles (list[str], required): user must have ≥1 of these roles
    - priority (int, optional, default 10): higher wins among Layer A
        when multiple apps target same entity. Convention: 10=general,
        20=specialized.
    """
    return [
        {"sidebar": "VN Accounting", "roles": ["Accounts User", "Accounts Manager"], "priority": 10},
    ]
```

## What was removed in v0.2.0

Compared to v0.1.0, removed:

- **Layer B** (Workspace Sidebar Custom Field `default_for_roles` + `default_priority`) — admin per-role override
- **Layer C** (User Custom Field `default_sidebar_overrides` JSON) — admin per-user override
- **User form Default Sidebars UI** — button-toggle conflict cards section
- **API endpoints** `get_user_sidebar_conflicts` + `save_user_sidebar_overrides`
- **5 Custom Fields** + their fixture
- **localStorage[entity] per-entity memory** — replaced by single workspace_context

Reasoning: with context-primary resolution, Layer B/C only kicked in for first-touch (rare) and were immediately overridden by user's first navigation. The cost of maintaining the UI machinery (~600 LOC + Custom Field tab placement quirks) wasn't worth the marginal benefit.

If admin needs to enforce per-role behavior: use Frappe-native mechanisms — Module Profile, block_modules, role assignment removal. These constrain `viable`, achieving the same effect without dcnet_sidebar_routing-specific UI.

## Edge cases

- **User has no role match for any Layer A hook + viable.length > 1**: Tier 2 produces empty defaults. Tier 3 Frappe fallback picks based on module mapping. Acceptable — first-touch UX. Once user clicks a sidebar, context takes over.

- **User explicitly clicks Selling, then opens Sales Invoice (which has VN Accounting Layer A)**: Tier 1 ctx="Selling", Selling is viable for SI → keep Selling. Layer A loses (correctly). User's recent activity wins.

- **Sidebar has no `module` field**: treated as universally viable (passes module filter). Common for sidebars created by users in UI without module assignment.

- **`User.block_modules` updated mid-session**: Frappe boot caches in Redis. Need logout/login to pick up changes.

- **Hard refresh restores context**: sessionStorage survives F5. localStorage TTL survives ~30 min absence then resets to fresh.

- **Multiple tabs**: each tab has independent sessionStorage. Tab 1 in Selling, Tab 2 user clicks Accounting → Tab 2 ctx="Accounting" but Tab 1 ctx still "Selling" (sessionStorage isolated). localStorage shared but only used as fallback for fresh tabs.

## Performance

- Boot adds ~10-50ms per login (DB queries on Workspace Sidebar to walk Link items per registered hook).
- JS resolver runs once per route change, ~3-5ms.
- No worker queues, no background jobs, no API calls during navigation.

## Compatibility

- Frappe **16+** required — uses v16 Workspace Sidebar DocType + `frappe.ui.Sidebar.set_workspace_sidebar` API
- Frappe 15: not supported. Workspace architecture differs significantly.
- ERPNext: optional. App works on plain Frappe sites.

## Migration from v0.1.0

Breaking changes:
- 5 Custom Fields removed → DB migration drops columns (data loss for `User.default_sidebar_overrides` JSON)
- `dcnet_sidebar_routing.api` module removed → any direct callers break
- `user_form.bundle.js` removed → User form Default Sidebars UI gone

Apps that registered `sidebar_role_defaults` hook: **no changes needed**, hook contract unchanged.

Migration path: `bench update --pull` → `bench migrate` → `bench restart`. Custom Field dropping happens automatically via fixture absence.
