import { readFileSync } from 'node:fs';

/** Limit source contract checks to the Library sections that own the behavior. */
export function readLibrarySource(...names) {
    return names
        .map((name) => readFileSync(new URL(`../../src/pages/library/${name}.js`, import.meta.url), 'utf8'))
        .join('\n');
}
