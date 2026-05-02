# Integration Guide for App Developers

How to register your custom app's sidebar default with `dcnet_sidebar_routing`. 5-minute setup.

## When to use this

You have a custom Frappe app (e.g., `vn_accounting`, `vn_treasury`, `dcnet_pakd`) that ships its own Workspace Sidebar listing entities from your app + entities from other apps (Sales Invoice from erpnext, Customer from frappe…). Without dcnet_sidebar_routing, your sidebar gets dropped when users navigate to those shared entities.

This guide shows how to make your sidebar the **default** for users with specific roles.

## TL;DR — 3 files to touch

1. `myapp/hooks.py` — register hook
2. `myapp/sidebar_defaults.py` — return list of configs (1 file, 1 function)
3. `myapp/hooks.py` — declare `required_apps` includes `dcnet_sidebar_routing`

```python
# myapp/hooks.py

required_apps = ["frappe", "dcnet_sidebar_routing"]  # add to existing list

# new hook
sidebar_role_defaults = "myapp.sidebar_defaults.get_defaults"
```

```python
# myapp/sidebar_defaults.py
def get_defaults():
    return [
        {
            "sidebar": "My Sidebar Name",
            "roles": ["My Custom Manager", "My Custom User"],
            "priority": 10,
        },
    ]
```

That's it. After `bench restart`, users with `My Custom Manager` or `My Custom User` role will get "My Sidebar Name" auto-pinned for any entity in that sidebar.

## Detailed walkthrough

### Step 1 — Verify your sidebar exists

Your sidebar must be a real `Workspace Sidebar` document, ideally shipped as fixture:

```
myapp/myapp/workspace_sidebar/my_sidebar/my_sidebar.json
```

The `.name` of that JSON is what you reference. Verify:

```python
# bench --site <site> console
frappe.db.exists("Workspace Sidebar", "My Sidebar Name")
# → "My Sidebar Name" if exists, else None
```

### Step 2 — Identify target roles

Which user roles should auto-default to your sidebar? Common choices:

- Generic role from Frappe/ERPNext (`Accounts User`, `Sales Manager`)
- Custom role you ship via fixture (`My Custom Manager`)

If unsure, list roles for a typical user:

```python
frappe.get_roles("kế-toán@company.com")
```

### Step 3 — Write `sidebar_defaults.py`

Single file, single function `get_defaults()` returning list of dicts. Keep it simple:

```python
# myapp/sidebar_defaults.py
"""Sidebar role defaults — registered via sidebar_role_defaults hook."""


def get_defaults():
    return [
        {
            "sidebar": "VN Accounting",
            "roles": ["Accounts User", "Accounts Manager"],
            "priority": 10,
        },
        {
            "sidebar": "VN Accounting Reports",
            "roles": ["Accounts Manager"],  # only managers see Reports sidebar default
            "priority": 20,  # higher = wins over base sidebar when conflict
        },
    ]
```

Function MUST be importable at boot time without side effects. Don't do DB queries here unless cheap. Don't depend on user context.

### Step 4 — Register hook

In your `hooks.py`:

```python
# myapp/hooks.py

# ... existing config ...

sidebar_role_defaults = "myapp.sidebar_defaults.get_defaults"
```

You can register only ONE function path per app. If you have multiple sidebars/roles, return them all from the same function.

### Step 5 — Declare dependency

```python
# myapp/hooks.py
required_apps = ["frappe", "dcnet_sidebar_routing"]  # erpnext, etc. as needed
```

This ensures `bench install-app myapp` errors if `dcnet_sidebar_routing` not installed first. Without this, your hook is silently skipped (no Layer A defaults).

### Step 6 — Verify

```bash
bench restart
bench --site <site> clear-cache
# Logout and re-login (boot data cache)
```

Open `/app/<your-entity>` → DevTools console:
```javascript
frappe.boot.workspace_defaults["<your-entity>"]
// Should include: {sidebar: "...", priority: 10, source: "app"}
```

If empty → check:
1. Hook registered correctly: `frappe.get_hooks("sidebar_role_defaults")` returns your path
2. User has matching role: `frappe.get_roles()`
3. Sidebar exists: `frappe.db.exists("Workspace Sidebar", "...")`

## Priority guidelines

When multiple apps target the same entity, priority decides:

