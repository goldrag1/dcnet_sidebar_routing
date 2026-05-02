"""Integration tests for dcnet_sidebar_routing v0.2.0.

Tests focus on the 3-tier algorithm:
  - Layer A app hook contributions
  - Module filtering (User.block_modules)
  - Allowed modules computation

UI-related tests (Layer B/C, User form, API endpoints) removed in v0.2.0
since those mechanisms were deleted in favor of context-primary resolution.

Run via:
  bench --site <site> console
  >>> from dcnet_sidebar_routing.tests.test_sidebar_routing import _run_all
  >>> _run_all()

Tests assume vn_accounting is installed (registers `sidebar_role_defaults`
hook that pins VN Accounting sidebar for Accounts User/Manager — Layer A
baseline). On a different bench, replace expectations accordingly.
"""

import unittest

import frappe

from dcnet_sidebar_routing.boot import (
	boot_session,
	get_allowed_modules,
)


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
		if not frappe.db.exists("Workspace Sidebar", "VN Accounting"):
			cls.skipTest("VN Accounting sidebar not installed")
		cls.original_user = frappe.session.user

	@classmethod
	def tearDownClass(cls):
		frappe.set_user(cls.original_user)
		for u in frappe.get_all("User", filters=[["email", "like", f"{TEST_USER_PREFIX}%"]]):
			frappe.delete_doc("User", u.name, force=True, ignore_permissions=True)
		frappe.db.commit()

	def setUp(self):
		frappe.set_user("Administrator")

	# ── Layer A app hook ──

	def test_accounts_user_gets_vn_accounting_via_layer_a(self):
		"""Accounts User should auto-pin VN Accounting via vn_accounting's hook."""
		user = _create_test_user(
			"accounts_only",
			roles=["Accounts User"],
			block_modules=[m for m in _all_modules() if m != "Accounts"],
		)
		frappe.set_user(user)
		bootinfo = {}
		boot_session(bootinfo)
		defaults = bootinfo.get("workspace_defaults", {})

		si_defaults = defaults.get("Sales Invoice", [])
		layer_a_entries = [
			d for d in si_defaults
			if d["source"] == "app" and d["sidebar"] == "VN Accounting"
		]
		self.assertEqual(
			len(layer_a_entries), 1,
			f"Expected 1 Layer A entry for VN Accounting; got: {si_defaults}",
		)
		self.assertEqual(layer_a_entries[0]["priority"], 10)

	def test_sales_user_gets_no_layer_a_default(self):
		"""User without Accounts role → vn_accounting's hook doesn't apply."""
		user = _create_test_user(
			"sales_only",
			roles=["Sales User"],
			block_modules=[m for m in _all_modules() if m != "Selling"],
		)
		frappe.set_user(user)
		bootinfo = {}
		boot_session(bootinfo)
		defaults = bootinfo.get("workspace_defaults", {})

		for entity, defs in defaults.items():
			for d in defs:
				if d["source"] == "app" and d["sidebar"] == "VN Accounting":
					self.fail(f"Sales user got VN Accounting Layer A entry: {entity} → {d}")

	# ── Module filter ──

	def test_allowed_modules_excludes_blocked(self):
		"""User with block_modules → those modules not in allowed_modules."""
		user = _create_test_user(
			"blocked_modules",
			roles=["Accounts User", "Sales User"],
			block_modules=["Selling", "Stock"],
		)
		frappe.set_user(user)
		allowed = get_allowed_modules(user)
		self.assertNotIn("Selling", allowed)
		self.assertNotIn("Stock", allowed)
		self.assertIn("Accounts", allowed)

	def test_administrator_bypasses_block_modules(self):
		"""Administrator returns all modules regardless."""
		allowed = get_allowed_modules("Administrator")
		all_mods = _all_modules()
		self.assertEqual(set(allowed), set(all_mods))

	# ── Bootinfo emit ──

	def test_bootinfo_emits_sidebar_modules_map(self):
		"""bootinfo.workspace_sidebar_modules should contain {sidebar: module}."""
		user = _create_test_user("boot_check", roles=["Accounts User"])
		frappe.set_user(user)
		bootinfo = {}
		boot_session(bootinfo)
		sb_modules = bootinfo.get("workspace_sidebar_modules", {})
		self.assertIsInstance(sb_modules, dict)
		# VN Accounting sidebar must be in the map (assumes it's installed)
		self.assertIn("VN Accounting", sb_modules)


def _run_all():
	"""Entrypoint for `bench execute dcnet_sidebar_routing.tests.test_sidebar_routing._run_all`."""
	loader = unittest.TestLoader()
	suite = loader.loadTestsFromTestCase(TestSidebarRouting)
	runner = unittest.TextTestRunner(verbosity=2)
	result = runner.run(suite)
	if result.failures or result.errors:
		raise SystemExit(1)
	return f"PASS: {result.testsRun} tests"
