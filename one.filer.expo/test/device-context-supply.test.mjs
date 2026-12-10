import {strict as assert} from 'node:assert';
import test from 'node:test';
import {buildDeviceContextRuntimeSupply} from '@refinio/matching.core';
import {importBundled} from './helpers/bundle.mjs';

const remote = buildDeviceContextRuntimeSupply({
    supplierPersonId: 'remote-person', runtimeInstanceId: 'remote-instance',
    deviceName: 'Remote iPhone', os: 'ios', osVersion: '26.5', arch: 'arm64',
    deviceModel: 'iPhone', runtimeKind: 'filer-mobile', platform: 'ios', app: 'ONE Filer', transports: ['commserver-relay'],
    supportedPlans: ['files.read'], createdAt: 1, updatedAt: 1
});
const encoded = {...remote,
    routeHints: JSON.stringify(remote.routeHints),
    hardware: JSON.stringify(remote.hardware),
    metadata: JSON.stringify(remote.metadata)
};

/** Keep ONE storage injected while using the app's actually installed matching package. */
async function createController(t) {
    globalThis.filerDeviceSupplyFixture = {supply: encoded, listener: null, writes: []};
    const {FilerDeviceContextSupply} = await importBundled('../../src/runtime/device-context-supply.ts', {
        '@refinio/one.core/lib/access.js': 'export async function createAccess() {}',
        '@refinio/one.core/lib/storage-base-common.js': 'export const SET_ACCESS_MODE = {ADD: "ADD"};',
        '@refinio/one.core/lib/util/object.js': 'export async function calculateIdHashOfObj(obj) { return JSON.stringify(obj); }',
        '@refinio/one.core/lib/storage-versioned-objects.js': `
            export const onVersionedObj = {addListener(listener) {
                globalThis.filerDeviceSupplyFixture.listener = listener;
                return () => {};
            }};
            export async function getObjectByIdHash(id) {
                if (JSON.parse(id).domain === 'device-supply') return {obj: globalThis.filerDeviceSupplyFixture.supply};
                throw new Error('No stored supply');
            }
            export async function storeVersionedObject(obj) { globalThis.filerDeviceSupplyFixture.writes.push(obj); }
        `
    });
    const controller = new FilerDeviceContextSupply('local-person', 'local-instance');
    t.after(() => { controller.shutdown(); delete globalThis.filerDeviceSupplyFixture; });
    return controller;
}

function assertRemoteContext(controller) {
    const context = controller.getMatchedContext('remote-instance', 'remote-person');
    assert.ok(context, 'Stored remote supply must match the requested instance');
    assert.equal(context.deviceName, 'Remote iPhone');
    assert.equal(context.os, 'iOS 26.5');
    assert.equal(context.arch, 'arm64');
    assert.equal(context.app, 'ONE Filer');
    assert.deepEqual(context.transports, ['commserver-relay']);
    assert.deepEqual(context.supportedPlans, ['files.read']);
    assert.equal(globalThis.filerDeviceSupplyFixture.writes.length, 0, 'Reading remote facts must not republish them');
}

test('matches a pre-existing remote supply with JSON-encoded device fields through installed matching.core', async t => {
    const controller = await createController(t);
    await controller.seedSuppliesForInstance('remote-instance', ['remote-person']);
    assertRemoteContext(controller);
});

test('indexes JSON-encoded arrival fields and coalesces equivalent structured device facts', async t => {
    const controller = await createController(t);
    let changes = 0;
    controller.subscribe(() => { changes++; });
    globalThis.filerDeviceSupplyFixture.listener({obj: encoded});
    assertRemoteContext(controller);
    globalThis.filerDeviceSupplyFixture.listener({obj: remote});
    assert.equal(changes, 1);
    assertRemoteContext(controller);
});
