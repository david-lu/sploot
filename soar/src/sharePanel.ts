import { hasShortcutModifier } from './input';
import { keepQuality } from './quality';
import { closePopup, togglePopup } from '../../demo/popup';
import { el, type Panel } from './panel';
import {
  MAX_SETTINGS_BYTES, openSettingsCode, openSettingsFile, settingsCode, settingsFile, type InRange, type Options,
} from './share';

export function sharePanel(panel: Panel, options: Options, inRange: InRange, refresh: () => void,
  viewLink: () => URL, copyHere: () => void, banner: (message: string) => void) {
  const menu = el('div', { className: 'share-menu', id: 'share-menu', role: 'dialog', ariaLabel: 'Share settings' });
  const share = el('button', {
    className: 'share-toggle', type: 'button', ariaHasPopup: 'dialog', ariaExpanded: 'false',
  }, 'Share');
  share.setAttribute('aria-controls', menu.id);
  const manual = el('input', { readOnly: true, hidden: true, ariaLabel: 'Settings link' });
  const status = el('p', { role: 'status', className: 'tip' });
  const clearMessage = () => {
    manual.hidden = true;
    status.textContent = '';
  };
  function toggleShare() {
    clearMessage();
    return togglePopup(share, menu, { className: 'soar-share', width: 300 });
  }
  panel.header.querySelector('#collapse')!.before(share);
  const preview = el('div', { className: 'share-preview', hidden: true });
  panel.header.after(preview);

  panel.tip(menu, 'The link stores the full look for both directions. No upload needed.');
  const personal = panel.toggle(menu, {
    label: 'Include personal settings', value: true, set: clearMessage,
    tip: 'Include flight and camera controls, readouts, rendering quality, resolution and sound in links and files.',
  });
  const here = panel.toggle(menu, {
    label: 'Include current view in link', value: false, set: clearMessage,
    tip: 'Start at this position with the same movement and camera angle.',
  });
  async function copySettings() {
    clearMessage();
    // Settings links include the editor so recipients can Keep or Revert the preview.
    const url = here.checked ? viewLink() : new URL(location.pathname + '?debug=1', location.origin);
    try {
      url.hash = 'settings=' + await settingsCode(options, personal.checked);
    } catch {
      status.textContent = 'Couldn’t create a link. Try exporting a file.';
      return;
    }
    try {
      await navigator.clipboard.writeText(url.href);
      status.textContent = 'Settings link copied.';
    } catch {
      manual.value = url.href;
      manual.hidden = false;
      manual.focus();
      manual.select();
      status.textContent = 'Copy the selected link.';
    }
  }
  panel.button(menu, {
    label: 'Copy settings link', tip: 'Anyone who opens the link can preview these settings.',
    click: () => void copySettings(),
  }).classList.add('primary');
  menu.append(manual, status);
  const files = el('div', { className: 'share-actions' });
  const input = el('input', { type: 'file', accept: '.json,application/json', hidden: true });
  menu.append(files, input);
  panel.button(files, {
    label: 'Export JSON', tip: 'Save these settings as a file.', click: () => {
      const blob = new Blob([settingsFile(options, personal.checked)], { type: 'application/json' });
      const a = el('a', { href: URL.createObjectURL(blob), download: 'soar-settings.json' });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    },
  });
  panel.button(files, { label: 'Import JSON', tip: 'Preview settings from a Soar file.', click: () => input.click() });
  const position = panel.button(menu, {
    label: 'Copy link to here', tip: 'Copy just the current position and camera view.',
    click: () => { clearMessage(); copyHere(); },
  });

  share.onclick = () => { if (toggleShare()) personal.focus(); };
  menu.addEventListener('keyup', e => e.stopPropagation());
  menu.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Tab' && !hasShortcutModifier(e) && e.target === (e.shiftKey ? personal : position)) {
      e.preventDefault();
      closePopup();
      share.focus();
    }
  });

  // Hold all edits in memory until Keep, including edits made during the preview.
  let previous: Options | undefined;
  const note = el('p', { role: 'status' });
  const actions = el('div', { className: 'share-actions' });
  preview.append(note, actions);
  function finish(keep: boolean) {
    if (!keep) Object.assign(options, previous);
    previous = undefined;
    preview.hidden = true;
    refresh();
    banner(keep ? 'Settings kept' : 'Previous settings restored');
  }
  panel.button(actions, { label: 'Keep', tip: 'Save the preview and any edits on this device.', click: () => finish(true) }).classList.add('primary');
  panel.button(actions, { label: 'Revert', tip: 'Discard the preview and restore your settings.', click: () => finish(false) });
  function show(next: ReturnType<typeof openSettingsFile>) {
    if (document.documentElement.classList.contains('panel-collapsed')) panel.header.querySelector<HTMLButtonElement>('#collapse')!.click();
    if (!next) {
      if (!panel.header.isConnected) return;
      if (menu.isConnected) clearMessage();
      else toggleShare();
      status.textContent = 'Couldn’t read these settings. Check the link or file.';
      return;
    }
    if (menu.isConnected) closePopup();
    if (previous) Object.assign(options, structuredClone(previous));
    else previous = structuredClone(options);
    next.awayHaze.customHaze = options.awayHaze.customHaze;
    Object.assign(options, next, 'sound' in next ? {} : keepQuality(options));
    note.textContent = 'sound' in next ? 'Previewing look and personal settings' : 'Previewing shared look';
    preview.hidden = false;
    refresh();
  }
  input.onchange = async () => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const text = file.size <= MAX_SETTINGS_BYTES ? await file.text().catch(() => '') : '';
    show(openSettingsFile(text, inRange));
  };
  async function openLink() {
    const url = new URL(location.href);
    if (!url.hash.startsWith('#settings=')) return;
    const code = url.hash.slice('#settings='.length);
    url.hash = '';
    history.replaceState(history.state, '', url);
    show(await openSettingsCode(code, inRange));
  }
  window.addEventListener('hashchange', openLink);
  return { openLink, get previewing() { return !!previous; } };
}
