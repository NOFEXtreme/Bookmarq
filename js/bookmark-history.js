"use strict";

const historyKey = "bookmarkHistory";
const batchKey = "bookmarkBatch";
const pinKey = "pinnedCards";
const historyLimit = 100;
const historySlots = Array.from({length: historyLimit}, (_, i) => "bookmarkStep" + i);
// Leave room for the index, storage keys and batch flag.
const historyBytes = chrome.storage.session.QUOTA_BYTES - 16 * 1024;
const batchChannel = new BroadcastChannel(batchKey);
const encoder = new TextEncoder();
const changed = {error: "bookmarkChanged"};
const editUnavailable = {error: "editUnavailable"};

let writes = Promise.resolve();

chrome.runtime.onMessage.addListener((message, sender, respond) => {
    const request = message?.bookmarkChange;
    if (!request || sender.id !== chrome.runtime.id) return;
    const task = writes.then(() => dispatch(request));
    writes = task.then(() => {}, () => {});
    task.then(respond, error => {
        console.warn("Bookmarq: bookmark operation failed.", error);
        const failures = {
            move: "moveFolderFailed",
            create: "bookmarkSaveFailed",
            update: "bookmarkSaveFailed",
            delete: "bookmarkDeleteFailed",
            undo: "bookmarkHistoryFailed",
            redo: "bookmarkHistoryFailed",
            finishBatch: "settingsReadFailed",
            pin: "settingsSaveFailed",
            prunePins: "settingsSaveFailed"
        };
        respond({error: failures[request.kind] || "bookmarkHistoryFailed"});
    });
    return true;
});

async function dispatch(request) {
    const {kind} = request;
    if (kind === "finishBatch") {
        await setBatch(false);
        return {};
    }
    if (kind === "pin" || kind === "prunePins") return changePins(request);
    if (kind === "undo" || kind === "redo") return step(await readHistory(), request);
    if (!await editingEnabled()) return changed;
    const history = await readHistory();
    if (kind === "move") return move(history, request);
    if (kind === "create") return create(history, request);
    if (kind === "update") return update(history, request);
    if (kind === "delete") return remove(history, request);
    throw new TypeError("Unknown bookmark operation.");
}

async function editingEnabled() {
    const {allowBookmarkEditing} = await chrome.storage.local.get("allowBookmarkEditing");
    return allowBookmarkEditing === "true";
}

async function getNode(id, subtree = false) {
    try {
        const [node] = await chrome.bookmarks[subtree ? "getSubTree" : "get"](id);
        return node;
    } catch (error) {
        if (error.message === "Can't find bookmark for id.") return null;
        throw error;
    }
}

function writableFolder(node, syncing = Boolean(node?.syncing)) {
    return node && node.id !== chrome.bookmarks.ROOT_NODE_ID && !node.unmodifiable &&
        node.url === undefined && Boolean(node.syncing) === syncing;
}

function editable(node) {
    return node && !node.unmodifiable && !node.folderType && node.id !== chrome.bookmarks.ROOT_NODE_ID;
}

function sameContent(live, expected) {
    return live?.id === expected.id && live.title === expected.title && live.url === expected.url;
}

function sameNode(live, expected) {
    return sameContent(live, expected) && live.parentId === expected.parentId && live.syncing === expected.syncing &&
        live.folderType === expected.folderType && live.unmodifiable === expected.unmodifiable;
}

function sameTree(current, expected, matches = sameNode) {
    const remaining = [[current, expected]];
    while (remaining.length) {
        const [live, original] = remaining.pop();
        if (!matches(live, original)) return false;
        const children = live.children || [];
        const saved = original.children || [];
        if (children.length !== saved.length) return false;
        for (let i = 0; i < children.length; i++) remaining.push([children[i], saved[i]]);
    }
    return true;
}

function snapshot(node) {
    const data = {id: node.id, title: node.title};
    if (node.url !== undefined) data.url = node.url;
    else data.children = (node.children || []).map(snapshot);
    return data;
}

