import test from 'node:test';
import assert from 'node:assert/strict';
import { hasIntegratedStarfish } from '../src/webos/StarfishAvailability.js';

test('ordinary builds lack the package marker; only explicit package enables Starfish', () => {
    const previous = globalThis.document;
    try {
        delete globalThis.document;
        assert.equal(hasIntegratedStarfish(), false);
        globalThis.document = { querySelector: () => null };
        assert.equal(hasIntegratedStarfish(), false);
        globalThis.document = { querySelector: () => ({ getAttribute: () => 'disabled' }) };
        assert.equal(hasIntegratedStarfish(), false);
        globalThis.document = { querySelector: () => ({ getAttribute: () => 'enabled' }) };
        assert.equal(hasIntegratedStarfish(), true);
    } finally {
        if (previous === undefined) delete globalThis.document;
        else globalThis.document = previous;
    }
});
