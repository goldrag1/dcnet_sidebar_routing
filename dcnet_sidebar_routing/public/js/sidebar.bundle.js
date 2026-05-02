/**
 * Fix: Frappe v16 Workspace Sidebar ignores `route_options` on DocType links.
 * Only `filters` property is checked. This override adds route_options support
 * for DocType link items without patching Frappe core.
 *
 * Monkey-patches frappe.ui.sidebar_item.TypeLink.prototype.get_path
 */

(function () {
	if (!frappe.ui?.sidebar_item?.TypeLink) {
		console.warn("[vn_accounting] sidebar_item.TypeLink not found, route_options patch skipped");
		return;
	}

	const OriginalGetPath = frappe.ui.sidebar_item.TypeLink.prototype.get_path;

	frappe.ui.sidebar_item.TypeLink.prototype.get_path = function () {
		// DocType links with route_options: encode into URL query params
		if (
			this.item.type === "Link" &&
			this.item.link_type === "DocType" &&
			this.item.route_options &&
			!this.item.filters
		) {
			let args = {
				type: this.item.link_type,
				name: this.item.link_to,
				tab: this.item.tab,
				doc_view: "List",
				route_options: JSON.parse(this.item.route_options),
			};
			return frappe.utils.generate_route(args);
		}

		// Report links with route_options: append as URL query params
		// Query reports read filter values from URL params on full/SPA load
		if (
			this.item.type === "Link" &&
			this.item.link_type === "Report" &&
			this.item.route_options
		) {
			let path = OriginalGetPath.call(this);
			const params = JSON.parse(this.item.route_options);
			const qs = Object.entries(params)
				.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
				.join("&");
			return path + (path.includes("?") ? "&" : "?") + qs;
		}

		// All other cases: use original implementation
		return OriginalGetPath.call(this);
	};

	// Track which sidebar item label was clicked for active highlight matching
	// Also set frappe.route_options for Report links (query reports read it on load)
	$(document).on("click", ".item-anchor", function () {
		const label = $(this).find(".sidebar-item-label").text().trim()
			|| $(this).text().trim();
		if (label) {
			window._vna_last_clicked_sidebar = label;
			setTimeout(() => { window._vna_last_clicked_sidebar = null; }, 3000);
		}

	});
})();

/**
 * Auto-accordion for workspace sidebar sections.
 *
 * Architecture:
 * - initAccordion(): runs ONCE per sidebar DOM — attaches click delegation, collapses all.
 * - expandActiveSection(): runs on every page-change AFTER Frappe sets active item.
 *   Finds .active-sidebar, expands its parent section, collapses others.
 *   No race condition because it waits 1s for Frappe + our is_route_in_sidebar patch.
 */
