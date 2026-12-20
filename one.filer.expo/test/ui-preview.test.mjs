import {strict as assert} from 'node:assert';
import test from 'node:test';
import {importBundled} from './helpers/bundle.mjs';

const PERSON_ID = '9a36efd3cf204316160000000000000000000000000000000000000000000001';

test('personDisplay parses patient folder hashes, strips inline brackets, and resolves person details', async () => {
    const mod = await importBundled('../../ios-ui/utils/personDisplay.ts');

    const parsed = mod.parsePersonFolderLabel(`p1 [${PERSON_ID}]`);
    assert.equal(parsed.displayName, 'p1');
    assert.equal(parsed.personId, PERSON_ID);
    assert.equal(parsed.productSuffix, undefined);

    const parsedWithProduct = mod.parsePersonFolderLabel(`Ada Lovelace [${PERSON_ID}] (Flexibel)`);
    assert.equal(parsedWithProduct.displayName, 'Ada Lovelace');
    assert.equal(parsedWithProduct.personId, PERSON_ID);
    assert.equal(parsedWithProduct.productSuffix, 'Flexibel');

    assert.equal(mod.formatDisplayName(`p1 [${PERSON_ID}]`), 'p1');
    assert.equal(mod.formatDisplayName('contacts', '/contacts'), 'Contacts');
    assert.equal(mod.stripPersonHashBrackets(`Patient p1 [${PERSON_ID}]`), 'Patient p1');
    assert.equal(mod.getInitials(`Ada Lovelace [${PERSON_ID}]`), 'AL');

    const resolved = mod.resolvePersonDetails({
        rawName: `p1 [${PERSON_ID}]`,
        surfaceType: 'HealthPatient',
        owner: {displayName: 'gecko', email: 'gecko@glue.one', personId: '11'.repeat(32)},
        ownIdentities: [{
            id: PERSON_ID,
            name: 'p1',
            email: 'p1@flexibel.one',
            isTrusted: true,
            isOwnIdentity: true,
            endpoints: 2,
            devices: [{
                instanceId: 'f73f1eca00000000000000000000000000000000000000000000000000000000',
                name: 'Instance f73f1eca',
                os: 'iOS',
                app: 'Flexibel',
                transports: [],
                services: [],
                isConnected: true
            }]
        }],
        peers: []
    });

    assert.ok(resolved);
    assert.equal(resolved.displayName, 'p1');
    assert.equal(resolved.email, 'p1@flexibel.one');
    assert.equal(resolved.relationship, 'This person');
    assert.equal(resolved.isConnected, true);
    assert.equal(resolved.connectedDeviceCount, 1);
    assert.equal(mod.formatPersonSummaryLine(resolved), 'p1@flexibel.one · 1 device connected');
    assert.equal(mod.formatDeviceFriendlyName(resolved.devices[0]), 'iOS · Flexibel');
});

test('parseRenderedHtmlDocument extracts header, all multi-card KPIs, embedded SVG charts, Q&A cards, and cleaned tables', async () => {
    const htmlMod = await importBundled('../../ios-ui/components/RenderedHtmlView.tsx', {
        'react-native': `
            export const ScrollView = () => null;
            export const Text = () => null;
            export const View = () => null;
        `,
        'react-native-svg': `export const SvgXml = () => null;`
    });

    const sampleHtml = `<!doctype html><html><head><title>Spasticity</title></head><body><main class="filer-page">
        <header class="filer-header">
            <p class="filer-eyebrow"><span>HealthObservationSeries</span></p>
            <h1>p1 [${PERSON_ID}]</h1>
            <p class="filer-subtitle">2 records · 2 verified certificates</p>
        </header>
        <section class="health-series">
            <div class="filer-kpi-grid">
                <div class="filer-kpi"><div class="filer-kpi-label">Latest Region</div><div class="filer-kpi-value">Arm (left)</div><div class="filer-kpi-meta">flexion</div></div>
                <div class="filer-kpi"><div class="filer-kpi-label">Records</div><div class="filer-kpi-value">2</div><div class="filer-kpi-meta">Spasticity</div></div>
                <div class="filer-kpi"><div class="filer-kpi-label">Verified</div><div class="filer-kpi-value">2 verified certificates</div></div>
            </div>
            <div class="filer-chart"><svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="10" height="10"/></svg></div>
            <div class="filer-table-wrap"><table class="filer-table">
                <thead><tr><th>Patient</th><th class="num">Pain</th></tr></thead>
                <tbody><tr><td>p1 [${PERSON_ID}]</td><td class="num">4/10</td></tr></tbody>
            </table></div>
            <article class="filer-qa-card">
                <div class="filer-qa-head"><span class="filer-qa-title">EQ-5D-3L</span><span class="filer-qa-meta">completed · 2026-12-19 10:00 UTC</span></div>
                <table><thead><tr><th>Item</th><th>Answer</th></tr></thead><tbody><tr><td>Mobility</td><td>No problems</td></tr></tbody></table>
            </article>
        </section>
    </main></body></html>`;

    const doc = htmlMod.parseRenderedHtmlDocument(sampleHtml);
    assert.equal(doc.eyebrow, 'Clinical Series');
    assert.equal(doc.title, 'p1');
    assert.equal(doc.subtitle, '2 records · 2 verified certificates');

    const kpiBlock = doc.blocks.find(b => b.kind === 'kpis');
    assert.ok(kpiBlock);
    assert.equal(kpiBlock.cards.length, 3);
    assert.equal(kpiBlock.cards[0].label, 'Latest Region');
    assert.equal(kpiBlock.cards[1].value, '2');
    assert.equal(kpiBlock.cards[2].label, 'Verified');

    const svgBlock = doc.blocks.find(b => b.kind === 'svg');
    assert.ok(svgBlock);
    assert.match(svgBlock.xml, /^<svg\b/);

    const tableBlock = doc.blocks.find(b => b.kind === 'table');
    assert.ok(tableBlock);
    assert.equal(tableBlock.headers[1].numeric, true);
    assert.equal(tableBlock.rows[0][0], 'p1');

    const qaBlock = doc.blocks.find(b => b.kind === 'qaCard');
    assert.ok(qaBlock);
    assert.equal(qaBlock.title, 'EQ-5D-3L');
    assert.equal(qaBlock.meta, 'completed · 2026-12-19 10:00 UTC');
    assert.equal(qaBlock.blocks[0].kind, 'table');
});
