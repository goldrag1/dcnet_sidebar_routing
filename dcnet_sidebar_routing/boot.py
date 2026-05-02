"""Boot session for dcnet_sidebar_routing.

Emits 3 keys into bootinfo:
  - workspace_defaults: {entity: [{sidebar, priority, source}]}
  - user_allowed_modules: list of module names (all - User.block_modules)
  - workspace_sidebar_modules: {sidebar_name: module_name}

Layers (highest priority first):
  - Layer C (priority 1010): User.default_sidebar_overrides (per-user)
  - Layer B (priority +100):  Workspace Sidebar.default_for_roles (per-role)
  - Layer A (priority 10):    Each app contributes via `sidebar_role_defaults` hook

JS sidebar.bundle.js consumes these to drive 4-tier sidebar selection.
See docs/architecture.md for full design.
"""

import json

import frappe

# Priority offsets so source ordering is implicit in the priority value.
PRIORITY_BOOST_DB = 100
PRIORITY_BOOST_USER = 1000


def boot_session(bootinfo):
	user = frappe.session.user
	user_roles = set(frappe.get_roles(user))
	defaults = {}  # {entity: [{sidebar, priority, source}]}
	seen = set()  # (entity, sidebar) pairs to dedupe across layers

	# ── Layer A: collect from ALL installed apps via hook ──
	# Each app registers in its hooks.py:
	#   sidebar_role_defaults = "myapp.sidebar_defaults.get_defaults"
	# get_defaults() returns: [{"sidebar": "...", "roles": [...], "priority": 10}, ...]
	for hook_path in frappe.get_hooks("sidebar_role_defaults") or []:
		try:
			get_defaults_fn = frappe.get_attr(hook_path)
			cfg_list = get_defaults_fn() or []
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

	# ── Layer B: Workspace Sidebar Custom Field default_for_roles ──
	# Field may not exist yet on first migrate; guard.
	try:
		db_sidebars = frappe.get_all(
			"Workspace Sidebar",
			fields=["name", "default_priority"],
		)
	except Exception:
		db_sidebars = []

	for sb in db_sidebars:
		try:
			sb_doc = frappe.get_doc("Workspace Sidebar", sb.name)
		except Exception:
			continue
		sb_roles_table = sb_doc.get("default_for_roles") or []
		sb_roles = {r.role for r in sb_roles_table if getattr(r, "role", None)}
		if not sb_roles or not (sb_roles & user_roles):
			continue
		priority = (sb.get("default_priority") or 10) + PRIORITY_BOOST_DB
		_add_sidebar_items(defaults, sb.name, priority, "db", seen)

	# ── Layer C: per-user override JSON ──
	# Field may not exist yet; fail soft.
	try:
		overrides_raw = frappe.db.get_value("User", user, "default_sidebar_overrides")
	except Exception:
		overrides_raw = None
	if overrides_raw:
		try:
			overrides = json.loads(overrides_raw)
			if isinstance(overrides, dict):
				for entity, sidebar_name in overrides.items():
					if not entity or not sidebar_name:
						continue
					defaults.setdefault(entity, []).append({
						"sidebar": sidebar_name,
						"priority": PRIORITY_BOOST_USER + 10,
						"source": "user",
					})
		except (json.JSONDecodeError, ValueError):
			pass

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
