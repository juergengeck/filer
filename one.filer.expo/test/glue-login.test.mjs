import {strict as assert} from 'node:assert';
import test from 'node:test';
import {importBundled} from './helpers/bundle.mjs';

const canonical = {
    identity: 'gecko@glue.one',
    personId: 'ab'.repeat(32),
    instanceId: 'cd'.repeat(32),
    email: 'gecko@glue.one',
    instanceName: 'filer-expo-12345678-1234-4123-8123-1234567890ab',
    secret: '98'.repeat(32)
};

async function loadGlueLogin(storeValues = new Map()) {
    globalThis.__filerGlueTest = {
        values: storeValues,
        randomCalls: 0,
        browserCalls: 0,
        writes: []
    };
    return importBundled('../../ios-ui/services/glue-login.ts', {
        'expo-crypto': `
            export function getRandomBytes() {
                globalThis.__filerGlueTest.randomCalls += 1;
                throw new Error('Offline restore cannot mint a secret');
            }
        `,
        'expo-web-browser': `
            export async function openAuthSessionAsync() {
                globalThis.__filerGlueTest.browserCalls += 1;
                throw new Error('Offline restore cannot open Glue');
            }
            export function dismissAuthSession() {}
        `,
        'expo-secure-store': `
            export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 'device-only';
            export async function getItemAsync(key) {
                return globalThis.__filerGlueTest.values.get(key) ?? null;
            }
            export async function setItemAsync(key, value) {
                globalThis.__filerGlueTest.writes.push([key, value]);
                globalThis.__filerGlueTest.values.set(key, value);
            }
            export async function deleteItemAsync(key) {
                globalThis.__filerGlueTest.values.delete(key);
            }
        `
    });
}

test('Filer canonical Glue session restores offline across restart', async t => {
    t.after(() => {
        delete globalThis.__filerGlueTest;
    });
    const values = new Map();
    const first = await loadGlueLogin(values);
    await first.rememberGlueSession(canonical);

    const restarted = await loadGlueLogin(values);
    const logins = [];
    const restored = await restarted.restoreGlueSession(async creds => {
        logins.push(creds);
    });
    assert.deepEqual(restored, canonical);
    assert.deepEqual(logins, [canonical]);
    assert.equal(globalThis.__filerGlueTest.randomCalls, 0);
    assert.equal(globalThis.__filerGlueTest.browserCalls, 0);
});

test('clearGlueSession disables auto-restore while keeping enrolled credentials for re-login', async t => {
    t.after(() => {
        delete globalThis.__filerGlueTest;
    });
    const values = new Map();
    const session = await loadGlueLogin(values);
    await session.rememberGlueSession(canonical);
    await session.clearGlueSession();

    const restarted = await loadGlueLogin(values);
    let called = false;
    assert.equal(await restarted.restoreGlueSession(async () => {called = true;}), null);
    assert.equal(called, false);
    assert.deepEqual(await restarted.findEnrolledGlueAccount('gecko'), canonical);
});

test('forgetGlueSubject clears stale credentials after reinstall', async t => {
    t.after(() => {
        delete globalThis.__filerGlueTest;
    });
    const values = new Map();
    const session = await loadGlueLogin(values);
    await session.rememberGlueSession(canonical);
    await session.forgetGlueSubject(canonical.personId);
    assert.equal(await session.restoreGlueSession(async () => {}), null);
    assert.equal(await session.findEnrolledGlueAccount('gecko'), null);
});

test('prepared login continuation is invalidated when logout runs during login', async t => {
    t.after(() => {
        delete globalThis.__filerGlueTest;
    });
    const values = new Map();
    const session = await loadGlueLogin(values);
    const rememberAfterLocalLogin = session.prepareGlueSession();
    await session.clearGlueSession();
    await rememberAfterLocalLogin(canonical);
    assert.equal(await session.restoreGlueSession(async () => {}), null);
    assert.equal(values.has('glue.one.canonical.active'), false);
});
