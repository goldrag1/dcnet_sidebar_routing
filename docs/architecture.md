# Architecture (v0.3.0)

Pure context-primary 2-tier sidebar resolver. No configuration, no extension points.

## Problem

Frappe v16 `set_workspace_sidebar()` runs `filter_sidebars_from_app()` — drops sidebars whose `app` ≠ entity's module's app. Two consequences:

1. **Custom sidebars on shared entities.** A custom "VN Accounting" sidebar (`app=vn_accounting`) lists Sales Invoice (`app=erpnext`). Filter drops it.
2. **Auto-switch on multi-sidebar entities.** Address exists in both Buying and Selling sidebars. User actively in Selling, navigates to Address → Frappe picks Buying → user teleported.

## Design philosophy

**Context wins absolutely.** When user is actively working in a sidebar (clicked items, navigating within), every subsequent navigation should respect that context if at all viable.

No admin UI. No per-user config. No app hooks. Just: keep current context, fall back to Frappe core if the current context can't apply.

## 2-tier algorithm

```
Module filter (always first):
  viable = candidates ∩ (all_modules - User.block_modules)

Tier 1  Live/recent context  — keep current sidebar if still in viable
Tier 2  Frappe core fallback — filter_sidebars_from_app + module map
```

### Module filter

Drops sidebars whose `module` is in `User.block_modules`. For single-module users (Sales User with only Selling), `viable` collapses to 1 → Tier 2 picks the only one. ~80% of users hit this path.

Sidebars with no `module` field are treated as universally viable.

### Tier 1 — Live/recent context

```javascript
const ctx = this.sidebar_title || _getContext();
if (ctx && viable.includes(ctx)) {
    if (this.sidebar_title !== ctx) frappe.app.sidebar.setup(ctx);
    _saveContext(ctx);
    return;
}
```

`this.sidebar_title` = current rendered sidebar (RAM, instance state).

`_getContext()` falls back to:
1. `sessionStorage[workspace_context]` — current tab session
2. `localStorage[workspace_context]` with 30-min TTL — survives tab close briefly

Context is auto-saved every time a sidebar is picked (Tier 1 or Tier 2), so it always reflects the user's recent activity.

### Tier 2 — Frappe core fallback

Calls Frappe's existing `filter_sidebars_from_app` + `get_workspace_for_module`. Handles:
- Fresh login first navigation (no context yet)
- Tab opened directly to URL/bookmark with no context
- Hard refresh after >30 min idle (TTL expired)
- Anything not covered by Tier 1

After Tier 2 picks a sidebar, context is saved → Tier 1 takes over from there.

## Flow diagram

```
User logs in
     │
     ▼
boot_session(bootinfo)
  ├─ user_allowed_modules = all - User.block_modules
  └─ workspace_sidebar_modules = {sidebar: module}
                │
                ▼ window.frappe.boot
                │
User navigates to /app/<entity>
                │
                ▼
set_workspace_sidebar(router)
  ├─ candidates = get_workspace_sidebars(entity)
  ├─ viable = candidates ∩ user_allowed_modules
  │
  ├─ Tier 1: this.sidebar_title || sessionStorage → localStorage TTL
  │     if ctx in viable → use it, save context, return
  │
  └─ Tier 2: Frappe core fallback
        filter_sidebars_from_app + get_workspace_for_module
        → use, save context
```

## Data shapes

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

### Context storage

- `sessionStorage[workspace_context]`: string sidebar name. Per-tab, survives F5, cleared on tab close.
- `localStorage[workspace_context]`: `{value, savedAt}` JSON. Cross-tab, expires after 30 min.

## Edge cases

- **Fresh login + URL/bookmark direct to multi-sidebar entity**: Tier 1 empty → Tier 2 Frappe fallback picks based on entity's app. May not match user's preferred sidebar — user clicks once → context saved → from then on respected.

- **User in sidebar X clicks entity Y**: `this.sidebar_title="X"`. If X is viable for Y → keep X (Tier 1). User stays in flow.

- **Hard refresh while on entity Y**: Lost RAM state. sessionStorage still has ctx → Tier 1 restores. Or localStorage TTL fallback. Or Tier 2 if both expired.

- **Multiple tabs**: each tab independent sessionStorage. Multi-task in different workspaces without cross-contamination.

- **Sidebar removed mid-session**: ctx points to non-existent sidebar → Tier 1 skips (not in viable) → Tier 2 fallback.

- **`User.block_modules` updated mid-session**: Frappe boot caches in Redis. Need logout/login.

## What was removed in v0.3.0

Compared to v0.2.0:

- **Layer A app hook** (`sidebar_role_defaults`) — apps registered smart first-touch defaults
- `bootinfo.workspace_defaults` emit
- Boot logic walking sidebar items per hook (~30 LOC)
- `docs/integration.md` (no more integration to document)

Reasoning: with default workspace assignment (Frappe-native, set per-role), kế toán user fresh login lands on VN Accounting workspace dashboard → clicks sidebar item → context = "VN Accounting" → all subsequent navs work. Layer A only mattered for URL/bookmark direct-access edge case, ~1 click cost to fix.

YAGNI: keep core minimal, reintroduce extension points if real demand arises.

## Performance

- Boot adds ~5-10ms per login (2 DB queries: Module Def list + Workspace Sidebar list)
- JS resolver runs once per route change, ~1-2ms
- No worker queues, no background jobs

## Migration

- **From v0.2.0**: drop `sidebar_role_defaults` hook from your app's hooks.py. Delete your `sidebar_defaults.py`. No migration needed in dcnet_sidebar_routing.
- **From v0.1.0**: see v0.2.0 architecture doc (in git history). Skip directly to v0.3.0 by also dropping the hook.
