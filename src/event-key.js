import { time } from './time.js';
import { channel } from './channel.js';

// 事件在整条日志中的稳定标识：时刻 + 通道。禁止并列时刻，因此键全局唯一。
export function eventKey(raw, size) {
  const at = time(raw.at);
  const type = channel(raw.type, size);
  return Object.freeze({ at, type });
}

export function keyString(key) { return `${key.at}#${key.type}`; }

export function compareKey(a, b) {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1;
  if (a.type !== b.type) return a.type < b.type ? -1 : 1;
  return 0;
}

export function sameKey(a, b) { return a.at === b.at && a.type === b.type; }
