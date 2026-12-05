export type OdooLayoutConfig = {
  title?: string;
  labels: { view: string };
  view: string;
  views: readonly { value: string; label: string }[];
};
export type OdooSlots = { actions: HTMLElement; search: HTMLElement; pager: HTMLElement };
export function mountControlPanel(element: HTMLElement, initial: OdooLayoutConfig, callbacks: {
  switchView: (value: string) => void;
  focusView: () => void;
}): { ready: Promise<OdooSlots>; update: (config: OdooLayoutConfig) => void; destroy: () => void };
