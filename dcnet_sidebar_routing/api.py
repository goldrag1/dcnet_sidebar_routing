"""Whitelisted methods for User form Default Sidebars UI.

See docs/architecture.md §4 for full design.
"""

import json

import frappe
from frappe import _

from dcnet_sidebar_routing.boot import (
	PRIORITY_BOOST_DB,
	get_allowed_modules,
)


def _check_permission(user):
	"""Only the user themselves or a System Manager may read/edit overrides."""
	if frappe.session.user == user:
		return
	if "System Manager" in frappe.get_roles(frappe.session.user):
		return
	frappe.throw(_("Not permitted"), frappe.PermissionError)


def _resolve_auto_default(entity, viable, user_roles, user):
	"""Compute what would be picked if user had no explicit override.

	Mirrors boot.py logic but for the per-entity case.
	Order: Layer B (DB) wins over Layer A (app), then Frappe fallback (first viable).
	"""
	viable_names = {v["sidebar"] for v in viable}
	candidates = []  # [(priority, sidebar, source)]

	# Layer A — from all apps' sidebar_role_defaults hooks
	for hook_path in frappe.get_hooks("sidebar_role_defaults") or []:
		try:
			cfg_list = frappe.get_attr(hook_path)() or []
		except Exception:
			continue
		for cfg in cfg_list:
			if not (set(cfg.get("roles") or []) & user_roles):
				continue
			sb_name = cfg.get("sidebar")
			if not sb_name or sb_name not in viable_names:
				continue
			if not _sidebar_links_to_entity(sb_name, entity):
				continue
			candidates.append((cfg.get("priority", 10), sb_name, "app"))

	# Layer B — Workspace Sidebar Custom Field
	db_sidebars = frappe.get_all(
		"Workspace Sidebar",
		fields=["name", "default_priority"],
	)
	for sb in db_sidebars:
		if sb.name not in viable_names:
			continue
		try:
			sb_doc = frappe.get_doc("Workspace Sidebar", sb.name)
		except Exception:
			continue
		sb_roles_table = sb_doc.get("default_for_roles") or []
		sb_roles = {r.role for r in sb_roles_table if getattr(r, "role", None)}
		if not sb_roles or not (sb_roles & user_roles):
			continue
		if not _sidebar_links_to_entity(sb.name, entity):
			continue
		priority = (sb.get("default_priority") or 10) + PRIORITY_BOOST_DB
		candidates.append((priority, sb.name, "db"))

	if candidates:
		candidates.sort(key=lambda x: -x[0])
		return candidates[0][1]

	# Frappe fallback: first viable
	return viable[0]["sidebar"] if viable else None


def _sidebar_links_to_entity(sidebar_name, entity):
	"""Check if `sidebar_name` has a Link item pointing to `entity`."""
	try:
		sb_doc = frappe.get_doc("Workspace Sidebar", sidebar_name)
	except Exception:
		return False
	for item in sb_doc.items:
		if item.type == "Link" and item.link_to == entity:
			return True
	return False


@frappe.whitelist()
def get_user_sidebar_conflicts(user):
	"""Return entities with multiple viable sidebars for this user.

	Result shape:
	{
	  "conflicts": [
	    {
	      "entity": "Sales Invoice",
	      "module": "Accounts",
	      "viable": [{"sidebar": "Accounting", "module": "Accounts", "label": "..."}, ...],
	      "auto_default": "VN Accounting"
	    }, ...
	  ],
	  "current_overrides": {"Sales Invoice": "Accounting", ...}
	}
	"""
	_check_permission(user)

	allowed = set(get_allowed_modules(user))
	user_roles = set(frappe.get_roles(user))

	# Build entity → viable sidebars map
	entity_sidebars = {}
	all_sidebars = frappe.get_all("Workspace Sidebar", fields=["name", "module"])
	for sb in all_sidebars:
		# Sidebar with no module → treat as universally viable
		if sb.module and sb.module not in allowed:
			continue
		try:
			sb_doc = frappe.get_doc("Workspace Sidebar", sb.name)
		except Exception:
			continue
		for item in sb_doc.items:
			if item.type == "Link" and item.link_to:
				entity_sidebars.setdefault(item.link_to, []).append({
					"sidebar": sb.name,
					"module": sb.module or "",
					"label": item.label or sb.name,
				})

	# Filter to conflicts only (>1 viable sidebar) + dedupe by sidebar name
	conflicts = []
	for entity in sorted(entity_sidebars.keys()):
		viable = entity_sidebars[entity]
		seen_names = set()
		unique = []
		for v in viable:
			if v["sidebar"] in seen_names:
				continue
			seen_names.add(v["sidebar"])
			unique.append(v)
		if len(unique) <= 1:
			continue
		conflicts.append({
			"entity": entity,
			"module": unique[0]["module"],
			"viable": unique,
			"auto_default": _resolve_auto_default(entity, unique, user_roles, user),
		})

	# Read current overrides + auto-prune entities no longer in conflicts
	overrides_raw = frappe.db.get_value("User", user, "default_sidebar_overrides") or "{}"
	try:
		overrides = json.loads(overrides_raw)
		if not isinstance(overrides, dict):
			overrides = {}
	except (json.JSONDecodeError, ValueError):
		overrides = {}

	valid_entities = {c["entity"] for c in conflicts}
	for c in conflicts:
		viable_names = {v["sidebar"] for v in c["viable"]}
		if c["entity"] in overrides and overrides[c["entity"]] not in viable_names:
			del overrides[c["entity"]]
	overrides = {k: v for k, v in overrides.items() if k in valid_entities}

	return {"conflicts": conflicts, "current_overrides": overrides}


@frappe.whitelist()
def save_user_sidebar_overrides(user, overrides):
	"""Persist user's per-entity sidebar overrides as JSON."""
	_check_permission(user)

	if isinstance(overrides, str):
		try:
			overrides = json.loads(overrides) if overrides else {}
		except (json.JSONDecodeError, ValueError):
			frappe.throw(_("Invalid overrides JSON"))

	if not isinstance(overrides, dict):
		frappe.throw(_("Overrides must be an object"))

	# Drop empty/null values (= back to Auto)
	cleaned = {k: v for k, v in overrides.items() if k and v}

	frappe.db.set_value(
		"User",
		user,
		"default_sidebar_overrides",
		json.dumps(cleaned, ensure_ascii=False),
		update_modified=False,
	)
	return cleaned
