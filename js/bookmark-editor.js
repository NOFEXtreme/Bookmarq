"use strict";

const BookmarkEditor = {
    init() {
        this.dialog = document.getElementById("bookmark-editor");
        this.form = this.dialog.querySelector("form");
        this.root = this.form.elements.section;
        this.title = this.form.elements.bookmarkTitle;
        this.url = this.form.elements.bookmarkUrl;
        this.deleteButton = this.form.querySelector("[data-delete]");

        this.confirmation = document.getElementById("bookmark-delete");
        this.deleteCancel = this.confirmation.querySelector("[data-cancel]");
        this.deleteConfirm = this.confirmation.querySelector("[data-confirm-delete]");

        this.menu = document.getElementById("card-edit-menu");
        this.emptyButton = document.getElementById("empty-create");

        const anchorObserver = new IntersectionObserver(entries => {
            const {target, isIntersecting} = entries.at(-1);
            if (isIntersecting || target !== this.anchor) return;
            // Do not return keyboard focus to a button scrolled out of view.
            this.menu.querySelector(":focus")?.blur();
            this.detachMenu();
        });
        this.menu.addEventListener("beforetoggle", event => {
            if (event.newState === "closed") {
                anchorObserver.disconnect();
                this.anchor.ariaExpanded = "false";
                return;
            }
            const button = event.source;
            const state = this.cardState(button);
            if (!bookmarkEditingEnabled() || BoardDrag.drag || !BookmarkChanges.ready ||
                (button !== this.emptyButton && (!state || !BookmarkChanges.parent(state.currentId)))) {
                event.preventDefault();
                return;
            }
            SearchModule.close();
            Tooltip.hide();
            // CSS needs the source until the closing transition ends or the card disappears.
            if (this.anchor !== button) {
                this.anchor?.classList.remove("edit-menu-anchor");
                this.anchor = button;
                button.classList.add("edit-menu-anchor");
            }
            button.ariaExpanded = "true";
            anchorObserver.observe(button);
        });
        this.menu.addEventListener("click", event => {
            const kind = event.target.closest("[data-edit-command]")?.dataset.editCommand;
            if (!kind) return;
            const anchor = this.anchor;
            const state = this.cardState(anchor);
            this.menu.hidePopover();
            if (anchor !== this.emptyButton && !state) return notifyError("bookmarkChanged");
            this.open(null, {parentId: state?.currentId, kind}, anchor);
        });
        this.menu.addEventListener("keydown", event => {
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const items = [...this.menu.querySelectorAll("button")];
            const current = items.indexOf(document.activeElement);
            const adjacent = (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
            const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : adjacent;
            items[next].focus();
        });
        BookmarksModule.element.addEventListener("click", event => {
            const pencil = event.target.closest(".entry-edit, .heading-edit");
            if (!pencil) return;
            const state = this.cardState(pencil);
            if (state) this.open(this.targetId(pencil, state), null, pencil);
        });
        this.form.addEventListener("input", () => this.showError());
        this.form.addEventListener("submit", event => {
            event.preventDefault();
            this.save();
        });
        this.dialog.addEventListener("cancel", event => {
            if (this.saving) event.preventDefault();
        });
        this.dialog.addEventListener("close", () => {
            if (this.dialog.open || !this.session) return;
            const session = this.session;
            this.session = this.deleteSnapshot = null;
            if (!this.focusResult() && this.canRestoreFocus(session)) {
                this.restoreFocus(session);
            }
        });
        this.form.querySelector("[data-cancel]").addEventListener("click", () => this.back());
        this.deleteButton.addEventListener("click", () => {
            if (!BookmarkChanges.ready) return this.showError("bookmarkChanged");
            const node = BookmarkChanges.editable(this.session.original.id);
            if (!node) return this.showError("editUnavailable");
            this.confirmDelete(node);
            this.deleteCancel.focus();
        });
        this.deleteCancel.addEventListener("click", () => this.back());
        this.deleteConfirm.addEventListener("click", async () => {
            await this.remove();
            // After a conflict the buttons must be enabled before Cancel can take focus.
            if (this.dialog.open) this.deleteCancel.focus();
        });
    },

    editCurrent(event) {
        const focused = event.target.closest(".bookmark-entry, .entry-edit, .group_title, .heading-edit");
        const useHover = !focused || BookmarksModule.pointerFocus;
        const control = useHover ? BookmarksModule.element.querySelector(
            ".card-rows li:hover > .bookmark-entry, .group_title:hover, .heading-edit:hover") : focused;
        const state = this.cardState(control);
        if (!state) return;
        const id = this.targetId(control, state);
        if (!BookmarkChanges.editable(id)) return;
        event.preventDefault();
        control.focus({preventScroll: true, focusVisible: true});
        this.open(id, null, control, useHover);
    },

    cardState(control) {
        const card = control?.closest(".cont");
        const state = BookmarksModule.containers.get(card);
        if (!state || state.busy || control.closest("[inert]")) return;
        return state;
    },

    targetId(control, state) {
        return control.closest("li")?.firstElementChild.dataset.nodeId ?? state.currentId;
    },

    syncPermission() {
        if (bookmarkEditingEnabled()) return;
        this.detachMenu();
        if (this.dialog.open && !this.saving) this.dialog.close();
    },

    detachMenu() {
        if (!this.anchor) return;
        const active = document.activeElement;
        const focus = this.menu.contains(active) && BookmarksModule.focusTargets(this.anchor);
        this.menu.hidePopover();
        this.anchor.classList.remove("edit-menu-anchor");
        this.anchor = null;
        BookmarksModule.recoverFocus(focus, active);
    },

    refreshLocations() {
        if (this.anchor && (!this.anchor.isConnected ||
            (this.menu.matches(":popover-open") && !this.anchor.checkVisibility()))) this.detachMenu();
        if (!this.dialog.open || this.session?.original || this.saving) return;
        if (!this.loadLocations(this.root.value)) this.showError("folderUnavailable", this.root);
    },

    loadLocations(selectedId) {
        const {containers, roots} = BookmarksModule;
        const sections = roots.filter(canCreateInSection);
        this.root.replaceChildren();
        if (!sections.length) return false;
        if (!selectedId) this.root.add(new Option(i18n("chooseSection"), ""));

        const folders = document.createElement("optgroup");
        folders.label = i18n("boardFolders");
        const byName = new Map();
        for (const {currentId, sectionId} of containers.values()) {
            if (currentId === sectionId || !sections.some(section => section.id === sectionId)) continue;
            const node = BookmarkChanges.parent(currentId);
            if (!node) continue;
            const title = bookmarkTitle(node);
            const first = byName.get(title);
            if (first) first.text = folderLocation(BookmarkChanges.node(first.value)).path;
            const entry = new Option(first || !title ? folderLocation(node).path : title, node.id);
            entry.dir = "auto";
            folders.append(entry);
            byName.set(title, entry);
        }
        for (const group of Map.groupBy(folders.children, option => option.text).values()) {
            if (group.length < 2) continue;
            group.forEach((option, index) => option.text += ` (${index + 1})`);
        }
        if (folders.childElementCount) this.root.append(folders);

        const system = document.createElement("optgroup");
        system.label = i18n("sectionsLabel");
        for (const section of sections) {
            const label = sectionTitle(rootLabel(section), localSectionLabel(section, sections));
            system.append(new Option(label, section.id));
        }
        this.root.append(system);
        this.root.value = selectedId ?? "";
        return this.root.selectedIndex >= 0;
    },

    open(id, create, origin, fromHover = false) {
        if (!bookmarkEditingEnabled() || this.dialog.open || BoardDrag.drag) return;
        if (!BookmarkChanges.ready) return notifyError("bookmarkChanged");
        const original = id ? BookmarkChanges.editable(id) : null;
        if (id && !original) return notifyError("editUnavailable");
        if (create && !this.loadLocations(create.parentId)) return notifyError("bookmarkChanged");
        this.resultFocus = null;
        this.showForm();
        this.root.parentElement.hidden = this.root.disabled = !create;
        const folder = original ? !original.url : create.kind === "folder";
        const key = original ? (folder ? "renameFolderTitle" : "editBookmark") : (folder ? "addFolder" : "addBookmark");
        this.form.querySelector("h2").textContent = i18n(key);
        this.title.value = original?.title ?? (folder ? i18n("newFolder") : "");
        this.url.value = original?.url ?? "";
        this.url.parentElement.hidden = this.url.disabled = folder;
        this.url.required = !folder;
        this.deleteButton.hidden = !original;
        this.showError();
        OptionsModule.close();
        SearchModule.close();
        Tooltip.hide();
        this.session = {
            original, fromHover, targets: BookmarksModule.focusTargets(origin), previousFocus: document.activeElement
        };
        const chooseSection = Boolean(create && !create.parentId);
        this.root.toggleAttribute("autofocus", chooseSection);
        this.title.toggleAttribute("autofocus", !chooseSection);
        this.dialog.showModal();
        if (!chooseSection) this.title.select();
    },

    showForm() {
        this.deleteSnapshot = null;
        this.form.hidden = false;
        this.confirmation.hidden = true;
        this.dialog.setAttribute("aria-labelledby", "bookmark-editor-title");
        this.dialog.removeAttribute("aria-describedby");
    },

    get activePanel() {
        return this.confirmation.hidden ? this.form : this.confirmation;
    },

    showError(key, field) {
        const error = this.activePanel.querySelector("[role=alert]");
        error.hidden = !key;
        error.textContent = key ? i18n(key) : "";
        for (const input of this.activePanel.querySelectorAll("[aria-invalid]")) input.removeAttribute("aria-invalid");
        if (field) {
            field.setAttribute("aria-invalid", "true");
            field.focus();
        }
    },

    confirmDelete(node) {
        this.deleteSnapshot = node;
        this.form.hidden = true;
        this.confirmation.hidden = false;
        const title = node.url ? "deleteBookmarkTitle" : "deleteFolderTitle";
        const name = isolateText(bookmarkTitle(node) || "…");
        this.confirmation.querySelector("h2").textContent = chrome.i18n.getMessage(title, name);
        this.deleteConfirm.textContent = i18n(node.url ? "deleteBookmark" : "deleteFolder");
        const address = this.confirmation.querySelector("#bookmark-delete-url");
        address.hidden = !node.url;
        address.textContent = node.url || "";
        const contents = this.confirmation.querySelector("#bookmark-delete-contents");
        contents.hidden = !node.children?.length;
        if (!contents.hidden) contents.querySelector("strong").textContent = this.folderContents(node);
        this.dialog.setAttribute("aria-labelledby", "bookmark-delete-title");
        if (node.url) this.dialog.setAttribute("aria-describedby", address.id);
        else if (!contents.hidden) this.dialog.setAttribute("aria-describedby", contents.id);
        else this.dialog.removeAttribute("aria-describedby");
        this.showError();
    },

    folderContents(folder) {
        const folders = [folder];
        let bookmarks = 0;
        for (const parent of folders) {
            for (const child of parent.children || []) {
                if (child.url) bookmarks++;
                else folders.push(child);
            }
        }
        const rules = new Intl.PluralRules(page.lang);
        const counts = [];
        const add = (key, count) => {
            if (!count) return;
            const number = count.toLocaleString(page.lang);
            const form = rules.select(count);
            counts.push(chrome.i18n.getMessage(key + "_" + form, number) ||
                chrome.i18n.getMessage(key + "_other", number));
        };
        add("deleteBookmarks", bookmarks);
        add("deleteSubfolders", folders.length - 1);
        return new Intl.ListFormat(page.lang).format(counts);
    },

    back() {
        if (this.saving) return;
        if (this.confirmation.hidden) return this.dialog.close();
        this.showForm();
        this.deleteButton.focus();
    },

    parseAddress(value) {
        if (!value) return null;
        if (!/^[a-z][a-z\d+.-]*:/i.test(value)) return URL.parse("http://" + value);
        const url = URL.parse(value);
        if (!url || url.protocol === "javascript:") return null;
        if (url.protocol === "tel:" || url.protocol === "sms:") return url;
        // Validate host ports even when URL.parse treats the host as a custom scheme.
        return /^[\w.-]+:\d+(?:[/?#]|$)/.test(value) ? URL.parse("http://" + value) : url;
    },

    save() {
        if (this.saving || !this.session) return;
        const {original} = this.session;
        const target = original || BookmarkChanges.parent(this.root.value);
        if (!target) return this.showError("folderUnavailable", this.root);
        const fields = {};
        if (!original || this.title.value !== original.title) fields.title = this.title.value;
        const value = this.url.value.trim();
        if (!this.url.disabled && (!original || value !== original.url)) {
            const address = this.parseAddress(value);
            if (!address) return this.showError("invalidBookmarkUrl", this.url);
            fields.url = address.href;
        }
        const {children, ...expected} = target;
        return this.write({kind: original ? "update" : "create", expected, fields});
    },

    remove() {
        const expected = this.deleteSnapshot;
        if (!expected) return;
        return this.write({kind: "delete", expected}, "bookmarkDeleteFailed");
    },

    async write(request, failure = "bookmarkSaveFailed") {
        if (this.saving || !bookmarkEditingEnabled()) return;
        if (!BookmarkChanges.ready) return this.showError("bookmarkChanged");
        const panel = this.activePanel;
        const focused = document.activeElement;
        const controls = panel.querySelectorAll("input:enabled, select:enabled, button:enabled");
        this.saving = true;
        for (const control of controls) control.disabled = true;
        panel.setAttribute("aria-busy", "true");
        try {
            const result = await BookmarkChanges.request(request);
            if (result.error) {
                if (result.current) this.confirmDelete(result.current);
                if (result.error === "folderUnavailable") {
                    this.loadLocations();
                    return this.showError(result.error, this.root);
                }
                return this.showError(result.error);
            }
            const {targets, previousFocus, fromHover} = this.session;
            this.resultFocus = {id: result.id, targets, previousFocus, fromHover};
            this.dialog.close();
            AddressNotice.show(result);
            if (result.warning) notifyError(result.warning);
        } catch (error) {
            console.warn("Bookmarq: updating a bookmark failed.", error);
            this.showError(failure);
        } finally {
            this.saving = false;
            for (const control of controls) control.disabled = false;
            panel.removeAttribute("aria-busy");
            if (this.dialog.open && panel === this.form && !this.dialog.contains(document.activeElement)) {
                (this.form.querySelector("[aria-invalid]") || focused)?.focus();
            }
            this.syncPermission();
        }
    },

    canRestoreFocus({targets, previousFocus}) {
        // The native close event may run after the user has focused another control.
        const active = document.activeElement;
        return active === document.body || active === targets[0] || active === previousFocus ||
            this.dialog.contains(active);
    },

    restoreFocus({targets, previousFocus, fromHover}, saved) {
        const target = saved || BookmarksModule.focusTarget(targets);
        // Chrome may have already restored focus or dismissed a pointer control.
        if (saved || target !== previousFocus || target.matches(":focus-visible")) focusInView(target);
        BookmarksModule.syncFocusSource(fromHover);
    },

    focusResult() {
        const focus = this.resultFocus;
        if (!focus || this.dialog.open) return false;
        if (!this.canRestoreFocus(focus)) {
            this.resultFocus = null;
            return true;
        }
        if (!BookmarksModule.hasCurrentTree) return true;
        this.resultFocus = null;
        if (!focus.id) {
            this.restoreFocus(focus);
            return true;
        }
        const selector = '.bookmark-entry[data-node-id="' + CSS.escape(focus.id) + '"]';
        const target = BookmarksModule.element.querySelector(selector) ||
            [...BookmarksModule.containers].find(([, state]) => state.currentId === focus.id)?.[0]
                .querySelector(".group_title");
        this.restoreFocus(focus, target);
        return true;
    }
};
