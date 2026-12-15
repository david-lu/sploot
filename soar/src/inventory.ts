export const ITEMS = {
  metalScraps: { name: 'Metal Scraps', category: 'Crafting material' },
} as const;

export type ItemId = keyof typeof ITEMS;

/** One stack per item. Only occupied stacks appear in the inventory. */
export class Inventory {
  private readonly stacks = new Map<ItemId, number>();

  entries() { return this.stacks.entries(); }

  count(item: ItemId) { return this.stacks.get(item) ?? 0; }

  add(item: ItemId, quantity = 1) {
    const total = this.count(item) + quantity;
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || !Number.isSafeInteger(total)) {
      throw new RangeError('Invalid item quantity');
    }
    this.stacks.set(item, total);
  }

  /** Leave the stack untouched if there aren't enough items. */
  remove(item: ItemId, quantity = 1) {
    if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new RangeError('Invalid item quantity');
    const remaining = this.count(item) - quantity;
    if (remaining < 0) return false;
    if (remaining === 0) this.stacks.delete(item);
    else this.stacks.set(item, remaining);
    return true;
  }
}
