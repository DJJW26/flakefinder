import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('.', import.meta.url));
const coreLayers = ['application', 'engine', 'parsers', 'report', 'store', 'util'];
const deliveryLayers = new Set(['action', 'cli']);

it('keeps core modules independent of delivery and prevents CLI and Action cross-imports', () => {
  const violations: string[] = [];
  for (const layer of [...coreLayers, 'integrations', ...deliveryLayers]) {
    const directory = path.join(root, layer);
    for (const name of readdirSync(directory, { encoding: 'utf8', recursive: true }).sort()) {
      if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue;
      const file = path.join(directory, name);
      const source = readFileSync(file, 'utf8');
      const imports = source.matchAll(/\b(?:from\s+|import\s*\(?\s*)(['"`])(\.[^'"`\r\n]+)\1/g);
      for (const [, , specifier] of imports) {
        const target = path.resolve(path.dirname(file), specifier!);
        const targetLayer = path.relative(root, target).split(path.sep)[0]!;
        const crossesDeliveryBoundary = deliveryLayers.has(targetLayer) && targetLayer !== layer;
        const coreImportsIntegration = coreLayers.includes(layer) && targetLayer === 'integrations';
        if (crossesDeliveryBoundary || coreImportsIntegration) {
          violations.push(`${path.relative(root, file)} imports ${specifier}`);
        }
      }
    }
  }
  expect(violations).toEqual([]);
});
