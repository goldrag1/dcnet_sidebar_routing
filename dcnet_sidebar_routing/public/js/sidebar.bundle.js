/**
 * dcnet_sidebar_routing v0.2.0 — sidebar resolver + UX patches.
 *
 * 4 IIFE blocks:
 *   1. route_options patch         — Frappe v16 ignores route_options on DocType
 *                                    Link items; this fixes it
 *   2. set_workspace_sidebar 3-tier — context-primary sidebar selection
 *                                    (Tier 1 ctx, Tier 2 Layer A, Tier 3 Frappe gốc)
 *   3. is_route_in_sidebar scoring  — correct active highlight when multiple
 *                                    items link to same DocType with different
 *                                    route_options (e.g. Payment Entry Receive
 *                                    vs Pay)
 *   4. auto-accordion (legacy)     — auto-collapse VN Accounting sidebar
 *                                    sections; specific to vn_accounting,
 *                                    guarded so harmless elsewhere
 *
 * See docs/architecture.md for full design.
 */

// ──────────────────────────────────────────────────────────────
// Block 1: route_options patch on DocType + Report Link items
// ──────────────────────────────────────────────────────────────
(function () {
	if (!frappe.ui?.sidebar_item?.TypeLink) {
		console.warn("[dcnet_sidebar_routing] sidebar_item.TypeLink not found, route_options patch skipped");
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

		return OriginalGetPath.call(this);
	};

	// Track most-recently-clicked sidebar label (for active highlight scoring)
	$(document).on("click", ".item-anchor", function () {
		const label = $(this).find(".sidebar-item-label").text().trim() || $(this).text().trim();
		if (label) {
			window._vna_last_clicked_sidebar = label;
			setTimeout(() => { window._vna_last_clicked_sidebar = null; }, 3000);
		}
	});
})();

// ──────────────────────────────────────────────────────────────
// Block 2: set_workspace_sidebar — 3-tier context-primary
// ──────────────────────────────────────────────────────────────
//
// Solves: ERPNext auto-switches sidebar when an entity exists in
// multiple workspace sidebars (e.g., Address ∈ Buying ∪ Selling).
// User working in Selling expects to STAY in Selling when navigating
// Address — not be teleported to Buying.
//
// Algorithm:
//   Module filter (always first): viable = candidates ∩ user_allowed_modules
//   Tier 1  Live/recent context  — keep current sidebar if still viable
//   Tier 2  Layer A app defaults — first-touch smart default from app hooks
//   Tier 3  Frappe gốc fallback  — filter_sidebars_from_app + module map
//
// Context storage: hybrid sessionStorage + localStorage TTL (30 min).
//   sessionStorage = current tab session (per-tab independent).
//   localStorage   = recent activity, survives tab close briefly,
//                    expires after 30 min of inactivity.
(function () {
	const CONTEXT_KEY = "workspace_context";
	const CONTEXT_TTL_MS = 30 * 60 * 1000;

	function _saveContext(name) {
		if (!name) return;
		try {
			sessionStorage.setItem(CONTEXT_KEY, name);
			localStorage.setItem(
				CONTEXT_KEY,
				JSON.stringify({ value: name, savedAt: Date.now() })
			);
		} catch {}
	}

	function _getContext() {
		try {
			const sess = sessionStorage.getItem(CONTEXT_KEY);
			if (sess) return sess;
			const raw = localStorage.getItem(CONTEXT_KEY);
			if (!raw) return null;
			const { value, savedAt } = JSON.parse(raw);
			if (Date.now() - savedAt > CONTEXT_TTL_MS) {
				localStorage.removeItem(CONTEXT_KEY);
				return null;
			}
			return value;
		} catch {
			return null;
		}
	}

	function _filterByModule(candidates) {
		const allowed = new Set(frappe.boot.user_allowed_modules || []);
		const sb_modules = frappe.boot.workspace_sidebar_modules || {};
		// If bootinfo missing (boot still loading), don't filter
		if (!allowed.size && !Object.keys(sb_modules).length) return candidates;
		return candidates.filter((name) => {
			const mod = sb_modules[name];
			return !mod || allowed.has(mod); // unknown module → keep
		});
	}

	if (!frappe.ui?.Sidebar) {
		console.warn("[dcnet_sidebar_routing] frappe.ui.Sidebar not found, resolver skipped");
		return;
	}

	frappe.ui.Sidebar.prototype.set_workspace_sidebar = function (router) {
		try {
			// Parse route → entity_name (mirrors Frappe core sidebar.js)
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
						_saveContext(entity_name);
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

			const _getSidebars = this.get_workspace_sidebars || this.get_correct_workspace_sidebars;
			const candidates = _getSidebars ? _getSidebars.call(this, entity_name) : [];
			this.preferred_sidebars = candidates;

			const viable = _filterByModule(candidates);

			// ── Tier 1: live/recent context ──
			const ctx = this.sidebar_title || _getContext();
			if (ctx && viable.includes(ctx)) {
				if (this.sidebar_title !== ctx) {
					frappe.app.sidebar.setup(ctx);
				}
				_saveContext(ctx);
				this.set_active_workspace_item();
				return;
			}

			// ── Tier 2: Layer A defaults from sidebar_role_defaults hooks ──
			const defaults = (frappe.boot.workspace_defaults || {})[entity_name] || [];
			const sorted = [...defaults].sort((a, b) => b.priority - a.priority);
			for (const d of sorted) {
				if (viable.includes(d.sidebar)) {
					frappe.app.sidebar.setup(d.sidebar);
					_saveContext(d.sidebar);
					this.set_active_workspace_item();
					return;
				}
			}

			// ── Tier 3: Frappe core fallback ──
			let working = viable.length ? viable : candidates;
			const module = router?.meta?.module;
			if (module) {
				working = this.filter_sidebars_from_app(
					working,
					frappe.boot.module_app[module.toLowerCase()]
				);
			}
			let picked = null;
			if (working.length === 1) {
				picked = working[0];
			} else if (working.length > 1) {
				const sb = this.get_workspace_for_module(module);
				if (working.includes(sb)) picked = sb;
			}
			if (picked) {
				frappe.app.sidebar.setup(picked);
				_saveContext(picked);
			} else if (module) {
				this.show_sidebar_for_module(module);
			}
		} catch (e) {
			console.log(e);
		}
		this.set_active_workspace_item();
	};
})();

