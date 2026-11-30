import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import { fileURLToPath } from 'node:url';

/**
 * ============================================================================
 * Rounded Corners Setting - Stylesheet Ownership Test
 * ============================================================================
 * The "Rounded Corners" display setting works by toggling the
 * data-rounded-corners attribute on <html>. base.css owns the global
 * --jf-border-radius / --jf-border-radius-lg values for both states.
 *
 * Lazily loaded page chunks (e.g. details.css, prewarmed a few seconds after
 * Home settles) are injected after base.css. If one of them redeclares these
 * variables on :root, it wins the cascade over base.css's :root defaults and
 * silently brings rounded corners back while the setting is off.
 * ============================================================================
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const stylesDir = path.resolve(__dirname, '..', 'src', 'styles');
const RADIUS_VAR_RE = /^--jf-border-radius(-lg)?$/;

function collectCssFiles(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...collectCssFiles(full));
        else if (entry.name.endsWith('.css')) out.push(full);
    }
    return out;
}

/** True when a selector targets the document root (:root / html), ignoring attribute qualifiers. */
function targetsDocumentRoot(selector) {
    const bare = selector.replace(/\[[^\]]*\]/g, '').trim();
    return bare === ':root' || bare === 'html' || bare === '';
}

test('Rounded corners: only base.css sets the global border-radius variables', () => {
    const offenders = [];
    for (const file of collectCssFiles(stylesDir)) {
        if (path.basename(file) === 'base.css' && path.dirname(file) === stylesDir) continue;
        const root = postcss.parse(fs.readFileSync(file, 'utf8'), { from: file });
        root.walkDecls(RADIUS_VAR_RE, (decl) => {
            const rule = decl.parent;
            if (!rule || rule.type !== 'rule') return;
            if (rule.selectors.some(targetsDocumentRoot)) {
                offenders.push(`${path.relative(stylesDir, file)}: ${rule.selector} { ${decl.prop} }`);
            }
        });
    }
    assert.deepEqual(offenders, [], 'Global radius variables must not be redeclared outside base.css');
});

test('Rounded corners: base.css keeps square defaults and the setting-controlled override', () => {
    const root = postcss.parse(fs.readFileSync(path.join(stylesDir, 'base.css'), 'utf8'));
    const values = { off: {}, on: {} };
    root.walkDecls(RADIUS_VAR_RE, (decl) => {
        const selector = decl.parent.selector;
        if (selector === ':root') values.off[decl.prop] = decl.value;
        if (selector === 'html[data-rounded-corners="true"]') values.on[decl.prop] = decl.value;
    });
    assert.deepEqual(values.off, { '--jf-border-radius': '4px', '--jf-border-radius-lg': '4px' });
    assert.deepEqual(values.on, { '--jf-border-radius': '12px', '--jf-border-radius-lg': '16px' });
});
