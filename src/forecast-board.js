import { initial } from './state.js';
import { jointLogScore, buildAsOfCursor, parseMixedLog } from './mixed-score.js';
import { forecastArrivalRecord } from './record-forecast.js';
import { normalizePlan } from './collection-plan.js';

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

const TYPED_KEYS = ['events', 'arrivals', 'eventRecords', 'quotaReports', 'quotas', 'countReports', 'counts', 'closedCounts', 'closures'];

// Operational board: ingests the raw record stream in receipt order, answers
// as-of arrival-record probability queries, and keeps every published forecast
// as an immutable, retrievable snapshot of the information state at its time.
export class ForecastBoard {
  constructor(model, initialState, log = {}, options = {}) {
    this.model = model;
    this.initialState = initialState ?? initial(model, log.start ?? 0);
    this.options = options;
    this.plan = options.plan ?? (log && log.plan) ?? normalizePlan(model, log ?? {});
    this.rawRecords = [];
    this.publications = new Map();
    this.publicationOrder = [];
    this.seq = 0;
    this.watermark = options.watermark ?? null;
    this._ingestLog(log, true);
  }

  _ingestLog(log, initialBuild = false) {
    if (log == null) return;
    if (Array.isArray(log)) {
      this.rawRecords.push(...log);
      return;
    }
    if (typeof log !== 'object') throw new RangeError('invalid board log');
    if (Array.isArray(log.records)) this.rawRecords.push(...log.records);
    for (const key of TYPED_KEYS) {
      if (Array.isArray(log[key])) this.rawRecords.push(...log[key]);
    }
    if (initialBuild && log.plan && !this.options.plan) this.plan = normalizePlan(this.model, log.plan);
    if (this.watermark == null && (log.end != null || log.at != null)) {
      // Watermark is derived from record receipt times on demand.
    }
  }

  // Add a batch of raw records (a unified array, a record list, or a typed
  // log fragment).  Returns the board for chaining.
  ingest(chunk) {
    this._ingestLog(chunk);
    return this;
  }

  receive(record) {
    this.rawRecords.push(record);
    return this;
  }

  currentLog() {
    return { records: this.rawRecords, plan: this.plan };
  }

  receiptWatermark() {
    if (this.watermark != null) return this.watermark;
    const parsed = parseMixedLog(this.currentLog());
    let w = this.initialState.time;
    for (const e of parsed.events) w = Math.max(w, e.receivedAt ?? e.at);
    for (const q of parsed.quotas) w = Math.max(w, q.at);
    for (const c of parsed.counts) w = Math.max(w, c.at);
    return w;
  }

  asOf(timestamp) {
    this.watermark = timestamp;
    return this;
  }

  cursorAt(asOf = this.receiptWatermark()) {
    return buildAsOfCursor(this.model, this.initialState, this.currentLog(), asOf, { plan: this.plan, ...this.options });
  }

  // Fresh query against the information received at `query.asOf` (default:
  // the board watermark).  Does not publish anything.
  query(query = {}) {
    const asOf = query.asOf ?? query.at ?? this.watermark ?? this.receiptWatermark();
    const cursor = this.cursorAt(asOf);
    const q = { ...query, asOf, start: query.start ?? query.from ?? asOf, end: query.end ?? query.to };
    return forecastArrivalRecord(this.model, cursor, q, this.options.forecast ?? this.options);
  }

  // Short aliases for operator-style callers.
  forecast(query) { return this.query(query); }
  predict(query) { return this.query(query); }
  queryForecast(query) { return this.query(query); }
  addRecord(record) { return this.receive(record); }
  addRecords(chunk) { return this.ingest(chunk); }
  getForecast(id) { return this.getPublication(id); }

  // Compute and store an immutable forecast publication.
  publish(query = {}) {
    const asOf = query.asOf ?? query.at ?? this.watermark ?? this.receiptWatermark();
    const q = { ...query, asOf, start: query.start ?? query.from ?? asOf, end: query.end ?? query.to };
    const result = this.query(q);
    this.seq += 1;
    const id = query.id ?? `forecast-${String(this.seq).padStart(4, '0')}`;
    if (this.publications.has(id)) throw new RangeError(`duplicate forecast id: ${id}`);
    const publication = deepFreeze({
      id,
      seq: this.seq,
      publishedAt: asOf,
      query: { asOf: q.asOf, start: q.start, end: q.end },
      result,
      createdAt: this.seq,
    });
    this.publications.set(id, publication);
    this.publicationOrder.push(id);
    return publication;
  }

  getPublication(id) {
    const pub = this.publications.get(id);
    if (!pub) throw new RangeError(`unknown forecast publication: ${id}`);
    return pub;
  }

  listPublications() {
    return this.publicationOrder.map(id => this.publications.get(id));
  }

  // Joint log score of every raw record currently held (complete bundle).
  score(options = {}) {
    return jointLogScore(this.model, this.initialState, this.currentLog(), { plan: this.plan, ...this.options, ...options });
  }

  handoff(asOf = this.watermark ?? this.receiptWatermark()) {
    return this.cursorAt(asOf);
  }
}

// One-shot board factory.
export function createForecastBoard(model, initialState, log, options) {
  return new ForecastBoard(model, initialState, log, options);
}

export const MixedLogBoard = ForecastBoard;
export const createMixedBoard = createForecastBoard;
export const createPredictionBoard = createForecastBoard;
export const createForecastRegistry = createForecastBoard;

// Session-style facade with short verb aliases for operators and node agents.
export function createMixedSession(model, initialState, log, options) {
  const board = createForecastBoard(model, initialState, log, options);
  board.addRecord = record => board.receive(record);
  board.addRecords = chunk => board.ingest(chunk);
  board.forecast = query => board.query(query);
  board.predict = query => board.query(query);
  board.publishForecast = query => board.publish(query);
  board.getForecast = id => board.getPublication(id);
  board.published = () => board.listPublications();
  board.jointScore = options2 => board.score(options2);
  return board;
}

// One-shot forecast from a complete log and an explicit as-of information time.
export function forecastMixedLog(model, initialState, log, query = {}, options = {}) {
  let qInput = query;
  if (typeof query === 'number') {
    qInput = { asOf: initialState.time, start: initialState.time, end: query };
  }
  const asOf = qInput.asOf ?? qInput.at ?? qInput.start ?? qInput.from ?? initialState.time;
  const cursor = buildAsOfCursor(model, initialState, log, asOf, options);
  const q = { ...qInput, asOf, start: qInput.start ?? qInput.from ?? asOf, end: qInput.end ?? qInput.to };
  return forecastArrivalRecord(model, cursor, q, options.forecast ?? options);
}

export function publishMixedForecast(board, query) {
  return board.publish(query);
}

export const publishForecast = publishMixedForecast;

export function getPublishedForecast(board, id) {
  return board.getPublication(id);
}

export const getForecast = getPublishedForecast;

// Functional as-of query over a complete log.
export const queryArrivalProbability = forecastMixedLog;