(function () {
	const STORAGE_KEY = "vn_sidebar_open";

	function isKeToanSidebar() {
		const header = document.querySelector(".body-sidebar .sidebar-header");
		if (header && header.textContent.trim().includes("VN Accounting")) return true;
		return !!document.querySelector(".body-sidebar [item-name='Tổng quan']");
	}

	function getSections() {
		return document.querySelectorAll(".body-sidebar .standard-sidebar-item.indent");
	}

	function getItemsForSection(sectionHeader) {
		const container = sectionHeader.closest(".sidebar-item-container");
		if (container) {
			const childContainer = container.querySelector(".sidebar-child-item");
			if (childContainer) {
				return [...childContainer.querySelectorAll(":scope > .sidebar-item-container")];
			}
		}
		const items = [];
		let next = sectionHeader.nextElementSibling;
		while (next && !next.classList.contains("indent")) {
			items.push(next);
			next = next.nextElementSibling;
		}
		return items;
	}

	function collapseSection(header) {
		getItemsForSection(header).forEach((item) => (item.style.display = "none"));
		header.classList.add("vna-collapsed");
	}

	function expandSection(header) {
		getItemsForSection(header).forEach((item) => (item.style.display = ""));
		header.classList.remove("vna-collapsed");
		localStorage.setItem(STORAGE_KEY, header.textContent.trim());
	}

	function collapseAll() {
		getSections().forEach(collapseSection);
	}

	/** Expand the section containing .active-sidebar, or fallback to localStorage/first */
	function expandActiveSection() {
		const sidebar = document.querySelector(".body-sidebar");
		if (!sidebar || !isKeToanSidebar()) return;

		const sections = getSections();
		if (!sections.length) return;

		// Find section containing the active item
		let targetSection = null;
		const activeItem = sidebar.querySelector(".active-sidebar");
		if (activeItem) {
			for (const header of sections) {
				const container = header.closest(".sidebar-item-container");
				if (container && container.contains(activeItem)) {
					targetSection = header;
					break;
				}
			}
		}

		// Fallback to localStorage
		if (!targetSection) {
			const saved = localStorage.getItem(STORAGE_KEY);
			if (saved) {
				for (const header of sections) {
					if (header.textContent.trim() === saved) {
						targetSection = header;
						break;
					}
				}
			}
		}

		// Fallback to first section
		if (!targetSection) targetSection = sections[0];

		// Collapse all, expand target
		sections.forEach((s) => {
			if (s === targetSection) expandSection(s);
			else collapseSection(s);
		});
	}

	/** Init accordion ONCE — attach click handler + initial collapse */
	function initAccordion() {
		const sidebar = document.querySelector(".body-sidebar");
		if (!sidebar || !isKeToanSidebar()) return false;
		if (!getSections().length) return false;
		if (sidebar.dataset.vnaAccordion) return true; // already init'd

		sidebar.dataset.vnaAccordion = "1";

		// Set cursor on headers
		getSections().forEach((h) => (h.style.cursor = "pointer"));

		// Event delegation for click
		sidebar.addEventListener("click", function (e) {
			const clickedHeader = e.target.closest(".standard-sidebar-item.indent");
			const clickedChild = e.target.closest(".sidebar-child-item .sidebar-item-container");

			if (clickedChild && !clickedHeader) {
				// Child clicked — save parent section and track for page-change
				for (const header of getSections()) {
					const container = header.closest(".sidebar-item-container");
					if (container && container.contains(clickedChild)) {
						const label = header.textContent.trim();
						localStorage.setItem(STORAGE_KEY, label);
						_lastClickedSection = label;
						break;
					}
				}
				return;
			}

			if (!clickedHeader || ![...getSections()].includes(clickedHeader)) return;

			const isOpen = !clickedHeader.classList.contains("vna-collapsed");
			getSections().forEach((s) => {
				if (s === clickedHeader && !isOpen) expandSection(s);
				else collapseSection(s);
			});
			e.stopPropagation();
		});

		// Initial state: collapse all, then expand active
		collapseAll();
		expandActiveSection();
		return true;
	}

	function tryInit(retries) {
		if (retries <= 0) return;
		if (!initAccordion()) setTimeout(() => tryInit(retries - 1), 500);
	}

	// Track which section the user just clicked in (set by click handler)
	let _lastClickedSection = null;

	// On page-change: if navigating within same section, keep it open (no flash).
	// If navigating to a different section, collapse all then expand correct one.
	$(document).on("page-change", function () {
		const sidebar = document.querySelector(".body-sidebar");

		// If sidebar was re-rendered (new DOM), re-init
		if (sidebar && !sidebar.dataset.vnaAccordion) {
			setTimeout(() => tryInit(10), 300);
			_lastClickedSection = null;
			return;
		}

		if (!sidebar || !isKeToanSidebar()) return;

		// If user clicked within the currently open section, don't collapse it
		const currentOpen = sidebar.querySelector(".standard-sidebar-item.indent:not(.vna-collapsed)");
		const stayOpen = _lastClickedSection && currentOpen &&
			_lastClickedSection === currentOpen.textContent.trim();

		if (!stayOpen) {
			// Different section or unknown — collapse all, expand after active is set
			collapseAll();
		}

		_lastClickedSection = null;

		setTimeout(() => {
			const sidebarInstance = frappe.app?.sidebar;
			if (sidebarInstance?.is_route_in_sidebar) {
				sidebarInstance.is_route_in_sidebar();
				sidebarInstance.set_active_workspace_item();
			}
			expandActiveSection();
		}, 500);
	});

	$(document).ready(function () {
		setTimeout(() => tryInit(15), 500);
	});
})();

