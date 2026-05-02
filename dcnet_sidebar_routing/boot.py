"""Boot session for dcnet_sidebar_routing v0.2.0 — minimal.

Emits 3 keys into bootinfo for the JS sidebar resolver:
  - workspace_defaults: {entity: [{sidebar, priority, source}]}
      (Layer A from `sidebar_role_defaults` hooks across installed apps)
  - user_allowed_modules: list of module names (all - User.block_modules)
  - workspace_sidebar_modules: {sidebar_name: module_name}

3-tier sidebar selection (handled in JS):
  1. Live/recent context (this.sidebar_title || sessionStorage → localStorage TTL)
  2. workspace_defaults priority sort (Layer A from app hooks)
  3. Frappe core fallback (filter_sidebars_from_app)

See docs/architecture.md for full design.
"""

import frappe


def boot_session(bootinfo):
	user = frappe.session.user
	user_roles = set(frappe.get_roles(user))
	defaults = {}  # {entity: [{sidebar, priority, source}]}
	seen = set()  # (entity, sidebar) pairs to dedupe

	# Layer A: collect from ALL installed apps via hook
	# Each app registers in hooks.py:
	#   sidebar_role_defaults = "myapp.sidebar_defaults.get_defaults"
	# get_defaults() returns: [{"sidebar": "...", "roles": [...], "priority": 10}, ...]
	for hook_path in frappe.get_hooks("sidebar_role_defaults") or []:
		try:
			cfg_list = frappe.get_attr(hook_path)() or []
		except Exception as e:
			frappe.log_error(
				message=f"sidebar_role_defaults hook failed: {hook_path}\n{e}",
				title="dcnet_sidebar_routing boot",
			)
			continue

		for cfg in cfg_list:
			roles = set(cfg.get("roles") or [])
			if not (roles & user_roles):
				continue
			sidebar_name = cfg.get("sidebar")
			priority = cfg.get("priority", 10)
			if not sidebar_name:
				continue
			_add_sidebar_items(defaults, sidebar_name, priority, "app", seen)

	bootinfo["workspace_defaults"] = defaults
	bootinfo["user_allowed_modules"] = get_allowed_modules(user)
	bootinfo["workspace_sidebar_modules"] = _get_workspace_sidebar_modules()


def _add_sidebar_items(defaults, sidebar_name, priority, source, seen):
	"""Read all Link items in `sidebar_name` and register them as default candidates."""
	if not frappe.db.exists("Workspace Sidebar", sidebar_name):
		return
	try:
		sb_doc = frappe.get_doc("Workspace Sidebar", sidebar_name)
	except Exception:
		return
	for item in sb_doc.items:
		if item.type != "Link" or not item.link_to:
			continue
		key = (item.link_to, sidebar_name)
		if key in seen:
			continue
		seen.add(key)
		defaults.setdefault(item.link_to, []).append({
			"sidebar": sidebar_name,
			"priority": priority,
			"source": source,
		})


def get_allowed_modules(user):
	"""Modules user can access = all modules - User.block_modules.

	Administrator bypasses block_modules.
	"""
	all_modules = [m.name for m in frappe.get_all("Module Def", fields=["name"])]
	if user == "Administrator":
		return all_modules

	try:
		user_doc = frappe.get_doc("User", user)
		blocked = {b.module for b in (user_doc.block_modules or []) if getattr(b, "module", None)}
	except Exception:
		blocked = set()

	return [m for m in all_modules if m not in blocked]


def _get_workspace_sidebar_modules():
	"""Map of {sidebar_name: module} for JS module filtering."""
	rows = frappe.get_all("Workspace Sidebar", fields=["name", "module"])
	return {r.name: r.module for r in rows if r.module}
