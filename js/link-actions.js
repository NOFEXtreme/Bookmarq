"use strict";

const mac = navigator.userAgentData.platform === "macOS";

const FolderActions = {
    busy: new WeakSet(),

    update(card, list) {
        const {enabled} = this;
        const group = enabled.has("group");
        const open = enabled.has("links");
        const hasLinks = (group || open) && folderLinks(card, list).some(isWebLink);
        card.querySelector(".group-pin").hidden = !enabled.has("pin");
        card.querySelector("[data-action=group]").hidden = !group || !hasLinks;
        card.querySelector("[data-action=links]").hidden = !open || !hasLinks;
    },

    async run(card, state, action, disposition) {
        if (this.busy.has(card)) return;
        const urls = folderLinks(card, state.actionList).filter(isWebLink).map(link => link.href).toArray();
        if (!urls.length) return;
        const mode = disposition || (settings.target === "_blank" ? "background" : "foreground");
        this.busy.add(card);
        try {
            await openFolderTabs(urls, action, mode, state.folderName);
        } finally {
            this.busy.delete(card);
        }
    }
};

function linkDisposition(event) {
    if (event.button === 1 || (mac ? event.metaKey : event.ctrlKey)) {
        return event.shiftKey ? "foreground" : "background";
    }
    return event.shiftKey ? "window" : "";
}

async function openUrl(link, disposition) {
    if (link.protocol === "javascript:") return;
    const url = link.href;
    try {
        if (disposition === "window") await chrome.windows.create({url});
        else if (disposition || settings.target === "_blank") {
            await chrome.tabs.create({url, active: disposition !== "background"});
        } else {
            const {id} = await chrome.tabs.getCurrent();
            await chrome.tabs.update(id, {url});
        }
    } catch (error) {
        notifyError("openLinkFailed", error);
    }
}

function isWebLink(link) {
    return link.protocol === "https:" || link.protocol === "http:";
}

function followLink(event, link) {
    const disposition = linkDisposition(event);
    if (!(disposition || event.altKey) || !isWebLink(link)) {
        event.preventDefault();
        openUrl(link, disposition);
    }
    return disposition;
}

function folderLinks(card, list) {
    const rows = list ?? card.querySelector("ul");
    return Iterator.from(rows.getElementsByTagName("a"));
}

async function openFolderTabs(urls, action, disposition, title) {
    if (urls.length >= 15 && !confirm(chrome.i18n.getMessage("openLinksConfirm", String(urls.length)))) return;
    let failure = "folderLinksFailed";
    const tabIds = [];
    let linkError;
    try {
        if (action === "links" && disposition === "window") {
            await chrome.windows.create({url: urls});
            return;
        }
        let {windowId} = await chrome.tabs.getCurrent();
        for (const url of urls) {
            let tab;
            try {
                tab = await chrome.tabs.create({url, windowId, active: false});
            } catch (error) {
                linkError ??= error;
                continue;
            }
            tabIds.push(tab.id);
            if (tabIds.length === 1 && disposition === "window") {
                const window = await chrome.windows.create({tabId: tab.id});
                windowId = window.id;
            }
        }
        if (tabIds.length) {
            if (action === "group") {
                failure = "tabGroupFailed";
                const id = await chrome.tabs.group({tabIds, createProperties: {windowId}});
                failure = "tabGroupNameFailed";
                await chrome.tabGroups.update(id, {title});
            }
            if (disposition === "foreground") {
                failure = "activateTabFailed";
                await chrome.tabs.update(tabIds[0], {active: true});
            }
        }
        if (linkError) notifyError(tabIds.length ? "folderLinksPartial" : failure, linkError);
    } catch (error) {
        if (linkError) console.warn("A folder link failed.", linkError);
        const partial = tabIds.length > 0 && tabIds.length < urls.length;
        notifyError(failure, error, partial ? "folderLinksPartial" : "");
    }
}
