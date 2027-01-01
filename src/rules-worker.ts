import { ruleShares, type RuleData, type RuleView } from './rules';
import type { BrushRule } from './types';

self.onmessage = ({ data }: MessageEvent<{ scene: RuleData; rules: BrushRule[]; camera?: RuleView }>) => {
  self.postMessage(ruleShares(data.scene, data.rules, data.camera));
};
