"use strict";

function i18n(key) {
    return chrome.i18n.getMessage(key) || key;
}

function createIcon(className) {
    const icon = document.createElement("span");
    icon.className = `favicon ${className}`;
    icon.setAttribute("aria-hidden", "true");
    return icon;
}

function createFavicon(pageUrl) {
    if (!pageUrl) return createIcon("folder-icon");
    if (settings?.faviconDisplayed === "0") return null;
    const url = new URL(chrome.runtime.getURL("_favicon/"));
    url.searchParams.set("pageUrl", pageUrl);
    url.searchParams.set("size", "16");
    const icon = document.createElement("img");
    icon.className = "favicon";
    icon.alt = "";
    icon.src = url.href;
    return icon;
}

// Image errors reach the document only during capture.
document.addEventListener("error", ({target}) => {
    if (target instanceof HTMLImageElement && target.classList.contains("favicon")) {
        target.replaceWith(createIcon("link-icon"));
    }
}, true);

function bookmarkTitle(node) {
    if (node.title || !node.url) return (node.title || "").trimStart();
    return URL.parse(node.url)?.hostname.replace(/^www\./, "") || node.url;
}

function setEntryTitle(entry, title) {
    entry.dataset.tooltip = title;
    const label = entry.lastElementChild;
    if (Marquee.label === label) Marquee.stop(true);
    label.textContent = title;
    label.classList.remove("scrolling-text");
}

function createMarquee() {
    const label = document.createElement("span");
    label.className = "marquee";
    return label;
}

const Tooltip = {
    show(target, pointer) {
        if (pointer && target === this.target) {
            if (this.pointer) this.pointer = pointer;
            return;
        }
        if (!target?.dataset.tooltip) return;
        this.hide();
        this.target = target;
        this.pointer = pointer;
        this.timer = setTimeout(() => {
            const text = target.dataset.tooltip?.trim();
            const pointer = this.pointer;
            if (!text || target.closest("[inert]") || !target.getClientRects().length ||
                !target.matches(pointer ? ":hover" : ":focus-visible")) return this.hide();
            const tip = this.element;
            tip.textContent = text;
            const maxWidth = Math.min(800, Math.ceil(screen.width / 2)) + 16;
            tip.style.maxWidth = `${Math.min(innerWidth, maxWidth)}px`;
            tip.showPopover();
            const {width, height} = tip.getBoundingClientRect();
            const rect = target.getBoundingClientRect();
            const x = pointer ? pointer.clientX + 10 : rect.left + (rect.width - width) / 2;
            const below = pointer ? pointer.clientY + 15 : rect.bottom;
            const above = (pointer ? pointer.clientY : rect.top) - height;
            tip.style.left = `${Math.max(0, Math.min(x, innerWidth - width))}px`;
            tip.style.top = `${below + height <= innerHeight ? below : Math.max(0, above)}px`;
            if (!pointer && !target.hasAttribute("aria-describedby")) target.setAttribute("aria-describedby", tip.id);
        }, 500);
    },

    hide() {
        clearTimeout(this.timer);
        const {target, element} = this;
        if (!target) return;
        if (target.getAttribute("aria-describedby") === element.id) target.removeAttribute("aria-describedby");
        element.hidePopover();
        this.target = this.pointer = null;
    },

    init() {
        this.element = document.getElementById("bookmarq-tooltip");
        const selector = "[data-tooltip]";
        document.addEventListener("pointermove", event => {
            if (event.pointerType !== "touch" && !event.buttons && !BoardDrag.drag) {
                this.show(event.target.closest(selector), event);
            }
        }, {passive: true});
        document.addEventListener("pointerout", ({target, relatedTarget}) => {
            if (this.pointer && this.target.contains(target) && !this.target.contains(relatedTarget)) this.hide();
        });
        document.addEventListener("focusin", ({target}) => {
            if (target.matches(":focus-visible")) this.show(target);
        });
        document.addEventListener("focusout", ({target}) => {
            if (target === this.target) this.hide();
        });
        for (const event of ["wheel", "scroll", "resize", "blur", "pointerdown", "keydown"]) {
            window.addEventListener(event, () => this.hide(), {capture: true, passive: true});
        }
    }
};

const Marquee = {
    show(row) {
        const label = row?.querySelector(".marquee");
        if (!label || label === this.label || reducedMotion.matches) return;
        this.stop();
        this.label = label;
        this.timer = setTimeout(() => {
            if (!label.isConnected) return this.stop(true);
            const distance = label.scrollWidth - label.clientWidth;
            if (distance <= 1 || label.classList.contains("scrolling-text")) return;
            const text = document.createElement("span");
            text.append(...label.childNodes);
            label.append(text);
            label.classList.add("scrolling-text");
            this.motion = text.animate(
                [{transform: "none"}, {transform: `translateX(${-distance}px)`}],
                {duration: distance * 1000 / 36, fill: "forwards"}
            );
        }, 500);
    },

    stop(immediate = false) {
        clearTimeout(this.timer);
        const {label, motion} = this;
        this.label = this.motion = null;
        if (!motion) return;
        const text = label.firstElementChild;
        const from = !immediate && label.isConnected && getComputedStyle(text).transform;
        motion.cancel();
        const finish = () => {
            if (text.parentElement !== label) return;
            text.replaceWith(...text.childNodes);
            label.classList.remove("scrolling-text");
        };
        if (!from || from === "none") finish();
        else text.animate([{transform: from}, {transform: "none"}], {duration: 150, easing: "ease-out"})
            .onfinish = finish;
    },

    init() {
        const target = ".bookmark-entry, #searchSuggestions a";
        const hover = matchMedia("(any-hover: hover)");
        document.addEventListener("pointerover", event => {
            if (!hover.matches || event.pointerType === "touch") return;
            const row = event.target.closest(target);
            if (row && !row.contains(event.relatedTarget)) this.show(row);
        });
        document.addEventListener("pointerout", event => {
            const row = event.target.closest(target);
            if (row?.contains(this.label) && !row.contains(event.relatedTarget)) this.stop();
        });
        document.addEventListener("focusin", ({target: row}) => {
            if (row.matches(target) && row.matches(":focus-visible")) this.show(row);
        });
        document.addEventListener("focusout", ({target: row}) => {
            if (row === this.label?.closest(target)) this.stop();
        });
        document.getElementById("view-main").addEventListener("scroll", ({currentTarget: view}) => {
            const row = this.label?.closest(".bookmark-entry");
            if (!row) return;
            const {top, bottom} = row.getBoundingClientRect();
            const viewport = view.getBoundingClientRect();
            if (!row.matches(":focus-visible") || bottom <= viewport.top || top >= viewport.bottom) this.stop(true);
        }, {passive: true});
        for (const event of ["resize", "blur"]) window.addEventListener(event, () => this.stop(true));
        reducedMotion.addEventListener("change", () => this.stop(true));
    }
};
