import { readFileSync } from 'node:fs';

/** Follow only local sections reachable from the route, excluding app-wide dependencies. */
export function readDetailsSource(name) {
    const root = new URL('../../src/pages/', import.meta.url);
    const seen = new Set();
    function visit(file) {
        if (seen.has(file.href)) return '';
        seen.add(file.href);
        const source = readFileSync(file, 'utf8').replace(/\r/g, '');
        const sections = [];
        for (const match of source.matchAll(/^(?:import|export) .*? from ['"](.+?)['"]/gm)) {
            const child = new URL(match[1], file);
            if (child.href.startsWith(root.href + 'details/') || child.href.startsWith(root.href + 'shared/')) sections.push(visit(child));
        }
        return [source, ...sections].join('\n');
    }
    return visit(new URL(name + '.js', root));
}
