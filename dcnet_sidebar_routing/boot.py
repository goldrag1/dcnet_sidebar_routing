"""Boot session for dcnet_sidebar_routing v0.3.0 — pure context.

Emits 2 keys into bootinfo for the JS sidebar resolver:
  - user_allowed_modules: list of module names (all - User.block_modules)
  - workspace_sidebar_modules: {sidebar_name: module_name}

The JS resolver uses these to compute `viable = candidates ∩ allowed_modules`
before applying its 2-tier algorithm:
  Tier 1: Live/recent context (this.sidebar_title || sessionStorage → localStorage TTL)
  Tier 2: Frappe core fallback (filter_sidebars_from_app + module map)

See docs/architecture.md for full design.
"""

import frappe


def boot_session(bootinfo):
	bootinfo["user_allowed_modules"] = get_allowed_modules(frappe.session.user)
	bootinfo["workspace_sidebar_modules"] = _get_workspace_sidebar_modules()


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
