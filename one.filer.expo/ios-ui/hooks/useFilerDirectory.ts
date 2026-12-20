import {useCallback, useEffect, useRef, useState} from 'react';
import type Model from '../../src/runtime/Model';
import type {MobileFilerNode, MobileFilerRootPrefix} from '../../src/runtime/mobile-filer-reader';

function rootPrefixOf(path: string): MobileFilerRootPrefix | undefined {
    if (path === '/Files' || path.startsWith('/Files/')) return '/Files';
    if (path === '/Chats' || path.startsWith('/Chats/')) return '/Chats';
    if (path === '/contacts' || path.startsWith('/contacts/')) return '/contacts';
    if (path === '/Gesundheit' || path.startsWith('/Gesundheit/')) return '/Gesundheit';
    return undefined;
}

/**
 * Demand-driven directory hook: queries ONE storage ONLY for `path`, and
 * reloads ONLY when an invalidation event affects `path`'s root.
 */
export function useFilerDirectory(model: Model, path: string): {
    nodes: MobileFilerNode[];
    loading: boolean;
    refreshing: boolean;
    error: string | null;
    refresh: () => Promise<void>;
} {
    const [nodes, setNodes] = useState<MobileFilerNode[]>([]);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const requestSeq = useRef(0);

    const load = useCallback(async (isPullRefresh: boolean) => {
        const seq = ++requestSeq.current;
        if (isPullRefresh) {
            setRefreshing(true);
        } else {
            setLoading(true);
        }
        setError(null);
        try {
            const next = await model.listDirectory(path);
            if (seq !== requestSeq.current) return;
            setNodes(next);
        } catch (err) {
            if (seq !== requestSeq.current) return;
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            if (seq === requestSeq.current) {
                setLoading(false);
                setRefreshing(false);
            }
        }
    }, [model, path]);

    useEffect(() => {
        void load(false);
    }, [load]);

    useEffect(() => {
        const stopInvalidated = model.onPathInvalidated.listen(prefix => {
            if (path === prefix || path.startsWith(`${prefix}/`)) {
                void load(false);
            }
        });
        const stopFolderModes = model.onFolderModesChange.listen(() => {
            if (path === '/' || path.startsWith('/Files') || path.startsWith('/Gesundheit')) {
                void load(false);
            }
        });
        const stopReady = model.onOneModelsReady.listen(() => {
            void load(false);
        });
        return () => {
            stopInvalidated();
            stopFolderModes();
            stopReady();
        };
    }, [model, path, load]);

    const refresh = useCallback(async () => {
        model.invalidateFilerPath(rootPrefixOf(path));
        await load(true);
    }, [model, path, load]);

    return {nodes, loading, refreshing, error, refresh};
}