/**
 * Fix: Active sidebar item highlight for duplicate DocType links with different query params.
 *
 * Frappe's is_route_in_sidebar() strips query params before comparing, so when multiple
 * sidebar items link to the same DocType (e.g., "Thu tiền NH" and "Chi tiền NH" both
 * link to Payment Entry), the last match wins — wrong item gets highlighted.
 *
 * This patch overrides is_route_in_sidebar() to prefer the item whose href query params
 * best match the current URL's query params.
 */
(function () {
	if (!frappe.ui?.Sidebar?.prototype) return;

	frappe.ui.Sidebar.prototype.is_route_in_sidebar = function () {
		let match = false;
		let bestScore = -1;
		const that = this;

		const currentPath = decodeURIComponent(window.location.pathname).replace(/\/$/, "");
		const currentParams = new URLSearchParams(window.location.search);
		const clickedLabel = window._vna_last_clicked_sidebar;

		$(".item-anchor").each(function () {
			const rawHref = $(this).attr("href");
			if (!rawHref) return;

			const [hrefPath, hrefQuery] = rawHref.split("?");
			const cleanHref = decodeURIComponent(hrefPath).replace(/\/$/, "");

			// For DocType list views like /desk/journal-entry/view/list,
			// also match form views like /desk/journal-entry/new-xxx
			let baseHref = cleanHref;
			const viewListIdx = baseHref.indexOf("/view/");
			if (viewListIdx > 0) {
				baseHref = baseHref.substring(0, viewListIdx);
			}

			const isPathMatch = currentPath === cleanHref
				|| currentPath.startsWith(cleanHref + "/")
				|| currentPath === baseHref
				|| currentPath.startsWith(baseHref + "/");
			if (!isPathMatch) return;

			const label = $(this).find(".sidebar-item-label").text().trim()
				|| $(this).text().trim();

			let score = 0;

			// Highest priority: if this is the item the user just clicked
			if (clickedLabel && label === clickedLabel) {
				score += 100;
			}

			// Score from URL query params matching current form's route_options
			if (hrefQuery) {
				const hrefParams = new URLSearchParams(hrefQuery);
				// Check against URL params
				for (const [key, val] of hrefParams) {
					if (currentParams.get(key) === val) {
						score += 2;
					}
				}
				// Check against cur_frm fields (for form views)
				if (typeof cur_frm !== "undefined" && cur_frm?.doc) {
					for (const [key, val] of hrefParams) {
						const formVal = cur_frm.doc[key];
						if (formVal !== undefined && formVal !== null && String(formVal) === decodeURIComponent(val)) {
							score += 3;
						} else if (formVal !== undefined && formVal !== null) {
							score -= 3;
						}
					}
				}
			}

			if (score > bestScore || !match) {
				match = true;
				bestScore = score;
				if (that.active_item) that.active_item.removeClass("active-sidebar");
				that.active_item = $(this).parent();
			}
		});
		return match;
	};
})();

/**
 * Workspace sidebar persistence — 4-layer module-aware selection.
 *
 * See: docs/specs/2026-05-02-sidebar-role-gating.md
 *
 * Layers (highest to lowest priority):
 *   Tier 1: localStorage — user's last explicit click, per-machine
 *   Tier 2: zero-config auto-pick when viable.length === 1
 *   Tier 3: bootinfo.workspace_defaults sorted by priority
 *           (Layer A app + Layer B DB + Layer C user override merged)
 *   Tier 4: Frappe original (filter by app + module fallback)
 *
 * Module filter: candidates ∩ user_allowed_modules → viable.
 * This prevents a Sales user from being routed to VN Accounting
 * even if VN Accounting is the configured default for kế toán.
 */
