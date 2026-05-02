# Admin Guide

For Frappe admins (System Manager) configuring sidebar defaults across users and roles.

## Mental model

You have 3 levers, ordered by impact scope:

| Lever | Affects | When to use |
|---|---|---|
| User form → Default Sidebars | 1 user | Specific person needs different default than their role group |
| Workspace Sidebar form → Default for Roles | All users with role X | Whole department/team needs same default |
| Wait for app developer to ship Layer A hook | All users with role X | The default is so universal it should ship with the app |

Most setups use a combination: app ships sensible Layer A defaults, admin tweaks per-user via Layer C for outliers, never touches Layer B unless a whole team's needs shift.

## Use cases

### "Kế toán Mai keeps seeing Selling sidebar instead of VN Accounting on Sales Invoice"

Likely cause: Mai's `User.block_modules` allows both Selling AND Accounts modules → both sidebars are viable → priority decides → if vn_accounting's Layer A hook isn't loaded or her role doesn't match, fallback to Frappe.

Fix path:
1. Check Mai has role `Accounts User` or `Accounts Manager`. If not, add it.
2. Verify vn_accounting installed: `bench --site <site> list-apps | grep vn_accounting`
3. Tell Mai to logout + login (boot cache)
4. If still wrong, override per-user:
   - Open `/app/user/mai@company.com` → tab **Cài đặt**
   - Section "Default Sidebars" → find "Sales Invoice" row
   - Click "VN Accounting" button
   - Save form
   - Mai logout + login

### "Whole accounting team needs to use ERPNext Accounting sidebar instead of VN Accounting"

This overrides the app default for the entire role. Use Layer B:

1. Open `/app/workspace-sidebar/Accounting`
2. Field "Default for Roles" → add `Accounts User`, `Accounts Manager`
3. Field "Default Priority" → set to `5` (must be > app default of `10` to lose; use lower number to win earlier — wait actually higher number wins. Set to `15` to win over VN Accounting's `10`)
4. Save
5. All Accounts users logout + login

Wait, actually Layer B priority gets `+100` boost in code, so any value > 0 will beat Layer A (10). Setting `default_priority = 5` for "Accounting" sidebar gives effective priority `105`, which beats VN Accounting's `10`. Done.

### "User Long has too many roles → too many sidebar conflicts in his User form Default Sidebars section"

This is correct behavior — Long has access to many modules, so many entities have multiple viable sidebars. The UI lists all of them.

To reduce noise:
- Add modules to `User.block_modules` (Allow Modules section, same form) — restricts what Long can access
- Or accept the noise; Long is admin, he knows what to do

### "After install vn_accounting, sidebar still shows Frappe default for kế toán"

Checklist:
1. `bench --site <site> list-apps | grep dcnet_sidebar_routing` — installed?
2. `bench --site <site> migrate` — Custom Fields created?
3. `bench restart` — Python module cache cleared?
4. User logout + login — boot data refreshed?

If still not working, debug in browser console:
```javascript
console.log({
  defaults: frappe.boot.workspace_defaults["Sales Invoice"],
  allowed_modules: frappe.boot.user_allowed_modules,
  hooks: frappe.boot.workspace_sidebar_modules,
});
```

If `defaults` is empty for Sales Invoice → vn_accounting's hook isn't returning anything for this user → check `vn_accounting/sidebar_defaults.py` returns include role this user has.

### "User says sidebar keeps switching back to wrong one even after I set override"

User probably clicked a different sidebar in desk → Tier 1 (localStorage) saved it on their machine. Tier 1 wins over Layer C.

Tell user to:
1. Open DevTools → Application → LocalStorage → `<site-origin>`
2. Find key `workspace_sidebar_preferences`
3. Delete it (or specific entity entry)
4. Reload page

Or: simplest workaround → open in incognito browser (fresh localStorage).

### "I want to remove all my overrides and start fresh"

User form → Settings tab → Default Sidebars section → click **Reset all to Auto** button → Save form.

This wipes `User.default_sidebar_overrides` JSON. Layer A and Layer B still apply (so user gets app/admin defaults again).

## Checking who's affected

### List all users with a role

```python
# bench --site <site> console
frappe.get_all("Has Role", filters={"role": "Accounts User"}, fields=["parent"])
```

### List all users with custom overrides set

```python
frappe.db.sql("""
    SELECT name, default_sidebar_overrides
    FROM `tabUser`
    WHERE default_sidebar_overrides IS NOT NULL
    AND default_sidebar_overrides != ''
    AND default_sidebar_overrides != '{}'
""", as_dict=True)
```

### List all sidebars with role-level config

Frappe Desk: search for "Workspace Sidebar" → list view → filter "Default for Roles is set". Or:

```python
frappe.db.sql("""
    SELECT DISTINCT parent FROM `tabHas Role`
    WHERE parenttype = 'Workspace Sidebar'
""")
```

## Performance tuning

### Boot session is slow

If `boot_session` adds noticeable delay (>500ms) per login:

1. Check user has many roles. Each role triggers more sidebar lookups in Layer A and Layer B.
2. Limit `User.block_modules` aggressively — fewer allowed modules = fewer sidebars to walk.
3. Consider caching at the dcnet_sidebar_routing level (open issue if you hit this).

### Too many entities have conflicts

Visible in User form → Default Sidebars section showing 100+ rows.

Reduce by:
- Adding `block_modules` to user (most common)
- Reducing number of installed custom apps that ship sidebars
- Setting `default_for_roles` on dominant sidebars (collapses conflicts visually — once admin sets a clear winner, the other viable sidebars stay visible but UI shows clear "Auto → Winning Sidebar")

## Troubleshooting

### Default Sidebars section is empty / loading forever

- Check console for fetch error to `dcnet_sidebar_routing.api.get_user_sidebar_conflicts`
- Verify whitelisted: `frappe.db.exists("Whitelisted Method", "dcnet_sidebar_routing.api.get_user_sidebar_conflicts")` (should be auto-discovered by `@frappe.whitelist()` decorator)
- User permission: must be self or System Manager

### "Invalid overrides JSON" error on save

User.default_sidebar_overrides got corrupted. Reset:

```python
frappe.db.set_value("User", "<email>", "default_sidebar_overrides", "{}")
frappe.db.commit()
```

### Sidebar appears momentarily then switches

Race condition between Frappe's default sidebar render and dcnet_sidebar_routing's override. Usually shows once on first navigation, then stable.

If persistent:
- Check `app_include_js` order in your installed apps. dcnet_sidebar_routing's bundle must load AFTER any other sidebar-modifying bundle.
- File issue with reproduction steps.

## Backup/restore

The app introduces 2 new data fields per user/sidebar:
- `tabUser.default_sidebar_overrides` (JSON column)
- `tabWorkspace Sidebar.default_for_roles` (child table `Has Role` rows) + `default_priority` (int column)

Standard `bench backup --with-files` captures these. Standard `bench restore` puts them back. No special handling.

## Uninstalling

```bash
bench --site <site> uninstall-app dcnet_sidebar_routing --yes --force
bench remove-app dcnet_sidebar_routing
```

After uninstall:
- Custom Fields removed
- Sidebar selection reverts to Frappe default (filter_sidebars_from_app)
- User overrides JSON lost (column dropped along with Custom Field)
- Apps that registered Layer A hook will silently fail (hook target doesn't exist) — no error, just no effect

If reinstalling later, user overrides do NOT come back. Plan accordingly.
