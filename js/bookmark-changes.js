"use strict";

const BookmarkChanges = {
    pending: 0,
    nodeIndexes: new WeakMap(),

    get ready() {
        return Boolean(this.initialized && !this.batch && !this.pending && !importingBookmarks &&
            BookmarksModule.hasCurrentTree);
    },

    get batch() {
        return bookmarkBatch;
    },

    async init() {
        try {
            if (bookmarkBatch) {
                const result = await this.send({kind: "finishBatch"});
                if (result.error) throw new Error(result.error);
            }
        } catch (error) {
            notifyError("settingsReadFailed", error);
        } finally {
            this.initialized = true;
        }
    },

    send(request) {
        return chrome.runtime.sendMessage({bookmarkChange: request});
    },

    request(request) {
        this.pending++;
        const operation = (this.queue || Promise.resolve()).then(async () => {
            const revision = bookmarkRevision;
            const editing = bookmarkEditingEnabled();
            if (!settingsWritable) return {error: "settingsSaveFailed"};
            if (importingBookmarks || (!editing && ["create", "update", "delete", "move"].includes(request.kind))) {
                return {error: "bookmarkChanged"};
            }
            let result = await this.send(request);
            if (result.confirmation) {
                const {token, syncing, title, url} = result.confirmation;
                if (!this.confirmMove(syncing, bookmarkTitle({title, url}))) return {};
                result = await this.send({...request, confirmed: token});
            }
            if (result.changed && revision === bookmarkRevision) invalidateBookmarks(result.movedId);
            return result;
        });
        this.queue = operation.then(() => {}, () => {});
        return operation.finally(() => this.pending--);
    },

    changePins(request) {
        if (!settingsWritable) {
            if (request.kind === "pin") notifyError("settingsSaveFailed");
            return;
        }
        return this.send(request).then(result => {
            if (result.error) notifyError(result.error);
        }).catch(error => notifyError("settingsSaveFailed", error));
    },

    node(id) {
        const tree = BookmarksModule.tree;
        return tree && this.nodeIndexes.getOrInsertComputed(tree, this.indexTree).get(id);
    },

    indexTree(tree) {
        const nodes = new Map();
        const stack = [...tree];
        while (stack.length) {
            const node = stack.pop();
            nodes.set(node.id, node);
            for (const child of node.children || []) stack.push(child);
        }
        return nodes;
    },

    parent(id) {
        const node = this.node(id);
        return node && node.id !== chrome.bookmarks.ROOT_NODE_ID && !node.unmodifiable && !node.url ? node : null;
    },

    editable(id) {
        const node = this.node(id);
        return node && !node.unmodifiable && !node.folderType && this.parent(node.parentId) ? node : null;
    },

    index(parent, node) {
        if (node?.parentId !== parent.id) return -1;
        const children = parent.children || [];
        return children[node.index]?.id === node.id ? node.index : children.findIndex(child => child.id === node.id);
    },

    moveParent(id, parentId) {
        const parent = this.parent(parentId);
        for (let ancestor = parent; ancestor; ancestor = this.node(ancestor.parentId)) {
            if (ancestor.id === id) return null;
        }
        return parent;
    },

    planMove(id, {parentId, anchorId, after}) {
        const node = this.editable(id);
        const parent = this.moveParent(id, parentId);
        if (!node || !parent) return null;
        const original = this.parent(node.parentId);
        const oldIndex = this.index(original, node);
        const children = parent.children || [];
        const anchor = anchorId && this.node(anchorId);
        const position = anchorId ? this.index(parent, anchor) : children.length;
        if (oldIndex < 0 || position < 0) return null;
        const index = position + Number(Boolean(anchor && after));
        if (original === parent && (index === oldIndex || index === oldIndex + 1)) return null;
        return {node, parent, original, index};
    },

    confirmMove(syncing, title) {
        const key = syncing ? "moveToAccountConfirm" : "moveToLocalConfirm";
        return confirm(chrome.i18n.getMessage(key, isolateText(title)));
    },

    async move(id, destination) {
        const plan = this.ready && this.planMove(id, destination);
        if (!plan) return;
        const {node, parent, original, index} = plan;
        if (Boolean(original.syncing) !== Boolean(parent.syncing) &&
            !this.confirmMove(parent.syncing, bookmarkTitle(node))) return;
        const positions = [...new Set([original, parent])].map(folder => ({
            id: folder.id,
            syncing: Boolean(folder.syncing),
            ids: (folder.children || []).map(node => node.id)
        }));
        try {
            const result = await this.request({
                kind: "move",
                id,
                fromId: original.id,
                toId: parent.id,
                index,
                syncing: Boolean(node.syncing),
                positions
            });
            if (result.error || result.warning) notifyError(result.error || result.warning);
            else if (result.changed) this.notifyHiddenMove(parent);
            return result.changed;
        } catch (error) {
            notifyError("moveFolderFailed", error);
        }
    },

    notifyHiddenMove(parent) {
        const [section] = folderChain(parent);
        if (section && sectionMode(section) === "hide") showToast("bookmarkMoved", "moveHidden");
    },

    async step(kind, repeat) {
        if (!this.initialized || (repeat && (this.batch || this.pending))) return;
        try {
            const result = await this.request({kind});
            if (result.changed) dismissToast();
            AddressNotice.show(result, true);
            if (result.error || result.warning) notifyError(result.error || result.warning);
            else if (result.changed && result.parentId) this.notifyHiddenMove(this.node(result.parentId));
        } catch (error) {
            notifyError("bookmarkHistoryFailed", error);
        }
    }
};
