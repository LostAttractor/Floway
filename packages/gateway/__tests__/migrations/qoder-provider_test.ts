import { DatabaseSync } from 'node:sqlite';

import { expect, test } from 'vitest';

import { migrationSqlByFilename } from '../repo/test-sqlite.ts';

test('adding Qoder preserves existing upstreams and their indexes', () => {
  using db = new DatabaseSync(':memory:');
  const rows = () => db.prepare('SELECT * FROM upstreams').all();
  const indexes = () => db.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'upstreams' ORDER BY name").all();
  let checked = false;
  for (const [name, sql] of migrationSqlByFilename) {
    if (name !== '0101_qoder_provider.sql') { db.exec(sql); continue; }
    db.exec(`INSERT INTO upstreams (id, provider, name, created_at, updated_at, config_json, state_json, models_cache_json, service_tier_policy, config_version, hue)
      VALUES ('example', 'chatgpt', 'Example', 'created', 'updated', '{}', '{"token":"fixture"}', '{"revision":2}', '{"enabled":false,"tiers":[]}', 7, 123)`);
    const before = rows();
    const beforeIndexes = indexes();
    db.exec(sql);
    expect(rows()).toEqual(before);
    expect(indexes()).toEqual(beforeIndexes);
    db.exec("UPDATE upstreams SET provider = 'qoder'");
    expect(() => db.exec("UPDATE upstreams SET provider = 'unknown'")).toThrow();
    checked = true;
    break;
  }
  expect(checked).toBe(true);
});
