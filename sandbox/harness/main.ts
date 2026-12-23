import { homedir } from 'node:os';
import { serve } from './agent.ts';

serve(process.stdin, process.stdout, { home: homedir() });
