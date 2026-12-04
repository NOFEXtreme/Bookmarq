"use strict";

const animations = new Map();
let animationFrame = 0;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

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
    const showActions = FolderActions.enabled.size > 0;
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

function savePins(pins) {
    return saveSetting("pinnedCards", pins.size ? JSON.stringify([...pins]) : null);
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
    savePins(retained);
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
    const left = (viewport - columns * stride + gutter) / 2;
    // Snap text to physical pixels without rounding the last action rail into the scrollbar.
    const limit = Math.max(0, Math.floor((clientWidth - actionSpace - width) * scale));
    const offsets = Array.from({length: columns}, (_, i) =>
        Math.min(Math.round((left + i * stride) * scale), limit) / scale);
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
        positions, width, right: offsets.at(-1) + width + actionSpace, height: Math.max(...bottoms) - gap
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

const BookmarksModule = {
    containers: new Map(),
    moves: new Map(),
    roots: [],
    historyOrder: 0,
    resizePending: null,
    introPlayed: false,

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
            if (saved?.language !== document.documentElement.lang ||
                saved.preferences !== preferences || !Array.isArray(saved.columns)) continue;
            this.render(saved.columns, snapshot);
            return;
        }
    },

    render(columns, snapshot) {
        this.moveSubject = null;
        const fragment = document.createDocumentFragment();
        for (const column of columns) {
            const container = this.createContainer(column);
            const list = container.querySelector("ul");
            for (const node of column.children) list.append(this.createEntry(node));
            FolderActions.update(container, list);
            fragment.append(container);
        }
        this.element.replaceChildren(fragment);
        this.snapshot = snapshot;
        this.layout(this.introPlayed);
        if (this.containers.size && !this.introPlayed) {
            this.introPlayed = true;
            revealColumns(this.element);
        }
    },

    reconcile(columns, snapshot) {
        if (this.element.contains(Tooltip.target)) Tooltip.hide();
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
            FolderActions.cancelSplit(card);
            if (card.contains(Marquee.label)) Marquee.stop(true);
            this.clearMove(card);
            this.containers.delete(card);
            card.remove();
        }
        this.pendingBoard = null;
        if (busy) {
            if (this.containers.size !== previous.length) this.resizePending ??= true;
            this.pendingBoard = () => this.reconcile(columns, snapshot);
            return;
        }
        const ordered = new Map();
        const next = [];
        let ahead = this.element.firstElementChild;
        for (const column of columns) {
            const card = existing.get(column.id) || this.createContainer(column);
            const state = this.containers.get(card);
            this.setRoot(card, state, column);
            let folder = column;
            if (state.back.length || state.forward.length) {
                const folders = new Map();
                for (const node of cardFolders(column)) folders.set(node.id, node);
                state.back = state.back.filter(({id}) => folders.has(id));
                state.forward = state.forward.filter(({id}) => folders.has(id));
                if (!folders.has(state.currentId)) state.currentId = state.back.pop()?.id || column.id;
                folder = folders.get(state.currentId);
            }
            const children = folder.children || [];
            next.push({id: column.id, rows: children.length});
            this.setHeading(card, folder.title, state.back.length > 0, folder.name ?? folder.title);
            const list = card.querySelector("ul");
            const rows = list.children;
            const changed = rows.length !== children.length + 1 || children.some((node, index) => {
                const entry = rows[index + 1].firstElementChild;
                return entry.dataset.nodeId !== node.id || entry.getAttribute("href") !== (node.url || null) ||
                    entry.dataset.tooltip !== bookmarkTitle(node);
            });
            if (changed) {
                FolderActions.cancelSplit(card);
                if (rows.length !== children.length + 1) card.style.height = "";
                this.syncEntries(list, children);
                FolderActions.update(card, list);
            }
            if (card !== ahead) {
                if (card.parentElement) this.element.moveBefore(card, ahead);
                else this.element.insertBefore(card, ahead);
            }
            ahead = card.nextElementSibling;
            ordered.set(card, state);
        }
        this.containers = ordered;
        this.snapshot = snapshot;
        const subject = this.moveSubject;
        this.moveSubject = null;
        if (this.resizePending !== null || layoutChanged(previous, next)) this.layout(Boolean(this.tree), subject);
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
            this.resumeNavigation();
        }, error => {
            if (revision !== bookmarkRevision) return;
            this.pendingNavigation = null;
            SearchModule.hide(true);
            showBookmarkError(error, Boolean(this.tree || this.snapshot));
        }).catch(error => console.error("Bookmarq: updating the board failed.", error)).finally(() => {
            this.reading = false;
            if (revision !== bookmarkRevision) refreshBookmarks();
        });
    },

    updateBoard(revision = this.treeRevision) {
        OptionsModule.loadSections(this.roots);
        const columns = displayColumns(this.roots);
        const snapshot = JSON.stringify({
            language: document.documentElement.lang, preferences: sectionPreferences(), columns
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
        container.querySelector(".card-rows").append(this.createList());
        const state = {
            rootId: column.id, currentId: column.id, back: [], forward: [], busy: false,
            actions: container.querySelector(".action-buttons"), actionShift: 0
        };
        this.containers.set(container, state);
        this.setRoot(container, state, column);
        this.setHeading(container, column.title, false, column.name ?? column.title);
        return container;
    },

    setRoot(card, state, column) {
        state.column = column;
        state.parentId = column.parentId;
        state.sectionId = card.dataset.sectionId = column.sectionId;
    },

    createList() {
        const list = document.createElement("ul");
        const indicator = document.createElement("li");
        indicator.className = "indicator";
        indicator.setAttribute("aria-hidden", "true");
        list.append(indicator);
        return list;
    },

    refreshSections(movedId) {
        if (movedId) this.moveSubject = {id: movedId, section: true};
        if (!this.tree) return;
        this.roots = orderedSections(this.tree);
        this.updateBoard();
    },

    get layoutPins() {
        return FolderActions.enabled.has("pin") ? this.pins : null;
    },

    refreshPins() {
        this.pins = pinnedIds();
        for (const [card, state] of this.containers) this.updatePin(card, state.rootId);
        if (this.layoutPins) this.layout();
    },

    refreshActions(enabled) {
        const pinningChanged = FolderActions.enabled?.has("pin") !== enabled.has("pin");
        FolderActions.enabled = enabled;
        if (!enabled.has("split")) FolderActions.cancelSplit();
        const hidden = enabled.size === 0;
        for (const [card, state] of this.containers) {
            FolderActions.update(card, state.actionList);
            if (hidden && state.actionShift) {
                state.actions.style.removeProperty("translate");
                state.actionShift = 0;
            }
        }
        const wasHidden = this.element.classList.contains("actions-hidden");
        this.element.classList.toggle("actions-hidden", hidden);
        if (hidden && this.actionsFrame) this.positionActions();
        if (wasHidden !== hidden || (pinningChanged && this.pins.size)) this.layout();
        else if (!hidden) this.positionActions();
    },

    updatePin(card, id) {
        const pin = card.querySelector(".group-pin");
        const pressed = String(this.pins.has(id));
        if (pin.getAttribute("aria-pressed") === pressed) return;
        pin.setAttribute("aria-pressed", pressed);
        pin.dataset.tooltip = i18n(pressed === "true" ? "unpinLabel" : "pinLabel");
    },

    refreshIcons() {
        Marquee.stop(true);
        const show = settings?.faviconDisplayed !== "0";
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
        setEntryTitle(entry, bookmarkTitle(node));
        const item = document.createElement("li");
        item.append(entry);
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
            if (entry && entry.getAttribute("href") === (node.url || null)) {
                const title = bookmarkTitle(node);
                if (entry.dataset.tooltip !== title) setEntryTitle(entry, title);
            } else {
                if (row?.contains(Marquee.label)) Marquee.stop(true);
                row?.remove();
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

    clearMove(element, move = this.moves.get(element)) {
        if (!move || this.moves.get(element) !== move) return;
        this.moves.delete(element);
        element.removeAttribute("data-move-layer");
        move.cancel();
    },

    layout(moving = true, subject, keepColumns = false) {
        if (!this.containers.size) return this.positionActions();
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
        const placementWidth = result.right > clientWidth ? clientWidth : viewport;
        if (keepColumns && placementWidth === this.layoutBounds.placementWidth) {
            this.layoutBounds.fullHeight = fullHeight;
            this.layoutBounds.viewHeight = viewHeight;
            this.positionActions();
            return;
        }
        if (placementWidth < viewport) result = placeColumns(cards, geometry, pins, placementWidth);
        const previous = moving && this.resizePending !== false && !reducedMotion.matches && elements.map(element => {
            if (this.containers.get(element).top === undefined) return null;
            const computed = getComputedStyle(element);
            const transform = new DOMMatrixReadOnly(computed.transform);
            return {
                left: Number.parseFloat(computed.left) + transform.m41,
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
            element.style.left = `${x}px`;
            element.style.top = `${y}px`;
            const from = previous && previous[index];
            const horizontal = from && from.left - x;
            if (previous && (!from || Math.abs(horizontal) > .5 || from.top !== y || from.opacity !== 1)) {
                if (from) {
                    const raised = subject
                        ? subject.id === (subject.section ? state.sectionId : state.rootId)
                        : from.raised;
                    element.dataset.moveLayer = raised ? "front" : "";
                }
                const move = element.animate([
                    {
                        transform: from ? `translate(${horizontal}px, ${from.top - y}px)` : "translateX(-8px)",
                        opacity: from?.opacity ?? 0
                    },
                    {transform: "none", opacity: 1}
                ], {duration: from ? 400 : 180, easing: "ease"});
                this.moves.set(element, move);
                move.onfinish = move.oncancel = () => this.clearMove(element, move);
            }
        }
        this.layoutBounds = {viewport, viewHeight, scale, placementWidth, fullHeight, right: result.right};
        this.positionActions();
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
        const {viewport, scale, placementWidth, fullHeight, right} = this.layoutBounds;
        const view = this.element.parentElement;
        const {width: viewWidth, height: viewHeight} = view.getBoundingClientRect();
        const width = this.element.getBoundingClientRect().width;
        const narrowed = placementWidth < viewport;
        const capacity = viewHeight - this.element.offsetTop;
        if (scale !== devicePixelRatio || viewport !== viewWidth || right > width ||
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

    positionActions() {
        if (!FolderActions.enabled.size || !this.containers.size) {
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
        if (this.moves.size && !this.actionsFrame) {
            this.actionsFrame = requestAnimationFrame(() => {
                this.actionsFrame = 0;
                this.positionActions();
            });
        }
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

    setHeading(card, title, canGoBack, folderName) {
        const heading = card.querySelector(".group_title");
        const label = heading.firstElementChild;
        const text = title.trimStart();
        if (label.textContent !== text) label.textContent = text;
        if (heading.dataset.tooltip !== text) heading.dataset.tooltip = text;
        label.classList.toggle("with-back", canGoBack);
        const state = this.containers.get(card);
        heading.toggleAttribute("data-drag-handle",
            Boolean(state.parentId) || (!canGoBack && state.rootId === state.sectionId));
        state.folderName = folderName;
        this.updatePin(card, state.rootId);
        card.querySelector(".group_back").hidden = !canGoBack;
    },

    navigate(direction, container) {
        if (this.pendingNavigation || [...this.containers.values()].some(state => state.busy)) return true;
        if (container === undefined) {
            let order = 0;
            for (const [card, state] of this.containers) {
                const entry = state[direction].at(-1);
                if (entry?.order > order) {
                    order = entry.order;
                    container = card;
                }
            }
        }
        return this.updateContainer(container, null, direction);
    },

    resumeNavigation() {
        const request = this.pendingNavigation;
        if (!request || this.pendingBoard || this.treeRevision !== bookmarkRevision) return;
        this.pendingNavigation = null;
        this.updateContainer(...request);
    },

    updateContainer(container, requestedId, mode) {
        const state = this.containers.get(container);
        if (!state || state.busy) return false;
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
        if (this.treeRevision !== bookmarkRevision || this.pendingBoard) {
            if (this.reading || this.requestedRevision !== bookmarkRevision || this.pendingBoard) {
                this.pendingNavigation = [container, requestedId, mode];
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
        if (!folder) return false;
        BoardDrag.cancel();
        FolderActions.cancelSplit(container);
        if (container.contains(Tooltip.target)) Tooltip.hide();
        state.busy = true;
        const oldList = container.querySelector("ul");
        if (oldList.contains(Marquee.label)) Marquee.stop(true);
        const newList = this.createList();
        newList.querySelector(".indicator").style.top = oldList.querySelector(".indicator").style.top;
        for (const node of folder.children || []) newList.append(this.createEntry(node));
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
        const hasBack = mode !== "back" || back.length > 0;
        const changeBack = hadBack !== hasBack;
        const active = document.activeElement;
        const transferFocus = oldList.contains(active) || (!hasBack && active === backButton);
        if (transferFocus) heading.focus({preventScroll: true});
        oldList.inert = newList.inert = true;
        let incoming;
        if (outgoing.textContent !== title.trimStart() || changeBack) {
            incoming = document.createElement("span");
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
        const heightChange = targetHeight - previousHeight;
        const offset = mode === "back" ? container.clientWidth : -container.clientWidth;
        Object.assign(newList.style, {position: "absolute", left: `${-offset}px`, top: "0px", width: "100%"});
        animateLength(newList, "left", 0, 260);
        state.height = targetHeight;
        const below = [...this.containers].filter(([other, peer]) =>
            other.style.left === container.style.left && peer.top > state.top);
        if (heightChange > 0) {
            const bottom = Math.max(state.top + targetHeight, ...below.map(([, peer]) =>
                peer.top + peer.height + heightChange));
            if (bottom > this.element.offsetHeight) {
                this.setBoardHeight(bottom);
            }
        }
        let moved = 0;
        animateLength(container, "height", targetHeight, 260, undefined, progress => {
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
                if (transferFocus && document.activeElement === heading) {
                    const next = newList.querySelector(".bookmark-entry") ||
                        container.querySelector(".group-pin:not([hidden])") ||
                        (hasBack ? backButton : null);
                    next?.focus({preventScroll: true});
                }
            }
            // Each changing card contributes its own displacement to rows below in the same frame.
            const displacement = heightChange * progress;
            for (const [other, peer] of below) {
                peer.top += displacement - moved;
                other.style.top = `${peer.top}px`;
            }
            moved = displacement;
        });
        animateLength(oldList, "left", offset, 260, () => {
            oldList.remove();
            if (incoming) {
                outgoing.remove();
                incoming.style.removeProperty("opacity");
            }
            backButton.style.removeProperty("opacity");
            backButton.inert = false;
            this.setHeading(container, title, hasBack, name);
            newList.removeAttribute("style");
            container.style.height = `${targetHeight}px`;
            const history = mode === "back" ? forward : back;
            history.push({id: state.currentId, order: ++this.historyOrder});
            Object.assign(state, {currentId: folderId, back, forward, busy: false, actionList: null});
            if (this.pendingBoard) this.pendingBoard();
            if (this.resizePending !== null) this.layout();
            else this.fitHeight();
            this.resumeNavigation();
        });
        return true;
    },

    bindEvents() {
        const view = this.element.parentElement;
        view.addEventListener("scroll", () => this.positionActions(), {passive: true});
        this.element.addEventListener("mouseover", event => {
            const item = event.target.closest("li");
            if (!item || item.classList.contains("indicator") || item.contains(event.relatedTarget) ||
                item.closest(".choosing-split")) return;
            animateLength(item.parentElement.querySelector(".indicator"), "top", item.offsetTop, 180);
        });
        this.element.addEventListener("mousedown", event => {
            const entry = event.target.closest(".bookmark-entry");
            if (event.button !== 1 || (!entry && !event.target.closest(".group-control"))) return;
            event.preventDefault();
            if (entry?.matches("button")) {
                this.updateContainer(entry.closest(".cont"), entry.dataset.nodeId, "push");
            }
        });
        this.element.addEventListener("change", event => {
            if (event.target.matches(".split-choice")) FolderActions.change(event.target);
        });
        this.element.addEventListener("keydown", event => {
            if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
                event.shiftKey || !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
            const row = ".bookmark-entry:not([inert]), .split-choice:not(:disabled)";
            if (!event.target.matches(row)) return;
            const list = event.target.closest("ul:not([inert])");
            if (!list) return;
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                const rows = `ul:not([inert]) :is(${row})`;
                this.adjacentRow(event.target, rows, event.key === "ArrowLeft" ? -1 : 1)?.focus();
            } else {
                const items = [...list.querySelectorAll(row)];
                const step = event.key === "ArrowUp" ? -1 : 1;
                items[items.indexOf(event.target) + step]?.focus();
            }
            event.preventDefault();
        });
        for (const name of ["click", "auxclick"]) {
            this.element.addEventListener(name, event => {
                if (event.button !== (name === "click" ? 0 : 1)) return;
                const entry = event.target.closest(".bookmark-entry");
                const container = event.target.closest(".cont");
                const state = this.containers.get(container);
                if (!state) return;
                if (container.classList.contains("choosing-split")) {
                    if (event.target.closest(".confirm-split:not(:disabled)")) {
                        FolderActions.confirmSplit(container, linkDisposition(event));
                    } else if (event.target.closest('[data-action="split"]')) {
                        FolderActions.cancelSplit(container, true);
                    } else if (name === "click" && event.target.closest(".group_back:not([hidden])")) {
                        this.updateContainer(container, null, "back");
                    } else if (name === "click" && !event.target.matches(".split-choice")) {
                        event.target.closest("li")?.querySelector(".split-choice:not(:disabled)")?.click();
                    }
                    return;
                }
                if (entry) {
                    if (entry.matches("button")) {
                        event.preventDefault();
                        if (name === "click") this.updateContainer(container, entry.dataset.nodeId, "push");
                        else event.stopPropagation();
                    } else {
                        event.stopPropagation();
                        followLink(event, entry);
                    }
                    return;
                }
                const action = event.target.closest("[data-action]:not([hidden])");
                if (action) {
                    event.preventDefault();
                    FolderActions.run(container, state, action.dataset.action, linkDisposition(event));
                } else if (name === "click" && event.target.closest(".group_back:not([hidden])")) {
                    this.updateContainer(container, null, "back");
                } else if (name === "click" && event.target.closest(".group-pin:not([hidden])")) {
                    const pins = pinnedIds();
                    if (!pins.delete(state.rootId)) pins.add(state.rootId);
                    if (savePins(pins)) this.refreshPins();
                }
            });
        }
        let resizeTimer, revealFrame;
        window.addEventListener("resize", () => {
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