// ──────────────────────────────────────────────────────────────
// Block 3: is_route_in_sidebar scoring (active highlight)
// ──────────────────────────────────────────────────────────────
//
// Frappe's is_route_in_sidebar() strips query params before comparing,
// so when 2 items link to same DocType with different route_options
// (e.g. Payment Entry "Thu tiền NH" with payment_type=Receive and
// "Chi tiền NH" with payment_type=Pay), the LAST match wins
// regardless of which item the user actually clicked.
//
// This patch scores matches:
//   +100 if label matches user's last click
//   +3 per route_options key matching cur_frm.doc field
//   -3 per route_options key NOT matching cur_frm.doc field
//   +2 per route_options key matching URL query param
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

			let baseHref = cleanHref;
			const viewListIdx = baseHref.indexOf("/view/");
			if (viewListIdx > 0) baseHref = baseHref.substring(0, viewListIdx);

			const isPathMatch =
				currentPath === cleanHref ||
				currentPath.startsWith(cleanHref + "/") ||
				currentPath === baseHref ||
				currentPath.startsWith(baseHref + "/");
			if (!isPathMatch) return;

			const label = $(this).find(".sidebar-item-label").text().trim() || $(this).text().trim();
			let score = 0;
			if (clickedLabel && label === clickedLabel) score += 100;

			if (hrefQuery) {
				const hrefParams = new URLSearchParams(hrefQuery);
				for (const [key, val] of hrefParams) {
					if (currentParams.get(key) === val) score += 2;
				}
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

// ──────────────────────────────────────────────────────────────
// Block 4: auto-accordion (legacy, VN Accounting sidebar specific)
// ──────────────────────────────────────────────────────────────
//
// Auto-collapse other sections when navigating within VN Accounting
// sidebar. Guarded by isKeToanSidebar() so harmless elsewhere.
//
// TODO: extract to vn_accounting app or generalize via opt-in flag.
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

	function expandActiveSection() {
		const sidebar = document.querySelector(".body-sidebar");
		if (!sidebar || !isKeToanSidebar()) return;

		const sections = getSections();
		if (!sections.length) return;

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

		if (!targetSection) targetSection = sections[0];

		sections.forEach((s) => {
			if (s === targetSection) expandSection(s);
			else collapseSection(s);
		});
	}

	let _lastClickedSection = null;

	function initAccordion() {
		const sidebar = document.querySelector(".body-sidebar");
		if (!sidebar || !isKeToanSidebar()) return false;
		if (!getSections().length) return false;
		if (sidebar.dataset.vnaAccordion) return true;

		sidebar.dataset.vnaAccordion = "1";
		getSections().forEach((h) => (h.style.cursor = "pointer"));

		sidebar.addEventListener("click", function (e) {
			const clickedHeader = e.target.closest(".standard-sidebar-item.indent");
			const clickedChild = e.target.closest(".sidebar-child-item .sidebar-item-container");

			if (clickedChild && !clickedHeader) {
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

		collapseAll();
		expandActiveSection();
		return true;
	}

	function tryInit(retries) {
		if (retries <= 0) return;
		if (!initAccordion()) setTimeout(() => tryInit(retries - 1), 500);
	}

	$(document).on("page-change", function () {
		const sidebar = document.querySelector(".body-sidebar");

		if (sidebar && !sidebar.dataset.vnaAccordion) {
			setTimeout(() => tryInit(10), 300);
			_lastClickedSection = null;
			return;
		}

		if (!sidebar || !isKeToanSidebar()) return;

		const currentOpen = sidebar.querySelector(".standard-sidebar-item.indent:not(.vna-collapsed)");
		const stayOpen = _lastClickedSection && currentOpen &&
			_lastClickedSection === currentOpen.textContent.trim();

		if (!stayOpen) collapseAll();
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
