"use strict";

let toast;

const AddressNotice = {
    init() {
        this.dialog = document.getElementById("address-notice");
        this.list = document.getElementById("address-changes");
        this.dialog.addEventListener("beforetoggle", ({newState}) => {
            if (newState === "closed") this.list.replaceChildren();
        });
        this.dialog.addEventListener("submit", event => {
            const id = event.submitter?.value;
            if (!id) return;
            event.preventDefault();
            this.dialog.close();
            document.activeElement?.blur();
            BookmarksModule.showBookmark(id);
        });
    },

    show({addresses, folder}, restored = false) {
        if (!addresses?.length) return;
        const heading = restored ? (folder ? "folderRestored" : "bookmarkRestored") : "bookmarkSaved";
        document.getElementById("address-title").textContent = i18n(heading);
        const template = document.getElementById("address-template");
        for (const {id, title, before, after} of addresses) {
            const item = template.content.firstElementChild.cloneNode(true);
            item.querySelector("strong").textContent = title || before;
            const fields = item.querySelectorAll("dd");
            fields[0].textContent = before;
            fields[1].textContent = after;
            item.querySelector("button").value = id;
            this.list.append(item);
        }
        const key = this.list.childElementCount > 1 ? "addressesChanged" : "addressChanged";
        document.getElementById("address-message").textContent = i18n(key);
        this.refresh();
    },

    refresh(readFailed = false) {
        // Folder restoration creates new IDs. Wait for the board to resolve the full paths.
        if (!this.list.childElementCount || !readFailed && BookmarksModule.treeRevision !== bookmarkRevision) return;
        for (const item of this.list.children) {
            const button = item.querySelector("button");
            const node = BookmarkChanges.node(button.value);
            const {path, branch} = folderLocation(BookmarkChanges.node(node?.parentId));
            item.querySelector(".address-path").textContent = path;
            const hidden = readFailed || !branch.length || !bookmarkEditingEnabled();
            if (hidden && button === document.activeElement) this.dialog.querySelector("[autofocus]").focus();
            button.hidden = hidden;
        }
        if (!this.dialog.open) this.dialog.showModal();
    }
};

function notifyError(key, error, detail) {
    if (error) console.warn(`Bookmarq: ${key}`, error);
    showToast(key, detail);
}

function showToast(key, detail) {
    const element = document.getElementById("error-toast");
    element.querySelector("strong").textContent = i18n(key);
    element.querySelector("span").textContent = detail ? i18n(detail) : "";
    element.dataset.kind = key;
    element.inert = element.hidden = false;
    if (toast) clearTimeout(toast.timer);
    else {
        document.addEventListener("visibilitychange", updateToastTimer);
        chrome.tabs.onActivated.addListener(updateToastTimer);
        chrome.windows.onFocusChanged.addListener(updateToastTimer);
    }
    toast = {element, remaining: 7000, deadline: 0, check: 0};
    updateToastTimer();
}

function dismissToast() {
    if (!toast) return;
    clearTimeout(toast.timer);
    toast.element.inert = toast.element.hidden = true;
    toast = null;
    document.removeEventListener("visibilitychange", updateToastTimer);
    chrome.tabs.onActivated.removeListener(updateToastTimer);
    chrome.windows.onFocusChanged.removeListener(updateToastTimer);
}

async function updateToastTimer() {
    const state = toast;
    if (!state) return;
    if (state.deadline) {
        clearTimeout(state.timer);
        state.remaining = Math.max(0, state.deadline - performance.now());
        state.deadline = 0;
        if (!state.remaining) return dismissToast();
    }
    const check = ++state.check;
    if (document.hidden) return;
    try {
        const [tab, window] = await Promise.all([chrome.tabs.getCurrent(), chrome.windows.getCurrent()]);
        if (toast !== state || check !== state.check || document.hidden || !tab?.active || !window.focused) return;
        state.deadline = performance.now() + state.remaining;
        state.timer = setTimeout(dismissToast, state.remaining);
    } catch (error) {
        console.warn("Unable to check Bookmarq visibility.", error);
    }
}

function showBookmarkError(error, hasPreviousTree) {
    console.warn("Bookmarq: reading bookmarks failed.", error);
    const notice = document.getElementById("bookmark-error");
    notice.querySelector("strong").textContent = i18n("bookmarkLoadError");
    notice.querySelector("span").textContent = hasPreviousTree ? i18n("cachedBookmarksLabel") : "";
    notice.hidden = false;
}

function clearBookmarkError() {
    document.getElementById("bookmark-error").hidden = true;
}

function initNotifications() {
    AddressNotice.init();
    document.getElementById("bookmark-error").querySelector("button").addEventListener("click", clearBookmarkError);
}
