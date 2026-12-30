"use strict";

const OptionsModule = {
    init() {
        this.element = document.getElementById("options-module");
        this.sections = document.getElementById("section-options");
        this.sectionTemplate = document.getElementById("section-template");
        for (const option of this.sectionTemplate.content.querySelectorAll("option")) {
            option.textContent = i18n(option.dataset.i18n);
        }
        this.controls = {};
        for (const input of this.element.querySelectorAll("input[id], #theme")) {
            this.controls[input.id] = input;
        }
        this.actionControls = [...this.element.querySelectorAll("[data-folder-action]")];
        this.initPalette();
        this.loadControls();
        this.applyActionControls();
        this.bindEvents();
    },

    close() {
        this.element.hidePopover();
    },

    loadControls() {
        const controls = this.controls;
        controls.allowBookmarkEditing.checked = bookmarkEditingEnabled();
        controls.theme.value = themePreference();
        controls.allowBookmarksSearch.checked = settings.useBookmarksSearch !== "false";
        controls.faviconDisplayed.checked = settings.faviconDisplayed !== "0";
        controls.newTab.checked = settings.target === "_blank";
        controls.currentTab.checked = !controls.newTab.checked;
        for (const control of this.actionControls) control.checked = settings[control.id] !== "0";
    },

    applyActionControls() {
        BookmarksModule.refreshActions(new Set(this.actionControls.filter(control => control.checked)
            .map(control => control.dataset.folderAction)));
    },

    initPalette() {
        this.paletteToggle = document.getElementById("palette-toggle");
        this.palettePicker = this.paletteToggle.popoverTargetElement;
        this.paletteCurrent = document.getElementById("palette-current");
        this.huePanel = document.getElementById("hue-panel");
        this.hue = document.getElementById("palette-hue");
        this.hueButton = document.getElementById("custom-hue");
        this.bindPalettePopover(this.paletteToggle);

        const paletteGrid = document.getElementById("palette-grid");
        for (const [value, [, key]] of chromePalettes) {
            const name = i18n(key);
            const label = document.createElement("label");
            label.dataset.swatch = value;
            label.dataset.tooltip = name;
            const radio = document.createElement("input");
            radio.type = "radio";
            radio.name = "palette";
            radio.value = value;
            radio.id = "palette-" + value;
            radio.setAttribute("aria-label", name);
            radio.dataset.tooltip = name;
            label.append(radio);
            paletteGrid.insertBefore(label, this.hueButton);
        }
        this.palettePicker.addEventListener("change", event => {
            if (event.target.name === "palette") this.savePalette(event.target.value);
        });
        this.hueButton.addEventListener("click", () => {
            if (!this.huePanel.hidden) return this.closeHue(true);
            const selected = palettePreference();
            const last = customPalettePreference(selected);
            this.hue.value = last ? last.slice(1) : chromePalettes.get(selected)?.[0] ?? 0;
            if (last) this.savePalette(last);
            this.huePanel.hidden = false;
            this.hueButton.setAttribute("aria-expanded", "true");
            this.hue.focus();
        });
        this.hue.addEventListener("input", () => this.savePalette("h" + this.hue.value));
        this.syncPalette();
    },

    bindPalettePopover(toggle) {
        const picker = this.palettePicker;
        let pinned = false;
        let canPreview = false;
        const pin = () => { pinned = true; };
        toggle.addEventListener("click", pin);
        picker.addEventListener("click", ({target}) => {
            if (target.closest("button, input, label")) pin();
        });
        picker.addEventListener("input", pin);
        picker.addEventListener("focusin", ({target}) => {
            if (target.matches(":focus-visible")) pin();
        });
        picker.addEventListener("beforetoggle", ({newState}) => {
            if (newState !== "closed") return;
            pinned = false;
            // A delayed interest event can arrive after Escape closed the picker.
            canPreview = false;
            if (!this.huePanel.hidden) this.closeHue();
        });
        toggle.addEventListener("pointerenter", ({pointerType, buttons}) => {
            canPreview = pointerType !== "touch" && !buttons;
        });
        picker.addEventListener("interest", event => {
            if (!canPreview || !toggle.matches(":hover")) event.preventDefault();
        });
        picker.addEventListener("loseinterest", event => {
            if (pinned) event.preventDefault();
        });
    },

    dismissPalette() {
        if (this.huePanel.contains(document.activeElement)) return this.closeHue(true);
        // A hover-opened popover can share its native close watcher group with Settings.
        const toggle = this.paletteToggle;
        const restoreFocus = this.palettePicker.contains(document.activeElement) || document.activeElement === toggle;
        this.palettePicker.hidePopover();
        if (restoreFocus) focusInView(toggle);
    },

    closeHue(focus = false) {
        this.huePanel.hidden = true;
        this.hueButton.setAttribute("aria-expanded", "false");
        if (focus) focusInView(this.hueButton);
    },

    syncPalette() {
        const selected = palettePreference();
        const preset = chromePalettes.get(selected);
        const custom = Boolean(selected && !preset);
        this.paletteCurrent.dataset.swatch = custom ? "custom" : selected;
        this.paletteCurrent.title = i18n(preset?.[1] || (selected ? "customColor" : "bookmarqPalette"));
        this.hueButton.setAttribute("aria-pressed", String(custom));
        this.hueButton.dataset.swatch = customPalettePreference(selected);
        if (custom) {
            this.hue.value = selected.slice(1);
            const checked = this.palettePicker.querySelector('input[name="palette"]:checked');
            if (checked) checked.checked = false;
        } else {
            document.getElementById("palette-" + (selected || "original")).checked = true;
        }
        applyPalette(selected);
    },

    async savePalette(value) {
        const values = isCustomPalette(value) ? {palette: value, customPalette: value} : {palette: value};
        if (!await saveSettings(values)) this.syncPalette();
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
                handle.dataset.tooltip = chrome.i18n.getMessage("moveSectionLabel", isolateText(text));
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

    applySetting(key) {
        if (key === "pinnedCards") {
            BookmarksModule.refreshPins();
            return;
        }
        if (key === "customPalette") {
            this.hueButton.dataset.swatch = customPalettePreference(palettePreference());
            return;
        }
        if (key === "palette") {
            if (!this.huePanel.hidden && !isCustomPalette(palettePreference())) {
                this.closeHue(this.huePanel.contains(document.activeElement));
            }
            this.syncPalette();
            return;
        }
        if (sectionPreference(key)) {
            BookmarksModule.refreshSections(key === sectionOrderKey ? takeSectionMove() : undefined);
            AddressNotice.refresh();
            if (bookmarkEditingEnabled()) SearchModule.refreshLocations();
            return;
        }
        const action = this.actionControls.some(control => control.id === key);
        if (!action && !["allowBookmarkEditing", "useBookmarksSearch", "faviconDisplayed", "theme", "target"]
            .includes(key)) return;
        this.loadControls();
        if (key === "allowBookmarkEditing") {
            const enabled = bookmarkEditingEnabled();
            page.toggleAttribute("data-editing", enabled);
            if (!enabled) BoardDrag.cancel();
            BookmarkEditor.syncPermission();
            AddressNotice.refresh();
            SearchModule.refreshLocations();
            BookmarksModule.refreshActionLayout();
        }
        if (key === "theme") applyTheme();
        if (key === "useBookmarksSearch") SearchModule.setEnabled(this.controls.allowBookmarksSearch.checked);
        if (key === "faviconDisplayed") BookmarksModule.refreshIcons();
        if (action) this.applyActionControls();
    },

    bindEvents() {
        settingsChanged = keys => {
            const focus = BookmarksModule.focusTargets();
            for (const key of keys) {
                if (key !== "customPalette" || !keys.includes("palette")) this.applySetting(key);
            }
            BookmarksModule.recoverFocus(focus);
        };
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
        this.element.addEventListener("change", async ({target: control}) => {
            const {id, value, checked} = control;
            const row = control.closest(".section-row");
            let key = id;
            let stored = value;
            if (row) key = sectionModePrefix + row.dataset.sectionId;
            else if (id === "allowBookmarkEditing") stored = checked ? "true" : null;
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
            if (!await saveSetting(key, stored)) {
                if (row) this.loadSections(BookmarksModule.roots);
                else this.loadControls();
            }
        });
    }
};
