"use strict";

const mac = (navigator.userAgentData?.platform || navigator.platform).toLowerCase().startsWith("mac");

function linkDisposition(event) {
    if (event.button === 1 || (mac ? event.metaKey : event.ctrlKey)) {
        return event.shiftKey ? "foreground" : "background";
    }
    return event.shiftKey ? "window" : "";
}

async function openUrl(link, disposition = "") {
    if (link.protocol === "javascript:") return;
    const url = link.href;
    try {
        if (disposition === "window") await chrome.windows.create({url});
        else if (disposition || settings?.target === "_blank") {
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

const splitAvailable = typeof chrome.tabs.createSplit === "function";

function webLinks(list) {
    return [...list.querySelectorAll("a[href]")].filter(isWebLink);
}

async function openFolderTabs(urls, action, disposition, title) {
    if (urls.length >= 15 && !confirm(chrome.i18n.getMessage("openLinksConfirm", String(urls.length)))) return;
    let failure = action === "split" ? "splitViewFailed" : "folderLinksFailed";
    const tabIds = [];
    let linkError;
    try {
        if (action === "links" && disposition === "window") {
            await chrome.windows.create({url: urls});
            return;
        }
        let {windowId} = await chrome.tabs.getCurrent();
        if (action === "split") {
            const first = await chrome.tabs.create({url: urls[0], windowId, active: false});
            tabIds.push(first.id);
            if (disposition === "window") {
                const window = await chrome.windows.create({tabId: first.id});
                windowId = window.id;
            }
            const second = await chrome.tabs.create({url: urls[1], windowId, splitWithTabId: first.id, active: false});
            tabIds.push(second.id);
            if (disposition !== "background") {
                failure = "activateTabFailed";
                await chrome.tabs.update(first.id, {active: true});
            }
            return;
        }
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

const FolderActions = {
    busy: new WeakSet(),

    update(card, list) {
        const {enabled} = this;
        const split = splitAvailable && enabled.has("split");
        const group = enabled.has("group");
        const open = enabled.has("links");
        let count = 0;
        if (split || group || open) {
            const needed = split ? 2 : 1;
            for (const link of (list ?? card.querySelector("ul")).getElementsByTagName("a")) {
                if (isWebLink(link) && ++count === needed) break;
            }
        }
        card.querySelector(".group-pin").hidden = !enabled.has("pin");
        card.querySelector("[data-action=links]").hidden = !open || count === 0;
        card.querySelector("[data-action=group]").hidden = !group || count === 0;
        card.querySelector("[data-action=split]").hidden = !split || count < 2;
    },

    run(card, state, action, disposition) {
        if (this.busy.has(card)) return;
        const list = state.actionList || card.querySelector("ul");
        const links = webLinks(list);
        if (action === "split") {
            if (!splitAvailable || links.length < 2 || state.busy) return;
            if (links.length > 2) {
                this.startSplit(card, list, disposition);
                return;
            }
        } else if (!links.length) return;
        this.open(card, links, action, disposition, state.folderName);
    },

    async open(card, links, action, disposition, title) {
        const mode = disposition || (action !== "split" && settings?.target === "_blank"
            ? "background" : "foreground");
        this.busy.add(card);
        try {
            await openFolderTabs(links.map(link => link.href), action, mode, title);
        } finally {
            this.busy.delete(card);
        }
    },

    startSplit(card, list, disposition) {
        this.cancelSplit();
        const choices = new Map();
        for (const row of [...list.children].slice(1)) {
            const entry = row.firstElementChild;
            entry.inert = true;
            if (!isWebLink(entry)) {
                row.classList.add("split-unavailable");
                continue;
            }
            const checkbox = document.createElement("input");
            checkbox.className = "split-choice";
            checkbox.type = "checkbox";
            choices.set(checkbox, entry);
            row.append(checkbox);
        }
        this.selection = {card, list, choices, slots: [null, null], disposition};
        this.setSelecting(card, true);
        this.updateSelection();
        choices.keys().next().value.focus({preventScroll: true});
    },

    setSelecting(card, active) {
        card.classList.toggle("choosing-split", active);
        const button = card.querySelector("[data-action=split]");
        if (Tooltip.target === button) Tooltip.hide();
        button.setAttribute("aria-pressed", String(active));
        button.dataset.tooltip = i18n(active ? "cancelSplitLabel" : "openSplitLabel");
        for (const control of card.querySelectorAll(".group-pin, [data-action=group], [data-action=links]")) {
            control.inert = active;
        }
        card.querySelector(".confirm-split").inert = !active;
        BookmarksModule.positionActions();
    },

    change(checkbox) {
        const {choices, slots} = this.selection || {};
        if (!choices?.has(checkbox)) return;
        const index = slots.indexOf(checkbox);
        if (checkbox.checked && index < 0) {
            const vacant = slots.indexOf(null);
            if (vacant >= 0) slots[vacant] = checkbox;
            else checkbox.checked = false;
        } else if (!checkbox.checked && index >= 0) slots[index] = null;
        this.updateSelection();
    },

    updateSelection() {
        const {card, choices, slots} = this.selection;
        const full = slots.every(Boolean);
        for (const [checkbox, entry] of choices) {
            const index = slots.indexOf(checkbox);
            checkbox.disabled = full && index < 0;
            const side = index < 0 ? "" : i18n(index ? "splitRight" : "splitLeft");
            if (side) checkbox.dataset.tooltip = side;
            else delete checkbox.dataset.tooltip;
            checkbox.setAttribute("aria-label", side ? `${entry.dataset.tooltip} (${side})` : entry.dataset.tooltip);
            checkbox.parentElement.classList.toggle("split-unavailable", checkbox.disabled);
        }
        card.querySelector(".confirm-split").disabled = !full;
    },

    confirmSplit(card, disposition) {
        const selection = this.selection;
        if (selection?.card !== card || !selection.slots.every(Boolean) || this.busy.has(card)) return;
        const links = selection.slots.map(box => selection.choices.get(box));
        this.cancelSplit(card, true);
        this.open(card, links, "split", disposition || selection.disposition);
    },

    cancelSplit(onlyCard = null, focus = false) {
        const selection = this.selection;
        if (!selection || (onlyCard && onlyCard !== selection.card)) return false;
        const {card, list, choices} = selection;
        const entry = choices.get(document.activeElement);
        if (choices.has(Tooltip.target)) Tooltip.hide();
        this.selection = null;
        for (const checkbox of choices.keys()) checkbox.remove();
        for (const row of [...list.children].slice(1)) {
            row.classList.remove("split-unavailable");
            row.firstElementChild.inert = false;
        }
        this.setSelecting(card, false);
        const target = focus ? card.querySelector("[data-action=split]") : entry;
        target?.focus({preventScroll: true});
        return true;
    }
};
