import { Component, useEffect } from '@odoo/owl';

export class Breadcrumbs extends Component {
    static template = 'wahy.ControlPanelBreadcrumbs';
    static props = ['breadcrumbs', 'slots?'];
}

export class Dropdown extends Component {
    static template = 'wahy.ControlPanelDropdown';
    static props = ['menuClass?', 'slots?'];
}

export class DropdownItem extends Component {
    static template = 'wahy.ControlPanelDropdownItem';
    static props = ['class?', 'onSelected', 'slots?'];

    select(event) {
        this.props.onSelected();
        event.currentTarget.closest('details')?.removeAttribute('open');
    }
}

export function getActiveHotkey(event) {
    return event.key.toLowerCase();
}

export function useHotkey(root, callback) {
    useEffect((element) => {
        element.addEventListener('keydown', callback);
        return () => element.removeEventListener('keydown', callback);
    }, () => [root.el]);
}
