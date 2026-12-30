"use strict";

function bindShortcuts() {
    const menuOpen = () => OptionsModule.element.matches(":popover-open") ||
        BookmarkEditor.menu.matches(":popover-open");
    document.addEventListener("keydown", event => {
        if (event.defaultPrevented || event.isComposing || BoardDrag.drag || AddressNotice.dialog.open) return;
        const {key, target, altKey, ctrlKey, metaKey, shiftKey} = event;
        if (BookmarkEditor.dialog.open) {
            if (key === "Escape") {
                event.preventDefault();
                if (!event.repeat) BookmarkEditor.back();
            }
            return;
        }
        if (key === "Escape" && OptionsModule.palettePicker.matches(":popover-open")) {
            event.preventDefault();
            OptionsModule.dismissPalette();
            return;
        }
        if (!altKey && !ctrlKey && !metaKey && (key === "Tab" || key.startsWith("Arrow"))) {
            BookmarksModule.navigateRows(event);
            return;
        }
        if (menuOpen() || target.isContentEditable || target.matches("input, textarea, select")) return;
        if (ctrlKey !== metaKey && !altKey) {
            let letter = key.toLowerCase();
            if (letter.length === 1 && !/^[a-z]$/.test(letter) && ["KeyZ", "KeyY"].includes(event.code)) {
                letter = event.code.at(-1).toLowerCase();
            }
            if (letter === "z" || (ctrlKey && !shiftKey && letter === "y")) {
                event.preventDefault();
                BookmarkChanges.step(letter === "z" && !shiftKey ? "undo" : "redo", event.repeat);
                return;
            }
        }
        if (ctrlKey || metaKey || SearchModule.isOpen()) return;
        if (key === "/" && !altKey && SearchModule.open()) {
            event.preventDefault();
        } else if (key === "F2" && !altKey && !shiftKey && !event.repeat && bookmarkEditingEnabled()) {
            BookmarkEditor.editCurrent(event);
        } else if (!altKey && !shiftKey && (key === "Backspace" || key === "Escape")) {
            const container = target.closest(".cont");
            if (key === "Escape" && !container) return;
            if (BookmarksModule.navigate("back", {container, keyboard: true})) event.preventDefault();
        } else if (altKey && !shiftKey && ["ArrowLeft", "ArrowRight"].includes(key)) {
            const direction = key === "ArrowLeft" ? "back" : "forward";
            if (BookmarksModule.navigate(direction, {keyboard: true})) event.preventDefault();
        }
    });
    document.addEventListener("mouseup", event => {
        if (event.defaultPrevented || BoardDrag.drag || ![3, 4].includes(event.button)) return;
        const direction = event.button === 3 ? "back" : "forward";
        if (AddressNotice.dialog.open) {
            event.preventDefault();
            if (direction === "back") AddressNotice.dialog.close();
            return;
        }
        if (BookmarkEditor.dialog.open) {
            event.preventDefault();
            if (direction === "back") BookmarkEditor.back();
            return;
        }
        if (menuOpen() || SearchModule.isOpen()) return;
        const card = event.target.closest?.(".cont");
        const container = BookmarksModule.containers.get(card)?.[direction].length ? card : undefined;
        if (BookmarksModule.navigate(direction, {container})) event.preventDefault();
    });
}

function init() {
    page.toggleAttribute("data-editing", bookmarkEditingEnabled());
    applyTheme();
    page.hidden = false;
    initNotifications();
    document.title = i18n("appName");
    for (const element of document.querySelectorAll("[data-i18n-placeholder]")) {
        element.placeholder = i18n(element.dataset.i18nPlaceholder);
    }
    const template = document.getElementById("card-template");
    for (const root of [document, template.content, document.getElementById("address-template").content]) {
        for (const element of root.querySelectorAll("[data-i18n]")) element.textContent = i18n(element.dataset.i18n);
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
    BookmarkEditor.init();
    SearchModule.init();
    Tooltip.init();
    Marquee.init();
    BookmarksModule.bindEvents();
    // Tab can leave a non-modal popover without dismissing it.
    const popovers = [BookmarkEditor.menu, OptionsModule.palettePicker, OptionsModule.element];
    document.addEventListener("focusin", ({target}) => {
        if (!target.matches(":focus-visible")) return;
        for (const popover of popovers) {
            if (popover.matches(":popover-open") && !popover.contains(target)) popover.hidePopover();
        }
    });
    bindShortcuts();
    let frame = 0;
    refreshBookmarks = movedId => {
        if (movedId) BookmarksModule.moveSubject = {id: movedId};
        BoardDrag.refresh();
        if (BookmarksModule.treeRevision !== bookmarkRevision) SearchModule.invalidate();
        if (frame || document.hidden || !BookmarkChanges.initialized || BookmarkChanges.batch ||
            initialBookmarks || BookmarksModule.reading ||
            BookmarksModule.requestedRevision === bookmarkRevision) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            if (document.hidden || BookmarkChanges.batch) return;
            BookmarksModule.load();
        });
    };
    const loadInitialBoard = () => {
        if (!initialBookmarks) return;
        const request = initialBookmarks;
        initialBookmarks = null;
        if (BookmarkChanges.batch) return;
        BookmarksModule.load(request, initialBookmarkRevision);
        if (!initialTreeReady && initialBookmarkRevision === bookmarkRevision) BookmarksModule.restore();
    };
    document.addEventListener("visibilitychange", () => {
        if (document.hidden && BookmarkChanges.initialized) loadInitialBoard();
        refreshBookmarks();
    });
    BookmarkChanges.init().then(() => {
        // Paint the ready page before adding potentially thousands of bookmark rows.
        if (document.hidden) loadInitialBoard();
        else requestAnimationFrame(() => scheduler.postTask(loadInitialBoard, {priority: "user-blocking"}));
    });
}

Promise.all([initialSettings, initialBatch]).then(init);
