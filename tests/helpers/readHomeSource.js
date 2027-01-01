import { readFileSync } from 'node:fs';

/** Read only the Home sections responsible for the contract under test. */
export function readHomeSource(...sections) {
    return sections
        .map((name) => readFileSync(new URL(`../../src/pages/home/${name}.js`, import.meta.url), 'utf8'))
        .join('\n');
}
