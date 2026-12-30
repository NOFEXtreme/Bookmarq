"use strict";

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const animations = new Map();
const backButtonSelector = ".group_back:not([hidden], [inert])";
const actionSwitchDelay = 120;
const actionAimDelay = 400;
let animationFrame = 0;

const BookmarksModule = {
    containers: new Map(),
    moves: new Map(),
    roots: [],
    historyOrder: 0,
    resizePending: null,
    introPlayed: false,
    pointerFocus: false,

    get hasCurrentTree() {
        return Boolean(this.tree && !this.pendingBoard && this.treeRevision === bookmarkRevision);
    },

    restore() {
        const preferences = sectionPreferences();
        for (const view of chrome.extension.getViews({type: "tab"})) {
            let snapshot, saved;
            try {
                snapshot = view.bookmarqSnapshot;
                if (!snapshot) continue;
                saved = JSON.parse(snapshot);
            } catch {
                continue;
            }
            if (saved?.language !== page.lang ||
                saved.preferences !== preferences || !Array.isArray(saved.columns)) continue;
            this.render(saved.columns, snapshot);
            return;
        }
    },

    render(columns, snapshot) {
        this.moveSubject = null;
        const fragment = document.createDocumentFragment();
        for (const column of columns) fragment.append(this.createContainer(column));
        const focus = this.focusTargets();
        this.element.replaceChildren(fragment);
        this.snapshot = snapshot;
        this.updateActionSpace();
        this.layout(this.introPlayed);
        this.recoverFocus(focus);
        if (this.containers.size && !this.introPlayed) {
            this.introPlayed = true;
            revealColumns(this.element);
        }
    },

    reconcile(columns, snapshot) {
        if (this.element.contains(Tooltip.target)) Tooltip.hide();
        const focus = this.focusTargets();
        const ids = new Set(columns.map(column => column.id));
        const existing = new Map();
        const previous = [];
        let busy = false;
        for (const [card, state] of this.containers) {
            previous.push({id: state.rootId, rows: card.querySelector("ul").childElementCount - 1});
            if (ids.has(state.rootId)) {
                existing.set(state.rootId, card);
                busy ||= state.busy;
                continue;
            }
            if (card.contains(Marquee.label)) Marquee.stop(true);
            this.clearMove(card);
            if (card === this.actionCard || card === this.pendingActions?.card) this.finishActionSwitch();
            if (card === this.actionCard) this.actionCard = null;
            this.containers.delete(card);
            card.remove();
        }
        this.pendingBoard = null;
        if (busy) {
            if (this.containers.size !== previous.length) this.resizePending ??= true;
            this.pendingBoard = () => this.reconcile(columns, snapshot);
            this.recoverFocus(focus);
            return;
        }
        const ordered = new Map();
        const next = [];
        let ahead = this.element.firstElementChild;
        for (const column of columns) {
            let card = existing.get(column.id);
            let rows = column.children.length;
            if (card) rows = this.syncCard(card, column);
            else card = this.createContainer(column);
            next.push({id: column.id, rows});
            if (card !== ahead) {
                if (card.parentElement) this.element.moveBefore(card, ahead);
                else this.element.insertBefore(card, ahead);
            }
            ahead = card.nextElementSibling;
            ordered.set(card, this.containers.get(card));
        }
        this.containers = ordered;
        this.snapshot = snapshot;
        const subject = this.moveSubject;
        this.moveSubject = null;
        if (this.updateActionSpace() || this.resizePending !== null || layoutChanged(previous, next)) {
            this.layout(Boolean(this.tree), subject);
        }
        this.recoverFocus(focus);
        BoardDrag.refresh();
    },

    load(request = chrome.bookmarks.getTree(), revision = bookmarkRevision) {
        this.requestedRevision = revision;
        this.reading = true;
        request.then(tree => {
            if (revision !== bookmarkRevision) return;
            this.pins = existingPins(tree);
            this.roots = orderedSections(tree);
            this.updateBoard(revision);
            this.tree = tree;
            this.treeRevision = revision;
            clearBookmarkError();
            BoardDrag.refresh();
            SearchModule.refresh();
            AddressNotice.refresh();
            this.resumeNavigation();
            BookmarkEditor.refreshLocations();
            BookmarkEditor.focusResult();
        }, error => {
            if (revision !== bookmarkRevision) return;
            for (const [card, state] of this.containers) if (state.lifted) this.restoreFolder(card);
            this.pendingNavigation = null;
            SearchModule.hide(true);
            AddressNotice.refresh(true);
            showBookmarkError(error, Boolean(this.tree || this.snapshot));
        }).catch(error => console.error("Bookmarq: updating the board failed.", error)).finally(() => {
            this.reading = false;
            if (revision !== bookmarkRevision) refreshBookmarks();
        });
    },

    updateBoard(revision = this.treeRevision) {
        OptionsModule.loadSections(this.roots);
        BookmarkEditor.emptyButton.hidden = !this.roots.some(canCreateInSection);
        const columns = displayColumns(this.roots);
        const snapshot = JSON.stringify({
            language: page.lang, preferences: sectionPreferences(), columns
        }, (key, value) => key === "children" ? value.map(entryData) : value);
        const visiting = [...this.containers.values()].some(state =>
            state.busy || state.back.length || state.forward.length);
        if (this.snapshot !== snapshot || visiting) {
            if (this.containers.size) this.reconcile(columns, snapshot);
            else this.render(columns, snapshot);
        } else {
            let index = 0;
            for (const state of this.containers.values()) state.column = columns[index++];
            this.moveSubject = null;
        }
        if (revision === bookmarkRevision) window.bookmarqSnapshot = snapshot;
    },

    createContainer(column) {
        const container = document.createElement("div");
        container.className = "cont";
        container.append(this.cardTemplate.content.cloneNode(true));
        const list = this.createList(column.children);
        container.querySelector(".card-rows").append(list);
        const state = {
            rootId: column.id, currentId: column.id, back: [], forward: [], busy: false,
            actions: container.querySelector(".action-buttons"), actionShift: 0
        };
        this.containers.set(container, state);
        this.setRoot(container, state, column);
        this.setFolderDetails(container, column, false);
        FolderActions.update(container, list);
        return container;
    },

    syncCard(card, column) {
        const state = this.containers.get(card);
        this.setRoot(card, state, column);
        // A canceled drag restores its list immediately. A committed lift keeps the visible root.
        const lifted = state.lifted;
        if (lifted) {
            lifted.list.remove();
            state.lifted = null;
            card.inert = false;
            state.currentId = column.id;
            state.back.length = state.forward.length = 0;
        }
        const folder = this.syncNavigation(state);
        const children = folder.children || [];
        this.setFolderDetails(card, folder, state.back.length > 0);
        const list = card.querySelector("ul");
        const rows = list.children;
        const changed = rows.length !== children.length + 1 || children.some((node, index) => {
            const entry = rows[index + 1].firstElementChild;
            return entry.dataset.nodeId !== node.id || entry.getAttribute("href") !== (node.url || null) ||
                entry.dataset.tooltip !== bookmarkTitle(node);
        });
        if (changed) {
            if (rows.length !== children.length + 1) card.style.height = "";
            this.syncEntries(list, children);
        }
        if (changed || lifted) FolderActions.update(card, list);
        return children.length;
    },

    setRoot(card, state, column) {
        state.column = column;
        state.parentId = column.parentId;
        state.sectionId = card.dataset.sectionId = column.sectionId;
    },

    createList(nodes = []) {
        const list = document.createElement("ul");
        const indicator = document.createElement("li");
        indicator.className = "indicator";
        indicator.setAttribute("aria-hidden", "true");
        list.append(indicator);
        for (const node of nodes) list.append(this.createEntry(node));
        return list;
    },

    refreshSections(movedId) {
        BoardDrag.refresh();
        if (movedId) this.moveSubject = {id: movedId, section: true};
        if (!this.tree) return;
        this.roots = orderedSections(this.tree);
        this.updateBoard();
        BookmarkEditor.refreshLocations();
    },

    get layoutPins() {
        return FolderActions.enabled.has("pin") ? this.pins : null;
    },

    refreshPins() {
        this.pins = pinnedIds();
        for (const [card, state] of this.containers) this.updatePin(card, state.rootId);
        if (this.layoutPins) this.layout();
    },

    updatePin(card, id) {
        const pin = card.querySelector(".group-pin");
        const pressed = String(this.pins.has(id));
        if (pin.getAttribute("aria-pressed") === pressed) return;
        pin.setAttribute("aria-pressed", pressed);
        pin.dataset.tooltip = i18n(pressed === "true" ? "unpinLabel" : "pinLabel");
    },

    updateActionSpace() {
        const hidden = !FolderActions.enabled.size &&
            (!bookmarkEditingEnabled() || !this.element.querySelector(".folder-menu:not([hidden])"));
        if (this.element.classList.contains("actions-hidden") === hidden) return false;
        this.element.classList.toggle("actions-hidden", hidden);
        if (hidden) {
            for (const state of this.containers.values()) {
                if (!state.actionShift) continue;
                state.actions.style.removeProperty("translate");
                state.actionShift = 0;
            }
        }
        return true;
    },

    refreshActions(enabled) {
        const pinningChanged = FolderActions.enabled?.has("pin") !== enabled.has("pin");
        FolderActions.enabled = enabled;
        for (const [card, state] of this.containers) FolderActions.update(card, state.actionList);
        this.refreshActionLayout(pinningChanged && this.pins.size > 0);
    },

    refreshActionLayout(reorder = false) {
        this.finishActionSwitch();
        if (this.updateActionSpace() || reorder) this.layout();
        else this.positionActions();
    },

    refreshIcons() {
        Marquee.stop(true);
        const show = settings.faviconDisplayed !== "0";
        for (const link of document.querySelectorAll("#bookmarks-module a.bookmark-entry, #searchSuggestions a")) {
            const icon = link.querySelector(".favicon");
            if (!show) icon?.remove();
            else if (!icon) link.prepend(createFavicon(link.getAttribute("href")));
        }
    },

    createEntry(node) {
        const entry = document.createElement(node.url ? "a" : "button");
        entry.className = "bookmark-entry";
        entry.dataset.nodeId = node.id;
        if (node.url) entry.href = node.url;
        else entry.type = "button";
        const icon = createFavicon(node.url);
        if (icon) entry.append(icon);
        entry.append(createMarquee());
        const item = document.createElement("li");
        item.append(entry);
        let edit;
        if (!node.unmodifiable && !node.folderType) {
            const grip = document.createElement("span");
            grip.className = "entry-grip";
            grip.setAttribute("aria-hidden", "true");
            grip.textContent = "⠿";
            item.append(grip);
            edit = document.createElement("button");
            edit.type = "button";
            edit.className = "entry-edit";
            edit.dataset.tooltip = i18n(node.url ? "editBookmark" : "renameFolder");
            item.append(edit);
        }
        setEntryTitle(entry, bookmarkTitle(node), edit);
        return item;
    },

    syncEntries(list, nodes) {
        const remaining = new Map();
        let previous = list.firstElementChild;
        for (let row = previous.nextElementSibling; row; row = row.nextElementSibling) {
            remaining.set(row.firstElementChild.dataset.nodeId, row);
        }
        for (const node of nodes) {
            let row = remaining.get(node.id);
            remaining.delete(node.id);
            const entry = row?.firstElementChild;
            if (entry) {
                if (node.url && entry.getAttribute("href") !== node.url) {
                    entry.href = node.url;
                    entry.querySelector(".favicon")?.remove();
                    const icon = createFavicon(node.url);
                    if (icon) entry.prepend(icon);
                }
                const title = bookmarkTitle(node);
                if (entry.dataset.tooltip !== title) setEntryTitle(entry, title, row.querySelector(".entry-edit"));
            } else {
                row = this.createEntry(node);
            }
            const next = previous.nextElementSibling;
            if (row !== next) {
                if (row.parentElement) list.moveBefore(row, next);
                else list.insertBefore(row, next);
            }
            previous = row;
        }
        for (const row of remaining.values()) {
            if (row.contains(Marquee.label)) Marquee.stop(true);
            row.remove();
        }
    },

    focusTargets(origin = document.activeElement) {
        const card = origin.closest(".cont");
        if (!card && origin !== BookmarkEditor.emptyButton) return;
        const row = origin.closest(".card-rows li");
        return [
            origin, row?.firstElementChild,
            row?.nextElementSibling?.firstElementChild,
            row?.previousElementSibling?.firstElementChild,
            card?.querySelector(".group_title"),
            card?.nextElementSibling?.querySelector(".group_title"),
            card?.previousElementSibling?.querySelector(".group_title")
        ];
    },

    focusTarget(targets) {
        return targets.find(target => target?.checkVisibility() && !target.closest("[inert]")) ||
            this.element.querySelector(".group_title") ||
            (BookmarkEditor.emptyButton.checkVisibility() ? BookmarkEditor.emptyButton :
                document.getElementById("options_button"));
    },

    recoverFocus(targets, origin = targets?.[0]) {
        if (!targets) return;
        const active = document.activeElement;
        if (active !== document.body && active !== origin) return;
        const target = this.focusTarget(targets);
        if (active !== target) this.focusEntry(target);
    },

    belowInColumn(card, above) {
        return card.style.insetInlineStart === above.style.insetInlineStart &&
            this.containers.get(card).top > this.containers.get(above)?.top;
    },

    isMoving(card) {
        if (!this.containers.has(card)) return false;
        if (this.moves.has(card)) return true;
        for (const [above, animation] of animations) {
            if (animation.property === "height" && this.belowInColumn(card, above)) return true;
        }
        return false;
    },

    preserveFocusScroll(above) {
        if (this.pendingFocus || BoardDrag.drag) return;
        const target = document.activeElement;
        const card = target.closest(".cont");
        if (!card || (above && !this.belowInColumn(card, above)) || !target.matches(":focus-visible")) return;
        const {top, bottom} = target.getBoundingClientRect();
        if (bottom > 0 && top < innerHeight) this.rememberFocus(card, target);
    },

    rememberFocus(card, target, block = "nearest") {
        this.pendingFocus = {card, target, block, scrollTop: this.element.parentElement.scrollTop};
    },

    finishFocusScroll() {
        const pending = this.pendingFocus;
        if (!pending || this.isMoving(pending.card)) return;
        this.pendingFocus = null;
        const {target, block, scrollTop} = pending;
        if (document.activeElement === target && this.element.parentElement.scrollTop === scrollTop) {
            target.scrollIntoView({block, inline: "nearest"});
        }
    },

    clearMove(element, move = this.moves.get(element)) {
        if (!move || this.moves.get(element) !== move) return;
        this.moves.delete(element);
        element.removeAttribute("data-move-layer");
        move.cancel();
    },

    layout(moving = true, subject, keepColumns = false) {
        if (!this.containers.size) {
            this.pendingFocus = null;
            return this.positionActions();
        }
        if ([...this.containers.values()].some(state => state.busy)) {
            this.resizePending = moving && this.resizePending !== false;
            if (!moving && animationFrame) {
                // Finish folder transitions before applying a visible tab's new geometry.
                cancelAnimationFrame(animationFrame);
                tick(Infinity);
            }
            return;
        }
        const elements = [...this.containers.keys()];
        const style = getComputedStyle(this.element);
        const view = this.element.parentElement;
        const {width: viewport, height: viewHeight} = view.getBoundingClientRect();
        const scale = devicePixelRatio;
        const size = name => Number.parseFloat(style.getPropertyValue(name));
        const geometry = {
            viewport, scale, maxWidth: size("--card-width"), actionSpace: size("--card-actions-space"),
            minGutter: size("--card-actions-width"), maxGutter: size("--card-max-gutter"),
            inset: size("--board-inset"), gap: size("--card-gap")
        };
        const cards = elements.map(element => ({
            id: this.containers.get(element).rootId, height: element.offsetHeight
        }));
        const pins = this.layoutPins;
        let result = placeColumns(cards, geometry, pins);
        const fullHeight = result.height;
        const capacity = viewHeight - this.element.offsetTop;
        const clientWidth = fullHeight > capacity ? this.scrollingWidth(view, viewport) : viewport;
        const placementWidth = result.inlineEnd > clientWidth ? clientWidth : viewport;
        if (keepColumns && placementWidth === this.layoutBounds.placementWidth) {
            this.layoutBounds.fullHeight = fullHeight;
            this.layoutBounds.viewHeight = viewHeight;
            this.positionActions();
            return;
        }
        if (placementWidth < viewport) result = placeColumns(cards, geometry, pins, placementWidth);
        this.preserveFocusScroll();
        const previous = moving && this.resizePending !== false && !reducedMotion.matches && elements.map(element => {
            if (this.containers.get(element).top === undefined) return null;
            const computed = getComputedStyle(element);
            const transform = new DOMMatrixReadOnly(computed.transform);
            return {
                start: Number.parseFloat(computed.insetInlineStart) + inlineSign * transform.m41,
                top: Number.parseFloat(computed.top) + transform.m42,
                opacity: Number(computed.opacity),
                raised: element.dataset.moveLayer === "front"
            };
        });
        this.setBoardHeight(result.height);
        this.element.style.setProperty("--laid-out-card-width", `${result.width}px`);
        for (const [index, element] of elements.entries()) {
            const state = this.containers.get(element);
            const {x, y, height} = result.positions.get(state.rootId);
            state.top = y;
            state.height = height;
            this.clearMove(element);
            element.style.insetInlineStart = `${x}px`;
            element.style.top = `${y}px`;
            const from = previous && previous[index];
            const horizontal = from && inlineSign * (from.start - x);
            if (previous && (!from || Math.abs(horizontal) > .5 || from.top !== y || from.opacity !== 1)) {
                if (from) {
                    const raised = subject
                        ? subject.id === (subject.section ? state.sectionId : state.rootId)
                        : from.raised;
                    element.dataset.moveLayer = raised ? "front" : "";
                }
                const move = element.animate([
                    {
                        transform: from ? `translate(${horizontal}px, ${from.top - y}px)`
                            : `translateX(${-8 * inlineSign}px)`,
                        opacity: from?.opacity ?? 0
                    },
                    {transform: "none", opacity: 1}
                ], {duration: from ? 400 : 180, easing: "ease"});
                this.moves.set(element, move);
                move.onfinish = move.oncancel = () => {
                    this.clearMove(element, move);
                    if (this.pendingFocus?.card === element) this.finishFocusScroll();
                };
            }
        }
        this.layoutBounds = {viewport, viewHeight, scale, placementWidth, fullHeight, inlineEnd: result.inlineEnd};
        this.positionActions();
        this.finishFocusScroll();
        this.resizePending = null;
        BoardDrag.schedule();
    },

    scrollingWidth(view, viewport) {
        const width = this.element.getBoundingClientRect().width;
        if (width < viewport) return width;
        // Measure the real scrollbar without changing the board's height or card positions.
        view.style.overflowY = "scroll";
        const scrolling = this.element.getBoundingClientRect().width;
        view.style.removeProperty("overflow-y");
        return scrolling;
    },

    fitHeight() {
        if (!this.containers.size) return;
        let bottom = 0;
        for (const state of this.containers.values()) bottom = Math.max(bottom, state.top + state.height);
        this.setBoardHeight(bottom);
        this.layoutWhenNeeded(true);
    },

    layoutWhenNeeded(folderChanged = false, moving = true) {
        if (!this.containers.size) return;
        const {viewport, scale, placementWidth, fullHeight, inlineEnd} = this.layoutBounds;
        const view = this.element.parentElement;
        const {width: viewWidth, height: viewHeight} = view.getBoundingClientRect();
        const width = this.element.getBoundingClientRect().width;
        const narrowed = placementWidth < viewport;
        const capacity = viewHeight - this.element.offsetTop;
        if (scale !== devicePixelRatio || viewport !== viewWidth || inlineEnd > width ||
            (narrowed && (width !== placementWidth || fullHeight <= capacity))) this.layout(moving);
        else if (narrowed && folderChanged) this.layout(moving, undefined, true);
        else if (moving || viewHeight !== this.layoutBounds.viewHeight) {
            this.layoutBounds.viewHeight = viewHeight;
            this.positionActions();
        }
    },

    setBoardHeight(bottom) {
        this.element.style.setProperty("--board-bottom", `${bottom}px`);
    },

    cancelActionSwitch() {
        if (!this.pendingActions) return;
        clearTimeout(this.pendingActions.timer);
        this.pendingActions = null;
        this.actionCard.dataset.actions = "pointer";
    },

    actionsLocked() {
        return BookmarkEditor.menu.matches(":popover-open");
    },

    selectActions(card, input) {
        this.cancelActionSwitch();
        const previous = this.actionCard;
        if (previous && previous !== card) {
            if (input !== "keyboard" && this.actionsLocked()) return;
            if (card) previous.removeAttribute("data-actions");
        }
        this.actionCard = card ?? previous;
        if (this.actionCard && this.actionCard.dataset.actions !== input) this.actionCard.dataset.actions = input;
        if (input !== "pointer" || (card && previous !== card)) this.actionOrigin = null;
        if (card) this.placeActions();
    },

    focusedPanel() {
        return document.activeElement?.closest(".action-buttons");
    },

    placeActions(anchor = this.focusedPanel()) {
        const card = this.actionCard;
        if (!card || card.contains(anchor)) return;
        let opposite = false;
        if (anchor) {
            // Compare the normal position even when the second panel is already on the opposite side.
            const fixed = anchor.getBoundingClientRect();
            const panel = this.containers.get(card).actions.getBoundingClientRect();
            const bounds = card.getBoundingClientRect();
            const left = inlineSign > 0 ? bounds.right : bounds.left - panel.width;
            opposite = left < fixed.right && left + panel.width > fixed.left &&
                panel.top < fixed.bottom && panel.bottom > fixed.top;
        }
        card.classList.toggle("actions-start", opposite);
    },

    trackActions(event) {
        if (event.buttons || event.pointerType === "touch" || BoardDrag.drag) return;
        const card = event.target.closest(".cont");
        const current = this.actionCard;
        const {clientX: x, clientY: y} = event;
        if (current && current !== card) {
            // A fast exit can skip the gap on the way out and hit it only on return.
            if (!card && (this.pendingActions?.card || this.actionOrigin?.outside)) return;
            if (this.actionsLocked()) return;
            if (this.actionOrigin && this.deferActions(card, x, y)) return;
        }
        if (card !== current || current?.dataset.actions !== "pointer") this.selectActions(card, "pointer");
        else if (card && (!this.actionOrigin || this.actionOrigin.outside)) this.placeActions();
        if (card) this.actionOrigin = {x, y};
        else if (this.actionOrigin) this.actionOrigin.outside = true;
    },

    deferActions(card, clientX, y) {
        const sign = this.actionCard.classList.contains("actions-start") ? -inlineSign : inlineSign;
        const origin = {x: this.actionOrigin.x * sign, y: this.actionOrigin.y};
        const x = clientX * sign;
        let pending = this.pendingActions;
        if (pending?.card !== card) {
            const actions = this.containers.get(this.actionCard).actions;
            const box = actions.getBoundingClientRect();
            if (!box.height || getComputedStyle(actions).pointerEvents === "none") return false;

            // Both the gap and a corner of the next card can lie on the path to the buttons.
            const start = sign > 0 ? box.left : -box.right;
            const end = start + box.width;
            const approaching = x < start && aimsAtPanel(origin, x, y, start, box, 8);
            if (!card && !approaching) return false;
            const crossed = card && origin.x < end && x >= end && aimsAtPanel(origin, x, y, end, box);
            const next = crossed && card.getBoundingClientRect();
            const edge = next ? (sign > 0 ? next.right : -next.left) - box.width : null;
            this.cancelActionSwitch();
            this.actionCard.dataset.actions = "pending";
            pending = this.pendingActions = {card, start, edge, box, furthest: x};
            const delay = approaching || crossed ? actionAimDelay : actionSwitchDelay;
            pending.until = performance.now() + delay;
            pending.timer = setTimeout(() => this.checkActionSwitch(), delay);
        }
        if (pending.edge !== null) {
            if (x >= pending.edge) return false;
            // One late reversal can extend the return window. Jitter must not keep it open.
            if (pending.furthest !== null) {
                pending.furthest = Math.max(pending.furthest, x);
                if (pending.furthest - x >= 12) {
                    pending.furthest = null;
                    pending.until = Math.max(pending.until, performance.now() + actionSwitchDelay);
                }
            }
        } else if (x > pending.furthest && x < pending.start &&
            aimsAtPanel(origin, x, y, pending.start, pending.box, 8)) {
            pending.furthest = x;
            pending.until = performance.now() + actionAimDelay;
        }
        pending.x = clientX;
        pending.y = y;
        return true;
    },

    checkActionSwitch() {
        const pending = this.pendingActions;
        const remaining = pending.until - performance.now();
        if (remaining > 0) pending.timer = setTimeout(() => this.checkActionSwitch(), remaining);
        else this.finishActionSwitch();
    },

    finishActionSwitch() {
        if (!this.pendingActions) return;
        const {card, x, y} = this.pendingActions;
        if (document.hidden || BoardDrag.drag || !card?.matches(":hover")) return this.selectActions(null, "pointer");
        this.selectActions(card, "pointer");
        this.actionOrigin = {x, y};
    },

    positionActions() {
        if (this.element.classList.contains("actions-hidden") || !this.containers.size) {
            if (this.actionsFrame) {
                cancelAnimationFrame(this.actionsFrame);
                this.actionsFrame = 0;
            }
            return;
        }
        const view = this.element.parentElement;
        const floor = this.element.offsetTop;
        const top = view.scrollTop - floor;
        const height = view.clientHeight;
        const end = Math.min(height, this.element.getBoundingClientRect().bottom);
        const changed = [];
        for (const [card, state] of this.containers) {
            let visible;
            if (this.moves.has(card) || animations.has(card)) {
                const bounds = card.getBoundingClientRect();
                visible = bounds.top < height && bounds.bottom > 0;
            } else visible = state.top < top + height && state.top + state.height > top;
            let shift = 0;
            if (visible) {
                const box = state.actions.getBoundingClientRect();
                if (box.height) {
                    const original = box.top - state.actionShift;
                    shift = Math.max(floor - original, Math.min(0, end - original - box.height));
                }
            }
            if (shift === state.actionShift) continue;
            state.actionShift = shift;
            changed.push(state);
        }
        for (const {actions, actionShift} of changed) {
            if (actionShift) actions.style.translate = `0 ${actionShift}px`;
            else actions.style.removeProperty("translate");
        }
        const anchor = this.focusedPanel();
        if (anchor) this.placeActions(anchor);
        if (this.moves.size && !this.actionsFrame) {
            this.actionsFrame = requestAnimationFrame(() => {
                this.actionsFrame = 0;
                this.positionActions();
            });
        }
    },

    visibleRow(list, preferredId) {
        const first = list.children[1];
        if (!first) return null;
        // Only inspect full rows below the floating controls, even in a very long folder.
        const {top, height} = first.getBoundingClientRect();
        const start = Math.max(0, Math.ceil((this.element.offsetTop - top) / height));
        const end = Math.min(list.children.length - 1, Math.floor((innerHeight - top) / height));
        let fallback;
        for (let i = start; i < end; i++) {
            const target = list.children[i + 1].firstElementChild;
            if (!preferredId || target.dataset.nodeId === preferredId) return target;
            fallback ??= target;
        }
        return fallback;
    },

    navigateRows(event) {
        const {key, target} = event;
        // Tab can enter the board from outside it, including after a dialog closes.
        if (key === "Tab") {
            this.pointerFocus = false;
            return;
        }
        if (event.shiftKey || !this.element.contains(target)) return;
        const horizontal = key === "ArrowLeft" || key === "ArrowRight";
        const entries = "ul:not([inert]) .bookmark-entry";
        let items;
        if (target.matches(".entry-edit, .heading-edit")) {
            items = ".heading-edit:not([hidden]), ul:not([inert]) .entry-edit";
        } else if (horizontal) {
            items = target.matches(backButtonSelector) ? backButtonSelector : entries;
        } else {
            items = backButtonSelector + ", " + entries;
        }
        if (!target.matches(items)) return;
        this.pointerFocus = false;
        if (horizontal) {
            this.adjacentRow(target, items, key === "ArrowLeft" ? -1 : 1)?.focus();
        } else {
            const rows = [...target.closest(".cont").querySelectorAll(items)];
            const step = key === "ArrowUp" ? -1 : 1;
            rows[rows.indexOf(target) + step]?.focus();
        }
        event.preventDefault();
    },

    adjacentRow(entry, rows, direction) {
        const column = entry.closest(".cont").offsetLeft;
        const {top, bottom} = entry.getBoundingClientRect();
        const center = (top + bottom) / 2;
        let nearestColumn = Infinity;
        let nearestRow = Infinity;
        let result;
        for (const card of this.containers.keys()) {
            const distance = (card.offsetLeft - column) * direction;
            if (distance <= 0 || distance > nearestColumn) continue;
            for (const row of card.querySelectorAll(rows)) {
                const {top, bottom} = row.getBoundingClientRect();
                if (top === bottom) continue;
                const vertical = Math.abs((top + bottom) / 2 - center);
                if (distance < nearestColumn || vertical < nearestRow) {
                    nearestColumn = distance;
                    nearestRow = vertical;
                    result = row;
                }
            }
        }
        return result;
    },

    setHeading(card, folder, canGoBack) {
        const heading = card.querySelector(".group_title");
        const label = heading.firstElementChild;
        const text = folder.title.trimStart();
        if (label.textContent !== text) label.textContent = text;
        if (heading.dataset.tooltip !== text) heading.dataset.tooltip = text;
        label.classList.toggle("with-back", canGoBack);
        card.querySelector(".group_back").hidden = !canGoBack;
        return heading;
    },

    setFolderDetails(card, folder, canGoBack) {
        const state = this.containers.get(card);
        const heading = this.setHeading(card, folder, canGoBack);
        state.folderName = folder.name ?? folder.title;
        card.style.setProperty("--row-count", folder.children?.length ?? 0);
        const readOnly = Boolean(folder.unmodifiable || state.column.unmodifiable);
        heading.toggleAttribute("data-drag-handle",
            !readOnly && (Boolean(state.parentId) || state.rootId === state.sectionId));
        card.classList.toggle("readonly-card", readOnly);
        card.querySelector(".folder-menu").hidden = readOnly;
        const pencil = card.querySelector(".heading-edit");
        pencil.hidden = readOnly || folder.id === state.sectionId || Boolean(folder.folderType);
        if (!pencil.hidden) setEditLabel(pencil, state.folderName);
        this.updatePin(card, state.rootId);
    },

    liftFolder(card, folder) {
        const state = this.containers.get(card);
        const list = card.querySelector("ul");
        const origin = this.createList();
        for (const node of state.column.children) {
            if (node.id !== folder.id) origin.append(this.createEntry(node));
        }
        const height = card.offsetHeight;
        const rowsHeight = list.offsetHeight;
        state.lifted = {folder, list, height};
        card.inert = true;
        this.setHeading(card, state.column, false);
        card.style.height = `${height}px`;
        list.hidden = true;
        list.before(origin);
        this.resizeOrigin(card, height + origin.offsetHeight - rowsHeight);
    },

    restoreFolder(card) {
        const state = this.containers.get(card);
        if (!state?.lifted) return;
        const {folder, list, height} = state.lifted;
        state.lifted = null;
        card.inert = false;
        list.previousElementSibling.remove();
        list.hidden = false;
        this.setFolderDetails(card, folder, true);
        this.resizeOrigin(card, height);
    },

    resizeOrigin(card, height) {
        const state = this.containers.get(card);
        if (height === state.height && !state.busy) return;
        state.busy = true;
        this.resizeCard(card, height, 160, undefined, () => {
            state.busy = false;
            this.finishResize();
            this.resumeNavigation();
            BookmarkEditor.focusResult();
        });
    },

    syncNavigation(state) {
        const {column, back, forward} = state;
        if (!back.length && !forward.length) return column;

        const folders = new Map();
        for (const folder of cardFolders(column)) folders.set(folder.id, folder);
        while (!folders.has(state.currentId)) state.currentId = back.pop()?.id ?? column.id;
        const current = folders.get(state.currentId);

        // A folder may have moved inside this card. Keep Back on its actual path without making the card more recent.
        const parents = [];
        for (let folder = current; folder !== column; folder = folders.get(folder.parentId)) {
            const previous = back.at(-parents.length - 1) ?? back[0];
            parents.push({id: folder.parentId, order: previous.order});
        }
        state.back = parents.reverse();
        for (let i = forward.length - 1; i >= 0; i--) {
            if (folders.get(forward[i].id)?.parentId !== (forward[i + 1]?.id ?? current.id)) {
                forward.splice(0, i + 1);
                break;
            }
        }
        return current;
    },

    showBookmark(id) {
        if (!bookmarkEditingEnabled() || document.activeElement !== document.body) return;
        const node = BookmarkChanges.node(id);
        if (!node?.url || this.treeRevision !== bookmarkRevision) return notifyError("bookmarkChanged");
        const {branch} = folderLocation(BookmarkChanges.node(node.parentId));
        for (const [card, state] of this.containers) {
            if (state.rootId !== branch[0]) continue;
            if (this.pendingBoard || state.busy) {
                this.pendingNavigation = () => this.showBookmark(id);
            } else if (state.currentId !== node.parentId) {
                this.updateContainer(card, node.parentId, "push", {reveal: {id, branch}});
            } else {
                this.focusBookmark(card, id);
            }
            return;
        }
        notifyError("bookmarkChanged");
    },

    syncFocusSource(fromHover = false) {
        // F2 itself can turn on :focus-visible. Read the selection when focus returns.
        this.pointerFocus = fromHover || !document.activeElement.matches(":focus-visible, .search-match");
    },

    focusEntry(target, block) {
        focusInView(target, block);
        this.syncFocusSource();
    },

    focusFolder(card, list, keyboard, fromId) {
        if (!keyboard) {
            this.visibleRow(list, fromId)?.focus({preventScroll: true, focusVisible: false});
            return;
        }
        const previous = fromId && list.querySelector('.bookmark-entry[data-node-id="' + CSS.escape(fromId) + '"]');
        const next = previous || list.querySelector(".bookmark-entry") ||
            card.querySelector(backButtonSelector + ", .group_title");
        this.focusEntry(next);
    },

    focusBookmark(card, id) {
        const entry = card.querySelector('.bookmark-entry[data-node-id="' + CSS.escape(id) + '"]');
        if (!entry || !entry.isConnected || document.activeElement !== document.body) return;
        entry.classList.add("search-match");
        this.focusEntry(entry, "center");
        entry.addEventListener("blur", () => entry.classList.remove("search-match"), {once: true});
    },

    navigate(direction, {container, keyboard}) {
        if (this.pendingNavigation || [...this.containers.values()].some(state => state.busy)) return true;
        if (!container) {
            let order = 0;
            for (const [card, state] of this.containers) {
                const entry = state[direction].at(-1);
                if (entry?.order > order) {
                    order = entry.order;
                    container = card;
                }
            }
        }
        return this.updateContainer(container, null, direction, {keyboard});
    },

    resumeNavigation() {
        const request = this.pendingNavigation;
        if (!request || !this.hasCurrentTree) return;
        this.pendingNavigation = null;
        request();
    },

    updateContainer(container, requestedId, mode, options = {}) {
        const {drag, reveal, keyboard = false} = options;
        const state = this.containers.get(container);
        if (!state || state.busy || state.lifted) return false;
        const back = [...state.back];
        const forward = [...state.forward];
        let folderId = requestedId;
        if (mode === "push") {
            if (!folderId || folderId === state.currentId) return false;
            forward.length = 0;
        } else if (mode === "back" || mode === "forward") {
            folderId = (mode === "back" ? back : forward).pop()?.id;
            if (!folderId) return false;
        } else return false;
        if (!this.hasCurrentTree) {
            if (drag) return false;
            if (this.reading || this.requestedRevision !== bookmarkRevision || this.pendingBoard) {
                this.pendingNavigation = () => this.updateContainer(container, requestedId, mode, options);
                refreshBookmarks();
            }
            return true;
        }

        let folder;
        for (const candidate of cardFolders(state.column)) {
            if (candidate.id === folderId) {
                folder = candidate;
                break;
            }
        }
        if (!folder || (mode === "push" && !reveal && folder.parentId !== state.currentId)) return false;
        if (!drag) BoardDrag.cancel();
        if (container.contains(Tooltip.target)) Tooltip.hide();
        state.busy = true;
        const oldList = container.querySelector("ul");
        if (oldList.contains(Marquee.label)) Marquee.stop(true);
        const newList = this.createList(folder.children);
        newList.querySelector(".indicator").style.top = oldList.querySelector(".indicator").style.top;
        if (drag) BoardDrag.markSourceIn(newList);
        const previousHeight = container.offsetHeight;
        const borders = previousHeight - container.clientHeight;
        const header = container.querySelector(".group-header");
        const headerHeight = header.offsetHeight;
        const title = folder.title;
        const name = folder.name ?? title;
        const heading = header.querySelector(".group_title");
        const outgoing = heading.firstElementChild;
        const backButton = header.querySelector(".group_back");
        const hadBack = !backButton.hidden;
        const hasBack = reveal ? reveal.branch.length > 1 : mode !== "back" || back.length > 0;
        const changeBack = hadBack !== hasBack;
        const transferFocus = !drag && !reveal && container.contains(document.activeElement);
        if (transferFocus) heading.focus({preventScroll: true, focusVisible: false});
        oldList.inert = newList.inert = true;
        let incoming;
        if (outgoing.textContent !== title.trimStart() || changeBack) {
            incoming = document.createElement("span");
            incoming.dir = "auto";
            incoming.textContent = title.trimStart();
            incoming.classList.toggle("with-back", hasBack);
            incoming.setAttribute("aria-hidden", "true");
            incoming.style.opacity = "0";
            heading.append(incoming);
        }
        if (changeBack) {
            backButton.inert = true;
            if (hasBack) {
                backButton.style.opacity = "0";
                backButton.hidden = false;
            }
        }
        container.style.height = `${previousHeight}px`;
        Object.assign(oldList.style, {position: "absolute", left: "0px", top: "0px", width: "100%"});
        oldList.after(newList);
        const targetHeight = headerHeight + newList.offsetHeight + borders;
        const offset = (mode === "back" ? inlineSign : -inlineSign) * container.clientWidth;
        Object.assign(newList.style, {position: "absolute", left: `${-offset}px`, top: "0px", width: "100%"});
        animateLength(newList, "left", 0, 260);
        this.resizeCard(container, targetHeight, 260, progress => {
            if (incoming) {
                const alpha = Math.min(1, Math.max(0, (progress - .25) * 2));
                outgoing.style.opacity = String(1 - alpha);
                incoming.style.opacity = String(alpha);
                if (changeBack) backButton.style.opacity = String(hasBack ? alpha : 1 - alpha);
            }
            if (progress >= .5 && !state.actionList) {
                state.actionList = newList;
                newList.inert = false;
                backButton.inert = !hasBack;
                if (incoming) {
                    outgoing.setAttribute("aria-hidden", "true");
                    incoming.removeAttribute("aria-hidden");
                    heading.dataset.tooltip = incoming.textContent;
                }
                state.folderName = name;
                FolderActions.update(container, newList);
            }
        });
        animateLength(oldList, "left", offset, 260, () => {
            oldList.remove();
            if (incoming) {
                outgoing.remove();
                incoming.style.removeProperty("opacity");
            }
            backButton.style.removeProperty("opacity");
            backButton.inert = false;
            this.setFolderDetails(container, folder, hasBack);
            newList.removeAttribute("style");
            container.style.height = `${targetHeight}px`;
            if (reveal) {
                // Back is also a drop target. A jump must follow the actual parents of the bookmark.
                back.length = 0;
                for (const id of reveal.branch.slice(0, -1)) back.push({id, order: ++this.historyOrder});
            } else {
                const history = mode === "back" ? forward : back;
                history.push({id: state.currentId, order: ++this.historyOrder});
            }
            const fromId = mode === "back" ? state.currentId : null;
            Object.assign(state, {currentId: folderId, back, forward, busy: false, actionList: null});
            this.finishResize();
            this.resumeNavigation();
            BookmarkEditor.refreshLocations();
            if (reveal && !state.busy) this.focusBookmark(container, reveal.id);
            if (transferFocus && !state.busy && document.activeElement === heading) {
                this.focusFolder(container, newList, keyboard, fromId);
            }
            BookmarkEditor.focusResult();
        });
        return true;
    },

    resizeCard(container, targetHeight, duration, step, complete) {
        const state = this.containers.get(container);
        // Keep fractional progress across reversals. Reading back CSS pixels would accumulate rounding errors.
        const startHeight = state.height;
        const heightChange = targetHeight - startHeight;
        const below = [...this.containers].filter(([other]) => this.belowInColumn(other, container));
        if (heightChange && below.length) this.preserveFocusScroll(container);
        if (heightChange > 0) {
            const bottom = Math.max(state.top + targetHeight, ...below.map(([, peer]) =>
                peer.top + peer.height + heightChange));
            if (bottom > this.element.offsetHeight) {
                this.setBoardHeight(bottom);
            }
        }
        animateLength(container, "height", targetHeight, duration, complete, progress => {
            step?.(progress);
            const height = startHeight + heightChange * progress;
            const delta = height - state.height;
            if (!delta) return;
            state.height = height;
            for (const [other, peer] of below) {
                peer.top += delta;
                other.style.top = `${peer.top}px`;
            }
            BoardDrag.schedule();
        });
    },

    finishResize() {
        if (this.pendingBoard) this.pendingBoard();
        if (this.resizePending !== null) this.layout();
        else this.fitHeight();
        this.finishFocusScroll();
        BoardDrag.schedule();
    },

    bindEvents() {
        const view = this.element.parentElement;
        view.addEventListener("scroll", () => {
            this.finishActionSwitch();
            this.positionActions();
        }, {passive: true});
        this.element.addEventListener("focusin", ({target}) => {
            if (target.matches(":focus-visible")) {
                const card = target.closest(".cont");
                if (this.pendingFocus?.target !== target && this.isMoving(card)) this.rememberFocus(card, target);
                const panel = target.closest(".action-buttons");
                if (panel && this.actionCard?.matches('[data-actions="pointer"]:hover')) {
                    this.placeActions(panel);
                } else this.selectActions(card, "keyboard");
            } else if (target.matches(".entry-edit, .action-buttons button:not(:hover)")) {
                // A dialog can return focus to a pointer control that is no longer visible.
                target.blur();
            }
        });
        this.element.addEventListener("pointerleave", ({target}) => {
            if (target === document.activeElement && target.matches(".action-buttons button:not(:focus-visible)")) {
                target.blur();
            }
        }, true);
        // Chrome may send mouseover under a stationary mouse after a tap or keyboard scroll.
        const actionsFollowFocus = () => ["keyboard", "touch"].includes(this.actionCard?.dataset.actions);
        view.addEventListener("pointermove", event => this.trackActions(event), {passive: true});
        view.addEventListener("pointerleave", () => {
            if (!actionsFollowFocus()) this.selectActions(null, "pointer");
            this.actionOrigin = null;
        });
        this.element.addEventListener("mouseover", event => {
            if (!actionsFollowFocus()) this.trackActions(event);
            const item = event.target.closest("li");
            if (!item || item.classList.contains("indicator") || item.contains(event.relatedTarget)) return;
            const list = item.parentElement;
            const indicator = list.firstElementChild;
            if (list.contains(event.relatedTarget)) animateLength(indicator, "top", item.offsetTop, 180);
            else {
                animations.delete(indicator);
                indicator.style.top = `${item.offsetTop}px`;
            }
        });
        this.element.addEventListener("pointerdown", event => {
            this.pointerFocus = event.pointerType !== "touch";
        }, {passive: true});
        this.element.addEventListener("mousedown", event => {
            this.selectActions(event.target.closest(".cont"), "pointer");
            // Chrome keeps keyboard focus when pressing the very same button with a mouse.
            if (event.button === 0) event.target.closest(".action-buttons button:focus-visible")?.blur();
            const entry = event.target.closest(".bookmark-entry");
            if (event.button !== 1 || (!entry && !event.target.closest(".group-control"))) return;
            event.preventDefault();
            if (entry?.matches("button")) {
                this.updateContainer(entry.closest(".cont"), entry.dataset.nodeId, "push");
            }
        });
        for (const name of ["click", "auxclick"]) {
            this.element.addEventListener(name, event => {
                if (event.button !== (name === "click" ? 0 : 1)) return;
                const entry = event.target.closest(".bookmark-entry");
                const container = event.target.closest(".cont");
                const state = this.containers.get(container);
                if (!state) return;
                const keyboard = event.detail === 0;
                // Chrome dismisses the previous card's popover between mousedown and click.
                if (event.pointerType === "touch") this.selectActions(container, "touch");
                else if (container !== this.actionCard) {
                    this.selectActions(container, keyboard ? "keyboard" : "pointer");
                }
                if (name === "click" && event.target.closest(backButtonSelector)) {
                    this.updateContainer(container, null, "back", {keyboard});
                    return;
                }
                if (entry) {
                    if (entry.matches("button")) {
                        event.preventDefault();
                        if (name === "click") this.updateContainer(container, entry.dataset.nodeId, "push", {keyboard});
                    } else followLink(event, entry);
                    return;
                }
                const action = event.target.closest("[data-action]:not([hidden])");
                if (action) {
                    event.preventDefault();
                    FolderActions.run(container, state, action.dataset.action, linkDisposition(event));
                } else if (name === "click" && event.target.closest(".group-pin:not([hidden])")) {
                    BookmarkChanges.changePins({kind: "pin", id: state.rootId});
                }
            });
        }
        let resizeTimer, revealFrame;
        window.addEventListener("resize", () => {
            this.finishActionSwitch();
            BoardDrag.cancel();
            if (document.hidden) return;
            if (revealFrame) {
                this.layoutWhenNeeded(false, false);
                return;
            }
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                resizeTimer = 0;
                if (!document.hidden) this.layoutWhenNeeded();
            }, 100);
        });
        document.addEventListener("visibilitychange", () => {
            this.finishActionSwitch();
            clearTimeout(resizeTimer);
            resizeTimer = 0;
            cancelAnimationFrame(revealFrame);
            revealFrame = 0;
            if (document.hidden) return;
            // A resize queued while hidden can arrive in the first rendering update.
            revealFrame = requestAnimationFrame(() => {
                revealFrame = 0;
            });
            this.layoutWhenNeeded(false, false);
        });
    }
};

