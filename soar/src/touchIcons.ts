// The keys also name the controls for VoiceOver and the pause screen.
// All paths use a 24-unit box, with round caps and joins.
const paths = {
  Jump: 'M12 18V3m-7 7 7-7 7 7M5 21h14',
  Leap: 'M12 21V10m-6 6 6-6 6 6M6 9l6-6 6 6',
  'Let go': 'M5 3h14M12 7v14m-7-7 7 7 7-7',
  'Jump off': 'M6 16 18 4M8 4h10v10M3 20h10',
  Glide: 'M12 19c-1-2-2-3-5-4l-2-3 4 1C5 11 3 9 2 5l7 2c2 .5 3 2 3 4 0-2 1-3.5 3-4l7-2c-1 4-3 6-7 8l4-1-2 3c-3 1-4 2-5 4Z',
  Brake: 'M2 11a10 9 0 0 1 20 0c-2.4-1.6-4.5-1.6-6.5 0-2.3-1.6-4.7-1.6-7 0C6.5 9.4 4.4 9.4 2 11ZM8.5 11c0-4 1.5-7 3.5-9 2 2 3.5 5 3.5 9M3 12l7 7m11-7-7 7M9 12l2 6m4-6-2 6M10 19h4v2h-4z',
  Board: 'M4 20h16M6 16h12M12 12V3m-4 4 4-4 4 4',
  Strike: 'M5 13V6a2 2 0 0 1 4 0v4-6a2 2 0 0 1 4 0v6-5a2 2 0 0 1 4 0v6-3a2 2 0 0 1 4 0v6c0 3-2 3.5-2 5v2H8v-2l-4-4c-1-1-1-3.2 1-3.2h7c.4 2-1 3.6-3.4 3.6 2 .3 3 1.2 3.4 2.6',
  Kick: 'M8 4 6 12l-3 5 3 2 5-5 3-3 4 1 3-3-3-1-6-1 1-3M4 5l1 1m14-2 1-1M16 15l3 2',
  Aim: 'M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0ZM12 1.5v5m0 11v5M1.5 12h5m11 0h5M12 12h.01',
  'Lower bow': 'M5 5l14 14M5 19 19 5',
  Shoot: 'M3 21 21 3m-6 0h6v6M3 6c4-1 8 0 11 4s5 7 4 11L5 19 3 6Z',
  Sprint: 'm10 5 7 7-7 7m6-14 6 7-6 7M3 8h4m-6 4h9m-7 4h4',
  Tuck: 'm5 10 7 7 7-7M5 16l7 6 7-6M8 3v4m4-6v9m4-7v4',
  Fast: 'm4 5 7 7-7 7m9-14 7 7-7 7',
  Crouch: 'M17 5a2.2 2.2 0 1 1-4.4 0A2.2 2.2 0 0 1 17 5ZM4 11l3-4 5 1.5 3 4H20M12 8.5 7.5 14H15l1.5 7M8 14l3 6H4',
  Slide: 'M8 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM2 16l4-6 5 7h10l1-2M11 17l4-5 4 4M7 11h5M2 20h6m3 0h6',
  Stand: 'M14.5 4.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM5 9h14m-7 0v5m-4 7 4-7 4 7',
  'Fine pitch': 'm8 6 4-4 4 4M8 18l4 4 4-4M2 12h6m8 0h6M14.5 12a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z',
  'Call walrus': 'M3 14C2 8 6 3 12 3s10 5 9 11M8 9h.1m7.8 0h.1M10 12h4l-2 2zM4 13c1 3 5 3 8 1 3 2 7 2 8-1M6 15l-1 6c2 0 4-3 4-5m9-1 1 6c-2 0-4-3-4-5',
  Up: 'm5 11 7-7 7 7m-14 8 7-7 7 7',
  Down: 'm5 5 7 7 7-7M5 13l7 7 7-7',
  'Open crate': 'M3 7l9-5 9 5v10l-9 5-9-5zm0 0 9 5 9-5m-9 5v10M7.5 4.5l9 5V13',
  Respawn: 'M3 4v6h6M3.5 10a9 9 0 1 1 1 7',
  Look: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  Altitude: 'm2 19 8-15 5 9 3-5 5 11ZM7 10l3 2 3-2',
  Airspeed: 'M3 8h10a3 3 0 1 0-3-3M2 12h17a3 3 0 1 0-3-3M5 16h9a3 3 0 1 1-3 3',
  Health: 'M12 21C9 18 2 14 2 8a5.5 5.5 0 0 1 10-3 5.5 5.5 0 0 1 10 3c0 6-7 10-10 13Z',
  Stamina: 'M14 2 4 14h7l-1 8 10-13h-7Z',
};

export type TouchIcon = keyof typeof paths;

export function icon(name: TouchIcon) {
  return `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[name]}"/></svg>`;
}

export function showIcon(button: HTMLButtonElement, name: TouchIcon) {
  if (button.ariaLabel === name) return;
  button.ariaLabel = button.title = name;
  button.innerHTML = icon(name);
}
