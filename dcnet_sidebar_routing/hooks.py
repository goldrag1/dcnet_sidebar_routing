app_name = "dcnet_sidebar_routing"
app_title = "DCNet Sidebar Routing"
app_publisher = "DCNet"
app_description = "Module-aware role-gated workspace sidebar router for Frappe v16. Lets custom apps register sidebar defaults per role."
app_email = "info@dcnet.vn"
app_license = "mit"

required_apps = ["frappe"]

# ── Custom Fields shipped (Workspace Sidebar + User) ──
fixtures = [
    {"dt": "Custom Field", "filters": [["module", "=", "DCNet Sidebar Routing"]]},
]

# ── Asset bundles ──
# Both bundles patch desk.bundle.js — must load AFTER it (default for app_include_*).
app_include_js = [
    "sidebar.bundle.js",          # 4-tier sidebar selection + module filter
    "user_form.bundle.js",        # Default Sidebars UI on User form
]
app_include_css = [
    "user_form.bundle.css",
]

# ── Boot session — emit workspace_defaults + user_allowed_modules ──
boot_session = "dcnet_sidebar_routing.boot.boot_session"

# ── Hook contract for downstream apps ──
# Other apps register their sidebar role defaults via:
#   sidebar_role_defaults = "myapp.sidebar_defaults.get_defaults"
# where get_defaults() returns:
#   [{"sidebar": "<workspace-sidebar-name>", "roles": ["Role A"], "priority": 10}, ...]
# See docs/integration.md for full guide.
