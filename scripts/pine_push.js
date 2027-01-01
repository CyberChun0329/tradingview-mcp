#!/usr/bin/env node
// Push the local draft through the same verified path as the MCP tools.
import { readFileSync } from 'node:fs';
import { disconnect } from '../src/connection.js';
import { setSource, compile } from '../src/core/pine.js';

try {
  const source = readFileSync(new URL('./current.pine', import.meta.url), 'utf8');
  if (!source.trim()) throw new Error('The local draft is empty.');
  const readback = await setSource({ source, draft_only: true });
  const result = readback.success
    ? await compile({ expected_source_sha256: readback.source_sha256 })
    : readback;
  console.log(JSON.stringify(result, null, 2));
  if (!result.success) process.exitCode = 1;
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await disconnect();
}