(function () {
	const STORAGE_KEY = "workspace_sidebar_preferences";

	function _get(entity) {
		try {
			const prefs = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
			return prefs[entity] || null;
		} catch {
			return null;
		}
	}

	function _save(entity, sidebar) {
		if (!entity || !sidebar) return;
		try {
			const prefs = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
			prefs[entity] = sidebar;
			localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
		} catch {}
	}

	/**
	 * Filter candidate sidebars by user's allowed modules.
	 * Sidebar with no module → keep (treat as universally viable).
	 */
	function _filterByModule(candidates) {
		const allowed = new Set(frappe.boot.user_allowed_modules || []);
		const sb_modules = frappe.boot.workspace_sidebar_modules || {};
		// If bootinfo missing (e.g., before boot finishes), don't filter
		if (!allowed.size && !Object.keys(sb_modules).length) return candidates;
		return candidates.filter((name) => {
			const mod = sb_modules[name];
			return !mod || allowed.has(mod);
		});
	}

	// Patch immediately — app_include_js runs after desk.bundle.js where Sidebar is defined.
	// This ensures our override is in place BEFORE the first router "change" event fires
	// (which is async, after boot data loads), so there's no flash/jank.
	if (!frappe.ui?.Sidebar) {
		console.warn("[vn_accounting] frappe.ui.Sidebar not found, sidebar persistence skipped");
		return;
	}

	frappe.ui.Sidebar.prototype.set_workspace_sidebar = function (router) {
		try {
			// Parse route → entity_name (mirrors sidebar.js lines 624-649)
			let route = frappe.get_route();
			let entity_name;
			switch (route.length) {
				case 1:
					entity_name = route[0];
					break;
				case 2:
					entity_name = route[1];
					if (frappe.boot.workspace_sidebar_item[entity_name.toLowerCase()]) {
						frappe.app.sidebar.setup(entity_name);
						return;
					}
					break;
				case 3:
					entity_name = route[1];
					if (route[0] == "Workspaces" && route[1] == "private") {
						entity_name = route[2];
					}
					break;
				default:
					entity_name = route[1];
			}

			// Get ALL candidate sidebars (before any filtering)
			let _getSidebars = this.get_workspace_sidebars || this.get_correct_workspace_sidebars;
			let candidates = _getSidebars ? _getSidebars.call(this, entity_name) : [];
			this.preferred_sidebars = candidates;

			// ── Module filter: viable = candidates ∩ allowed_modules ──
			let viable = _filterByModule(candidates);

			// Keep current sidebar if it's still viable (same as original)
			if (this.sidebar_title && viable.includes(this.sidebar_title)) {
				_save(entity_name, this.sidebar_title);
				this.set_active_workspace_item();
				return;
			}

			// ── Tier 1: localStorage — user's last explicit choice ──
			let stored = _get(entity_name);
			if (stored && viable.includes(stored)) {
				frappe.app.sidebar.setup(stored);
				this.set_active_workspace_item();
				return;
			}

			// ── Tier 2: zero-config auto-pick (single viable sidebar) ──
			if (viable.length === 1) {
				frappe.app.sidebar.setup(viable[0]);
				_save(entity_name, viable[0]);
				this.set_active_workspace_item();
				return;
			}

			// ── Tier 3: bootinfo.workspace_defaults — priority desc ──
			// Layer A (app, priority 10) + Layer B (db, +100) + Layer C (user, +1000)
			let defaults = (frappe.boot.workspace_defaults || {})[entity_name];
			if (defaults && defaults.length) {
				let sorted = [...defaults].sort((a, b) => b.priority - a.priority);
				for (let d of sorted) {
					if (viable.includes(d.sidebar)) {
						frappe.app.sidebar.setup(d.sidebar);
						_save(entity_name, d.sidebar);
						this.set_active_workspace_item();
						return;
					}
				}
			}

			// ── Tier 4: Frappe original (filter by app, module fallback) ──
			// Apply to viable subset (already module-filtered) so admin-only
			// sidebars don't sneak back in.
			let working = viable.length ? viable : candidates;
			let module = router?.meta?.module;
			if (module) {
				working = this.filter_sidebars_from_app(
					working,
					frappe.boot.module_app[module.toLowerCase()]
				);
			}
			if (working.length == 1) {
				frappe.app.sidebar.setup(working[0]);
				_save(entity_name, working[0]);
			} else if (working.length > 1) {
				let sidebar = this.get_workspace_for_module(module);
				if (working.includes(sidebar)) {
					frappe.app.sidebar.setup(sidebar);
					_save(entity_name, sidebar);
				}
			} else if (module) {
				this.show_sidebar_for_module(module);
			}
		} catch (e) {
			console.log(e);
		}

		this.set_active_workspace_item();
	};
})();
