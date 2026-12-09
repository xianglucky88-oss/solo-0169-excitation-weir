import { proposal } from './proposal.js';
import { jump } from './jump.js';
import { windowEnd } from './window.js';
import { requireState } from './state.js';
export function simulate(model, state, end, random, { maxEvents = 1000, maxProposals = 10000 } = {}) {
  requireState(model, state);
  windowEnd(state.time, end);
  if (![maxEvents, maxProposals].every(x => Number.isSafeInteger(x) && x > 0)) throw new RangeError('invalid simulation budget');
  const events = [];
  if (state.time === end) return { status: 'horizon', events, state, attempts: 0 };
  for (let attempts = 1; attempts <= maxProposals; attempts++) {
    const candidate = proposal(model, state, end, random);
    state = candidate.state;
    if (candidate.status === 'horizon' || candidate.status === 'absorbed') return { ...candidate, events, attempts };
    if (candidate.event) {
      events.push(candidate.event);
      state = jump(model, state, candidate.event.type);
      if (events.length === maxEvents) return { status: 'event-budget', events, state, attempts };
    }
  }
  return { status: 'proposal-budget', events, state, attempts: maxProposals };
}
