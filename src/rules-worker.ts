import { ruleShares, type RuleData } from './rules';
import type { BrushRule } from './types';

self.onmessage = ({ data }: MessageEvent<{ scene: RuleData; rules: BrushRule[] }>) => {
  self.postMessage(ruleShares(data.scene, data.rules));
};
