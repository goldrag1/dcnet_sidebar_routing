app_name = "dcnet_sidebar_routing"
app_title = "DCNet Sidebar Routing"
app_publisher = "DCNet"
app_description = "Context-primary workspace sidebar router for Frappe v16. Prevents auto-switching when entities are shared across multiple sidebars. Apps register smart defaults via sidebar_role_defaults hook."
app_email = "info@dcnet.vn"
app_license = "mit"

required_apps = ["frappe"]

# ── Asset bundle ──
# Loaded AFTER desk.bundle.js (default for app_include_js) — patches
# frappe.ui.Sidebar.set_workspace_sidebar with 3-tier resolver.
app_include_js = ["sidebar.bundle.js"]

# ── Boot session ──
# Emits workspace_defaults + user_allowed_modules + workspace_sidebar_modules
# to bootinfo for the JS resolver.
boot_session = "dcnet_sidebar_routing.boot.boot_session"

# ── Hook contract for downstream apps ──
# Other apps register their sidebar role defaults via:
#   sidebar_role_defaults = "myapp.sidebar_defaults.get_defaults"
# where get_defaults() returns:
#   [{"sidebar": "<workspace-sidebar-name>", "roles": ["Role A"], "priority": 10}, ...]
# See docs/integration.md for full guide.