function* treeNodes(tree) {
    const stack = [tree];
    while (stack.length) {
        const node = stack.pop();
        yield node;
        for (const child of node.children || []) stack.push(child);
    }
}

async function childIds(id) {
    return (await chrome.bookmarks.getChildren(id)).map(node => node.id);
}

function sameOrder(live, expected) {
    return live.length === expected.length && live.every((id, i) => id === expected[i]);
}

function place(parent, ids, index) {
    return {
        parentId: parent.id,
        syncing: Boolean(parent.syncing),
        previousId: ids[index - 1] ?? null,
        nextId: ids[index + 1] ?? null
    };
}

function gapIndex(location, ids) {
    const index = location.previousId === null ? 0 : ids.indexOf(location.previousId) + 1;
    if (location.previousId !== null && !index) return -1;
    return (ids[index] ?? null) === location.nextId ? index : -1;
}

function atPlace(location, ids, id) {
    const index = ids.indexOf(id);
    return index >= 0 && (ids[index - 1] ?? null) === location.previousId &&
        (ids[index + 1] ?? null) === location.nextId;
}

async function readHistory() {
    const {[historyKey]: data} = await chrome.storage.session.get(historyKey);
    return data ? JSON.parse(data) : {entries: [], cursor: 0};
}

function historyRecord(slot, entry) {
    const data = JSON.stringify(entry);
    return {slot, kind: entry.kind, bytes: encoder.encode(data).byteLength, data};
}

// The index and changed slots are written together. An ordinary Undo or Redo only moves the cursor.
function packHistory(history, entries, cursor, keep) {
    let bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
    while (entries.length > historyLimit || bytes > historyBytes) {
        if (cursor && entries[0] !== keep) {
            bytes -= entries.shift().bytes;
            cursor--;
        } else if (cursor < entries.length && entries.at(-1) !== keep) bytes -= entries.pop().bytes;
        else return null;
    }
    const discarded = new Set(history.entries.map(entry => entry.slot));
    const updates = {};
    const index = entries.map(({slot, kind, bytes, data}) => {
        discarded.delete(slot);
        if (data) updates[historySlots[slot]] = data;
        return {slot, kind, bytes};
    });
    for (const slot of discarded) updates[historySlots[slot]] = null;
    updates[historyKey] = JSON.stringify({entries: index, cursor});
    return updates;
}

async function finishHistory(updates, result) {
    try {
        if (!updates) throw new Error("Bookmark history exceeds the session quota.");
        await chrome.storage.session.set(updates);
        return result;
    } catch (error) {
        console.warn("Bookmarq: saving bookmark history failed.", error);
        await chrome.storage.session.remove([historyKey, ...historySlots]).catch(console.warn);
        return {...result, warning: "bookmarkHistoryStoreFailed"};
    }
}

async function commit(history, entry, perform, reserve = false) {
    entry.token = crypto.randomUUID();
    const entries = history.entries.slice(0, history.cursor);
    const slot = ((entries.at(-1)?.slot ?? -1) + 1) % historyLimit;
    const pack = () => {
        const record = historyRecord(slot, entry);
        return packHistory(history, entries.concat(record), entries.length + 1, record);
    };
    const updates = pack();
    if (!updates) return {error: "bookmarkHistoryTooLarge"};
    // Reserve recovery data before deletion, retaining any displaced steps until Chrome confirms it.
    let previous;
    if (reserve) {
        previous = await chrome.storage.session.get(Object.keys(updates));
        previous[historySlots[slot]] ??= null;
        previous[historyKey] ??= null;
        await chrome.storage.session.set(updates);
    }
    let result;
    try {
        result = await perform();
    } finally {
        if (reserve && !result?.changed) await chrome.storage.session.set(previous);
    }
    return reserve || !result.changed ? result : finishHistory(pack(), result);
}

