import { App, Component, reactive, useRef } from '@odoo/owl';
import { ControlPanel } from './control_panel';
import controlPanelTemplates from './control_panel.xml';
import hostTemplates from './components.xml';

class Host extends Component {
    static template = 'wahy.ControlPanelHost';
    static components = { ControlPanel };

    setup() {
        this.actions = useRef('actions');
        this.search = useRef('search');
        this.pager = useRef('pager');
    }
}

export function mountControlPanel(element, initial, callbacks) {
    const media = window.matchMedia?.('(max-width: 767px)');
    const layout = reactive({ isSmall: media?.matches ?? false });
    const config = reactive({ breadcrumbs: [], viewType: '', viewSwitcherEntries: [] });
    const icons = { auto: 'wahy-view-auto', table: 'wahy-view-list', rows: 'wahy-view-list', cards: 'wahy-view-cards' };

    function update({ title, view, views }) {
        config.breadcrumbs.splice(0, config.breadcrumbs.length, ...(title ? [title] : []));
        config.noBreadcrumbs = !title;
        config.viewType = view;
        config.viewSwitcherEntries = views.map(option => ({
            type: option.value,
            name: option.label,
            active: option.value === view,
            icon: icons[option.value] ?? 'wahy-view-list',
        }));
    }

    function resize(event) {
        layout.isSmall = event.matches;
    }

    update(initial);
    media?.addEventListener('change', resize);
    const app = new App(Host, {
        env: { config, layout, labels: initial.labels, switchView: callbacks.switchView, focusView: callbacks.focusView },
        templates: { ...controlPanelTemplates, ...hostTemplates },
    });
    const ready = app.mount(element).then(host => ({
        actions: host.actions.el,
        search: host.search.el,
        pager: host.pager.el,
    }));

    return {
        ready,
        update,
        destroy() {
            media?.removeEventListener('change', resize);
            app.destroy();
        },
    };
}
