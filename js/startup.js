"use strict";

const page = document.documentElement;
page.lang = chrome.i18n.getMessage("documentLanguage") || page.lang;
page.dir = page.lang === "he" && chrome.i18n.getMessage("@@bidi_dir") === "rtl" ? "rtl" : "ltr";
const inlineSign = page.dir === "rtl" ? -1 : 1;

const chromeColorScheme = matchMedia("(prefers-color-scheme: dark)");
const chromePalettes = new Map([
    ["chrome-default", [219, "paletteChromeDefault"]], ["chrome-grey-default", [219, "paletteChromeGreyDefault"]],
    ["blue", [219, "paletteBlue"]], ["cool-grey", [219, "paletteCoolGrey"]],
    ["grey", [219, "paletteGrey"]], ["aqua", [174, "paletteAqua"]],
    ["green", [120, "paletteGreen"]], ["viridian", [114, "paletteViridian"]],
    ["citron", [48, "paletteCitron"]], ["orange", [30, "paletteOrange"]],
    ["apricot", [21, "paletteApricot"]], ["rose", [349, "paletteRose"]],
    ["pink", [349, "palettePink"]], ["fuchsia", [300, "paletteFuchsia"]],
    ["violet", [265, "paletteViolet"]]
]);

const settings = Object.create(null);
let settingsReadError;
let settingsWritable = false;
let settingsChanged;
let initialSettingChanges = new Map();

let bookmarkRevision = 0;
let importingBookmarks = false;
let refreshBookmarks;
let bookmarkBatch = false;
let initialTreeReady = false;

chromeColorScheme.addEventListener("change", applyTheme);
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
const initialSettings = loadSettings();
const initialBatch = loadBookmarkBatch();
let initialBookmarks = chrome.bookmarks.getTree().then(tree => {
    initialTreeReady = true;
    return tree;
});
initialBookmarks.catch(() => { /* The board handles rejection after deferred scripts are ready. */ });

function updateSettingValue(key, value) {
    if (value === undefined) delete settings[key];
    else settings[key] = value;
}

async function loadSettings() {
    try {
        chrome.storage.local.onChanged.addListener(changes => {
            for (const [key, {newValue}] of Object.entries(changes)) {
                if (initialSettingChanges) initialSettingChanges.set(key, newValue);
                else updateSettingValue(key, newValue);
            }
            settingsChanged?.(Object.keys(changes));
        });
        Object.assign(settings, await chrome.storage.local.get(null));
        settingsWritable = true;
    } catch (error) {
        settingsReadError ??= error;
    }
    for (const [key, value] of initialSettingChanges) updateSettingValue(key, value);
    initialSettingChanges = null;
    if (!settingsWritable) return;
    try {
        if (localStorage.length) localStorage.clear();
    } catch (error) {
        console.warn("Bookmarq: could not clear old settings.", error);
    }
}

async function saveSettings(values) {
    try {
        if (!settingsWritable) throw new Error("Persistent settings are unavailable.");
        const entries = Object.entries(values);
        const updates = Object.fromEntries(entries.filter(([, value]) => value !== null));
        const removed = entries.filter(([, value]) => value === null).map(([key]) => key);
        if (Object.keys(updates).length) await chrome.storage.local.set(updates);
        if (removed.length) await chrome.storage.local.remove(removed);
        return true;
    } catch (error) {
        notifyError("settingsSaveFailed", error);
        return false;
    }
}

function saveSetting(key, value) {
    return saveSettings({[key]: value});
}

function bookmarkEditingEnabled() {
    return settings.allowBookmarkEditing === "true";
}

function readSettingIds(key) {
    const ids = settings[key];
    return Array.isArray(ids) ? ids.filter(id => typeof id === "string") : [];
}

function themePreference() {
    const theme = settings.theme;
    return theme === "light" || theme === "dark" ? theme : "auto";
}

function applyTheme() {
    const theme = themePreference();
    const dark = theme === "dark" || (theme === "auto" && chromeColorScheme.matches);
    page.toggleAttribute("data-dark", dark);
}

function palettePreference() {
    const value = settings.palette || "";
    return chromePalettes.has(value) || isCustomPalette(value) ? value : "";
}

function isCustomPalette(value) {
    const hue = Number(value?.slice(1));
    return Number.isInteger(hue) && hue >= 0 && hue < 360 && value === "h" + hue;
}

function customPalettePreference(selected) {
    if (isCustomPalette(selected)) return selected;
    const saved = settings.customPalette;
    return isCustomPalette(saved) ? saved : "";
}

function applyPalette(value) {
    if (value) page.dataset.palette = value;
    else delete page.dataset.palette;
}

async function loadBookmarkBatch() {
    let updated = false;
    try {
        // Listen only for bulk restoration. Session storage changes include entire history records.
        const channel = new BroadcastChannel("bookmarkBatch");
        channel.onmessage = ({data}) => {
            updated = true;
            bookmarkBatch = data;
            refreshBookmarks?.();
        };
        const stored = await chrome.storage.session.get("bookmarkBatch");
        if (!updated) bookmarkBatch = Boolean(stored.bookmarkBatch);
    } catch (error) {
        settingsReadError ??= error;
    }
}

function invalidateBookmarks(movedId) {
    bookmarkRevision++;
    window.bookmarqSnapshot = null;
    refreshBookmarks?.(movedId);
}
