// Rapier uses the high 16 bits for membership and the low 16 for accepted groups.
// Both colliders must accept the other for contact, including during a fast sweep.
const groups = (member: number, accepts: number) => ((member << 16) | accepts) >>> 0;
const BODY = 1, ARMOR = 2, DROPPED = 4, ROOF_PROP = 8, BUILDING = 16;
const WHALE = 32;
const SCENERY = ROOF_PROP | BUILDING | WHALE, ALL = 0xffff;

export const COLLISION = {
  body: groups(BODY, BODY | SCENERY),
  // Plates overlap the limbs beneath them. A dropped item starts inside the hands.
  armor: groups(ARMOR, SCENERY),
  dropped: groups(DROPPED, DROPPED | SCENERY),
  roofProp: groups(ROOF_PROP, ALL),
  building: groups(BUILDING, ALL),
  whale: groups(WHALE, ALL),
  // Crew placement needs the bare slab even when equipment is already loaded.
  buildingsOnly: groups(ALL, BUILDING),
  roofPropsOnly: groups(ALL, ROOF_PROP),
};
