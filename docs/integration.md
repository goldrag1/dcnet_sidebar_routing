# Integration Guide

How to integrate `dcnet_sidebar_routing` with your custom Frappe app — make your sidebar the smart default for users with specific roles.

## When you need this

Your custom app ships its own Workspace Sidebar that lists entities from your app + entities from other apps (Sales Invoice from erpnext, Customer from frappe…). Without dcnet_sidebar_routing, your sidebar gets dropped when users navigate to those shared entities.

## TL;DR — 3-line integration

In your app:

```python
# myapp/hooks.py
required_apps = ["frappe", "dcnet_sidebar_routing"]  # add to existing
sidebar_role_defaults = "myapp.sidebar_defaults.get_defaults"
```

```python
# myapp/sidebar_defaults.py
def get_defaults():
    return [
        {
            "sidebar": "My Sidebar Name",
            "roles": ["My Manager", "My User"],
            "priority": 10,
        },
    ]
```

After `bench restart`, users with `My Manager` or `My User` role get "My Sidebar Name" auto-pinned for any entity in that sidebar — but only on first-touch. Once they navigate, their context wins.

## Detailed walkthrough

### Step 1: Verify your sidebar exists

```python
# bench --site <site> console
frappe.db.exists("Workspace Sidebar", "My Sidebar Name")
# → "My Sidebar Name" if exists, else None
```

If shipped as fixture, file should be at:
```
myapp/myapp/workspace_sidebar/my_sidebar/my_sidebar.json
```

### Step 2: Identify roles

Which user roles should auto-default to your sidebar? Common choices:
- Generic (`Accounts User`, `Sales Manager`)
- Custom role you ship via fixture (`My App Admin`)

### Step 3: Write `sidebar_defaults.py`

Single file, single function. Keep it simple:

```python
# myapp/sidebar_defaults.py
def get_defaults():
    return [
        {
            "sidebar": "Treasury",
            "roles": ["Treasury Manager"],
            "priority": 10,
        },
    ]
```

Function MUST be importable at boot time without side effects. Don't do DB queries here unless cheap. Don't depend on user context (Frappe handles role filtering for you in the boot logic).

### Step 4: Register hook

In `hooks.py`:

```python
sidebar_role_defaults = "myapp.sidebar_defaults.get_defaults"
```

ONE function path per app. If you have multiple sidebars/roles, return them all from the same function.

### Step 5: Declare dependency

```python
required_apps = ["frappe", "dcnet_sidebar_routing"]
```

Without this, `bench install-app myapp` succeeds without dcnet_sidebar_routing → your hook is silently ignored at boot (no Layer A defaults).

### Step 6: Verify

```bash
bench restart
bench --site <site> clear-cache
# Logout and re-login (boot data cache)
```

Browser console:
```javascript
frappe.boot.workspace_defaults["<your-entity>"]
// Should include: {sidebar: "...", priority: 10, source: "app"}
```

If empty:
1. Check `frappe.get_hooks("sidebar_role_defaults")` returns your path
2. Check user has matching role: `frappe.get_roles()`
3. Check sidebar exists: `frappe.db.exists("Workspace Sidebar", "...")`

## Priority guidelines

When multiple apps target same entity:

| Priority | When to use |
|---|---|
| 10 (default) | Generic role (Accounts User, Sales User) |
| 20 | Specialized role (Accounts Manager > Accounts User for same entity) |
| 30+ | App-internal admin role |
| 100+ | Reserved — don't use unless intentional |

## Patterns

### Single sidebar, single role group

```python
def get_defaults():
    return [
        {"sidebar": "Treasury", "roles": ["Treasury Manager"], "priority": 10},
    ]
```

### Different sidebars for different roles

```python
def get_defaults():
    return [
        {"sidebar": "Sales Workflow",   "roles": ["Sales Rep"],     "priority": 10},
        {"sidebar": "Sales Management", "roles": ["Sales Manager"], "priority": 20},
    ]
```

User with both roles → "Sales Management" wins (priority 20 > 10).

## Real-world example: vn_accounting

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

Result: Accounts User who hasn't navigated yet (fresh login, fresh tab, after 30+ min idle) opens Sales Invoice → sees VN Accounting sidebar. Once they click Selling sidebar instead, context takes over → all subsequent navs (including back to SI) stay in Selling.

## Test your integration

```python
# In your app's tests
import frappe
from dcnet_sidebar_routing.boot import boot_session

def test_my_sidebar_default():
    user = "test@example.com"  # has role "My Manager"
    frappe.set_user(user)
    bootinfo = {}
    boot_session(bootinfo)

    # Sales Invoice should be in workspace_defaults if your sidebar lists it
    si_defaults = bootinfo["workspace_defaults"].get("Sales Invoice", [])
    sidebars = [d["sidebar"] for d in si_defaults if d["source"] == "app"]
    assert "My Sidebar Name" in sidebars
```

## FAQ

**Q: Hook isn't being called.**
A: Check `frappe.get_hooks("sidebar_role_defaults")`. Restart bench (gunicorn caches hook registry).

**Q: Hook called but no effect.**
A: Verify `frappe.get_attr("myapp.sidebar_defaults.get_defaults")()` returns expected list. Check sidebar.name spelling, role match, and that the sidebar has Link items to entities you care about.

**Q: User stays in wrong sidebar despite my hook.**
A: User's recent context wins over Layer A. They probably navigated to a different sidebar; their context will use that. Tell them to logout/clear sessionStorage to reset, or wait 30 min for localStorage TTL.

**Q: Can I override another app's defaults?**
A: Use higher priority in your config. Both registrations coexist; priority sort decides among viable.

**Q: My sidebar isn't getting picked even with priority 100.**
A: Check it's in `viable`. Check sidebar.module is in user's allowed_modules. Most likely the user has the sidebar's module in `block_modules`.

**Q: Frappe v15 support?**
A: No. v0.x targets Frappe 16+ only.
