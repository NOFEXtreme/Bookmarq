"use strict";

const rootTypes = ["bookmarks-bar", "other", "mobile"];
const sectionSettings = {other: "otherBookmarksMode", mobile: "mobileBookmarksMode"};
const sectionChoices = ["single", "separate", "hide"];
const sectionModePrefix = "bookmarkSectionMode:";
const sectionOrderKey = "bookmarkSectionOrder";

function sectionMode(root) {
    const mode = settings?.[sectionModePrefix + root.id];
    if (sectionChoices.includes(mode)) return mode;
    const type = root.folderType;
    if (type === "bookmarks-bar") return "separate";
    const previous = settings?.[sectionSettings[type]];
    if (sectionChoices.includes(previous)) return previous;
    return type === "other" || settings?.showMobileBookmarks === "true" ? "single" : "hide";
}

function sectionPreference(key) {
    return key === sectionOrderKey || key.startsWith(sectionModePrefix) ||
        key === "showMobileBookmarks" || Object.values(sectionSettings).includes(key);
}

function sectionPreferences() {
    const keys = Object.keys(settings || {}).filter(sectionPreference).sort();
    return JSON.stringify(keys.map(key => [key, settings[key]]));
}

function orderedSections(tree) {
    const order = new Map([...new Set(readSettingIds(sectionOrderKey))].map((id, index) => [id, index]));
    const rank = root => order.get(root.id) ?? order.size + rootTypes.indexOf(root.folderType);
    return (tree[0]?.children || []).filter(root => rootTypes.includes(root.folderType))
        .sort((a, b) => rank(a) - rank(b));
}

function moveSection(roots, sourceId, targetId) {
    if (sourceId === targetId || !roots.some(root => root.id === sourceId) ||
        !roots.some(root => root.id === targetId)) return;
    const ids = [...new Set([...readSettingIds(sectionOrderKey), ...roots.map(root => root.id)])];
    const from = ids.indexOf(sourceId);
    const to = ids.indexOf(targetId);
    ids.splice(from, 1);
    ids.splice(to, 0, sourceId);
    if (saveSetting(sectionOrderKey, JSON.stringify(ids))) BookmarksModule.refreshSections(sourceId);
}

function rootLabel(root) {
    if (root.folderType === "bookmarks-bar") return i18n("bmBarTitle");
    return root.folderType === "other" ? i18n("obmTitle") : root.title || i18n("mobileBookmarksLabel");
}

function localSectionLabel(root, roots) {
    return !root.syncing && roots.some(other => other.syncing) ? i18n("storageLocal") : "";
}

function sectionTitle(title, local) {
    return local ? `${local} · ${title}` : title;
}

function displayColumns(roots) {
    const columns = [];
    for (const root of roots) {
        const mode = sectionMode(root);
        if (mode === "hide") continue;
        const local = localSectionLabel(root, roots);
        let standalone;
        for (const node of root.children || []) {
            if (mode === "single" || node.url) {
                if (!standalone) {
                    standalone = {
                        id: root.id, sectionId: root.id, title: sectionTitle(rootLabel(root), local),
                        name: root.title, children: []
                    };
                    columns.push(standalone);
                }
                standalone.children.push(node);
            } else {
                columns.push({
                    id: node.id, sectionId: root.id, title: sectionTitle(node.title, local), name: node.title,
                    parentId: node.unmodifiable || root.unmodifiable || node.folderType ? null : root.id,
                    children: node.children || []
                });
            }
        }
    }
    return columns;
}

function entryData(node) {
    return node.url ? {id: node.id, title: node.title, url: node.url} : {id: node.id, title: node.title};
}