async function move(history, {id, fromId, toId, index, positions, syncing}) {
    const node = await getNode(id);
    if (!editable(node) || node.parentId !== fromId || Boolean(node.syncing) !== syncing) return changed;
    const folders = await Promise.all(positions.map(async expected => {
        const parent = await getNode(expected.id);
        if (!writableFolder(parent, expected.syncing)) return null;
        const ids = await childIds(parent.id);
        return sameOrder(ids, expected.ids) ? {parent, ids} : null;
    }));
    if (folders.some(folder => !folder)) return changed;
    const from = folders.find(folder => folder.parent.id === fromId);
    const to = folders.find(folder => folder.parent.id === toId);
    const oldIndex = from?.ids.indexOf(id) ?? -1;
    if (!to || oldIndex < 0 || !Number.isInteger(index) || index < 0 || index > to.ids.length) return changed;
    const position = index - Number(from === to && oldIndex < index);
    if (from === to && position === oldIndex) return {};
    const ids = to.ids.filter(value => value !== id);
    ids.splice(position, 0, id);
    const entry = {
        kind: "move",
        id,
        before: place(from.parent, from.ids, oldIndex),
        after: place(to.parent, ids, position),
        orders: folders.map(({parent, ids}) => ({id: parent.id, ids}))
    };
    return commit(history, entry, async () => {
        const moved = await chrome.bookmarks.move(id, {parentId: toId, index});
        if (moved.index !== position) {
            ids.splice(position, 1);
            ids.splice(moved.index, 0, id);
            entry.after = place(to.parent, ids, moved.index);
        }
        return {changed: true, movedId: moved.id};
    });
}

// Chrome can rewrite even a URL it previously stored. Replay the original, but check
// for external changes against the exact value returned by the bookmarks API.
function trackAddress(saved, requested, node, changes) {
    if (requested === undefined || node.url === undefined) return;
    saved.url = node.url;
    if (node.url === requested) return;
    saved.originalUrl = requested;
    changes.push({id: node.id, title: node.title, before: requested, after: node.url});
}

async function create(history, {expected, fields}) {
    const parent = await getNode(expected.id);
    if (!writableFolder(parent, Boolean(expected.syncing))) return {error: "folderUnavailable"};
    const ids = await childIds(parent.id);
    ids.push("");
    const entry = {
        kind: "create",
        tree: snapshot({id: "", ...fields}),
        place: place(parent, ids, ids.length - 1),
        pins: []
    };
    return commit(history, entry, async () => {
        const node = await chrome.bookmarks.create({parentId: parent.id, ...fields});
        ids.pop();
        const index = node.index ?? ids.length;
        ids.splice(index, 0, node.id);
        entry.tree = snapshot(node);
        entry.place = place(parent, ids, index);
        const addresses = [];
        trackAddress(entry.tree, fields.url, node, addresses);
        return {changed: true, id: node.id, addresses};
    });
}

function fieldsOf(node, keys) {
    return Object.fromEntries(keys.map(key => [key, node[key]]));
}

function sameFields(node, fields) {
    return (fields.title === undefined || fields.title === node.title) &&
        (fields.url === undefined || fields.url === node.url);
}

async function update(history, {expected, fields}) {
    const node = await getNode(expected.id);
    if (!editable(node) || !writableFolder(await getNode(node.parentId))) return editUnavailable;
    if (!sameNode(node, expected)) return {error: node.url ? "bookmarkEditConflict" : "folderEditConflict"};
    const keys = Object.keys(fields).filter(key => fields[key] !== node[key]);
    if (!keys.length) return {id: node.id};
    const entry = {
        kind: "update",
        id: node.id,
        parentId: node.parentId,
        syncing: Boolean(node.syncing),
        before: fieldsOf(node, keys),
        after: fieldsOf(fields, keys)
    };
    return commit(history, entry, async () => {
        const updated = await chrome.bookmarks.update(node.id, entry.after);
        entry.after = fieldsOf(updated, keys);
        const addresses = [];
        trackAddress(entry.after, fields.url, updated, addresses);
        return {id: updated.id, changed: !sameFields(updated, entry.before), addresses};
    });
}

