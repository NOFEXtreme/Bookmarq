"use strict";

function appendMatch(element, text, range, address) {
    const [start, end] = range;
    const highlight = document.createElement("strong");
    highlight.textContent = text.slice(start, end);
    const scheme = address ? text.match(/^[a-z][a-z\d+.-]*:\/\//i)?.[0].length || 0 : 0;
    let prefix = text.slice(scheme <= start ? scheme : 0, start);
    if (address && prefix.length > 12) prefix = `…${prefix.slice(-8).replace(/^[\uDC00-\uDFFF]/, "")}`;
    element.append(prefix, highlight, text.slice(end));
}

const SearchModule = {
    query: "",

    init() {
        this.element = document.getElementById("bookmark-search-module");
        this.button = this.element.querySelector(".search-toggle");
        this.input = document.getElementById("searchInput");
        this.list = document.getElementById("searchSuggestions");
        this.bindEvents();
        this.setEnabled(settings?.useBookmarksSearch !== "false");
    },

    setEnabled(enabled) {
        if (this.element.hidden === !enabled) return;
        this.element.hidden = !enabled;
        if (!enabled) this.close(false, true);
    },

    open() {
        if (this.element.hidden) return false;
        OptionsModule.close();
        this.element.setAttribute("data-open", "");
        this.button.setAttribute("aria-expanded", "true");
        this.input.focus({preventScroll: true});
        return true;
    },

    close(focus = false, clear = false) {
        if (!clear && !this.isOpen()) return;
        if (clear) this.input.value = "";
        this.element.removeAttribute("data-open");
        this.button.setAttribute("aria-expanded", "false");
        this.hide(clear);
        this.input.blur();
        if (focus) this.button.focus({preventScroll: true});
    },

    schedule(query, delay = 150) {
        if (!this.isOpen()) return;
        query = query.trim();
        if (!query) return this.hide(true);
        if (query === this.query) return;
        this.invalidate();
        this.query = query;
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
                this.render(query, results);
            } catch (error) {
                if (current()) {
                    this.hide(true);
                    notifyError("searchFailed", error);
                }
            }
        }, delay);
    },

    invalidate() {
        clearTimeout(this.timer);
        this.timer = 0;
        this.query = "";
        if (!this.list.dataset.query) return;
        delete this.list.dataset.query;
        this.setActive(null);
        for (const link of this.list.getElementsByTagName("a")) link.inert = true;
        if (this.list.contains(Tooltip.target)) Tooltip.hide();
        if (this.list.contains(Marquee.label)) Marquee.stop(true);
    },

    refresh() {
        if (!this.input.value.trim() || document.activeElement !== this.input ||
            this.bookmarkVersion === bookmarkRevision) return;
        this.query = "";
        this.schedule(this.input.value, 0);
    },

    setActive(item) {
        this.list.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected", "false");
        if (item) {
            item.setAttribute("aria-selected", "true");
            this.input.setAttribute("aria-activedescendant", item.id);
        } else this.input.removeAttribute("aria-activedescendant");
    },

    move(step) {
        const items = [...this.list.querySelectorAll("[role=option]")];
        const index = items.findIndex(item => item.ariaSelected === "true");
        const next = items[index < 0 ? (step > 0 ? 0 : items.length - 1) : index + step];
        this.setActive(next);
        if (next) {
            const row = next.getBoundingClientRect();
            const list = this.list.getBoundingClientRect();
            if (row.top < list.top) this.list.scrollTop += row.top - list.top;
            else if (row.bottom > list.bottom) this.list.scrollTop += row.bottom - list.bottom;
        }
        this.keyboardScroll = this.list.scrollTop;
        Marquee.stop();
        Marquee.show(next);
    },

    hasCurrentResults() {
        return this.isOpen() && this.bookmarkVersion === bookmarkRevision &&
            this.input.getAttribute("aria-expanded") === "true" && this.list.dataset.query === this.input.value.trim();
    },

    isOpen() {
        return this.element.hasAttribute("data-open");
    },

    render(query, results) {
        if (this.list.contains(Tooltip.target)) Tooltip.hide();
        if (this.list.contains(Marquee.label)) Marquee.stop(true);
        const fragment = document.createDocumentFragment();
        for (const {node, text, range, address} of results) {
            const item = document.createElement("li");
            item.setAttribute("role", "presentation");
            const link = document.createElement("a");
            link.id = `search-result-${fragment.childElementCount}`;
            link.tabIndex = -1;
            link.setAttribute("role", "option");
            link.setAttribute("aria-selected", "false");
            link.className = "dropdown-item";
            link.href = node.url;
            const name = bookmarkTitle(node);
            link.dataset.tooltip = address ? `${name}\n${node.url}` : name;
            const icon = createFavicon(node.url);
            if (icon) link.append(icon);
            const title = createMarquee();
            if (address) {
                title.textContent = name;
                const url = document.createElement("small");
                appendMatch(url, text, range, true);
                const label = document.createElement("span");
                label.className = "search-address-label";
                label.append(title, url);
                link.setAttribute("aria-label", `${name}, ${text}`);
                link.append(label);
            } else {
                appendMatch(title, text, range, false);
                link.append(title);
            }
            item.append(link);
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
        this.list.scrollTop = 0;
        this.keyboardScroll = null;
        this.list.dataset.query = query;
        this.list.inert = false;
        this.input.setAttribute("aria-expanded", "true");
    },

    hide(clear = false) {
        this.invalidate();
        clearSearchCache();
        this.list.inert = true;
        this.input.setAttribute("aria-expanded", "false");
        if (clear) this.list.replaceChildren();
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
            } else if (event.key === "Enter") {
                const link = this.list.querySelector('[aria-selected="true"]');
                if (!link) return;
                event.preventDefault();
                const disposition = linkDisposition(event);
                openUrl(link, disposition);
                if (disposition !== "background") this.close();
            }
        });
        const hover = event => {
            // A keyboard scroll can fire mouseover under a stationary pointer.
            if (event.type === "mouseover" && this.keyboardScroll === this.list.scrollTop) return;
            this.keyboardScroll = null;
            const item = event.target.closest("[role=option]");
            if (item?.ariaSelected === "false" && this.hasCurrentResults()) this.setActive(item);
        };
        this.list.addEventListener("mouseover", hover);
        this.list.addEventListener("mousemove", hover);
        this.list.addEventListener("mousedown", event => {
            if (event.target.closest("li")) event.preventDefault();
        });
        for (const name of ["click", "auxclick"]) {
            this.list.addEventListener(name, event => {
                const link = event.target.closest("a");
                if (!link || event.button !== (name === "click" ? 0 : 1)) return;
                if (!this.hasCurrentResults()) {
                    event.preventDefault();
                    return;
                }
                const disposition = followLink(event, link);
                if (name === "click" && disposition !== "background") this.close();
            });
            this.element.addEventListener(name, event => event.stopPropagation());
        }
        this.element.addEventListener("mousedown", event => event.stopPropagation());
        this.element.addEventListener("focusout", event => {
            if (!this.element.contains(event.relatedTarget)) this.close();
            else if (event.target === this.input) this.hide();
        });
        document.addEventListener("mousedown", () => this.close());
    }
};
