"use strict";

const BoardDrag = {
    init(board) {
        this.board = board;
        this.targets = document.getElementById("drop-roots");
        this.view = document.getElementById("view-main");
        const scrollAreas = [this.view, document.querySelector(".options-scroll")];
        const root = document.documentElement;
        document.addEventListener("pointerdown", event => {
            if (event.pointerId === this.clickPointer) this.clickPointer = null;
            if (!event.isPrimary || event.button !== 0 || this.drag) return;
            const target = event.target;
            const grip = target.closest(".card-grip");
            const handle = grip?.previousElementSibling || target.closest("[data-drag-handle]");
            if (event.pointerType === "touch" && !grip && handle?.matches(".group_title")) return;
            this.press = handle ? {handle, id: event.pointerId, x: event.clientX, y: event.clientY} : null;
        });
        document.addEventListener("pointermove", event => this.move(event));
        document.addEventListener("pointerup", event => {
            if (event.pointerId !== this.press?.id) return;
            if (this.drag) this.drop(event);
            else this.cancel();
        });
        document.addEventListener("pointercancel", event => {
            if (event.pointerId === this.press?.id) this.cancel();
        });
        root.addEventListener("lostpointercapture", event => {
            if (event.target === root && event.pointerId === this.press?.id) this.cancel();
        });
        root.addEventListener("pointerleave", event => {
            if (!this.drag && event.pointerId === this.press?.id) this.cancel();
        });
        document.addEventListener("click", event => {
            if (this.clickPointer == null || event.pointerId !== this.clickPointer) return;
            this.clickPointer = null;
            event.preventDefault();
            event.stopImmediatePropagation();
        }, true);
        document.addEventListener("dragstart", event => {
            // Moving a handle can reveal a native draggable link under the press point.
            if (this.press) event.preventDefault();
        }, true);
        document.addEventListener("keydown", event => {
            if (event.key !== "Escape" || !this.drag) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            this.cancel();
        }, true);
        window.addEventListener("blur", () => this.cancel());
        window.addEventListener("pagehide", () => this.cancel());
        document.addEventListener("visibilitychange", () => {
            if (document.hidden) this.cancel();
        });
        for (const area of scrollAreas) {
            area.addEventListener("scroll", () => {
                if (this.drag) this.schedule();
            }, {passive: true});
        }
    },

    move(event) {
        const {press} = this;
        if (event.pointerId !== press?.id) return;
        if (!(event.buttons & 1)) return this.cancel();
        if (!this.drag) {
            const distance = Math.hypot(event.clientX - press.x, event.clientY - press.y);
            if (distance < 5) return;
            if (!this.start(press, event.pointerType)) return this.cancel();
        }
        this.position = {clientX: event.clientX, clientY: event.clientY};
        this.schedule();
    },

    start({handle, id: pointerId}, pointerType) {
        if (!handle.isConnected || !handle.hasAttribute("data-drag-handle")) return false;
        const row = handle.closest(".section-row");
        const card = handle.closest(".cont");
        const state = this.board.containers.get(card);
        const sectionId = row?.dataset.sectionId ?? state?.sectionId;
        const section = Boolean(row) || (state?.rootId === sectionId && !state?.parentId);
        if (!sectionId || (!row && section && state.busy) || (!section && !state?.parentId)) return false;
        if (document.activeElement === handle) handle.blur();
        document.documentElement.setPointerCapture(pointerId);
        this.clickPointer = pointerId;
        if (!row) {
            OptionsModule.close();
            SearchModule.close();
        }
        FolderActions.cancelSplit();
        const preview = document.createElement("div");
        preview.className = "drag-preview";
        preview.popover = "manual";
        preview.setAttribute("aria-hidden", "true");
        preview.textContent = (row?.querySelector(".section-label") || handle).dataset.tooltip;
        document.body.append(preview);
        preview.showPopover();
        const id = section ? sectionId : state.rootId;
        const element = row || card;
        this.drag = {
            element, preview, id, section,
            width: preview.offsetWidth, height: preview.offsetHeight, previewOffset: pointerType === "touch" ? 18 : 12
        };
        element.classList.add("drag-source");
        if (!section && !this.ready) this.showTargets();
        this.refresh();
        if (!this.ready) refreshBookmarks?.();
        return Boolean(this.drag);
    },

    get ready() {
        return !importingBookmarks && !this.board.pendingBoard && this.board.treeRevision === bookmarkRevision;
    },

    findSource(id) {
        for (const root of this.board.roots) {
            const index = root.children?.findIndex(child => child.id === id) ?? -1;
            if (index < 0) continue;
            const node = root.children[index];
            return root.unmodifiable || node.unmodifiable || node.folderType || node.url ? null : {root, index, node};
        }
        return null;
    },

    refresh() {
        const {drag} = this;
        if (!drag) return;
        if (this.ready && drag.roots !== this.board.roots) {
            if (drag.roots) this.mark(null);
            if (drag.section) {
                if (!this.board.roots.some(root => root.id === drag.id)) return this.cancel();
            } else {
                drag.source = this.findSource(drag.id);
                if (!drag.source) return this.cancel();
                this.showTargets();
            }
            drag.roots = this.board.roots;
        }
        this.schedule();
    },

    showTargets() {
        const roots = this.board.roots;
        this.targets.replaceChildren(...roots.filter(root => !root.unmodifiable).map(root => {
            const target = document.createElement("span");
            target.dataset.dropRoot = root.id;
            target.textContent = sectionTitle(rootLabel(root), localSectionLabel(root, roots));
            return target;
        }));
        this.targets.hidden = !this.targets.childElementCount;
    },

    targetAt({clientX, clientY}, hit = document.elementFromPoint(clientX, clientY)) {
        const {drag} = this;
        if (!this.ready || (!drag.section && (this.pending || !drag.source))) return null;
        const card = hit?.closest(".cont");
        const state = this.board.containers.get(card);
        if (card) {
            // The action rail and hover area extend beyond the card itself.
            const {left, right, top, bottom} = card.getBoundingClientRect();
            if (clientX < left || clientX >= right || clientY < top || clientY >= bottom) return null;
        }
        if (drag.section) {
            const row = hit?.closest(".section-row");
            const id = row?.dataset.sectionId ?? state?.sectionId;
            if (!id || id === drag.id) return null;
            const root = this.board.roots.find(section => section.id === id);
            return root ? {root} : null;
        }
        if (state?.rootId === drag.id) return null;
        const chip = hit?.closest("[data-drop-root]");
        const id = chip?.dataset.dropRoot ?? state?.sectionId;
        const root = this.board.roots.find(section => section.id === id && !section.unmodifiable);
        if (!root) return null;
        const children = root.children || [];
        const sameRoot = root.id === drag.source.root.id;
        const sourceIndex = drag.source.index;
        if (chip || state.rootId === root.id) {
            if (sameRoot && sourceIndex === children.length - 1) return null;
            return {root, index: children.length, element: chip || card};
        }
        const targetIndex = children.findIndex(node => node.id === state.rootId);
        if (!state.parentId || targetIndex < 0 || children[targetIndex].unmodifiable) return null;
        const index = targetIndex + Number(sameRoot && sourceIndex < targetIndex);
        return {root, index, element: card};
    },

    schedule() {
        if (this.drag && this.position && !this.frame) this.frame = requestAnimationFrame(now => this.update(now));
    },

    update(now) {
        this.frame = 0;
        const {drag, position} = this;
        if (!drag || !position) return;
        const {clientX, clientY} = position;
        const hit = document.elementFromPoint(clientX, clientY);
        const target = this.targetAt(position, hit);
        // Read scroll geometry before changing outlines and inherited cursor styles.
        this.scrollAt(now, clientY, hit);
        this.mark(target);
        this.updateCursor(hit, target);
        drag.preview.style.visibility = hit ? "visible" : "hidden";
        if (hit) {
            const {previewOffset, width, height} = drag;
            const x = Math.min(clientX + previewOffset, innerWidth - width);
            const below = clientY + previewOffset;
            const y = below + height <= innerHeight ? below : Math.max(0, clientY - height - previewOffset);
            drag.preview.style.transform = `translate(${x}px, ${y}px)`;
        }
        if (this.board.moves.size) this.schedule();
    },

    updateCursor(hit, target) {
        let cursor = "";
        if (hit) cursor = target ? "drag-cursor-move" : "drag-cursor-invalid";
        if (this.cursorElement === hit && this.cursorClass === cursor) return;
        if (this.cursorClass) this.cursorElement.classList.remove(this.cursorClass);
        if (cursor) hit.classList.add(cursor);
        this.cursorElement = hit;
        this.cursorClass = cursor;
    },

    scrollAt(now, y, hit) {
        const area = hit?.closest(".options-scroll") || hit?.closest("#view-main");
        const elapsed = Math.min(35, now - (this.scrollTime || now - 16));
        this.scrollTime = 0;
        if (!area) return;
        const bounds = area.getBoundingClientRect();
        const top = area === this.view && !this.targets.hidden ? this.targets.getBoundingClientRect().bottom
            : bounds.top;
        const {bottom} = bounds;
        if (y < top || y >= bottom) return;
        const edge = Math.min(42, (bottom - top) / 4);
        const before = area.scrollTop;
        const direction = y < top + edge ? -1 : y > bottom - edge ? 1 : 0;
        if (!direction || (direction < 0 ? before <= 0 : before >= area.scrollHeight - area.clientHeight)) return;
        const depth = direction < 0 ? top + edge - y : y - bottom + edge;
        area.scrollTop = before + direction * Math.max(1, Math.round(elapsed * .8 * depth / edge));
        if (area.scrollTop !== before) {
            this.scrollTime = now;
            this.schedule();
        }
    },

    mark(target) {
        const mark = target ? this.drag.section ? target.root.id : target.element : null;
        if (mark === this.marked) return;
        for (const element of this.highlights || []) element.classList.remove("drop-target");
        this.marked = mark;
        this.highlights = typeof mark === "string"
            ? document.querySelectorAll(`[data-section-id="${CSS.escape(mark)}"]`)
            : mark ? [mark] : [];
        for (const element of this.highlights) element.classList.add("drop-target");
    },

    async drop(event) {
        const {id, section, source} = this.drag;
        const {root, index} = this.targetAt(event) || {};
        this.cancel();
        if (!root) return;
        if (section) {
            moveSection(this.board.roots, id, root.id);
            return;
        }
        const revision = bookmarkRevision;
        if (Boolean(source.root.syncing) !== Boolean(root.syncing)) {
            const key = root.syncing ? "moveToAccountConfirm" : "moveToLocalConfirm";
            if (!confirm(chrome.i18n.getMessage(key, source.node.title))) return;
        }
        if (!this.ready || revision !== bookmarkRevision || this.pending) return;
        this.pending = true;
        try {
            const moved = await chrome.bookmarks.move(id, {parentId: root.id, index});
            // The promise can settle before the move event reaches this page.
            if (this.board.treeRevision === bookmarkRevision) {
                const current = this.findSource(id);
                if (current?.root.id !== moved.parentId || current?.index !== moved.index) invalidateBookmarks(id);
            }
        } catch (error) {
            notifyError("moveFolderFailed", error);
        } finally {
            this.pending = false;
            this.schedule();
        }
    },

    cancel() {
        const {press, drag} = this;
        this.press = null;
        if (!drag) return;
        this.mark(null);
        this.drag = this.position = null;
        cancelAnimationFrame(this.frame);
        this.frame = this.scrollTime = 0;
        drag.element.classList.remove("drag-source");
        drag.preview.remove();
        if (!drag.section) {
            this.targets.hidden = true;
            this.targets.replaceChildren();
        }
        this.updateCursor(null, null);
        const root = document.documentElement;
        if (root.hasPointerCapture(press.id)) root.releasePointerCapture(press.id);
    }
};