async function removeNode(node) {
    if (node.children?.length) await chrome.bookmarks.removeTree(node.id);
    else await chrome.bookmarks.remove(node.id);
}

async function removalPins(tree) {
    const pins = await readPins();
    const removed = [];
    for (const node of treeNodes(tree)) if (pins.delete(node.id)) removed.push(node.id);
    return {pins, removed};
}

async function remove(history, {expected}) {
    const current = await getNode(expected.id, true);
    if (!editable(current)) return editUnavailable;
    if (!sameTree(current, expected)) return {error: "deleteTargetChanged", current};
    const parent = await getNode(current.parentId);
    if (!writableFolder(parent, Boolean(current.syncing))) return editUnavailable;
    const ids = await childIds(parent.id);
    const index = ids.indexOf(current.id);
    if (index < 0) return changed;
    const tree = snapshot(current);
    const {pins, removed} = await removalPins(tree);
    const entry = {kind: "delete", tree, place: place(parent, ids, index), pins: removed};
    return commit(history, entry, async () => {
        const live = await getNode(current.id, true);
        if (!editable(live)) return editUnavailable;
        if (!sameTree(live, current) || !atPlace(entry.place, await childIds(parent.id), current.id)) {
            return {error: "deleteTargetChanged", current: live};
        }
        await removeNode(live);
        const warning = removed.length ? await trySavePins(pins) : undefined;
        return {changed: true, warning};
    }, true);
}

async function setBatch(active) {
    if (active) await chrome.storage.session.set({[batchKey]: true});
    else await chrome.storage.session.remove(batchKey);
    batchChannel.postMessage(active);
}

async function step(history, request) {
    const undo = request.kind === "undo";
    const position = history.cursor - Number(undo);
    const record = history.entries[position];
    if (!record) return request.confirmed ? {error: "bookmarkHistoryChanged"} : {};
    if (!await editingEnabled()) return {error: "bookmarkHistoryEditing"};
    // A node's old ID can only occur after its creation and before its deletion.
    const recreate = record.kind === (undo ? "delete" : "create");
    const start = recreate && undo ? 0 : position;
    const end = recreate && !undo ? history.entries.length : position + 1;
    const keys = history.entries.slice(start, end).map(item => historySlots[item.slot]);
    const stored = await chrome.storage.session.get(keys);
    const actions = keys.map(key => JSON.parse(stored[key]));
    const entry = actions[position - start];
    if (request.confirmed && request.confirmed !== entry.token) return {error: "bookmarkHistoryChanged"};
    const batch = recreate && entry.tree.children?.length;
    if (batch) await setBatch(true);
    try {
        let result;
        if (entry.kind === "move") result = await replayMove(entry, undo, request.confirmed);
        else if (entry.kind === "update") result = await replayUpdate(entry, undo);
        else if (recreate) result = await restore(actions, entry);
        else result = await replayRemove(entry);
        if (!result || result.partial) {
            await chrome.storage.session.set(packHistory(history, history.entries.slice(0, position), position));
            return result || {error: "bookmarkHistoryChanged"};
        }
        if (!result.changed) return result;
        const entries = history.entries.slice();
        if (entry.kind === "create" || entry.kind === "delete" || result.addresses?.length) {
            for (const [i, action] of actions.entries()) {
                const index = start + i;
                const updated = historyRecord(entries[index].slot, action);
                if (updated.data !== stored[keys[i]]) entries[index] = updated;
            }
        }
        const cursor = history.cursor + (undo ? -1 : 1);
        return await finishHistory(packHistory(history, entries, cursor, entries[position]), result);
    } finally {
        if (batch) await setBatch(false);
    }
}

