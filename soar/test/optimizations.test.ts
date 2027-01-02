import { describe, expect, it } from 'vitest';
import { OPTIMIZATION_KEYS, OPTIMIZATIONS, onOptimization, optimized, setOptimized, shaderOverrideKey, shaderOverrides } from '../src/optimizations';

describe('optimization switches', () => {
  it('start on unless marked off, and tell listeners about each change', () => {
    for (const key of OPTIMIZATION_KEYS) expect(optimized(key), key).toBe(!('off' in OPTIMIZATIONS[key]));
    const heard: string[] = [];
    const stop = onOptimization((key) => heard.push(key));
    setOptimized('cloudNoiseCache', false, false);
    setOptimized('cloudNoiseCache', false, false);
    expect(optimized('cloudNoiseCache')).toBe(false);
    setOptimized('cloudNoiseCache', true, false);
    stop();
    setOptimized('cloudNoiseCache', false, false);
    setOptimized('cloudNoiseCache', true, false);
    expect(heard).toEqual(['cloudNoiseCache', 'cloudNoiseCache']);
  });

  it('keys pipelines by the shader switches', () => {
    expect(shaderOverrides()).toEqual({ mossTable: 1 });
    expect(shaderOverrideKey()).toBe('1');
    setOptimized('mossTable', false, false);
    expect(shaderOverrides()).toEqual({ mossTable: 0 });
    expect(shaderOverrideKey()).toBe('0');
    setOptimized('mossTable', true, false);
    expect(shaderOverrideKey()).toBe('1');
  });
});
