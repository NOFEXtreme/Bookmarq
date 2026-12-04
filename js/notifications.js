"use strict";

let toast;

function dismissToast() {
    if (!toast) return;
    clearTimeout(toast.timer);
    toast.element.removeAttribute("data-visible");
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

function notifyError(key, error, detail) {
    if (error) console.warn(`Bookmarq: ${key}`, error);
    const element = document.getElementById("error-toast");
    element.querySelector("strong").textContent = i18n(key);
    element.querySelector("span").textContent = detail ? i18n(detail) : "";
    element.dataset.visible = key;
    if (toast) clearTimeout(toast.timer);
    else {
        document.addEventListener("visibilitychange", updateToastTimer);
        chrome.tabs.onActivated.addListener(updateToastTimer);
        chrome.windows.onFocusChanged.addListener(updateToastTimer);
    }
    toast = {element, remaining: 7000, deadline: 0, check: 0};
    updateToastTimer();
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
    document.getElementById("bookmark-error").querySelector("button").addEventListener("click", clearBookmarkError);
}