| Priority | When to use |
|---|---|
| 10 (default) | Generic role (Accounts User, Sales User) — common case |
| 20 | Specialized variant (Accounts Manager > Accounts User for the same entity) |
| 50 | App-internal admin role (your "App X Admin" should override generic role's default) |
| 100+ | Reserved for system-wide overrides (don't use unless you really mean it) |

Avoid priority > 99 — Layer B (DB) starts at 100 boost, you'll override admin config unintentionally.

## Patterns

### Pattern 1 — Single sidebar, single role group

```python
def get_defaults():
    return [
        {"sidebar": "Treasury", "roles": ["Treasury Manager"], "priority": 10},
    ]
```

### Pattern 2 — Different sidebars for different roles

```python
def get_defaults():
    return [
        {"sidebar": "Sales Workflow",   "roles": ["Sales Rep"],     "priority": 10},
        {"sidebar": "Sales Management", "roles": ["Sales Manager"], "priority": 20},
    ]
```

User with both roles gets "Sales Management" (priority 20 wins).

### Pattern 3 — Conditional defaults (do NOT use)

```python
# ❌ DON'T do this — function called at boot, no user context
def get_defaults():
    if frappe.session.user == "ceo@company.com":
        return [{"sidebar": "Executive Dashboard", ...}]
    return [...]
```

Hook is called per-user during their boot session, so `frappe.session.user` IS available. But conditional logic here is fragile. Better: use Layer C (per-user override via User form) for case-by-case overrides. Keep `get_defaults()` deterministic per role.

Acceptable user-conditional check:
```python
def get_defaults():
    if "MyApp Admin" in frappe.get_roles():
        return [{"sidebar": "MyApp Admin Sidebar", ...}]
    return []
```
But this is equivalent to just listing the role in the standard way:
```python
def get_defaults():
    return [{"sidebar": "MyApp Admin Sidebar", "roles": ["MyApp Admin"], "priority": 10}]
```
→ prefer the second form.

## Testing your integration

Add a quick check in your app's tests:

```python
import frappe
from dcnet_sidebar_routing.boot import boot_session

def test_my_sidebar_default():
    user = "test@example.com"  # has role "My Custom Manager"
    frappe.set_user(user)
    bootinfo = {}
    boot_session(bootinfo)

    # Sales Invoice should be in workspace_defaults if your sidebar lists it
    si_defaults = bootinfo["workspace_defaults"].get("Sales Invoice", [])
    sidebars = [d["sidebar"] for d in si_defaults if d["source"] == "app"]
    assert "My Sidebar Name" in sidebars
```

## FAQ

**Q: My hook isn't being called.**
A: Check `frappe.get_hooks("sidebar_role_defaults")` in console — should list your function path. If not, restart bench (gunicorn caches hook registry).

**Q: My hook is called but nothing happens.**
A: Verify in console: `frappe.get_attr("myapp.sidebar_defaults.get_defaults")()` returns expected list. Check sidebar.name spelling, role match, and that the sidebar has Link items to entities you care about.

**Q: Can I register defaults without modifying my app?**
A: Yes, use Layer B (admin sets `default_for_roles` on Workspace Sidebar form). Less ideal — every admin has to do it manually after install.

**Q: What if 2 apps target same sidebar with different roles?**
A: Both registrations coexist. User with role from app 1 OR app 2 gets that sidebar default. No conflict.

**Q: What if 2 apps target SAME entity with different sidebars?**
A: Priority decides. Plan with downstream apps in mind — if your priority 10 conflicts with another app's priority 20, document who wins.

**Q: My sidebar is `standard=0` (user-created). Does this still work?**
A: Yes. dcnet_sidebar_routing checks `frappe.db.exists("Workspace Sidebar", name)` — works for both standard=0 and standard=1.

**Q: Does this work for Frappe v15?**
A: No. Workspace Sidebar architecture differs significantly in v15 vs v16. dcnet_sidebar_routing v0.x targets Frappe 16 only.

## Real-world example: vn_accounting integration

```python
# apps/vn_accounting/vn_accounting/hooks.py
required_apps = ["frappe", "erpnext", "dcnet_sidebar_routing"]
sidebar_role_defaults = "vn_accounting.sidebar_defaults.get_defaults"

# apps/vn_accounting/vn_accounting/sidebar_defaults.py
def get_defaults():
    return [
        {
            "sidebar": "VN Accounting",
            "roles": ["Accounts User", "Accounts Manager"],
            "priority": 10,
        },
    ]
```

Result: every kế toán user opening Sales Invoice / Payment Entry / Journal Entry / Customer / Supplier (any entity that "VN Accounting" sidebar links to) automatically sees VN Accounting sidebar instead of Frappe's default.
