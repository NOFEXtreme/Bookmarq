"use strict";

const rootTypes = ["bookmarks-bar", "other", "mobile"];
const sectionChoices = ["single", "separate", "hide"];
const sectionModePrefix = "bookmarkSectionMode:";
const sectionOrderKey = "bookmarkSectionOrder";
// Keep the local move subject until the storage change arrives.
let sectionMove;

function sectionMode(root) {
    const mode = settings[sectionModePrefix + root.id];
    if (sectionChoices.includes(mode)) return mode;
    const type = root.folderType;
    if (type === "bookmarks-bar") return "separate";
    return type === "other" ? "single" : "hide";
}

function canCreateInSection(root) {
    return !root.unmodifiable && sectionMode(root) !== "hide";
}

function sectionPreference(key) {
    return key === sectionOrderKey || key.startsWith(sectionModePrefix);
}

function sectionPreferences() {
    const keys = Object.keys(settings).filter(sectionPreference).sort();
    return JSON.stringify(keys.map(key => [key, settings[key]]));
}

function orderedSections(tree) {
    const order = new Map([...new Set(readSettingIds(sectionOrderKey))].map((id, index) => [id, index]));
    const rank = root => order.get(root.id) ?? order.size + rootTypes.indexOf(root.folderType);
    return (tree[0]?.children || []).filter(root => rootTypes.includes(root.folderType))
        .sort((a, b) => rank(a) - rank(b));
}

async function moveSection(roots, sourceId, targetId) {
    if (sourceId === targetId || !roots.some(root => root.id === sourceId) ||
        !roots.some(root => root.id === targetId)) return;
    const order = sectionMove?.ids ?? readSettingIds(sectionOrderKey);
    const ids = [...new Set([...order, ...roots.map(root => root.id)])];
    const from = ids.indexOf(sourceId);
    const to = ids.indexOf(targetId);
    ids.splice(from, 1);
    ids.splice(to, 0, sourceId);
    sectionMove = {ids, sourceId};
    if (!await saveSetting(sectionOrderKey, ids) && sectionMove?.ids === ids) sectionMove = null;
}

function takeSectionMove() {
    if (!sectionMove) return;
    const {ids, sourceId} = sectionMove;
    const order = readSettingIds(sectionOrderKey);
    if (ids.length !== order.length || ids.some((id, i) => id !== order[i])) return;
    sectionMove = null;
    return sourceId;
}

function rootLabel(root) {
    if (root.title) return root.title;
    if (root.folderType === "bookmarks-bar") return i18n("bmBarTitle");
    return root.folderType === "other" ? i18n("obmTitle") : i18n("mobileBookmarksLabel");
}

function localSectionLabel(root, roots) {
    return !root.syncing && roots.some(other => other.syncing) ? i18n("storageLocal") : "";
}

function sectionTitle(title, local) {
    return local ? `${local} · ${isolateText(title)}` : title;
}

function folderChain(folder) {
    const folders = [];
    while (folder && folder.id !== chrome.bookmarks.ROOT_NODE_ID) {
        folders.push(folder);
        folder = BookmarkChanges.node(folder.parentId);
    }
    return folders.reverse();
}

function folderLocation(folder) {
    const folders = folderChain(folder);
    const [root] = folders;
    const roots = BookmarksModule.roots;
    const mode = roots.includes(root) ? sectionMode(root) : "hide";
    const path = folders.map(node => {
        if (node.folderType) return isolateText(sectionTitle(rootLabel(node), localSectionLabel(node, roots)));
        return isolateText(bookmarkTitle(node) || "…");
    }).join(" › ");
    // In separate mode only direct links belong to the section's own card.
    if (mode === "separate" && folders.length > 1) folders.shift();
    return {path, branch: mode === "hide" ? [] : folders.map(node => node.id)};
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
                        name: root.title, unmodifiable: root.unmodifiable, children: []
                    };
                    columns.push(standalone);
                }
                standalone.children.push(node);
            } else {
                columns.push({
                    id: node.id, sectionId: root.id, title: sectionTitle(node.title, local), name: node.title,
                    parentId: node.unmodifiable || root.unmodifiable || node.folderType ? null : root.id,
                    unmodifiable: node.unmodifiable || root.unmodifiable, children: node.children || []
                });
            }
        }
    }
    return columns;
}

function entryData(node) {
    const {id, title, url, unmodifiable, folderType} = node;
    return {id, title, url, unmodifiable, folderType};
}
