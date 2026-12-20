import RecipesStable from '@refinio/one.models/lib/recipes/recipes-stable.js';
import RecipesExperimental from '@refinio/one.models/lib/recipes/recipes-experimental.js';
import {
    ReverseMapsStable,
    ReverseMapsForIdObjectsStable
} from '@refinio/one.models/lib/recipes/reversemaps-stable.js';
import {
    ReverseMapsExperimental,
    ReverseMapsForIdObjectsExperimental
} from '@refinio/one.models/lib/recipes/reversemaps-experimental.js';
import GlueContentRecipes from '@glueone/glue.core/recipes/GlueContentRecipes.js';
import GlueFeedSubtreeRecipes from '@glueone/glue.core/recipes/GlueFeedSubtreeRecipes.js';
import {DemandChainRecipes} from '@glueone/glue.core/recipes/DemandChainRecipes.js';
import PresenceRecipes from '@glueone/glue.core/recipes/PresenceRecipes.js';
import TimeTrieRecipes from '@glueone/glue.core/recipes/TimeTrieRecipes.js';
import DomainRecipes from '@glueone/glue.core/recipes/DomainRecipes.js';
import GlueMarketRecipes from '@glueone/glue.core/recipes/GlueMarketRecipes.js';
import MarketProfileRecipes from '@glueone/glue.core/recipes/MarketProfileRecipes.js';
import {CertificatePaymentRecipes} from '@glueone/glue.core/recipes/CertificatePaymentRecipes.js';
import {GlueCertificateCheckoutAttemptRecipe} from '@glueone/glue.core/recipes/CertificateCheckoutAttempt.js';
import {GlueCertificateCheckoutStateRecipe} from '@glueone/glue.core/recipes/CertificateCheckoutState.js';
import GlueAuthorityRecipes, {
    GlueAuthorityHistoryDeclarations
} from '@glueone/glue.core/recipes/GlueAuthorityRecipes.js';
import GlueInstanceAuthorizationRecipes from '@glueone/glue.core/recipes/GlueInstanceAuthorization.js';
import {GlueDeviceDelegationRecipes} from '@glueone/glue.core/recipes/GlueDeviceDelegation.js';
import {
    ConnectionPhoneBookHistoryDeclarations,
    ConnectionPhoneBookRecipes
} from '@refinio/connection.core/recipes';
import {CubeCoreRecipes} from '@refinio/cube.core/recipes/index.js';
import {
    AssemblyCoreRecipes,
    AssemblyCoreReverseMaps,
    AssemblyReleaseHistoryDeclarations
} from '@refinio/assembly.core/recipes';
import {DeviceCoreRecipes, DeviceCoreReverseMaps} from '@refinio/device.core/recipes/index.js';
import {SettingsRecipes} from '@refinio/settings.core/recipes/index.js';
import {
    AllRecipes as TrustCoreRecipes,
    AllReverseMaps as TrustCoreReverseMaps,
    AllReverseMapsForIdObjects as TrustCoreReverseMapsForIdObjects
} from '@refinio/trust.core/recipes/index.js';
import {
    PersonalTrustRecipes,
    PersonalTrustReverseMaps
} from '@refinio/trust.me/recipes';
import {
    RoleTrustRecipes,
    RoleTrustReverseMaps
} from '@refinio/trust.role/recipes/index.js';
import {
    HealthClinicalRecipes,
    HealthClinicalReverseMaps
} from '@refinio/health.core/recipes/index.js';
import {TagCoreRecipes, TagCoreReverseMaps} from '@refinio/tag.core';
import {RuntimeSupplyDemandRecipes} from '@refinio/matching.core';
import {FilesObjectRecipes} from '@refinio/filer.core';
import {filerHostRecipes, filerHostReverseMaps} from '@refinio/filer.expo/host';
import {createFotosOneCoreConfig} from '@refinio/fotos.core/one-core-config';

