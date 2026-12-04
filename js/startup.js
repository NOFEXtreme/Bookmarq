"use strict";

const chromeColorScheme = matchMedia("(prefers-color-scheme: dark)");
let settings;
let settingsReadError;
try {
    settings = localStorage;
} catch (error) {
    settingsReadError = error;
}

function saveSetting(key, value) {
    try {
        settings ??= localStorage;
        if (value === null) settings.removeItem(key);
        else settings.setItem(key, value);
        return true;
    } catch (error) {
        notifyError("settingsSaveFailed", error);
        return false;
    }
}

function readSettingIds(key) {
    const value = settings?.[key];
    if (!value) return [];
    let error;
    try {
        const ids = JSON.parse(value);
        if (Array.isArray(ids)) return ids.filter(id => typeof id === "string");
        error = new TypeError(`Invalid bookmark ID list: ${key}`);
    } catch (cause) {
        error = cause;
    }
    if (!settingsReadError) {
        settingsReadError = error;
        notifyError("settingsReadFailed", error);
    }
    return [];
}

function themePreference() {
    const theme = settings?.theme;
    return theme === "light" || theme === "dark" ? theme : "auto";
}

function applyTheme() {
    const theme = themePreference();
    const dark = theme === "dark" || (theme === "auto" && chromeColorScheme.matches);
    document.documentElement.toggleAttribute("data-dark", dark);
}

applyTheme();
chromeColorScheme.addEventListener("change", applyTheme);

let bookmarkRevision = 0;
let importingBookmarks = false;
let refreshBookmarks;

function invalidateBookmarks(movedId) {
    bookmarkRevision++;
    window.bookmarqSnapshot = null;
    refreshBookmarks?.(movedId);
}

for (const event of [
    "onCreated", "onRemoved", "onChanged", "onMoved", "onChildrenReordered", "onImportBegan", "onImportEnded"
]) {
    chrome.bookmarks[event].addListener(id => {
        if (event === "onImportBegan") {
            importingBookmarks = true;
            refreshBookmarks?.();
            return;
        }
        if (event === "onImportEnded") importingBookmarks = false;
        if (event === "onCreated" && importingBookmarks) return;
        invalidateBookmarks(event === "onMoved" ? id : undefined);
    });
}

const initialBookmarkRevision = bookmarkRevision;
let initialTreeReady = false;
let initialBookmarks = chrome.bookmarks.getTree().then(tree => {
    initialTreeReady = true;
    return tree;
});
initialBookmarks.catch(() => { /* The board handles rejection after deferred scripts are ready. */ });
