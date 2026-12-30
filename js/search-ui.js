"use strict";

const SearchModule = {
    query: "",

    init() {
        this.element = document.getElementById("bookmark-search-module");
        this.button = this.element.querySelector(".search-toggle");
        this.input = document.getElementById("searchInput");
        this.list = document.getElementById("searchSuggestions");
        this.folderButton = document.getElementById("search-folder-template").content.firstElementChild;
        this.bindEvents();
        this.setEnabled(settings.useBookmarksSearch !== "false");
    },

    setEnabled(enabled) {
        if (this.element.hidden === !enabled) return;
        const focused = this.element.contains(document.activeElement);
        this.element.hidden = !enabled;
        if (!enabled) {
            this.close(false, true);
            if (focused) document.getElementById("options_button").focus({preventScroll: true});
        }
    },

    isOpen() {
        return this.element.hasAttribute("data-open");
    },

    open() {
        if (this.element.hidden) return false;
        OptionsModule.close();
        this.element.dataset.open = this.input.value.trim() ? "filled" : "";
        document.addEventListener("mousedown", this.closeOutside);
        this.button.setAttribute("aria-expanded", "true");
        this.input.focus({preventScroll: true});
        return true;
    },

    close(focus = false, clear = false) {
        if (!clear && !this.isOpen()) return;
        if (clear) this.input.value = "";
        this.element.removeAttribute("data-open");
        document.removeEventListener("mousedown", this.closeOutside);
        this.button.setAttribute("aria-expanded", "false");
        this.hide(clear);
        this.element.querySelector(":focus")?.blur();
        if (focus) this.button.focus({preventScroll: true});
    },

    schedule(query, delay = 150) {
        if (!this.isOpen()) return;
        query = query.trim();
        if (!query) return this.hide(true);
        if (query === this.query) return;
        this.invalidate();
        this.query = query;
        if (this.results?.query === query) return this.render();
        const timer = this.timer = setTimeout(async () => {
            const revision = bookmarkRevision;
            const current = () => this.timer === timer && this.isOpen() &&
                revision === bookmarkRevision && BookmarksModule.treeRevision === revision &&
                document.activeElement === this.input && this.input.value.trim() === query;
            if (!current()) return;
            try {
                const results = await searchBookmarks(BookmarksModule.tree, query, current);
                if (!results || !current()) return;
                this.bookmarkVersion = revision;
                this.results = {query, items: results};
                this.render();
                this.list.scrollTop = 0;
            } catch (error) {
                if (current()) {
                    this.hide(true);
                    notifyError("searchFailed", error);
                }
            }
        }, delay);
    },

    invalidate() {
        if (this.isOpen() && this.list.contains(document.activeElement)) this.input.focus({preventScroll: true});
        clearTimeout(this.timer);
        this.timer = 0;
        // A closed search can reuse its ten matches until Chrome changes the bookmark tree.
        if (this.bookmarkVersion !== bookmarkRevision) this.results = null;
        this.query = "";
        if (!this.list.dataset.query) return;
        delete this.list.dataset.query;
        this.setActive(null);
        for (const item of this.list.children) item.inert = true;
        if (this.list.contains(Tooltip.target)) Tooltip.hide();
        if (this.list.contains(Marquee.label)) Marquee.stop(true);
    },

    refresh() {
        if (!this.input.value.trim() || document.activeElement !== this.input ||
            this.bookmarkVersion === bookmarkRevision) return;
        this.query = "";
        this.schedule(this.input.value, 0);
    },

    hasCurrentResults() {
        return this.isOpen() && this.bookmarkVersion === bookmarkRevision &&
            this.input.getAttribute("aria-expanded") === "true" && this.list.dataset.query === this.input.value.trim();
    },

    refreshLocations() {
        if (this.hasCurrentResults()) this.render();
    },

    setActive(item) {
        this.list.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected", "false");
        if (item) {
            item.setAttribute("aria-selected", "true");
            this.input.setAttribute("aria-activedescendant", item.id);
        } else this.input.removeAttribute("aria-activedescendant");
    },

    move(step) {
        const items = [...this.list.getElementsByTagName("a")];
        const index = items.findIndex(item => item.ariaSelected === "true");
        const next = items[index < 0 ? (step > 0 ? 0 : items.length - 1) : index + step];
        this.setActive(next);
        if (next) {
            const row = next.getBoundingClientRect();
            const list = this.list.getBoundingClientRect();
            if (row.top < list.top) this.list.scrollTop += row.top - list.top;
            else if (row.bottom > list.bottom) this.list.scrollTop += row.bottom - list.bottom;
        }
        Marquee.stop();
        Marquee.show(next);
    },

    addLocation(item, link, node, label) {
        const {path, branch} = folderLocation(BookmarkChanges.node(node.parentId));
        const lines = document.createElement("span");
        lines.className = "search-label";
        const trail = document.createElement("small");
        trail.className = "search-path";
        // Clip the start of long paths while preserving the reading order of mixed titles.
        trail.dir = page.dir === "rtl" ? "ltr" : "rtl";
        const text = document.createElement("bdi");
        text.dir = page.dir;
        text.textContent = path;
        trail.append(text);
        lines.append(label, trail);
        link.append(lines);
        link.dataset.tooltip += "\n" + path;
        if (link.ariaLabel) link.ariaLabel += ", " + path;
        if (!branch.length) return;
        const button = this.folderButton.cloneNode(true);
        button.dataset.nodeId = node.id;
        button.dataset.tooltip = i18n("showInFolder") + "\n" + path;
        button.setAttribute("aria-label", button.dataset.tooltip);
        item.append(button);
    },

    render() {
        if (this.list.contains(document.activeElement)) this.input.focus({preventScroll: true});
        if (this.list.contains(Tooltip.target)) Tooltip.hide();
        if (this.list.contains(Marquee.label)) Marquee.stop(true);
        const {query, items} = this.results;
        const editing = bookmarkEditingEnabled();
        this.input.setAttribute("aria-haspopup", editing ? "grid" : "listbox");
        this.list.setAttribute("role", editing ? "grid" : "listbox");
        const fragment = document.createDocumentFragment();
        for (const {node, text, range, address} of items) {
            const item = document.createElement("li");
            item.setAttribute("role", editing ? "row" : "presentation");
            const link = document.createElement("a");
            link.id = `search-result-${fragment.childElementCount}`;
            link.tabIndex = -1;
            link.setAttribute("role", editing ? "gridcell" : "option");
            link.setAttribute("aria-selected", "false");
            link.className = "dropdown-item";
            link.href = node.url;
            const name = bookmarkTitle(node);
            link.dataset.tooltip = address ? `${name}\n${node.url}` : name;
            const icon = createFavicon(node.url);
            if (icon) link.append(icon);
            const title = createMarquee();
            let label = title;
            if (address) {
                title.textContent = name;
                link.dataset.tooltipAddress = node.url;
                const url = document.createElement("small");
                url.dir = "ltr";
                appendMatch(url, text, range, true);
                label = document.createElement("span");
                label.className = "search-address-label";
                label.append(title, url);
                link.setAttribute("aria-label", `${name}, ${text}`);
            } else appendMatch(title, text, range, false);
            item.append(link);
            if (editing) this.addLocation(item, link, node, label);
            else link.append(label);
            fragment.append(item);
        }
        if (!fragment.childElementCount) {
            const empty = document.createElement("li");
            empty.className = "dropdown-empty";
            empty.setAttribute("role", "status");
            empty.textContent = i18n("search_suggestions_no_result");
            fragment.append(empty);
        }
        this.input.removeAttribute("aria-activedescendant");
        this.list.replaceChildren(fragment);
        this.list.dataset.query = query;
        this.list.inert = false;
        this.input.setAttribute("aria-expanded", "true");
    },

    hide(clear = false) {
        this.invalidate();
        clearSearchCache();
        this.list.inert = true;
        this.input.setAttribute("aria-expanded", "false");
        if (clear) {
            this.results = null;
            this.list.replaceChildren();
        }
    },

    bindEvents() {
        this.button.addEventListener("click", () => {
            if (this.isOpen()) this.close(true);
            else this.open();
        });
        this.element.addEventListener("keydown", event => {
            if (event.key === "Escape" && !event.isComposing && this.isOpen()) {
                this.close(true);
                event.preventDefault();
            } else if (event.key === "Tab" && event.shiftKey && this.list.contains(event.target)) {
                event.preventDefault();
                this.input.focus({preventScroll: true});
            }
        });
        this.input.addEventListener("focus", () => {
            if (this.input.value) this.schedule(this.input.value, 0);
        });
        this.input.addEventListener("input", event => {
            if (!event.isComposing) this.schedule(this.input.value);
            else if (this.query && this.query !== this.input.value.trim()) this.invalidate();
        });
        this.input.addEventListener("compositionend", () => this.schedule(this.input.value));
        this.element.querySelector(".search-clear").addEventListener("click", () => {
            this.input.value = "";
            this.hide(true);
            this.input.focus({preventScroll: true});
        });
        this.input.addEventListener("keydown", event => {
            if (event.isComposing || !this.hasCurrentResults()) return;
            if (["ArrowDown", "ArrowUp"].includes(event.key)) {
                event.preventDefault();
                this.move(event.key === "ArrowDown" ? 1 : -1);
            } else if (event.key === "Tab" && !event.shiftKey) {
                const button = this.list.querySelector('[aria-selected="true"] + .search-folder');
                if (!button) return;
                event.preventDefault();
                button.focus();
            } else if (event.key === "Enter") {
                const link = this.list.querySelector('[aria-selected="true"]');
                if (!link) return;
                event.preventDefault();
                const disposition = linkDisposition(event);
                openUrl(link, disposition);
                if (disposition !== "background") this.close();
            }
        });
        this.list.addEventListener("mousedown", event => {
            if (event.target.closest("li")) event.preventDefault();
        });
        for (const name of ["click", "auxclick"]) {
            this.list.addEventListener(name, event => {
                const button = event.target.closest(".search-folder");
                if (button && name === "click" && this.hasCurrentResults() && bookmarkEditingEnabled()) {
                    this.close();
                    BookmarksModule.showBookmark(button.dataset.nodeId);
                    return;
                }
                const link = event.target.closest("a");
                if (!link || event.button !== (name === "click" ? 0 : 1)) return;
                if (!this.hasCurrentResults()) {
                    event.preventDefault();
                    return;
                }
                const disposition = followLink(event, link);
                if (name === "click" && disposition !== "background") this.close();
            });
        }
        this.closeOutside = ({target}) => {
            if (!this.element.contains(target)) this.close();
        };
        this.element.addEventListener("focusout", event => {
            if (!event.relatedTarget && !document.hasFocus() && this.input.value.trim()) return;
            if (!this.element.contains(event.relatedTarget)) this.close();
            else if (event.target === this.input && !this.list.contains(event.relatedTarget)) this.hide();
        });
    }
};

function appendMatch(element, text, range, address) {
    const [start, end] = range;
    const highlight = document.createElement("strong");
    highlight.textContent = text.slice(start, end);
    const scheme = address ? text.match(/^[a-z][a-z\d+.-]*:\/\//i)?.[0].length || 0 : 0;
    let prefix = text.slice(scheme <= start ? scheme : 0, start);
    if (address && prefix.length > 12) prefix = `…${prefix.slice(-8).replace(/^[\uDC00-\uDFFF]/, "")}`;
    element.append(prefix, highlight, text.slice(end));
}