const GLUE_FEED_REVERSE_MAPS: ReadonlyArray<[string, Set<string>]> = [
    ['GlueTrieSubtreeManifest', new Set(['owner'])]
];

function mergeReverseMaps(...groups: Iterable<[string, Set<string>]>[]): Map<string, Set<string>> {
    const merged = new Map<string, Set<string>>();
    for (const group of groups) {
        for (const [type, fields] of group) {
            const existing = merged.get(type);
            if (existing) {
                for (const field of fields) existing.add(field);
            } else {
                merged.set(type, new Set(fields));
            }
        }
    }
    return merged;
}

export function getFilerRuntimeRecipes(): unknown[] {
    const recipeGroups: Array<{name: string; recipes: unknown[]}> = [
        {name: 'one.models/stable', recipes: RecipesStable as unknown[]},
        {name: 'one.models/experimental', recipes: RecipesExperimental as unknown[]},
        {name: 'glue.core/content', recipes: GlueContentRecipes as unknown[]},
        {name: 'glue.core/feed-subtree', recipes: GlueFeedSubtreeRecipes as unknown[]},
        {name: 'glue.core/demand-chain', recipes: DemandChainRecipes as unknown[]},
        {name: 'glue.core/presence', recipes: PresenceRecipes as unknown[]},
        {name: 'glue.core/time-trie', recipes: TimeTrieRecipes as unknown[]},
        {name: 'glue.core/domain', recipes: DomainRecipes as unknown[]},
        {name: 'glue.core/market', recipes: GlueMarketRecipes as unknown[]},
        {name: 'glue.core/market-profile', recipes: MarketProfileRecipes as unknown[]},
        {name: 'glue.core/certificate-payment', recipes: CertificatePaymentRecipes as unknown[]},
        {
            name: 'glue.core/certificate-checkout',
            recipes: [GlueCertificateCheckoutAttemptRecipe, GlueCertificateCheckoutStateRecipe] as unknown[]
        },
        {name: 'glue.core/authority', recipes: GlueAuthorityRecipes as unknown[]},
        {name: 'glue.core/instance-authorization', recipes: GlueInstanceAuthorizationRecipes as unknown[]},
        {name: 'glue.core/device-delegation', recipes: GlueDeviceDelegationRecipes as unknown[]},
        {name: 'connection.core/phonebook', recipes: ConnectionPhoneBookRecipes as unknown[]},
        {name: 'cube.core', recipes: CubeCoreRecipes as unknown[]},
        {name: 'assembly.core', recipes: AssemblyCoreRecipes as unknown[]},
        {name: 'device.core', recipes: DeviceCoreRecipes as unknown[]},
        {name: 'settings.core', recipes: SettingsRecipes as unknown[]},
        {name: 'trust.core', recipes: TrustCoreRecipes as unknown[]},
        {name: 'trust.me', recipes: PersonalTrustRecipes as unknown[]},
        {name: 'trust.role', recipes: RoleTrustRecipes as unknown[]},
        {name: 'health.core/clinical', recipes: HealthClinicalRecipes as unknown[]},
        {name: 'tag.core', recipes: TagCoreRecipes as unknown[]},
        {name: 'matching.core/runtime', recipes: RuntimeSupplyDemandRecipes as unknown[]},
        {name: 'filer.core/objects', recipes: FilesObjectRecipes as unknown[]},
        {name: 'filer.expo/host', recipes: filerHostRecipes as unknown[]}
    ];

    const fotosConfig = createFotosOneCoreConfig({
        recipes: [],
        reverseMaps: [],
        reverseMapsForIdObjects: []
    });
    const baseNames = new Set<string>();
    for (const group of recipeGroups) {
        for (const recipe of group.recipes) {
            const name = (recipe as {name?: unknown} | null)?.name;
            if (typeof name === 'string' && name.length > 0) baseNames.add(name);
        }
    }
    const extraFotosRecipes = (fotosConfig.recipes as Array<{name?: string}>).filter(
        recipe => typeof recipe?.name === 'string' && !baseNames.has(recipe.name)
    );
    if (extraFotosRecipes.length > 0) {
        recipeGroups.push({name: 'fotos.core', recipes: extraFotosRecipes});
    }

    const recipes: unknown[] = [];
    for (const group of recipeGroups) {
        if (!Array.isArray(group.recipes)) {
            throw new Error(`[Filer] Recipe group ${group.name} is not an array`);
        }
        group.recipes.forEach((recipe, index) => {
            if (recipe === undefined) {
                throw new Error(`[Filer] Recipe ${group.name}[${index}] is undefined`);
            }
            if (recipe === null || typeof recipe !== 'object') {
                throw new Error(`[Filer] Recipe ${group.name}[${index}] is not an object`);
            }
            const entry = recipe as {$type$?: unknown; name?: unknown; rule?: unknown};
            if (entry.$type$ !== 'Recipe') {
                throw new Error(`[Filer] Recipe ${group.name}[${index}] has invalid $type$`);
            }
            if (typeof entry.name !== 'string' || entry.name.length === 0) {
                throw new Error(`[Filer] Recipe ${group.name}[${index}] has invalid name`);
            }
            if (!Array.isArray(entry.rule)) {
                throw new Error(`[Filer] Recipe ${group.name}[${index}] (${entry.name}) has invalid rule`);
            }
            recipes.push(recipe);
        });
    }

    const nameCounts = new Map<string, number>();
    for (const recipe of recipes) {
        const name = (recipe as {name: string}).name;
        nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    }
    const duplicates = [...nameCounts.entries()].filter(([, count]) => count > 1);
    if (duplicates.length > 0) {
        throw new Error(`[Filer] Duplicate recipes detected: ${duplicates.map(([name]) => name).join(', ')}`);
    }
    return recipes;
}

