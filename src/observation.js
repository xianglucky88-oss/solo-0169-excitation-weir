import { time } from './time.js';
import { channel } from './channel.js';
export function event(raw, size) { return { at: time(raw.at), type: channel(raw.type, size) }; }
