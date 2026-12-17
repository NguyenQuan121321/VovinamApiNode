import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Guards against drift between the permission matrix seeded by prisma/seed.ts
 * and the baseline matrix inserted by migration 20261215000000_v20_auth_rbac
 * (needed because CI runs `prisma migrate deploy` on an empty DB without seeding).
 */
describe('V20-02 permission matrix migration parity', () => {
  it('inserts the exact same 29 modules and 245 permission cells as prisma/seed.ts', () => {
    const seedSource = readFileSync(join(process.cwd(), 'prisma/seed.ts'), 'utf8');
    const migrationSql = readFileSync(
      join(process.cwd(), 'prisma/migrations/20261215000000_v20_auth_rbac/migration.sql'),
      'utf8',
    );

    // Extract DEFAULT_MATRIX block from seed.ts and parse it without dynamic eval.
    const start = seedSource.indexOf('const DEFAULT_MATRIX');
    const end = seedSource.indexOf('};', start);
    expect(start).toBeGreaterThan(-1);
    const block = seedSource.slice(seedSource.indexOf('{', start), end + 1);
    const seedCells = new Set<string>();
    const moduleLineRegex = /^\s*'?([a-z-]+)'?\s*:\s*\{([^}]+)\}/gm;
    const roleCellRegex = /\b(ADMIN|MASTER|INSTRUCTOR|STUDENT|PARENT)\s*:\s*'([VCEDAP]+)'/g;
    for (const modMatch of block.matchAll(moduleLineRegex)) {
      const mod = modMatch[1];
      const cellsBody = modMatch[2] ?? '';
      for (const cellMatch of cellsBody.matchAll(roleCellRegex)) {
        const role = cellMatch[1];
        const actions = cellMatch[2] ?? '';
        for (const action of actions.split('')) {
          seedCells.add(`${mod}:${role}:${action}`);
        }
      }
    }

    const rowRegex = /\('([^']+)',\s*'([^']+)',\s*'([VCEDAP]+)'\)/g;
    const sqlCells = new Set<string>();
    for (const match of migrationSql.matchAll(rowRegex)) {
      const [, mod, role, actions] = match;
      for (const action of (actions ?? '').split('')) {
        sqlCells.add(`${mod}:${role}:${action}`);
      }
    }

    expect(sqlCells.size).toBe(245);
    expect([...sqlCells].sort()).toEqual([...seedCells].sort());
  });
});
