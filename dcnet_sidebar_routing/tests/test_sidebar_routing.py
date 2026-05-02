"""Integration tests for dcnet_sidebar_routing.

Run via:
  bench --site <site> console
  >>> import unittest
  >>> from dcnet_sidebar_routing.tests.test_sidebar_routing import *
  >>> unittest.TextTestRunner().run(unittest.TestLoader().loadTestsFromTestCase(TestSidebarRouting))

Tests assume vn_accounting is installed (registers `sidebar_role_defaults` hook
that pins VN Accounting sidebar for Accounts User/Manager — Layer A baseline).
On a different bench, replace expectations accordingly.
"""

import json
import unittest

import frappe

from dcnet_sidebar_routing.boot import (
	PRIORITY_BOOST_DB,
	PRIORITY_BOOST_USER,
	boot_session,
	get_allowed_modules,
)
from dcnet_sidebar_routing.api import (
	get_user_sidebar_conflicts,
	save_user_sidebar_overrides,
)

# Keep _get_allowed_modules alias for tests that referenced the underscore name
_get_allowed_modules = get_allowed_modules

TEST_USER_PREFIX = "dsr_test_sidebar_"


def _create_test_user(suffix, roles, block_modules=None):
	"""Create a test user with given roles and optionally block_modules."""
	email = f"{TEST_USER_PREFIX}{suffix}@example.com"
	if frappe.db.exists("User", email):
		frappe.delete_doc("User", email, force=True, ignore_permissions=True)

	user = frappe.new_doc("User")
	user.email = email
	user.first_name = f"Test {suffix}"
	user.send_welcome_email = 0
	user.enabled = 1
	user.user_type = "System User"
	for role in roles:
		user.append("roles", {"role": role})
	for mod in (block_modules or []):
		user.append("block_modules", {"module": mod})
	user.insert(ignore_permissions=True)
	frappe.db.commit()
	return email


def _all_modules():
	return [m.name for m in frappe.get_all("Module Def", fields=["name"])]


