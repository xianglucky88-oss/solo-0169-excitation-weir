import { writeFileSync, readFileSync } from 'node:fs';
import { serializeWindowRecord, parseWindowRecord } from './windowed.js';

// JSON file storage for cross-process window checkpoints. A window process
// loads the previous window's record with loadWindowRecord(), runs exactly one
// window via runWindow(), and writes the returned next record with
// saveWindowRecord().
export function saveWindowRecord(path, record) {
  writeFileSync(path, `${serializeWindowRecord(record)}\n`, 'utf8');
  return path;
}

export function loadWindowRecord(path) {
  return parseWindowRecord(readFileSync(path, 'utf8'));
}

export function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  return path;
}

export function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}
