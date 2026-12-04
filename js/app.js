"use strict";

function bindHistory() {
    const editable = target => target.isContentEditable || target.closest?.("input, textarea, select");
    document.addEventListener("keydown", event => {
        if (event.defaultPrevented || event.isComposing) return;
        if (event.key === "Escape" && !OptionsModule.element.matches(":popover-open") &&
            FolderActions.cancelSplit(null, true)) {
            event.preventDefault();
            return;
        }
        if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey &&
            !editable(event.target) && SearchModule.open()) {
            event.preventDefault();
            return;
        }
        const {key, altKey, ctrlKey, metaKey, shiftKey} = event;
        if (ctrlKey || metaKey || shiftKey) return;
        const control = editable(event.target) && !event.target.matches(".split-choice");
        if (key === "Backspace" && !altKey) {
            const focused = event.target.closest?.(".cont") || undefined;
            if (!control && BookmarksModule.navigate("back", focused)) event.preventDefault();
        } else if (altKey && ["ArrowLeft", "ArrowRight"].includes(key)) {
            const direction = key === "ArrowLeft" ? "back" : "forward";
            if (BookmarksModule.navigate(direction, control ? null : undefined)) event.preventDefault();
        }
    });
    document.addEventListener("mouseup", event => {
        if (event.defaultPrevented || ![3, 4].includes(event.button)) return;
        const direction = event.button === 3 ? "back" : "forward";
        const card = event.target.closest?.(".cont");
        const target = BookmarksModule.containers.get(card)?.[direction].length ? card : undefined;
        if (BookmarksModule.navigate(direction, target)) event.preventDefault();
    });
}

function init() {
    initNotifications();
    document.documentElement.lang = chrome.i18n.getMessage("documentLanguage") || document.documentElement.lang;
    document.title = i18n("appName");
    for (const element of document.querySelectorAll("[data-i18n]")) element.textContent = i18n(element.dataset.i18n);
    for (const element of document.querySelectorAll("[data-i18n-placeholder]")) {
        element.placeholder = i18n(element.dataset.i18nPlaceholder);
    }
    const template = document.getElementById("card-template");
    for (const root of [document, template.content]) {
        for (const element of root.querySelectorAll("[data-i18n-aria]")) {
            element.setAttribute("aria-label", i18n(element.dataset.i18nAria));
        }
        for (const element of root.querySelectorAll("[data-i18n-tooltip]")) {
            element.dataset.tooltip = i18n(element.dataset.i18nTooltip);
        }
    }
    BookmarksModule.element = document.getElementById("bookmarks-module");
    BookmarksModule.cardTemplate = template;
    if (settingsReadError) notifyError("settingsReadFailed", settingsReadError);
    BookmarksModule.pins = pinnedIds();
    BoardDrag.init(BookmarksModule);
    OptionsModule.init();
    SearchModule.init();
    Tooltip.init();
    Marquee.init();
    BookmarksModule.bindEvents();
    bindHistory();
    let frame = 0;
    refreshBookmarks = movedId => {
        if (movedId) BookmarksModule.moveSubject = {id: movedId};
        BoardDrag.schedule();
        if (BookmarksModule.treeRevision !== bookmarkRevision) SearchModule.invalidate();
        if (frame || document.hidden || BookmarksModule.reading ||
            BookmarksModule.requestedRevision === bookmarkRevision) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            if (document.hidden) return;
            BookmarksModule.load();
        });
    };
    document.addEventListener("visibilitychange", () => refreshBookmarks());
    BookmarksModule.load(initialBookmarks, initialBookmarkRevision);
    initialBookmarks = null;
    if (!initialTreeReady && initialBookmarkRevision === bookmarkRevision) BookmarksModule.restore();
}

init();