export function getFilerRuntimeReverseMaps(): Map<string, Set<string>> {
    const fotosConfig = createFotosOneCoreConfig({
        recipes: [],
        reverseMaps: [],
        reverseMapsForIdObjects: []
    });
    return mergeReverseMaps(
        ReverseMapsStable,
        ReverseMapsExperimental,
        TrustCoreReverseMaps as unknown as Iterable<[string, Set<string>]>,
        PersonalTrustReverseMaps as unknown as Iterable<[string, Set<string>]>,
        RoleTrustReverseMaps as unknown as Iterable<[string, Set<string>]>,
        HealthClinicalReverseMaps as unknown as Iterable<[string, Set<string>]>,
        TagCoreReverseMaps as unknown as Iterable<[string, Set<string>]>,
        DeviceCoreReverseMaps as unknown as Iterable<[string, Set<string>]>,
        AssemblyCoreReverseMaps as unknown as Iterable<[string, Set<string>]>,
        filerHostReverseMaps as unknown as Iterable<[string, Set<string>]>,
        fotosConfig.reverseMaps as unknown as Iterable<[string, Set<string>]>,
        GLUE_FEED_REVERSE_MAPS
    );
}

export function getFilerRuntimeReverseMapsForIdObjects(): Map<string, Set<string>> {
    const fotosConfig = createFotosOneCoreConfig({
        recipes: [],
        reverseMaps: [],
        reverseMapsForIdObjects: []
    });
    return mergeReverseMaps(
        ReverseMapsForIdObjectsStable,
        ReverseMapsForIdObjectsExperimental,
        TrustCoreReverseMapsForIdObjects as unknown as Iterable<[string, Set<string>]>,
        fotosConfig.reverseMapsForIdObjects as unknown as Iterable<[string, Set<string>]>
    );
}

export function getFilerHistoryDeclarations(): readonly unknown[] {
    return [
        ...AssemblyReleaseHistoryDeclarations.filter(
            declaration => declaration.objectType !== 'ReleaseState'
        ),
        ...ConnectionPhoneBookHistoryDeclarations,
        ...GlueAuthorityHistoryDeclarations
    ];
}
