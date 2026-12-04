"use strict";

const OptionsModule = {
    init() {
        this.element = document.getElementById("options-module");
        if (!splitAvailable) document.getElementById("showSplitViewButton").closest("label").remove();
        this.sections = document.getElementById("section-options");
        this.sectionTemplate = document.getElementById("section-template");
        for (const option of this.sectionTemplate.content.querySelectorAll("option")) {
            option.textContent = i18n(option.dataset.i18n);
        }
        this.controls = {};
        for (const input of this.element.querySelectorAll("input, #theme")) this.controls[input.id] = input;
        this.actionControls = [...this.element.querySelectorAll("[data-folder-action]")];
        this.loadControls();
        this.applyActionControls();
        this.bindEvents();
    },

    loadControls() {
        const controls = this.controls;
        controls.allowBookmarksSearch.checked = settings?.useBookmarksSearch !== "false";
        controls.faviconDisplayed.checked = settings?.faviconDisplayed !== "0";
        controls.theme.value = themePreference();
        for (const control of this.actionControls) control.checked = settings?.[control.id] !== "0";
        controls.newTab.checked = settings?.target === "_blank";
        controls.currentTab.checked = !controls.newTab.checked;
    },

    loadSections(roots) {
        if (this.sections.contains(Tooltip.target)) Tooltip.hide();
        const rows = new Map([...this.sections.children].map(row => [row.dataset.sectionId, row]));
        for (const [id, row] of rows) {
            if (!roots.some(root => root.id === id)) row.remove();
        }
        let ahead = this.sections.firstElementChild;
        for (const root of roots) {
            const row = rows.get(root.id) || this.sectionTemplate.content.firstElementChild.cloneNode(true);
            row.dataset.sectionId = root.id;
            const name = rootLabel(root);
            const storage = localSectionLabel(root, roots);
            const text = sectionTitle(name, storage);
            const label = row.querySelector(".section-label");
            if (label.dataset.tooltip !== text) {
                label.dataset.tooltip = text;
                label.firstElementChild.textContent = name;
                label.lastElementChild.textContent = storage;
                label.lastElementChild.hidden = !storage;
                const handle = row.querySelector(".section-handle");
                handle.dataset.tooltip = chrome.i18n.getMessage("moveSectionLabel", text);
                handle.setAttribute("aria-label", handle.dataset.tooltip);
            }
            const select = row.querySelector("select");
            select.id = `section-mode-${root.id}`;
            const mode = sectionMode(root);
            if (select.value !== mode) select.value = mode;
            if (row !== ahead) {
                if (row.parentElement) this.sections.moveBefore(row, ahead);
                else this.sections.insertBefore(row, ahead);
            }
            ahead = row.nextElementSibling;
        }
        this.sections.parentElement.hidden = !roots.length;
    },

    applyActionControls() {
        BookmarksModule.refreshActions(new Set(this.actionControls.filter(control => control.checked)
            .map(control => control.dataset.folderAction)));
    },

    close() {
        this.element.hidePopover();
    },

    applySetting(key) {
        const all = key === null;
        const section = !all && sectionPreference(key);
        const action = this.actionControls.some(control => control.id === key);
        if (!all && !section && !action &&
            !["useBookmarksSearch", "faviconDisplayed", "theme", "target", "pinnedCards"].includes(key)) return;
        this.loadControls();
        if (all || key === "theme") applyTheme();
        if (all || key === "useBookmarksSearch") SearchModule.setEnabled(this.controls.allowBookmarksSearch.checked);
        if (all || key === "faviconDisplayed") BookmarksModule.refreshIcons();
        if (all || section) BookmarksModule.refreshSections();
        if (all || key === "pinnedCards") BookmarksModule.refreshPins();
        if (all || action) this.applyActionControls();
    },

    bindEvents() {
        window.addEventListener("storage", ({key, storageArea}) => {
            if (storageArea === settings) this.applySetting(key);
        });
        this.element.addEventListener("beforetoggle", event => {
            if (event.newState !== "open") return;
            SearchModule.close();
            this.loadControls();
        });
        this.sections.addEventListener("keydown", event => {
            if (!event.target.matches(".section-handle") || event.altKey || event.ctrlKey || event.metaKey ||
                !["ArrowUp", "ArrowDown"].includes(event.key)) return;
            event.preventDefault();
            const row = event.target.closest(".section-row");
            const other = event.key === "ArrowUp" ? row.previousElementSibling : row.nextElementSibling;
            if (other) moveSection(BookmarksModule.roots, row.dataset.sectionId, other.dataset.sectionId);
        });
        this.element.addEventListener("change", ({target: control}) => {
            const {id, value, checked} = control;
            const row = control.closest(".section-row");
            let key = id;
            let stored = value;
            if (row) key = sectionModePrefix + row.dataset.sectionId;
            else if (id === "allowBookmarksSearch") {
                key = "useBookmarksSearch";
                stored = String(checked);
            } else if (id === "faviconDisplayed") stored = checked ? "1" : "0";
            else if (id === "theme") stored = value === "auto" ? null : value;
            else if (control.dataset.folderAction) stored = checked ? null : "0";
            else if (control.name === "tabOption") {
                key = "target";
                stored = this.controls.newTab.checked ? "_blank" : "_self";
            } else return;
            if (saveSetting(key, stored)) this.applySetting(key);
            else if (row) this.loadSections(BookmarksModule.roots);
            else this.loadControls();
        });
    }
};
