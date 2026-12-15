import { describe, expect, it } from 'vitest';
import { Inventory } from '../src/inventory';

describe('inventory', () => {
  it('stacks items, refuses to overdraw and drops the empty stack', () => {
    const bag = new Inventory();
    expect([...bag.entries()]).toEqual([]);
    expect(bag.remove('metalScraps')).toBe(false);
    bag.add('metalScraps', 3);
    bag.add('metalScraps');
    expect([...bag.entries()]).toEqual([['metalScraps', 4]]);
    expect(bag.remove('metalScraps', 5)).toBe(false);
    expect(bag.count('metalScraps')).toBe(4);
    expect(bag.remove('metalScraps', 3)).toBe(true);
    expect(bag.count('metalScraps')).toBe(1);
    expect(bag.remove('metalScraps')).toBe(true);
    expect([...bag.entries()]).toEqual([]);
  });

  it.each([0, -1, 0.5, NaN, Infinity])('rejects an invalid quantity of %s without changing the stack', quantity => {
    const bag = new Inventory();
    bag.add('metalScraps');
    expect(() => bag.add('metalScraps', quantity)).toThrow(RangeError);
    expect(() => bag.remove('metalScraps', quantity)).toThrow(RangeError);
    expect(bag.count('metalScraps')).toBe(1);
  });

  it('rejects a stack too large to count exactly', () => {
    const bag = new Inventory();
    bag.add('metalScraps', Number.MAX_SAFE_INTEGER);
    expect(() => bag.add('metalScraps')).toThrow(RangeError);
    expect(bag.count('metalScraps')).toBe(Number.MAX_SAFE_INTEGER);
  });
});