async function replayMove(entry, undo, confirmed) {
    const from = undo ? entry.after : entry.before;
    const to = undo ? entry.before : entry.after;
    const node = await getNode(entry.id);
    if (!editable(node) || node.parentId !== from.parentId || Boolean(node.syncing) !== from.syncing) return null;
    const [original, parent] = await Promise.all([getNode(from.parentId), getNode(to.parentId)]);
    if (!writableFolder(original, from.syncing) || !writableFolder(parent, to.syncing)) return null;
    // The original orders also define the expected orders after the move, including hidden rows.
    const orders = new Map(entry.orders.map(({id, ids}) => [id, [...ids]]));
    if (undo) {
        const source = orders.get(entry.before.parentId);
        source.splice(source.indexOf(entry.id), 1);
        const target = orders.get(entry.after.parentId);
        const index = gapIndex(entry.after, target);
        if (index < 0) return null;
        target.splice(index, 0, entry.id);
    }
    const matches = await Promise.all([...orders].map(async ([id, ids]) => sameOrder(await childIds(id), ids)));
    if (!matches.every(Boolean)) return null;
    const ids = orders.get(from.parentId);
    if (!atPlace(from, ids, entry.id)) return null;
    const sameParent = from.parentId === to.parentId;
    const destination = sameParent ? ids.filter(id => id !== entry.id) : orders.get(to.parentId);
    const position = gapIndex(to, destination);
    if (position < 0) return null;
    if (from.syncing !== to.syncing && confirmed !== entry.token) {
        return {confirmation: {token: entry.token, title: node.title, url: node.url, syncing: to.syncing}};
    }
    const index = position + Number(sameParent && ids.indexOf(entry.id) < position);
    const moved = await chrome.bookmarks.move(entry.id, {parentId: to.parentId, index});
    if (moved.parentId !== to.parentId || moved.index !== position || moved.id !== entry.id) {
        return {changed: true, partial: true, error: "bookmarkHistoryChanged", movedId: moved.id};
    }
    return {changed: true, movedId: moved.id, parentId: moved.parentId};
}

async function replayUpdate(entry, undo) {
    const node = await getNode(entry.id);
    const before = undo ? entry.after : entry.before;
    if (!editable(node) || node.parentId !== entry.parentId || Boolean(node.syncing) !== entry.syncing ||
        !sameFields(node, before) || !writableFolder(await getNode(node.parentId))) return null;
    const target = undo ? entry.before : entry.after;
    const {originalUrl, ...fields} = target;
    if (originalUrl !== undefined) fields.url = originalUrl;
    const updated = await chrome.bookmarks.update(entry.id, fields);
    const addresses = [];
    trackAddress(target, fields.url, updated, addresses);
    if (!sameFields(updated, target)) return {changed: true, partial: true, error: "bookmarkHistoryChanged"};
    return {changed: true, addresses};
}

async function replayRemove(entry) {
    const node = await getNode(entry.tree.id, true);
    const {place: location} = entry;
    const parent = await getNode(location.parentId);
    if (!editable(node) || node.parentId !== location.parentId || Boolean(node.syncing) !== location.syncing ||
        !sameTree(node, entry.tree, sameContent) || !writableFolder(parent, location.syncing) ||
        !atPlace(location, await childIds(parent.id), node.id)) return null;
    const {pins, removed} = await removalPins(entry.tree);
    const live = await getNode(entry.tree.id, true);
    if (!sameTree(live, node) || !atPlace(location, await childIds(parent.id), node.id)) return null;
    await removeNode(live);
    entry.pins = removed;
    const warning = removed.length ? await trySavePins(pins) : undefined;
    return {changed: true, warning};
}