class TestSidebarRouting(unittest.TestCase):
	@classmethod
	def setUpClass(cls):
		# Need at least "Accounts" module for Layer A to apply
		# and at least 1 sidebar with module="Accounts" (e.g., "VN Accounting" if installed)
		if not frappe.db.exists("Workspace Sidebar", "VN Accounting"):
			cls.skipTest("VN Accounting sidebar not installed")
		cls.original_user = frappe.session.user

	@classmethod
	def tearDownClass(cls):
		frappe.set_user(cls.original_user)
		# Cleanup test users
		for u in frappe.get_all("User", filters=[["email", "like", f"{TEST_USER_PREFIX}%"]]):
			frappe.delete_doc("User", u.name, force=True, ignore_permissions=True)
		frappe.db.commit()

	def setUp(self):
		frappe.set_user("Administrator")

	# ── Layer A — App default ──

	def test_accounts_user_gets_vn_accounting_via_layer_a(self):
		"""Accounts User should auto-pin VN Accounting via APP_SIDEBAR_DEFAULTS."""
		user = _create_test_user(
			"accounts_only",
			roles=["Accounts User"],
			block_modules=[m for m in _all_modules() if m != "Accounts"],
		)
		frappe.set_user(user)
		bootinfo = {}
		boot_session(bootinfo)
		defaults = bootinfo.get("workspace_defaults", {})

		# Sales Invoice should have VN Accounting as a default (since SI is in VN Accounting sidebar)
		# Plus possibly other sidebars that link Sales Invoice + are in Accounts module
		si_defaults = defaults.get("Sales Invoice", [])
		layer_a_entries = [d for d in si_defaults if d["source"] == "app" and d["sidebar"] == "VN Accounting"]
		self.assertEqual(len(layer_a_entries), 1, f"Expected 1 Layer A entry for VN Accounting; got: {si_defaults}")
		self.assertEqual(layer_a_entries[0]["priority"], 10)

	def test_sales_user_gets_no_layer_a_default(self):
		"""User without Accounts role → Layer A doesn't apply."""
		user = _create_test_user(
			"sales_only",
			roles=["Sales User"],
			block_modules=[m for m in _all_modules() if m != "Selling"],
		)
		frappe.set_user(user)
		bootinfo = {}
		boot_session(bootinfo)
		defaults = bootinfo.get("workspace_defaults", {})

		# No entity should have VN Accounting in defaults from Layer A
		for entity, defs in defaults.items():
			for d in defs:
				if d["source"] == "app" and d["sidebar"] == "VN Accounting":
					self.fail(f"Sales user got Layer A entry: {entity} → {d}")

	# ── Module filter ──

	def test_allowed_modules_excludes_blocked(self):
		"""User with block_modules → those modules not in allowed_modules."""
		user = _create_test_user(
			"blocked_modules",
			roles=["Accounts User", "Sales User"],
			block_modules=["Selling", "Stock"],
		)
		frappe.set_user(user)
		allowed = _get_allowed_modules(user)
		self.assertNotIn("Selling", allowed)
		self.assertNotIn("Stock", allowed)
		self.assertIn("Accounts", allowed)

	def test_administrator_bypasses_block_modules(self):
		"""Administrator returns all modules regardless."""
		allowed = _get_allowed_modules("Administrator")
		all_mods = _all_modules()
		self.assertEqual(set(allowed), set(all_mods))

	# ── Layer C — User override ──

	def test_user_override_appears_with_user_priority(self):
		"""User.default_sidebar_overrides JSON shows up in defaults with priority 1010."""
		user = _create_test_user(
			"with_override",
			roles=["Accounts User"],
			block_modules=[m for m in _all_modules() if m != "Accounts"],
		)
		frappe.db.set_value(
			"User", user, "default_sidebar_overrides",
			json.dumps({"Journal Entry": "Accounting"}),
			update_modified=False,
		)
		frappe.db.commit()

		frappe.set_user(user)
		bootinfo = {}
		boot_session(bootinfo)
		je_defaults = bootinfo.get("workspace_defaults", {}).get("Journal Entry", [])
		user_entries = [d for d in je_defaults if d["source"] == "user"]
		self.assertEqual(len(user_entries), 1)
		self.assertEqual(user_entries[0]["sidebar"], "Accounting")
		self.assertEqual(user_entries[0]["priority"], PRIORITY_BOOST_USER + 10)

	def test_invalid_override_json_fails_soft(self):
		"""Malformed JSON in default_sidebar_overrides shouldn't break boot."""
		user = _create_test_user(
			"bad_json",
			roles=["Accounts User"],
		)
		frappe.db.set_value(
			"User", user, "default_sidebar_overrides", "not-valid-json",
			update_modified=False,
		)
		frappe.db.commit()

		frappe.set_user(user)
		bootinfo = {}
		# Should not raise
		boot_session(bootinfo)
		self.assertIn("workspace_defaults", bootinfo)

	# ── sidebar_api.get_user_sidebar_conflicts ──

	def test_conflicts_only_returns_multiple_viable(self):
		"""Result should only include entities with >1 viable sidebar."""
		user = _create_test_user(
			"conflict_check",
			roles=["Accounts User"],
			block_modules=[m for m in _all_modules() if m != "Accounts"],
		)
		frappe.set_user("Administrator")
		result = get_user_sidebar_conflicts(user)

		for c in result["conflicts"]:
			self.assertGreater(len(c["viable"]), 1, f"Entity {c['entity']} has only {len(c['viable'])} viable")
			self.assertIn("auto_default", c)
			self.assertIn(c["auto_default"], [v["sidebar"] for v in c["viable"]] + [None])

	def test_save_overrides_drops_empty_values(self):
		"""save_user_sidebar_overrides should drop empty/null entries."""
		user = _create_test_user("save_test", roles=["Accounts User"])
		frappe.set_user("Administrator")

		result = save_user_sidebar_overrides(user, {
			"Sales Invoice": "VN Accounting",
			"Payment Entry": "",  # should drop
			"Journal Entry": None,  # should drop
		})
		self.assertEqual(result, {"Sales Invoice": "VN Accounting"})

		# Verify in DB
		stored = json.loads(
			frappe.db.get_value("User", user, "default_sidebar_overrides")
		)
		self.assertEqual(stored, {"Sales Invoice": "VN Accounting"})

	def test_save_overrides_accepts_string(self):
		"""save_user_sidebar_overrides should accept JSON string input (frappe.call serialization)."""
		user = _create_test_user("save_str_test", roles=["Accounts User"])
		frappe.set_user("Administrator")

		payload = json.dumps({"Sales Invoice": "Accounting"})
		result = save_user_sidebar_overrides(user, payload)
		self.assertEqual(result, {"Sales Invoice": "Accounting"})

	def test_permission_denied_for_other_user(self):
		"""Non-System Manager cannot read another user's conflicts."""
		user_a = _create_test_user("perm_a", roles=["Accounts User"])
		user_b = _create_test_user("perm_b", roles=["Accounts User"])
		frappe.set_user(user_a)
		with self.assertRaises(frappe.PermissionError):
			get_user_sidebar_conflicts(user_b)

	def test_user_can_read_own_conflicts(self):
		"""User reading their own conflicts is allowed."""
		user = _create_test_user("perm_self", roles=["Accounts User"])
		frappe.set_user(user)
		result = get_user_sidebar_conflicts(user)
		self.assertIn("conflicts", result)


def _run_all():
	"""Entrypoint for `bench execute dcnet_sidebar_routing.tests.test_sidebar_routing._run_all`."""
	loader = unittest.TestLoader()
	suite = loader.loadTestsFromTestCase(TestSidebarRouting)
	runner = unittest.TextTestRunner(verbosity=2)
	result = runner.run(suite)
	if result.failures or result.errors:
		raise SystemExit(1)
	return f"PASS: {result.testsRun} tests"
