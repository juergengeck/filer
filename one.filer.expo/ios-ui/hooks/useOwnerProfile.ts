import {useEffect, useState} from 'react';
import {getIdObject} from '@refinio/one.core/lib/storage-versioned-objects.js';
import type {Person} from '@refinio/one.core/lib/recipes.js';
import type {SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import type Model from '../../src/runtime/Model';
import type {OwnerProfileSummary} from '../utils/personDisplay';

/**
 * Resolve the signed-in owner's human display name and email from Glue settings,
 * Leute profile, and Person ID object so the UI shows person details instead of a hash.
 */
export function useOwnerProfile(model: Model): OwnerProfileSummary {
    const [profile, setProfile] = useState<OwnerProfileSummary>(() => ({
        displayName: 'This device',
        ...(model.ownerId ? {personId: model.ownerId} : {})
    }));

    useEffect(() => {
        let active = true;

        const load = async () => {
            const ownerId = model.ownerId;
            let displayName: string | undefined;
            let email: string | undefined;

            try {
                const glueSection = await model.settingsPlan?.getSection({moduleId: 'glue'});
                const rawName = glueSection?.values?.displayName;
                if (typeof rawName === 'string' && rawName.trim().length > 0) {
                    displayName = rawName.trim();
                }
            } catch {
                // Settings section may not be initialized yet.
            }

            if (model.leute && ownerId) {
                const personHash = ownerId as SHA256IdHash<Person>;
                const [leuteName, personObj] = await Promise.all([
                    model.leute.getPersonName(personHash).catch(() => undefined),
                    getIdObject(personHash).catch(() => undefined)
                ]);
                if (!displayName && typeof leuteName === 'string' && leuteName.trim() && leuteName.trim() !== 'N/A') {
                    displayName = leuteName.trim();
                }
                if (typeof personObj?.email === 'string' && personObj.email.trim().length > 0) {
                    email = personObj.email.trim();
                }
            }

            if (!displayName && email) {
                displayName = email.includes('@') ? email.split('@')[0] : email;
            }

            const handle = email && email.includes('@') ? `@${email.split('@')[0]}` : undefined;
            if (!active) return;

            setProfile({
                displayName: displayName || 'My ONE Filer',
                ...(email ? {email} : {}),
                ...(handle ? {handle} : {}),
                ...(ownerId ? {personId: ownerId} : {})
            });
        };

        void load();
        const cleanups: Array<() => void> = [];
        if (model.leute) {
            cleanups.push(model.leute.onUpdated(() => void load()));
        }
        cleanups.push(model.onOneModelsReady.listen(() => void load()));

        return () => {
            active = false;
            for (const stop of cleanups) stop();
        };
    }, [model, model.ownerId]);

    return profile;
}
