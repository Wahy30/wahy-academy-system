/** @license LGPL-3.0-only — Odoo S.A. and contributors.
 * Adapted from Odoo Community 19, fc67ef99bcb976458629c24727af7bba8279d62b.
 * Wahy supplies list state, commands, and slots. Odoo embedded actions require its ORM.
 * See /licenses/odoo-control-panel.txt.
 */
import { Component, useState, onMounted, useRef, useEffect } from "@odoo/owl";
import { Breadcrumbs, Dropdown, DropdownItem, getActiveHotkey, useHotkey } from "./components";
const STICKY_CLASS = "o_mobile_sticky";

export class ControlPanel extends Component {
    static template = "web.ControlPanel";
    static components = { Dropdown, DropdownItem, Breadcrumbs };
    static props = { display: { type: Object, optional: true }, slots: { type: Object, optional: true } };
    setup() {
        this.config = useState(this.env.config);
        this.layout = useState(this.env.layout);
        this.breadcrumbs = this.config.breadcrumbs;
        this.root = useRef("root");
        this.onScrollThrottledBound = this.onScrollThrottled.bind(this);
        useHotkey(this.root, (event) => {
            const views = this.config.viewSwitcherEntries;
            if (views.length > 1 && event.altKey && event.shiftKey && event.code === "KeyV") {
                event.preventDefault();
                this.cycleThroughViews();
            }
        });
        useEffect((isSmall) => {
            if (!isSmall || this.display.adaptToScroll === false) return;
            const scrollingEl = this.getScrollingElement();
            this.scrollingElementResizeObserver?.observe(scrollingEl);
            const source = scrollingEl === document.scrollingElement ? document : scrollingEl;
            source.addEventListener("scroll", this.onScrollThrottledBound, { passive: true });
            const panel = this.getPanelElement();
            panel.style.top = "0px";
            this.initialScrollTop = scrollingEl.scrollTop;
            this.oldScrollTop = this.initialScrollTop;
            this.lastScrollTop = 0;
            this.scrollingElementHeight = scrollingEl.scrollHeight;
            return () => {
                this.scrollingElementResizeObserver?.unobserve(scrollingEl);
                source.removeEventListener("scroll", this.onScrollThrottledBound);
                panel.classList.remove(STICKY_CLASS);
                panel.style.removeProperty("top");
            };
        }, () => [this.layout.isSmall]);
        onMounted(() => {
            this.oldScrollTop = 0;
            this.lastScrollTop = 0;
            this.initialScrollTop = this.getScrollingElement().scrollTop;
        });
    }

    scrollingElementResizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver((entries) => {
        for (const entry of entries) {
            if (this.scrollingElementHeight !== entry.target.scrollHeight) {
                this.oldScrollTop +=
                    entry.target.scrollHeight - this.scrollingElementHeight;
                this.scrollingElementHeight = entry.target.scrollHeight;
            }
        }
    });

    getScrollingElement() {
        return document.scrollingElement ?? this.root.el.parentElement;
    }

    getPanelElement() {
        return this.root.el.closest(".wahy-odoo-panel") ?? this.root.el;
    }

    get display() {
        return {
            layoutActions: true,
            ...this.props.display,
        };
    }

    /**
     * Show or hide the control panel on the top screen.
     * The function is throttled to avoid refreshing the scroll position more
     * often than necessary.
     */
    onScrollThrottled() {
        if (this.isScrolling) {
            return;
        }
        this.isScrolling = true;
        window.requestAnimationFrame(() => (this.isScrolling = false));

        const panel = this.getPanelElement();
        const scrollTop = this.getScrollingElement().scrollTop;
        const delta = Math.round(scrollTop - this.oldScrollTop);

        if (scrollTop > this.initialScrollTop) {
            // Beneath initial position => sticky display
            panel.classList.add(STICKY_CLASS);
            if (delta <= 0) {
                // Going up | not moving
                this.lastScrollTop = Math.min(0, this.lastScrollTop - delta);
            } else {
                // Going down
                this.lastScrollTop = Math.max(
                    -panel.offsetHeight,
                    this.lastScrollTop - delta
                );
            }
            panel.style.top = `${this.lastScrollTop}px`;
        } else {
            // Above initial position => standard display
            panel.classList.remove(STICKY_CLASS);
            this.lastScrollTop = 0;
        }

        this.oldScrollTop = scrollTop;
    }

    /**
     * Allow to switch from the current view to another.
     * Called when a view is clicked in the view switcher
     * and reset mobile search state on switch view.
     *
     * @param {import("@web/views/view").ViewType} viewType
     */
    switchView(viewType) {
        this.env.switchView(viewType);
    }

    cycleThroughViews() {
        const currentViewType = this.env.config.viewType;
        const viewSwitcherEntries = this.env.config.viewSwitcherEntries;
        const currentIndex = viewSwitcherEntries.findIndex(
            (entry) => entry.type === currentViewType
        );
        const nextIndex = (currentIndex + 1) % viewSwitcherEntries.length;
        this.switchView(viewSwitcherEntries[nextIndex].type);
    }

    /**
     * @param {KeyboardEvent} ev
     */
    onMainButtonsKeydown(ev) {
        const hotkey = getActiveHotkey(ev);
        if (hotkey === "arrowdown" && this.env.focusView) {
            this.env.focusView();
            ev.preventDefault();
            ev.stopPropagation();
        }
    }
}