function aimsAtPanel(origin, x, y, edge, box, margin = 0) {
    if (x <= origin.x) return false;
    const projectedY = origin.y + (y - origin.y) * (edge - origin.x) / (x - origin.x);
    return projectedY >= box.top - margin && projectedY <= box.bottom + margin;
}

function revealColumns(board) {
    if (document.hidden || document.wasDiscarded || reducedMotion.matches) return;
    const animation = board.animate([{opacity: 0}, {opacity: 1}], {duration: 100, easing: "ease-out"});
    const listeners = new AbortController();
    const finish = () => animation.finish();
    document.addEventListener("visibilitychange", finish, {signal: listeners.signal});
    reducedMotion.addEventListener("change", finish, {signal: listeners.signal});
    animation.onfinish = animation.oncancel = () => listeners.abort();
}

function animateLength(element, property, target, duration, complete, step) {
    if (reducedMotion.matches) {
        animations.delete(element);
        element.style[property] = `${target}px`;
        step?.(1);
        complete?.();
        return;
    }
    const from = Number.parseFloat(getComputedStyle(element)[property]) || 0;
    animations.set(element, {property, from, target, duration, complete, step, start: performance.now()});
    if (!animationFrame) animationFrame = requestAnimationFrame(tick);
}

function tick(now) {
    animationFrame = 0;
    const showActions = !BookmarksModule.element.classList.contains("actions-hidden");
    let movedCards = false;
    for (const [element, animation] of animations) {
        if (!element.isConnected) {
            animations.delete(element);
            continue;
        }
        const progress = Math.max(0, Math.min(1, (now - animation.start) / animation.duration));
        const eased = (1 - Math.cos(progress * Math.PI)) / 2;
        const {property, from, target} = animation;
        element.style[property] = `${from + (target - from) * eased}px`;
        animation.step?.(eased);
        movedCards ||= showActions && BookmarksModule.containers.has(element);
        if (progress === 1) {
            animations.delete(element);
            animation.complete?.();
        }
    }
    if (movedCards) BookmarksModule.positionActions();
    if (animations.size && !animationFrame) animationFrame = requestAnimationFrame(tick);
}

