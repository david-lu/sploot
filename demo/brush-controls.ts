export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
}

export const button = (label: string, onclick: () => void, className = 'small-button') =>
  el('button', { type: 'button', className, textContent: label, onclick });
