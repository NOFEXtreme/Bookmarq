"use strict";

const BoardDrag = {
    init(board) {
        this.board = board;
        this.targets = document.getElementById("drop-roots");
        this.view = document.getElementById("view-main");
        this.onMove = event => this.move(event);
        document.addEventListener("pointerdown", event => {
            if (event.pointerId === this.clickPointer) this.clickPointer = null;
            if (!event.isPrimary || event.button !== 0 || this.press) return;
            const target = event.target;
            if (!bookmarkEditingEnabled() && !target.closest(".section-handle")) return;
            const grip = target.closest(".card-grip, .entry-grip");
            const row = target.closest(".bookmark-entry");
            const handle = grip?.previousElementSibling || target.closest("[data-drag-handle]") || row;
            if (!handle) return;
            if (row && (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)) return;
            if (event.pointerType === "touch" && !grip && handle.matches(".group_title, .bookmark-entry")) return;
            this.press = {handle, id: event.pointerId, x: event.clientX, y: event.clientY};
            document.addEventListener("pointermove", this.onMove);
        });
        document.addEventListener("pointerup", event => {
            if (event.pointerId !== this.press?.id) return;
            if (this.drag) this.drop(event);
            else this.cancel();
        });
        document.addEventListener("pointercancel", event => {
            if (event.pointerId === this.press?.id) this.cancel();
        });
        page.addEventListener("lostpointercapture", event => {
            if (event.target === page && event.pointerId === this.press?.id) this.cancel();
        });
        page.addEventListener("pointerleave", event => {
            if (!this.drag && event.pointerId === this.press?.id) this.cancel();
        });
        document.addEventListener("click", event => {
            if (this.clickPointer == null || event.pointerId !== this.clickPointer) return;
            this.clickPointer = null;
            event.preventDefault();
            event.stopImmediatePropagation();
        }, true);
        document.addEventListener("dragstart", event => {
            // Chrome can start its own link drag even when editing is off.
            if (this.press || (!bookmarkEditingEnabled() && this.board.element.contains(event.target))) {
                event.preventDefault();
            }
        }, true);
        document.addEventListener("keydown", event => {
            if (!this.drag) return;
            const {key} = event;
            if (key === "Tab" && (event.altKey || event.ctrlKey || event.metaKey)) return;
            // Keep the keyboard from activating another row during a pointer drag.
            if (!key.startsWith("Arrow") && !["Escape", "Tab", "Enter", " "].includes(key)) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            if (key === "Escape") this.cancel();
        }, true);
        window.addEventListener("blur", () => this.cancel());
        window.addEventListener("pagehide", () => this.cancel());
        document.addEventListener("visibilitychange", () => {
            if (document.hidden) this.cancel();
        });
        for (const area of [this.view, document.querySelector(".options-scroll")]) {
            area.addEventListener("scroll", () => this.schedule(), {passive: true});
        }
    },

    move(event) {
        const {press} = this;
        if (event.pointerId !== press?.id) return;
        if (!(event.buttons & 1)) return this.cancel();
        if (!this.drag) {
            const distance = Math.hypot(event.clientX - press.x, event.clientY - press.y);
            if (distance < (press.handle.matches(".bookmark-entry") ? 7 : 5)) return;
            if (!this.start(press, event.pointerType)) return this.cancel();
        }
        this.position = {clientX: event.clientX, clientY: event.clientY};
        this.schedule();
    },

    start({handle, id: pointerId}, pointerType) {
        if (!handle.isConnected || handle.closest("[inert]")) return false;
        const entry = handle.matches(".bookmark-entry") ? handle : null;
        if (!entry && !handle.hasAttribute("data-drag-handle")) return false;
        const row = handle.closest(".section-row");
        const card = handle.closest(".cont");
        const state = this.board.containers.get(card);
        const sectionId = row?.dataset.sectionId ?? state?.sectionId;
        const id = row?.dataset.sectionId ?? entry?.dataset.nodeId ?? state?.currentId;
        const section = id === sectionId;
        const source = !section && BookmarkChanges.editable(id);
        if (!sectionId || state?.busy || (!section && (!BookmarkChanges.ready || !source))) return false;
        if (document.activeElement === handle) handle.blur();
        page.setPointerCapture(pointerId);
        this.clickPointer = pointerId;
        if (!row) {
            OptionsModule.close();
            SearchModule.close();
            BookmarkEditor.menu.hidePopover();
        }
        const preview = document.createElement("div");
        preview.className = "drag-preview";
        preview.popover = "manual";
        preview.setAttribute("aria-hidden", "true");
        const label = createMarquee();
        if (row) label.textContent = row.querySelector(".section-label").dataset.tooltip;
        else label.textContent = handle.dataset.tooltip;
        const icon = entry?.querySelector(".favicon")?.cloneNode() ?? (!entry ? createFavicon() : null);
        if (icon) preview.append(icon);
        preview.append(label);
        preview.classList.toggle("drag-preview-link", entry?.matches("a") ?? false);
        document.body.append(preview);
        preview.showPopover();
        const element = row || entry?.parentElement || card;
        this.drag = {
            element, preview, id, section, source, sourceCard: card, pointerId, revision: bookmarkRevision,
            rowDrag: Boolean(entry),
            preferences: section ? null : sectionPreferences(),
            width: preview.offsetWidth, height: preview.offsetHeight, previewOffset: pointerType === "touch" ? 18 : 12
        };
        if (!entry && !section && state.currentId !== state.rootId) this.board.liftFolder(card, source);
        element.classList.add("drag-source");
        page.classList.add("board-dragging");
        Tooltip.hide();
        Marquee.stop(true);
        if (!section) this.showTargets();
        this.refresh();
        if (!this.ready) refreshBookmarks?.();
        return Boolean(this.drag);
    },

    markSourceIn(list) {
        const drag = this.drag;
        if (!drag?.rowDrag) return;
        const row = list.querySelector('.bookmark-entry[data-node-id="' + CSS.escape(drag.id) + '"]')?.parentElement;
        if (!row || row === drag.element) return;
        drag.element.classList.remove("drag-source");
        drag.element = row;
        row.classList.add("drag-source");
    },

    get ready() {
        return !importingBookmarks && this.board.hasCurrentTree;
    },

    refresh() {
        const {drag} = this;
        if (!drag) return;
        if (importingBookmarks || drag.revision !== bookmarkRevision ||
            (!drag.section && drag.preferences !== sectionPreferences()) ||
            (drag.section && this.ready && !this.board.roots.some(root => root.id === drag.id))) {
            this.cancel();
            return;
        }
        this.schedule();
    },

    showTargets() {
        const roots = this.board.roots;
        this.targets.replaceChildren(...roots.filter(root => !root.unmodifiable).map(root => {
            const target = document.createElement("span");
            target.dataset.dropRoot = root.id;
            target.textContent = sectionTitle(rootLabel(root), localSectionLabel(root, roots));
            target.dir = "auto";
            if (sectionMode(root) === "hide") target.append(" (" + i18n("hiddenSection") + ")");
            return target;
        }));
        this.targets.hidden = !this.targets.childElementCount;
    },

    inside(element, x, y) {
        const {left, right, top, bottom} = element.getBoundingClientRect();
        return x >= left && x < right && y >= top && y < bottom;
    },

    targetAt({clientX, clientY}, hit = document.elementFromPoint(clientX, clientY)) {
        const {drag} = this;
        if (drag.section ? !this.ready : !BookmarkChanges.ready) return null;
        const navigation = drag.navigation;
        const stationary = navigation?.x === clientX && navigation.y === clientY;
        const chip = hit?.closest("[data-drop-root]");
        if (chip && !drag.section) return stationary ? null : this.destination(chip, chip.dataset.dropRoot);
        let card = hit?.closest(".cont");
        if (!card && !drag.section && !drag.source.url && hit === this.board.element) {
            card = document.elementFromPoint(clientX, clientY + 8)?.closest(".cont") ||
                document.elementFromPoint(clientX, clientY - 8)?.closest(".cont");
        }
        const state = this.board.containers.get(card);
        if (drag.section) {
            const row = hit?.closest(".section-row");
            const id = row?.dataset.sectionId ?? state?.sectionId;
            if (!id || id === drag.id || (card && !this.inside(card, clientX, clientY))) return null;
            const root = this.board.roots.find(section => section.id === id);
            return root ? {root} : null;
        }
        if (!state || state.busy || (!drag.rowDrag && card === drag.sourceCard)) return null;
        const {top, bottom, left, right} = card.getBoundingClientRect();
        if (clientX < left || clientX >= right) return null;
        const outside = clientY < top || clientY >= bottom;
        const nest = hit?.closest(".nest-drop");
        if (!stationary && nest && this.nestCard === card &&
            (this.insideCard === card ||
                clientX !== this.nestPosition.clientX || clientY !== this.nestPosition.clientY)) {
            return this.destination(nest, state.currentId);
        }
        if (!drag.rowDrag && (this.insideCard !== card || outside)) {
            return !stationary && state.parentId ? this.cardDestination(card, state, clientY >= bottom) : null;
        }
        const back = hit?.closest(".group_back:not([hidden], [inert])");
        const backId = back && state.back.at(-1)?.id;
        if (backId) {
            const parent = !stationary && backId !== drag.source.parentId ? this.destination(back, backId) : null;
            return {...parent, element: back, card, back: state.currentId};
        }
        if (stationary || hit?.closest(".group-control")) return null;
        const header = hit?.closest(".group-header");
        if ((outside || (header && this.insideCard !== card)) && this.canPromoteRow(card, state)) {
            return this.cardDestination(card, state, clientY >= bottom);
        }
        if (outside) return null;
        const row = hit?.closest(".card-rows li");
        const node = BookmarkChanges.node(row?.firstElementChild?.dataset.nodeId);
        if (node) {
            const zone = this.rowZone(row, node, clientY);
            if (zone !== "middle") return this.rowDestination(row, node, zone);
            return BookmarkChanges.moveParent(drag.id, node.id)
                ? {element: row, card, open: node.id} : null;
        }
        if (!card.querySelector(".bookmark-entry")) {
            return this.destination(card.querySelector(".group-header"), state.currentId, null, "after");
        }
        if (header && state.currentId !== drag.source.parentId) {
            return this.destination(header, state.currentId);
        }
        return null;
    },

    canPromoteRow(card, state) {
        const {rowDrag, source, sourceCard, navigation} = this.drag;
        return rowDrag && !source.url && state.parentId && card !== sourceCard && navigation?.card !== card;
    },

    cardDestination(card, state, below) {
        const {source, rowDrag} = this.drag;
        const parent = BookmarkChanges.node(state.parentId);
        const anchor = BookmarkChanges.node(state.rootId);
        const after = rowDrag ? below : source.parentId === parent?.id &&
            BookmarkChanges.index(parent, source) < BookmarkChanges.index(parent, anchor);
        return this.destination(card, state.parentId, state.rootId, after ? "after" : "before");
    },

    rowZone(row, node, y) {
        const box = row.getBoundingClientRect();
        const offset = y - box.top;
        const previous = this.target;
        const before = previous?.element === row && previous.zone === "before";
        const after = previous?.element === (row.nextElementSibling || row) &&
            previous.zone === (row.nextElementSibling ? "before" : "after");
        if (node.url) return offset < box.height / 2 + (before ? 3 : after ? -3 : 0) ? "before" : "after";
        if (offset < box.height / 4 + (before ? 3 : 0)) return "before";
        if (offset >= box.height * .75 - (after ? 3 : 0)) return "after";
        return "middle";
    },

    rowDestination(row, node, zone) {
        const next = zone === "after" && row.nextElementSibling;
        if (next) return this.destination(next, node.parentId, next.firstElementChild.dataset.nodeId, "before");
        return this.destination(row, node.parentId, node.id, zone);
    },

    destination(element, parentId, anchorId, zone = "inside") {
        const destination = {parentId, anchorId, after: zone === "after"};
        const plan = BookmarkChanges.planMove(this.drag.id, destination);
        return plan ? {element, destination, zone, index: plan.index} : null;
    },

    canShowNest(card) {
        const {drag} = this;
        const state = this.board.containers.get(card);
        if (!state || !drag || drag.section || card === drag.sourceCard) return false;
        if (this.insideCard === card) return true;
        if (state.busy || state.currentId === drag.source.parentId) return false;
        // An empty card has no insertion rows below the header used for promotion.
        if (drag.rowDrag && (!this.canPromoteRow(card, state) ||
            BookmarkChanges.node(state.currentId)?.children?.length)) return false;
        return Boolean(BookmarkChanges.planMove(drag.id, {parentId: state.currentId}));
    },

    showNest(card) {
        const next = this.canShowNest(card) ? card : null;
        if (this.nestCard === next) return;
        this.nestCard?.classList.remove("show-nest-drop");
        this.nestCard = next;
        this.nestPosition = next ? this.position : null;
        next?.classList.add("show-nest-drop");
        this.schedule();
    },

    setInsideCard(card) {
        if (this.insideCard === card) return;
        this.insideCard?.classList.remove("nest-open");
        this.insideCard = card;
        card?.classList.add("nest-open");
    },

    clearDwell() {
        clearTimeout(this.dwell?.timer);
        this.dwell = null;
    },

    updateDwell(target, scrolling) {
        const {drag} = this;
        const {card, back, open} = target || {};
        const id = back || open;
        const prior = this.dwell;
        if (id && !scrolling && prior?.card === card && prior.id === id && prior.back === Boolean(back)) return;
        this.clearDwell();
        if (!back && !this.board.containers.get(drag.lastBack)?.busy) drag.lastBack = null;
        if (!id || scrolling) return;
        const timer = setTimeout(() => {
            this.dwell = null;
            if (this.drag !== drag) return;
            const next = this.targetAt(this.position);
            if (!next || next.card !== card || next.back !== back || next.open !== open) return;
            if (back) drag.lastBack = card;
            drag.navigation = {card, x: this.position.clientX, y: this.position.clientY};
            this.mark(null);
            this.board.updateContainer(card, open, back ? "back" : "push", {drag: true});
            this.schedule();
        }, back && drag.lastBack === card ? 700 : 500);
        this.dwell = {timer, id, card, back: Boolean(back)};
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
        const scrolling = !target?.back && this.scrollAt(now, clientY, hit);
        const card = hit?.closest(".cont");
        if (this.insideCard && this.insideCard !== card) {
            // Spring navigation can shrink the card under a stationary pointer.
            const {navigation} = drag;
            if (navigation?.card !== this.insideCard || navigation.x !== clientX || navigation.y !== clientY) {
                this.setInsideCard(null);
            }
        }
        if (target?.element?.classList.contains("nest-drop")) this.setInsideCard(card);
        this.showNest(this.insideCard || card);
        this.mark(target);
        this.updateDwell(target, scrolling);
        drag.preview.style.visibility = hit ? "visible" : "hidden";
        if (hit) {
            const {previewOffset, width, height} = drag;
            const beside = clientX + (inlineSign < 0 ? -width - previewOffset : previewOffset);
            const x = Math.max(0, Math.min(beside, innerWidth - width));
            const below = clientY + previewOffset;
            const y = below + height <= innerHeight ? below : Math.max(0, clientY - height - previewOffset);
            drag.preview.style.transform = `translate(${x}px, ${y}px)`;
        }
        if (this.board.moves.size) this.schedule();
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
            return true;
        }
        return false;
    },

    mark(target) {
        const mark = target?.root?.id ?? target?.element;
        const style = target?.zone && target.zone !== "inside" ? "drop-" + target.zone : "drop-target";
        this.target = target;
        if (mark === this.marked && style === this.markStyle) return;
        for (const element of this.highlights || []) element.classList.remove(this.markStyle);
        this.marked = mark;
        this.markStyle = style;
        this.highlights = typeof mark === "string"
            ? document.querySelectorAll('[data-section-id="' + CSS.escape(mark) + '"]')
            : mark ? [mark] : [];
        for (const element of this.highlights) element.classList.add(style);
    },

    async drop(event) {
        const {id, section, sourceCard} = this.drag;
        const target = this.targetAt(event);
        const visible = this.target;
        const valid = target?.destination && visible?.destination && target.element === visible.element &&
            target.zone === visible.zone && target.index === visible.index &&
            target.destination.parentId === visible.destination.parentId;
        this.cancel(valid);
        if (section) {
            if (target?.root && target.root.id === visible?.root?.id) moveSection(this.board.roots, id, target.root.id);
        } else if (valid && !await BookmarkChanges.move(id, target.destination)) this.board.restoreFolder(sourceCard);
    },

    cancel(dropping = false) {
        const {drag} = this;
        if (this.press) document.removeEventListener("pointermove", this.onMove);
        this.press = null;
        if (!drag) return;
        this.clearDwell();
        this.mark(null);
        this.setInsideCard(null);
        this.drag = this.position = null;
        this.showNest(null);
        cancelAnimationFrame(this.frame);
        this.frame = this.scrollTime = 0;
        if (!dropping) this.board.restoreFolder(drag.sourceCard);
        drag.element.classList.remove("drag-source");
        page.classList.remove("board-dragging");
        drag.preview.remove();
        if (!drag.section) {
            this.targets.hidden = true;
            this.targets.replaceChildren();
        }
        if (page.hasPointerCapture(drag.pointerId)) page.releasePointerCapture(drag.pointerId);
    }
};
