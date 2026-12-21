import type { Parser } from '../plugins/types.js';
import { acbParser } from './acb/index.js';
import { sacombankParser } from './sacombank/index.js';

export const builtinParsers: readonly Parser[] = [sacombankParser, acbParser];
