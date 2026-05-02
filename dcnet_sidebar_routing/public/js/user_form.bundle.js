/**
 * User form — Default Sidebars override UI.
 *
 * Renders into HTML field `default_sidebars_html` (under "Default Sidebars"
 * section in Roles & Permissions tab). Shows only entities with >1 viable
 * sidebar for this user, with a button-group toggle to override the auto-
 * default.
 *
 * Saves selection as JSON to hidden field `default_sidebar_overrides`.
 *
 * See: docs/specs/2026-05-02-sidebar-role-gating.md §4
 */

frappe.ui.form.on("User", {
	refresh(frm) {
		if (frm.is_new()) return;
		if (!frm.fields_dict.default_sidebars_html) return;
		_renderDefaultSidebarsUI(frm);
	},
	block_modules_add(frm) { _renderDefaultSidebarsUI(frm); },
	block_modules_remove(frm) { _renderDefaultSidebarsUI(frm); },
	roles_add(frm) { _renderDefaultSidebarsUI(frm); },
	roles_remove(frm) { _renderDefaultSidebarsUI(frm); },
});

async function _renderDefaultSidebarsUI(frm) {
	const $wrapper = $(frm.fields_dict.default_sidebars_html.wrapper);
	$wrapper.empty().html('<div class="vna-sidebar-loading text-muted">Đang tải...</div>');

	let response;
	try {
		response = await frappe.call({
			method: "vn_accounting.sidebar_api.get_user_sidebar_conflicts",
			args: { user: frm.doc.name },
		});
	} catch (e) {
		$wrapper.empty().html(`
			<div class="vna-sidebar-error">
				<i class="fa fa-exclamation-circle"></i>
				Không tải được dữ liệu sidebar conflict. ${e.message || ""}
			</div>
		`);
		return;
	}

	const { conflicts = [], current_overrides = {} } = response.message || {};

	if (!conflicts.length) {
		$wrapper.empty().html(`
			<div class="vna-sidebar-empty">
				<div class="vna-sidebar-empty-icon">✓</div>
				<div class="vna-sidebar-empty-body">
					<strong>Không có sidebar conflict</strong>
					<p>Sidebar tự động chọn theo module được phân công cho user này.</p>
				</div>
			</div>
		`);
		// Also clear the hidden field if there were stale overrides
		if (frm.doc.default_sidebar_overrides && frm.doc.default_sidebar_overrides !== "{}") {
			frm.set_value("default_sidebar_overrides", "{}");
		}
		return;
	}

	// Build conflict UI
	const $list = $('<div class="vna-sidebar-conflicts"></div>');

	const overrideCount = Object.keys(current_overrides).length;
	$list.append(`
		<div class="vna-sidebar-intro">
			<i class="fa fa-info-circle"></i>
			User này có <strong>${conflicts.length}</strong> entity bị conflict sidebar.
			${overrideCount ? `Đang override <strong>${overrideCount}</strong>.` : "Đang dùng default tự động."}
		</div>
	`);

	for (const c of conflicts) {
		const current = current_overrides[c.entity];
		const $row = $(`<div class="vna-sidebar-row" data-entity="${frappe.utils.escape_html(c.entity)}"></div>`);
		$row.append(`
			<div class="vna-sidebar-row-header">
				<strong>${frappe.utils.escape_html(c.entity)}</strong>
				<span class="vna-sidebar-module">${frappe.utils.escape_html(c.module || "—")}</span>
			</div>
		`);
		const $btns = $('<div class="vna-sidebar-buttons"></div>');

		// Auto button — first, default if no override
		const autoActive = !current;
		$btns.append(`
			<button type="button" class="vna-sidebar-btn ${autoActive ? "active" : ""}" data-value="">
				<span class="vna-sidebar-btn-label">Auto</span>
				<span class="vna-sidebar-btn-meta">→ ${frappe.utils.escape_html(c.auto_default || "(none)")}</span>
			</button>
		`);

		// Each viable sidebar
		for (const v of c.viable) {
			const active = current === v.sidebar;
			$btns.append(`
				<button type="button" class="vna-sidebar-btn ${active ? "active" : ""}" data-value="${frappe.utils.escape_html(v.sidebar)}">
					<span class="vna-sidebar-btn-label">${frappe.utils.escape_html(v.sidebar)}</span>
				</button>
			`);
		}

		$row.append($btns);
		$list.append($row);
	}

	// Reset button
	$list.append(`
		<div class="vna-sidebar-actions">
			<button type="button" class="btn btn-default btn-sm vna-sidebar-reset">
				<i class="fa fa-undo"></i> Reset all to Auto
			</button>
		</div>
	`);

	$wrapper.empty().append($list);

	// ── Click handlers ──
	$wrapper.off("click.vna-sidebar");

	$wrapper.on("click.vna-sidebar", ".vna-sidebar-btn", function (e) {
		e.preventDefault();
		const $btn = $(this);
		const $row = $btn.closest(".vna-sidebar-row");
		$row.find(".vna-sidebar-btn").removeClass("active");
		$btn.addClass("active");

		const entity = $row.data("entity");
		const value = $btn.data("value");

		let overrides;
		try {
			overrides = JSON.parse(frm.doc.default_sidebar_overrides || "{}");
		} catch {
			overrides = {};
		}
		if (value) overrides[entity] = value;
		else delete overrides[entity];

		frm.set_value("default_sidebar_overrides", JSON.stringify(overrides));
	});

	$wrapper.on("click.vna-sidebar", ".vna-sidebar-reset", function (e) {
		e.preventDefault();
		frm.set_value("default_sidebar_overrides", "{}");
		_renderDefaultSidebarsUI(frm);
	});
}
