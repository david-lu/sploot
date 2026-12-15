/** Standing heights in metres, shared by the characters, collisions and markers. */
import { HERO_HEIGHT } from '../../monet/src/locomotion';
export { HERO_HEIGHT, CROUCH_DROP } from '../../monet/src/locomotion';
export const GUNNER_HEIGHT = HERO_HEIGHT * 1.33;
/** The original props and body measurements were authored for a 1.85 m soldier. */
export const GUNNER_BASE_HEIGHT = 1.85;
export const GUNNER_SCALE = GUNNER_HEIGHT / GUNNER_BASE_HEIGHT;