function pinnedIds() {
    return new Set(readSettingIds("pinnedCards"));
}

function existingPins(tree) {
    const pins = pinnedIds();
    if (!pins.size) return pins;
    const retained = new Set();
    for (const root of tree) {
        for (const folder of cardFolders(root)) {
            if (pins.has(folder.id)) retained.add(folder.id);
            if (retained.size === pins.size) return pins;
        }
    }
    BookmarkChanges.changePins({kind: "prunePins", ids: [...pins].filter(id => !retained.has(id))});
    return retained;
}

function placeColumns(cards, geometry, pins, clientWidth = geometry.viewport) {
    const {viewport, maxWidth, actionSpace, minGutter, maxGutter, inset, scale, gap} = geometry;
    const margin = actionSpace + Math.max(inset, viewport - clientWidth);
    const available = viewport - 2 * margin;
    const width = Math.max(1, Math.min(maxWidth, viewport - 2 * Math.ceil(margin * scale) / scale));
    const columns = Math.max(1, Math.min(cards.length, Math.floor((available + minGutter) / (width + minGutter))));
    const gutter = columns > 1 ? Math.min(maxGutter, (available - columns * width) / (columns - 1)) : 0;
    const stride = width + gutter;
    const start = (viewport - columns * stride + gutter) / 2;
    // Snap text to physical pixels without rounding the last action rail into the scrollbar.
    const limit = Math.max(0, Math.floor((clientWidth - actionSpace - width) * scale));
    const offsets = Array.from({length: columns}, (_, i) =>
        Math.min(Math.round((start + i * stride) * scale), limit) / scale);
    const first = new Set();
    if (pins?.size && cards.length > columns) {
        for (const card of cards) {
            if (pins.has(card.id)) first.add(card);
            if (first.size === columns) break;
        }
    }
    let ordered = cards;
    if (first.size) {
        for (const card of cards) {
            if (first.size === columns) break;
            first.add(card);
        }
        ordered = cards.filter(card => first.has(card)).concat(cards.filter(card => !first.has(card)));
    }
    const bottoms = Array(columns).fill(0);
    const positions = new Map();
    for (const {id, height} of ordered) {
        const column = bottoms.indexOf(Math.min(...bottoms));
        positions.set(id, {x: offsets[column], y: bottoms[column], height});
        bottoms[column] += height + gap;
    }
    return {
        positions, width, inlineEnd: offsets.at(-1) + width + actionSpace, height: Math.max(...bottoms) - gap
    };
}

function layoutChanged(previous, next) {
    return previous.length !== next.length || next.some(({id, rows}, index) =>
        id !== previous[index].id || rows !== previous[index].rows);
}

function* cardFolders(column) {
    const stack = [column];
    while (stack.length) {
        const folder = stack.pop();
        yield folder;
        for (const child of folder.children || []) if (!child.url) stack.push(child);
    }
}