async function restore(actions, entry) {
    const {place: location, tree} = entry;
    const [currentTree] = await chrome.bookmarks.getTree();
    const savedIds = new Set();
    for (const node of treeNodes(tree)) savedIds.add(node.id);
    let parent;
    for (const node of treeNodes(currentTree)) {
        if (savedIds.has(node.id)) return null;
        if (node.id === location.parentId) parent = node;
    }
    if (!writableFolder(parent, location.syncing)) return null;
    const position = gapIndex(location, (parent.children || []).map(node => node.id));
    if (position < 0) return null;
    const pins = await readPins();
    const ids = new Map();
    const addresses = [];
    let root;

    async function add(saved, parentId, index, createdParent) {
        const fields = {title: saved.title, parentId, index};
        if (saved.url !== undefined) fields.url = saved.originalUrl ?? saved.url;
        const node = await chrome.bookmarks.create(fields);
        trackAddress(saved, fields.url, node, addresses);
        ids.set(saved.id, node.id);
        if (saved.url === undefined) node.children = [];
        if (createdParent) createdParent.children.push(node);
        else root = node;
        for (const [i, child] of (saved.children || []).entries()) await add(child, node.id, i, node);
    }

    try {
        await add(tree, parent.id, position);
        const live = await getNode(root.id, true);
        if (!sameTree(live, root) || !atPlace(location, await childIds(parent.id), root.id) ||
            !sameTree(root, tree, (node, saved) => node.id === ids.get(saved.id) &&
                node.title === saved.title && node.url === saved.url)) {
            throw new Error("Restored bookmark tree changed.");
        }
    } catch (error) {
        if (!root) throw error;
        // A failed restore can remove only the nodes that it created and that remain untouched.
        let cleaned = false;
        try {
            const live = await getNode(root.id, true);
            if (live && sameTree(live, root)) {
                await removeNode(live);
                cleaned = true;
            }
        } catch (rollbackError) {
            console.warn("Bookmarq: cleaning up an incomplete restoration failed.", rollbackError);
        }
        if (cleaned) throw error;
        console.warn("Bookmarq: incomplete bookmark restoration.", error);
        return {changed: true, partial: true, error: "bookmarkHistoryPartial"};
    }
    remapHistory(actions, ids);
    let pinChanged = false;
    for (const [oldId, newId] of ids) {
        if (pins.delete(oldId)) {
            pins.add(newId);
            pinChanged = true;
        }
    }
    for (const id of entry.pins) {
        if (!pins.has(id)) {
            pins.add(id);
            pinChanged = true;
        }
    }
    const warning = pinChanged ? await trySavePins(pins) : undefined;
    return {changed: true, warning, addresses, folder: Boolean(tree.children)};
}

function remapHistory(actions, ids) {
    const remap = id => ids.get(id) ?? id;

    function location(place) {
        place.parentId = remap(place.parentId);
        place.previousId = remap(place.previousId);
        place.nextId = remap(place.nextId);
    }

    for (const entry of actions) {
        if (entry.kind === "move") {
            entry.id = remap(entry.id);
            location(entry.before);
            location(entry.after);
            for (const order of entry.orders) {
                order.id = remap(order.id);
                order.ids = order.ids.map(remap);
            }
        } else if (entry.kind === "update") {
            entry.id = remap(entry.id);
            entry.parentId = remap(entry.parentId);
        } else {
            location(entry.place);
            for (const node of treeNodes(entry.tree)) node.id = remap(node.id);
            entry.pins = entry.pins.map(remap);
        }
    }
}

async function readPins() {
    const {[pinKey]: pins = []} = await chrome.storage.local.get(pinKey);
    return new Set(pins);
}

function savePins(pins) {
    return chrome.storage.local.set({[pinKey]: [...pins]});
}

async function trySavePins(pins) {
    try {
        await savePins(pins);
    } catch (error) {
        console.warn("Bookmarq: saving pinned cards failed.", error);
        return "settingsSaveFailed";
    }
}

async function changePins({kind, id, ids}) {
    const pins = await readPins();
    if (kind === "pin") {
        if (!pins.delete(id)) {
            const folder = await getNode(id);
            if (!folder || folder.url !== undefined) return changed;
            pins.add(id);
        }
    } else {
        const before = pins.size;
        for (const id of ids) if (pins.has(id) && !await getNode(id)) pins.delete(id);
        if (before === pins.size) return {};
    }
    await savePins(pins);
    return {};
}
