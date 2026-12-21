import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
    ActivityIndicator,
    Alert,
    Linking,
    Platform,
    Pressable,
    RefreshControl,
    ScrollView,
    Text,
    TextInput,
    useWindowDimensions,
    View
} from 'react-native';
import {useRouter} from 'expo-router';
import {
    Activity,
    ArrowLeft,
    ChevronRight,
    ClipboardList,
    Database,
    ExternalLink,
    Eye,
    FileCode2,
    FileImage,
    FileSpreadsheet,
    FileText,
    Folder,
    FolderOpen,
    FolderPlus,
    HeartPulse,
    MessageSquare,
    Pencil,
    Plus,
    ShieldCheck,
    Trash2,
    UserRound,
    X
} from 'lucide-react-native';
import type {MobileFilerNode} from '../../src/runtime/mobile-filer-reader';
import DatatypeFilePreviewModal from '../../ios-ui/components/DatatypeFilePreviewModal';
import {
    detectFolderPreview,
    FolderPreviewPane
} from '../../ios-ui/components/FolderPreviewPane';
import {useModel} from '../../ios-ui/hooks/ModelContext';
import {useFilerDirectory} from '../../ios-ui/hooks/useFilerDirectory';
import {useOwnerProfile} from '../../ios-ui/hooks/useOwnerProfile';
import {usePairedPeers} from '../../ios-ui/hooks/usePairedPeers';
import {useOnlineState} from '../../ios-ui/hooks/useFilerStatus';
import {
    formatByteSize,
    formatDisplayName,
    formatHumanFileLabel,
    formatPersonSummaryLine,
    getInitials,
    resolvePersonDetails,
    type ResolvedPersonDetails
} from '../../ios-ui/utils/personDisplay';
import {palette} from '../../src/theme';

const NATIVE_FILES_LABEL = Platform.OS === 'android'
    ? 'Android Files'
    : Platform.OS === 'ios'
        ? 'Apple Files'
        : 'Native Files';

const SPLIT_SCREEN_MIN_WIDTH = 768;

type FolderPaneMode = 'preview' | 'data';

function NodeIcon({node}: {node: MobileFilerNode}) {
    if (node.kind === 'directory') {
        if (node.name === 'one') return <Database size={19} color={palette.textMuted} />;
        if (node.path.startsWith('/Gesundheit/')) {
            if (node.name === 'Bio Signals') return <Activity size={19} color={palette.accent} />;
            if (node.name === 'Questionnaires') return <ClipboardList size={19} color={palette.accent} />;
            if (node.name === 'Certificates') return <ShieldCheck size={19} color={palette.accent} />;
            return <HeartPulse size={19} color={palette.accent} />;
        }
        if (node.path === '/Gesundheit') return <HeartPulse size={20} color={palette.accent} />;
        if (node.path === '/Bilder' || node.path.startsWith('/Bilder/')) return <FileImage size={19} color={palette.accent} />;
        if (node.path === '/Chats' || node.surfaceType === 'Topic') return <MessageSquare size={19} color={palette.accent} />;
        if (node.path === '/contacts' || node.surfaceType === 'Contact') return <UserRound size={19} color={palette.accent} />;
        if (node.path === '/Files') return <FolderOpen size={20} color={palette.accent} />;
        return <Folder size={19} color={palette.accent} />;
    }
    const lower = node.name.toLowerCase();
    if (node.mimeType?.startsWith('image/') || /\.(?:jpe?g|png|webp|gif|svg)$/iu.test(lower)) {
        return <FileImage size={19} color={palette.accent} />;
    }
    if (lower.endsWith('.csv') || lower.endsWith('.xlsx')) {
        return <FileSpreadsheet size={19} color={palette.accent} />;
    }
    if (lower === 'certificates.json') {
        return <ShieldCheck size={19} color={palette.accent} />;
    }
    if (node.mimeType === 'application/json' || lower.endsWith('.json') || lower.endsWith('.html')) {
        return <FileCode2 size={19} color={palette.textMuted} />;
    }
    return <FileText size={19} color={palette.textMuted} />;
}

function describeDirectorySubtitle(node: MobileFilerNode): string {
    if (node.path === '/Gesundheit') return 'Clinical summaries, trends & FHIR';
    if (node.path.startsWith('/Gesundheit/')) {
        if (node.name === 'Studies') return 'Clinical studies & cohorts';
        if (node.name === 'Patients') return 'People & clinical records';
        if (node.name === 'Observations') return 'Assessments & measurements';
        if (node.name === 'Bio Signals') return 'Physiological readings';
        if (node.name === 'Questionnaires') return 'Clinical questionnaires';
        if (node.name === 'Certificates') return 'Verified clinical signatures';
        if (node.name === 'one') return 'Raw objects, exports & certificates';
    }
    if (node.name === 'one') return 'Raw ONE objects & exports';
    if (node.name === 'attachments') return 'Shared media & files';
    if (node.path === '/Chats') return 'Conversations & glue.one feeds';
    if (node.path === '/Bilder') return 'Owned & shared photo collections';
    if (node.path === '/contacts') return 'People & contact cards';
    if (node.path === '/Files') return `Synced zero-copy into ${NATIVE_FILES_LABEL}`;
    if (node.surfaceType === 'Topic') return 'Conversation';
    if (node.surfaceType === 'HealthStudy') return 'Clinical study';
    if (node.surfaceType === 'HealthObservationSeries') return 'Clinical series';
    if (node.surfaceType === 'HealthQuestionnaire') return 'Questionnaire responses';
    if (node.surfaceType === 'HealthCertificateLedger') return 'Verified evidence ledger';
    return 'Folder';
}

function describeEmptyFolder(path: string): {title: string; hint: string} {
    if (path === '/') {
        return {
            title: 'No folders visible',
            hint: 'Check folder visibility in Settings or add a file to /Files.'
        };
    }
    if (path === '/Gesundheit/Questionnaires') {
        return {
            title: 'No questionnaires yet',
            hint: 'Completed clinical questionnaires synced from paired devices will appear here.'
        };
    }
    if (path === '/Gesundheit/Patients') {
        return {
            title: 'No patient records yet',
            hint: 'Pair a Flexibel or Edda device in the Devices tab to sync patient records.'
        };
    }
    if (path === '/Gesundheit/Studies') {
        return {
            title: 'No studies yet',
            hint: 'Verified clinical study cohorts will appear here once synced.'
        };
    }
    if (path === '/Gesundheit/Certificates') {
        return {
            title: 'No certificates yet',
            hint: 'Verified clinical evidence certificates will appear here once synced.'
        };
    }
    if (path === '/Files') {
        return {
            title: 'No local files yet',
            hint: 'Tap + File to save a file here and project it into Apple Files.'
        };
    }
    if (path === '/Bilder') {
        return {
            title: 'No photos shared yet',
            hint: 'Pair or connect an IoM or 3rd-party Fotos instance in Devices to see owned and shared collections here.'
        };
    }
    return {
        title: 'This folder is empty',
        hint: 'Pull down to refresh or check back once more data syncs.'
    };
}

function PersonDirectoryRow({
    person,
    onPress
}: {
    person: ResolvedPersonDetails;
    onPress: () => void;
}) {
    return (
        <Pressable
            accessibilityRole="button"
            onPress={onPress}
            style={({pressed}) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                padding: 13,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: palette.border,
                backgroundColor: pressed ? palette.surfaceMuted : palette.surface
            })}>
            <View style={{position: 'relative'}}>
                <View
                    style={{
                        width: 42,
                        height: 42,
                        borderRadius: 21,
                        backgroundColor: palette.accentSoft,
                        borderWidth: 1,
                        borderColor: palette.accentBorder,
                        alignItems: 'center',
                        justifyContent: 'center'
                    }}>
                    <Text style={{fontSize: 15, fontWeight: '700', color: palette.accent}}>
                        {getInitials(person.displayName)}
                    </Text>
                </View>
                {person.isConnected ? (
                    <View
                        style={{
                            position: 'absolute',
                            right: -1,
                            bottom: -1,
                            width: 12,
                            height: 12,
                            borderRadius: 6,
                            backgroundColor: palette.success,
                            borderWidth: 2,
                            borderColor: palette.surface
                        }}
                    />
                ) : null}
            </View>
            <View style={{flex: 1, gap: 3}}>
                <View style={{flexDirection: 'row', alignItems: 'center', gap: 6}}>
                    <Text numberOfLines={1} style={{fontSize: 16, fontWeight: '700', color: palette.text}}>
                        {person.displayName}
                    </Text>
                    {person.relationship ? (
                        <View
                            style={{
                                paddingHorizontal: 7,
                                paddingVertical: 2,
                                borderRadius: 999,
                                backgroundColor:
                                    person.relationship === 'This person' || person.relationship === 'Owner'
                                        ? palette.accentSoft
                                        : palette.surfaceMuted
                            }}>
                            <Text
                                style={{
                                    fontSize: 10,
                                    fontWeight: '700',
                                    color:
                                        person.relationship === 'This person' || person.relationship === 'Owner'
                                            ? palette.accent
                                            : palette.textMuted
                                }}>
                                {person.relationship}
                            </Text>
                        </View>
                    ) : null}
                </View>
                <Text numberOfLines={1} style={{fontSize: 12, color: person.isConnected ? palette.success : palette.textMuted}}>
                    {formatPersonSummaryLine(person)}
                </Text>
            </View>
            <ChevronRight size={18} color={palette.textMuted} />
        </Pressable>
    );
}

function StandardNodeRow({
    node,
    onPress,
    onRename,
    onDelete
}: {
    node: MobileFilerNode;
    onPress: () => void;
    onRename?: () => void;
    onDelete?: () => void;
}) {
    const fileLabel = node.kind === 'file' ? formatHumanFileLabel(node) : null;
    const title = node.kind === 'directory'
        ? formatDisplayName(node.name, node.path)
        : fileLabel!.title;
    const subtitle = node.kind === 'directory'
        ? describeDirectorySubtitle(node)
        : [
            fileLabel!.kindLabel,
            node.size !== undefined ? formatByteSize(node.size) : null
        ].filter(Boolean).join(' · ');

    const isRoot = node.parentPath === '/';

    return (
        <Pressable
            accessibilityRole="button"
            onPress={onPress}
            style={({pressed}) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                paddingHorizontal: 13,
                paddingVertical: isRoot ? 14 : 12,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: palette.border,
                backgroundColor: pressed ? palette.surfaceMuted : palette.surface
            })}>
            <View
                style={{
                    width: isRoot ? 40 : 36,
                    height: isRoot ? 40 : 36,
                    borderRadius: 11,
                    backgroundColor:
                        node.kind === 'directory' && node.name !== 'one'
                            ? palette.accentSoft
                            : palette.surfaceMuted,
                    alignItems: 'center',
                    justifyContent: 'center'
                }}>
                <NodeIcon node={node} />
            </View>
            <View style={{flex: 1, gap: 2}}>
                <Text numberOfLines={1} style={{fontSize: 15, fontWeight: '600', color: palette.text}}>
                    {title}
                </Text>
                <Text numberOfLines={1} style={{fontSize: 12, color: palette.textMuted}}>
                    {subtitle}
                </Text>
            </View>
            {onRename ? (
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Rename ${node.name}`}
                    onPress={event => {
                        event.stopPropagation();
                        onRename();
                    }}
                    style={{
                        width: 30,
                        height: 30,
                        borderRadius: 8,
                        backgroundColor: palette.surfaceMuted,
                        alignItems: 'center',
                        justifyContent: 'center'
                    }}>
                    <Pencil size={14} color={palette.textMuted} />
                </Pressable>
            ) : null}
            {onDelete ? (
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Delete ${node.name}`}
                    onPress={event => {
                        event.stopPropagation();
                        onDelete();
                    }}
                    style={{
                        width: 30,
                        height: 30,
                        borderRadius: 8,
                        backgroundColor: palette.dangerSoft,
                        alignItems: 'center',
                        justifyContent: 'center'
                    }}>
                    <Trash2 size={14} color={palette.danger} />
                </Pressable>
            ) : null}
            {fileLabel?.badge && !onRename ? (
                <View
                    style={{
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: 8,
                        backgroundColor: palette.surfaceMuted,
                        borderWidth: 1,
                        borderColor: palette.border
                    }}>
                    <Text style={{fontSize: 11, fontWeight: '700', color: palette.textMuted}}>
                        {fileLabel.badge}
                    </Text>
                </View>
            ) : null}
            {node.kind === 'directory' ? (
                <ChevronRight size={18} color={palette.textMuted} />
            ) : null}
        </Pressable>
    );
}

export default function FilesTab() {
    const model = useModel();
    const router = useRouter();
    const {width: windowWidth} = useWindowDimensions();
    const isSplitLayout = windowWidth >= SPLIT_SCREEN_MIN_WIDTH;

    const ownerProfile = useOwnerProfile(model);
    const {peers, ownIdentities, loading: peersLoading, refresh: refreshPeers} = usePairedPeers(model);
    const online = useOnlineState(model);

    const [currentPath, setCurrentPath] = useState('/');
    const [paneMode, setPaneMode] = useState<FolderPaneMode>('preview');
    const breadcrumbScrollRef = useRef<ScrollView>(null);

    const {
        nodes: currentChildren,
        loading: dirLoading,
        refreshing: dirRefreshing,
        error: dirError,
        refresh: refreshDir
    } = useFilerDirectory(model, currentPath);

    const [previewNode, setPreviewNode] = useState<MobileFilerNode | null>(null);
    const [openFilesError, setOpenFilesError] = useState<string | null>(null);
    const [composerMode, setComposerMode] = useState<'none' | 'file' | 'folder'>('none');
    const [newFileName, setNewFileName] = useState('');
    const [newFileBody, setNewFileBody] = useState('');
    const [newFolderName, setNewFolderName] = useState('');
    const [renamingNode, setRenamingNode] = useState<MobileFilerNode | null>(null);
    const [renameDraft, setRenameDraft] = useState('');
    const [importing, setImporting] = useState(false);
    const [importError, setImportError] = useState<string | null>(null);

    // Always lead with Preview when navigating into a new folder.
    useEffect(() => {
        setPaneMode('preview');
    }, [currentPath]);

    const breadcrumbs = useMemo(() => {
        const crumbs: Array<{label: string; path: string}> = [{label: 'Home', path: '/'}];
        if (currentPath === '/') return crumbs;
        const segments = currentPath.slice(1).split('/');
        let acc = '';
        for (const segment of segments) {
            acc = `${acc}/${segment}`;
            crumbs.push({label: formatDisplayName(segment, acc), path: acc});
        }
        return crumbs;
    }, [currentPath]);

    const currentSegment = useMemo(() => {
        if (currentPath === '/') return '';
        const parts = currentPath.slice(1).split('/');
        return parts[parts.length - 1] ?? '';
    }, [currentPath]);

    const parentCrumb = breadcrumbs.length > 1 ? breadcrumbs[breadcrumbs.length - 2] : null;
    const currentFolderTitle = breadcrumbs[breadcrumbs.length - 1]?.label ?? 'ONE Filer';

    const folderPreview = useMemo(
        () => detectFolderPreview(currentChildren),
        [currentChildren]
    );

    const currentFolderPerson = useMemo(() => {
        if (currentPath === '/') return null;
        const isPatientPath = currentPath.startsWith('/Gesundheit/Patients/')
            && currentPath.split('/').length === 4;
        const isContactPath = currentPath.startsWith('/contacts/')
            && currentPath.split('/').length === 3;
        const surfaceType = isPatientPath
            ? 'HealthPatient'
            : isContactPath
                ? 'Contact'
                : undefined;
        return resolvePersonDetails({
            rawName: currentSegment,
            surfaceType,
            owner: ownerProfile,
            ownIdentities,
            peers
        });
    }, [currentPath, currentSegment, ownerProfile, ownIdentities, peers]);

    // Separate navigable subfolders (Observations, Bio Signals, Questionnaires, attachments)
    // from underlying data/export files and the raw `one/` inspection directory.
    const {navSubfolders, dataNodes} = useMemo(() => {
        if (!folderPreview) {
            return {navSubfolders: [] as MobileFilerNode[], dataNodes: currentChildren};
        }
        const nav: MobileFilerNode[] = [];
        const data: MobileFilerNode[] = [];
        for (const node of currentChildren) {
            if (node.kind === 'directory' && node.name !== 'one') {
                nav.push(node);
            } else {
                data.push(node);
            }
        }
        return {navSubfolders: nav, dataNodes: data};
    }, [currentChildren, folderPreview]);

    // Also load direct children of `one/` when viewing the Data pane or split view so
    // exports (CSV, FHIR JSON, certificates.json) are immediately visible without an extra click.
    const [oneChildren, setOneChildren] = useState<MobileFilerNode[]>([]);
    const oneDirPath = folderPreview?.oneDirNode?.path ?? null;
    useEffect(() => {
        if (!oneDirPath || (!isSplitLayout && paneMode !== 'data')) {
            setOneChildren([]);
            return;
        }
        let cancelled = false;
        void model.listDirectory(oneDirPath)
            .then(items => {
                if (!cancelled) setOneChildren(items);
            })
            .catch(() => {
                if (!cancelled) setOneChildren([]);
            });
        return () => {
            cancelled = true;
        };
    }, [model, oneDirPath, paneMode, isSplitLayout]);

    const onRefreshAll = useCallback(async () => {
        await Promise.all([refreshPeers(), refreshDir()]);
    }, [refreshPeers, refreshDir]);

    const openInFiles = useCallback(async () => {
        setOpenFilesError(null);
        try {
            if (Platform.OS === 'ios') {
                const url = 'shareddocuments://';
                if (await Linking.canOpenURL(url)) {
                    await Linking.openURL(url);
                } else {
                    setOpenFilesError('Open Apple Files and choose ONE Filer under Locations.');
                }
                return;
            }
            if (Platform.OS === 'android') {
                const url = 'content://com.android.externalstorage.documents/root/primary';
                try {
                    await Linking.openURL(url);
                } catch {
                    setOpenFilesError('Open Android Files or the document picker and select ONE Filer.');
                }
                return;
            }
            setOpenFilesError('Use the browser app at filer.one/app/ for web file browsing.');
        } catch (error) {
            setOpenFilesError(error instanceof Error ? error.message : String(error));
        }
    }, []);

    const targetWritableDir = useMemo(() => {
        if (currentPath === '/Files' || (currentPath.startsWith('/Files/') && !currentPath.startsWith('/Files/Geteilt'))) {
            return currentPath;
        }
        return '/Files';
    }, [currentPath]);

    const importFile = useCallback(async () => {
        setImportError(null);
        setImporting(true);
        try {
            await model.importLocalFile(newFileName, newFileBody, targetWritableDir);
            setNewFileName('');
            setNewFileBody('');
            setComposerMode('none');
            await refreshDir();
        } catch (error) {
            setImportError(error instanceof Error ? error.message : String(error));
        } finally {
            setImporting(false);
        }
    }, [model, newFileName, newFileBody, targetWritableDir, refreshDir]);

    const createNewFolder = useCallback(async () => {
        setImportError(null);
        setImporting(true);
        try {
            await model.createFolder(targetWritableDir, newFolderName);
            setNewFolderName('');
            setComposerMode('none');
            await refreshDir();
        } catch (error) {
            setImportError(error instanceof Error ? error.message : String(error));
        } finally {
            setImporting(false);
        }
    }, [model, targetWritableDir, newFolderName, refreshDir]);

    const submitRename = useCallback(async () => {
        if (!renamingNode) return;
        setImportError(null);
        setImporting(true);
        try {
            await model.renameFilesItem(renamingNode.path, renameDraft);
            setRenamingNode(null);
            setRenameDraft('');
            await refreshDir();
        } catch (error) {
            setImportError(error instanceof Error ? error.message : String(error));
        } finally {
            setImporting(false);
        }
    }, [model, renamingNode, renameDraft, refreshDir]);

    const confirmDeleteNode = useCallback((node: MobileFilerNode) => {
        Alert.alert(
            `Delete "${node.name}"?`,
            node.kind === 'directory'
                ? 'This deletes the folder and its contents from ONE Filer and native Files.'
                : 'This deletes the file from ONE Filer and native Files.',
            [
                {text: 'Cancel', style: 'cancel'},
                {
                    text: 'Delete',
                    style: 'destructive',
                    onPress: () => {
                        setImportError(null);
                        void model.deleteFilesItem(node.path)
                            .then(() => refreshDir())
                            .catch(error => setImportError(error instanceof Error ? error.message : String(error)));
                    }
                }
            ]
        );
    }, [model, refreshDir]);

    const handleNodePress = useCallback((node: MobileFilerNode) => {
        if (node.kind === 'directory') {
            setCurrentPath(node.path);
        } else {
            setPreviewNode(node);
        }
    }, []);

    const handleNavigateFromPreview = useCallback((targetPath: string) => {
        void model.statNode(targetPath).then(target => {
            if (!target) return;
            if (target.kind === 'directory') {
                setPreviewNode(null);
                setCurrentPath(target.path);
            } else {
                setPreviewNode(target);
            }
        });
    }, [model]);

    const allConnectedPeople = useMemo(() => {
        const list = [...ownIdentities, ...peers];
        return list.map(entry => ({
            id: entry.id,
            name: entry.name,
            email: entry.email,
            isOwn: Boolean(entry.isOwnIdentity),
            isConnected: entry.devices.some(d => d.isConnected),
            connectedCount: entry.devices.filter(d => d.isConnected).length,
            endpoints: entry.endpoints
        }));
    }, [ownIdentities, peers]);

    const renderNodeItem = (node: MobileFilerNode) => {
        if (node.kind === 'directory') {
            const person = resolvePersonDetails({
                rawName: node.name,
                surfaceType: node.surfaceType,
                owner: ownerProfile,
                ownIdentities,
                peers
            });
            if (person) {
                return (
                    <PersonDirectoryRow
                        key={node.path}
                        person={person}
                        onPress={() => handleNodePress(node)}
                    />
                );
            }
        }
        const canMutate = Boolean(node.writable && node.parentPath !== '/');
        return (
            <StandardNodeRow
                key={node.path}
                node={node}
                onPress={() => handleNodePress(node)}
                {...(canMutate ? {
                    onRename: () => {
                        setImportError(null);
                        setRenamingNode(node);
                        setRenameDraft(node.name);
                    },
                    onDelete: () => confirmDeleteNode(node)
                } : {})}
            />
        );
    };

    const renderDataPanel = () => {
        const directFiles = dataNodes.filter(node => node.kind === 'file');
        const oneDir = dataNodes.find(node => node.kind === 'directory' && node.name === 'one');
        return (
            <View style={{gap: 14}}>
                {isSplitLayout && navSubfolders.length > 0 ? (
                    <View style={{gap: 8}}>
                        <Text style={{fontSize: 12, fontWeight: '700', letterSpacing: 0.4, color: palette.textMuted}}>
                            SECTIONS
                        </Text>
                        {navSubfolders.map(renderNodeItem)}
                    </View>
                ) : null}

                {directFiles.length > 0 ? (
                    <View style={{gap: 8}}>
                        <Text style={{fontSize: 12, fontWeight: '700', letterSpacing: 0.4, color: palette.textMuted}}>
                            RENDERED FILES
                        </Text>
                        {directFiles.map(renderNodeItem)}
                    </View>
                ) : null}

                {oneChildren.length > 0 ? (
                    <View style={{gap: 8}}>
                        <Text style={{fontSize: 12, fontWeight: '700', letterSpacing: 0.4, color: palette.textMuted}}>
                            EXPORTS & ONE DATA
                        </Text>
                        {oneChildren.map(renderNodeItem)}
                    </View>
                ) : oneDir ? (
                    <View style={{gap: 8}}>
                        <Text style={{fontSize: 12, fontWeight: '700', letterSpacing: 0.4, color: palette.textMuted}}>
                            RAW DATA
                        </Text>
                        {renderNodeItem(oneDir)}
                    </View>
                ) : null}
            </View>
        );
    };

    const isRoot = currentPath === '/';
    const showComposerButton = isRoot
        || currentPath === '/Files'
        || (currentPath.startsWith('/Files/') && !currentPath.startsWith('/Files/Geteilt'));
    const emptyCopy = describeEmptyFolder(currentPath);

    return (
        <View style={{flex: 1, backgroundColor: palette.surfaceSubtle}}>
            {/* Sticky contextual navigation bar for nested folders */}
            {!isRoot ? (
                <View
                    style={{
                        backgroundColor: palette.surface,
                        borderBottomWidth: 1,
                        borderBottomColor: palette.border,
                        paddingHorizontal: 14,
                        paddingTop: 10,
                        paddingBottom: 10,
                        gap: 8
                    }}>
                    <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10}}>
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`Back to ${parentCrumb?.label ?? 'Home'}`}
                            onPress={() => setCurrentPath(parentCrumb?.path ?? '/')}
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                paddingVertical: 4,
                                paddingRight: 8
                            }}>
                            <ArrowLeft size={18} color={palette.accent} />
                            <Text numberOfLines={1} style={{fontSize: 15, fontWeight: '600', color: palette.accent}}>
                                {parentCrumb?.label ?? 'Home'}
                            </Text>
                        </Pressable>

                        <View style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
                            {showComposerButton ? (
                                <>
                                    <Pressable
                                        accessibilityRole="button"
                                        onPress={() => {
                                            setImportError(null);
                                            setComposerMode(prev => (prev === 'folder' ? 'none' : 'folder'));
                                        }}
                                        style={{
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            gap: 4,
                                            paddingHorizontal: 10,
                                            paddingVertical: 6,
                                            borderRadius: 10,
                                            backgroundColor: palette.surfaceMuted,
                                            borderWidth: 1,
                                            borderColor: palette.border
                                        }}>
                                        {composerMode === 'folder' ? <X size={14} color={palette.text} /> : <FolderPlus size={14} color={palette.text} />}
                                        <Text style={{fontSize: 12, fontWeight: '600', color: palette.text}}>
                                            {composerMode === 'folder' ? 'Close' : 'Folder'}
                                        </Text>
                                    </Pressable>
                                    <Pressable
                                        accessibilityRole="button"
                                        onPress={() => {
                                            setImportError(null);
                                            setComposerMode(prev => (prev === 'file' ? 'none' : 'file'));
                                        }}
                                        style={{
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            gap: 4,
                                            paddingHorizontal: 10,
                                            paddingVertical: 6,
                                            borderRadius: 10,
                                            backgroundColor: palette.surfaceMuted,
                                            borderWidth: 1,
                                            borderColor: palette.border
                                        }}>
                                        {composerMode === 'file' ? <X size={14} color={palette.text} /> : <Plus size={14} color={palette.text} />}
                                        <Text style={{fontSize: 12, fontWeight: '600', color: palette.text}}>
                                            {composerMode === 'file' ? 'Close' : 'File'}
                                        </Text>
                                    </Pressable>
                                </>
                            ) : null}
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={`Open in ${NATIVE_FILES_LABEL}`}
                                onPress={() => void openInFiles()}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 4,
                                    paddingHorizontal: 10,
                                    paddingVertical: 6,
                                    borderRadius: 10,
                                    backgroundColor: palette.accentSoft,
                                    borderWidth: 1,
                                    borderColor: palette.accentBorder
                                }}>
                                <ExternalLink size={13} color={palette.accent} />
                                <Text style={{fontSize: 12, fontWeight: '600', color: palette.accent}}>
                                    Files
                                </Text>
                            </Pressable>
                        </View>
                    </View>

                    {/* Auto-scrolling breadcrumbs */}
                    <ScrollView
                        ref={breadcrumbScrollRef}
                        horizontal
                        showsHorizontalScrollIndicator={false}
                        onContentSizeChange={() => breadcrumbScrollRef.current?.scrollToEnd({animated: false})}
                        contentContainerStyle={{alignItems: 'center', gap: 4, paddingRight: 8}}>
                        {breadcrumbs.map((crumb, index) => {
                            const isLast = index === breadcrumbs.length - 1;
                            return (
                                <View key={crumb.path} style={{flexDirection: 'row', alignItems: 'center', gap: 4}}>
                                    {index > 0 ? <ChevronRight size={13} color={palette.textMuted} /> : null}
                                    <Pressable
                                        onPress={() => setCurrentPath(crumb.path)}
                                        style={{
                                            paddingHorizontal: 9,
                                            paddingVertical: 4,
                                            borderRadius: 999,
                                            backgroundColor: isLast ? palette.accentSoft : 'transparent',
                                            borderWidth: isLast ? 1 : 0,
                                            borderColor: palette.accentBorder
                                        }}>
                                        <Text
                                            style={{
                                                fontSize: 12,
                                                fontWeight: isLast ? '700' : '500',
                                                color: isLast ? palette.accent : palette.textMuted
                                            }}>
                                            {crumb.label}
                                        </Text>
                                    </Pressable>
                                </View>
                            );
                        })}
                    </ScrollView>
                </View>
            ) : null}

            <ScrollView
                style={{flex: 1}}
                contentContainerStyle={{padding: 16, gap: 16, paddingBottom: 32}}
                refreshControl={
                    <RefreshControl
                        refreshing={dirRefreshing}
                        onRefresh={() => void onRefreshAll()}
                    />
                }>
                {/* Root person-first header */}
                {isRoot ? (
                    <View
                        style={{
                            borderRadius: 18,
                            borderWidth: 1,
                            borderColor: palette.border,
                            backgroundColor: palette.surface,
                            padding: 14,
                            gap: 12
                        }}>
                        <View style={{flexDirection: 'row', alignItems: 'center', gap: 12}}>
                            <View style={{position: 'relative'}}>
                                <View
                                    style={{
                                        width: 44,
                                        height: 44,
                                        borderRadius: 22,
                                        backgroundColor: palette.accentSoft,
                                        borderWidth: 1,
                                        borderColor: palette.accentBorder,
                                        alignItems: 'center',
                                        justifyContent: 'center'
                                    }}>
                                    <Text style={{fontSize: 16, fontWeight: '700', color: palette.accent}}>
                                        {getInitials(ownerProfile.displayName)}
                                    </Text>
                                </View>
                                <View
                                    style={{
                                        position: 'absolute',
                                        right: -1,
                                        bottom: -1,
                                        width: 12,
                                        height: 12,
                                        borderRadius: 6,
                                        backgroundColor: online ? palette.success : palette.textMuted,
                                        borderWidth: 2,
                                        borderColor: palette.surface
                                    }}
                                />
                            </View>
                            <View style={{flex: 1, gap: 2}}>
                                <View style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
                                    <Text numberOfLines={1} style={{fontSize: 17, fontWeight: '700', color: palette.text}}>
                                        {ownerProfile.displayName}
                                    </Text>
                                    <View
                                        style={{
                                            paddingHorizontal: 8,
                                            paddingVertical: 2,
                                            borderRadius: 999,
                                            backgroundColor: online ? palette.successSoft : palette.surfaceMuted,
                                            borderWidth: 1,
                                            borderColor: online ? palette.successBorder : palette.border
                                        }}>
                                        <Text
                                            style={{
                                                fontSize: 11,
                                                fontWeight: '600',
                                                color: online ? palette.success : palette.textMuted
                                            }}>
                                            {model.initialized ? (online ? 'Online' : 'Offline') : 'Starting…'}
                                        </Text>
                                    </View>
                                </View>
                                <Text numberOfLines={1} style={{fontSize: 13, color: palette.textMuted}}>
                                    {[
                                        ownerProfile.email,
                                        allConnectedPeople.length > 0
                                            ? `${allConnectedPeople.length} ${allConnectedPeople.length === 1 ? 'paired identity' : 'paired identities'}`
                                            : 'No paired devices yet'
                                    ].filter(Boolean).join(' · ')}
                                </Text>
                            </View>
                        </View>

                        <View style={{flexDirection: 'row', gap: 8}}>
                            <Pressable
                                accessibilityRole="button"
                                onPress={() => void openInFiles()}
                                style={{
                                    flex: 1,
                                    flexDirection: 'row',
                                    gap: 6,
                                    borderRadius: 12,
                                    backgroundColor: palette.accent,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    minHeight: 42
                                }}>
                                <ExternalLink size={15} color="#ffffff" />
                                <Text style={{color: '#ffffff', fontSize: 14, fontWeight: '700'}}>
                                    Open in {NATIVE_FILES_LABEL}
                                </Text>
                            </Pressable>
                            <Pressable
                                accessibilityRole="button"
                                onPress={() => {
                                    setImportError(null);
                                    setComposerMode(prev => (prev === 'file' ? 'none' : 'file'));
                                }}
                                style={{
                                    flexDirection: 'row',
                                    gap: 5,
                                    borderRadius: 12,
                                    borderWidth: 1,
                                    borderColor: palette.border,
                                    paddingHorizontal: 14,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    minHeight: 42,
                                    backgroundColor: palette.surfaceMuted
                                }}>
                                {composerMode === 'file' ? <X size={15} color={palette.text} /> : <Plus size={15} color={palette.text} />}
                                <Text style={{color: palette.text, fontSize: 14, fontWeight: '600'}}>
                                    {composerMode === 'file' ? 'Close' : 'New file'}
                                </Text>
                            </Pressable>
                        </View>
                    </View>
                ) : null}

                {openFilesError ? (
                    <Text style={{fontSize: 13, color: palette.danger}}>{openFilesError}</Text>
                ) : null}

                {renamingNode ? (
                    <View
                        style={{
                            gap: 10,
                            padding: 14,
                            borderRadius: 16,
                            borderWidth: 1,
                            borderColor: palette.accentBorder,
                            backgroundColor: palette.surface
                        }}>
                        <Text style={{fontSize: 13, fontWeight: '700', color: palette.text}}>
                            Rename {renamingNode.name}
                        </Text>
                        <TextInput
                            value={renameDraft}
                            onChangeText={setRenameDraft}
                            autoCapitalize="none"
                            autoCorrect={false}
                            style={{
                                borderWidth: 1,
                                borderColor: palette.border,
                                borderRadius: 10,
                                paddingHorizontal: 12,
                                paddingVertical: 9,
                                backgroundColor: palette.surfaceSubtle,
                                color: palette.text
                            }}
                        />
                        <View style={{flexDirection: 'row', gap: 8}}>
                            <Pressable
                                accessibilityRole="button"
                                disabled={importing || !renameDraft.trim()}
                                onPress={() => void submitRename()}
                                style={{
                                    flex: 1,
                                    borderRadius: 10,
                                    backgroundColor: palette.accent,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    minHeight: 40,
                                    opacity: importing || !renameDraft.trim() ? 0.5 : 1
                                }}>
                                <Text style={{color: '#ffffff', fontSize: 14, fontWeight: '700'}}>
                                    {importing ? 'Renaming…' : 'Save name'}
                                </Text>
                            </Pressable>
                            <Pressable
                                accessibilityRole="button"
                                onPress={() => setRenamingNode(null)}
                                style={{
                                    paddingHorizontal: 14,
                                    borderRadius: 10,
                                    borderWidth: 1,
                                    borderColor: palette.border,
                                    backgroundColor: palette.surfaceMuted,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    minHeight: 40
                                }}>
                                <Text style={{color: palette.text, fontSize: 14, fontWeight: '600'}}>Cancel</Text>
                            </Pressable>
                        </View>
                        {importError ? (
                            <Text style={{fontSize: 13, color: palette.danger}}>{importError}</Text>
                        ) : null}
                    </View>
                ) : null}

                {composerMode === 'folder' ? (
                    <View
                        style={{
                            gap: 10,
                            padding: 14,
                            borderRadius: 16,
                            borderWidth: 1,
                            borderColor: palette.border,
                            backgroundColor: palette.surface
                        }}>
                        <Text style={{fontSize: 13, fontWeight: '700', color: palette.text}}>
                            New folder in {targetWritableDir}
                        </Text>
                        <TextInput
                            value={newFolderName}
                            onChangeText={setNewFolderName}
                            placeholder="Documents"
                            placeholderTextColor={palette.textMuted}
                            autoCapitalize="none"
                            autoCorrect={false}
                            style={{
                                borderWidth: 1,
                                borderColor: palette.border,
                                borderRadius: 10,
                                paddingHorizontal: 12,
                                paddingVertical: 9,
                                backgroundColor: palette.surfaceSubtle,
                                color: palette.text
                            }}
                        />
                        <Pressable
                            accessibilityRole="button"
                            disabled={importing || !newFolderName.trim()}
                            onPress={() => void createNewFolder()}
                            style={{
                                borderRadius: 10,
                                backgroundColor: palette.accent,
                                alignItems: 'center',
                                justifyContent: 'center',
                                minHeight: 42,
                                opacity: importing || !newFolderName.trim() ? 0.5 : 1
                            }}>
                            <Text style={{color: '#ffffff', fontSize: 14, fontWeight: '700'}}>
                                {importing ? 'Creating…' : `Create in ${targetWritableDir}`}
                            </Text>
                        </Pressable>
                        {importError ? (
                            <Text style={{fontSize: 13, color: palette.danger}}>{importError}</Text>
                        ) : null}
                    </View>
                ) : null}

                {composerMode === 'file' ? (
                    <View
                        style={{
                            gap: 10,
                            padding: 14,
                            borderRadius: 16,
                            borderWidth: 1,
                            borderColor: palette.border,
                            backgroundColor: palette.surface
                        }}>
                        <Text style={{fontSize: 13, fontWeight: '700', color: palette.text}}>
                            New file in {targetWritableDir}
                        </Text>
                        <TextInput
                            value={newFileName}
                            onChangeText={setNewFileName}
                            placeholder="note.txt"
                            placeholderTextColor={palette.textMuted}
                            autoCapitalize="none"
                            autoCorrect={false}
                            style={{
                                borderWidth: 1,
                                borderColor: palette.border,
                                borderRadius: 10,
                                paddingHorizontal: 12,
                                paddingVertical: 9,
                                backgroundColor: palette.surfaceSubtle,
                                color: palette.text
                            }}
                        />
                        <TextInput
                            value={newFileBody}
                            onChangeText={setNewFileBody}
                            placeholder="Write something…"
                            placeholderTextColor={palette.textMuted}
                            multiline
                            style={{
                                borderWidth: 1,
                                borderColor: palette.border,
                                borderRadius: 10,
                                paddingHorizontal: 12,
                                paddingVertical: 9,
                                minHeight: 72,
                                textAlignVertical: 'top',
                                backgroundColor: palette.surfaceSubtle,
                                color: palette.text
                            }}
                        />
                        <Pressable
                            accessibilityRole="button"
                            disabled={importing || !newFileName.trim()}
                            onPress={() => void importFile()}
                            style={{
                                borderRadius: 10,
                                backgroundColor: palette.accent,
                                alignItems: 'center',
                                justifyContent: 'center',
                                minHeight: 42,
                                opacity: importing || !newFileName.trim() ? 0.5 : 1
                            }}>
                            <Text style={{color: '#ffffff', fontSize: 14, fontWeight: '700'}}>
                                {importing ? 'Saving…' : `Save to ${targetWritableDir}`}
                            </Text>
                        </Pressable>
                        {importError ? (
                            <Text style={{fontSize: 13, color: palette.danger}}>{importError}</Text>
                        ) : null}
                    </View>
                ) : null}

                {/* Segmented Preview / Data switcher on phones when a folder has rich renderings */}
                {folderPreview && !isSplitLayout ? (
                    <View
                        style={{
                            flexDirection: 'row',
                            padding: 4,
                            borderRadius: 14,
                            backgroundColor: palette.surfaceMuted,
                            borderWidth: 1,
                            borderColor: palette.border,
                            gap: 4
                        }}>
                        <Pressable
                            accessibilityRole="tab"
                            accessibilityState={{selected: paneMode === 'preview'}}
                            onPress={() => setPaneMode('preview')}
                            style={{
                                flex: 1,
                                flexDirection: 'row',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: 6,
                                paddingVertical: 9,
                                borderRadius: 10,
                                backgroundColor: paneMode === 'preview' ? palette.surface : 'transparent'
                            }}>
                            <Eye size={15} color={paneMode === 'preview' ? palette.accent : palette.textMuted} />
                            <Text
                                style={{
                                    fontSize: 13,
                                    fontWeight: '700',
                                    color: paneMode === 'preview' ? palette.text : palette.textMuted
                                }}>
                                Preview
                            </Text>
                        </Pressable>
                        <Pressable
                            accessibilityRole="tab"
                            accessibilityState={{selected: paneMode === 'data'}}
                            onPress={() => setPaneMode('data')}
                            style={{
                                flex: 1,
                                flexDirection: 'row',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: 6,
                                paddingVertical: 9,
                                borderRadius: 10,
                                backgroundColor: paneMode === 'data' ? palette.surface : 'transparent'
                            }}>
                            <Database size={15} color={paneMode === 'data' ? palette.accent : palette.textMuted} />
                            <Text
                                style={{
                                    fontSize: 13,
                                    fontWeight: '700',
                                    color: paneMode === 'data' ? palette.text : palette.textMuted
                                }}>
                                Data ({dataNodes.length})
                            </Text>
                        </Pressable>
                    </View>
                ) : null}

                {/* Main directory / preview content */}
                {dirError ? (
                    <View
                        style={{
                            padding: 14,
                            borderRadius: 14,
                            borderWidth: 1,
                            borderColor: palette.dangerBorder,
                            backgroundColor: palette.dangerSoft
                        }}>
                        <Text style={{fontSize: 13, color: palette.danger}}>{dirError}</Text>
                    </View>
                ) : dirLoading && currentChildren.length === 0 ? (
                    <View style={{paddingVertical: 32, alignItems: 'center', gap: 10}}>
                        <ActivityIndicator color={palette.accent} />
                        <Text style={{fontSize: 13, color: palette.textMuted}}>
                            Loading {isRoot ? 'spaces' : currentFolderTitle}…
                        </Text>
                    </View>
                ) : currentChildren.length === 0 ? (
                    <View
                        style={{
                            padding: 24,
                            borderRadius: 16,
                            borderWidth: 1,
                            borderColor: palette.border,
                            backgroundColor: palette.surface,
                            alignItems: 'center',
                            gap: 6
                        }}>
                        <FolderOpen size={28} color={palette.textMuted} />
                        <Text style={{fontSize: 15, fontWeight: '700', color: palette.text, textAlign: 'center'}}>
                            {emptyCopy.title}
                        </Text>
                        <Text style={{fontSize: 13, color: palette.textMuted, textAlign: 'center', lineHeight: 19}}>
                            {emptyCopy.hint}
                        </Text>
                    </View>
                ) : folderPreview ? (
                    isSplitLayout ? (
                        /* Tablet / wide screen: live side-by-side Split Screen */
                        <View style={{flexDirection: 'row', alignItems: 'flex-start', gap: 16}}>
                            <View style={{flex: 3}}>
                                <FolderPreviewPane
                                    folderPath={currentPath}
                                    folderTitle={currentFolderTitle}
                                    preview={folderPreview}
                                    personDetails={currentFolderPerson}
                                    model={model}
                                    dataFileCount={dataNodes.length}
                                    onOpenNode={setPreviewNode}
                                    onNavigateToPath={handleNavigateFromPreview}
                                />
                            </View>
                            <View style={{flex: 2}}>
                                {renderDataPanel()}
                            </View>
                        </View>
                    ) : paneMode === 'preview' ? (
                        /* Phone: Lead with Preview + navigable subsections right below */
                        <View style={{gap: 16}}>
                            <FolderPreviewPane
                                folderPath={currentPath}
                                folderTitle={currentFolderTitle}
                                preview={folderPreview}
                                personDetails={currentFolderPerson}
                                model={model}
                                dataFileCount={dataNodes.length}
                                onOpenNode={setPreviewNode}
                                onNavigateToPath={handleNavigateFromPreview}
                                onSwitchToData={() => setPaneMode('data')}
                            />
                            {navSubfolders.length > 0 ? (
                                <View style={{gap: 8}}>
                                    <Text style={{fontSize: 12, fontWeight: '700', letterSpacing: 0.4, color: palette.textMuted}}>
                                        EXPLORE FURTHER
                                    </Text>
                                    {navSubfolders.map(renderNodeItem)}
                                </View>
                            ) : null}
                        </View>
                    ) : (
                        /* Phone: Step 2 — Data & Raw ONE Files */
                        renderDataPanel()
                    )
                ) : (
                    /* Standard folder / people listing */
                    <View style={{gap: 8}}>
                        {isRoot ? (
                            <Text style={{fontSize: 12, fontWeight: '700', letterSpacing: 0.4, color: palette.textMuted}}>
                                SPACES
                            </Text>
                        ) : null}
                        {currentChildren.map(renderNodeItem)}
                    </View>
                )}

                {/* Compact paired people section ONLY at root so nested folders stay focused */}
                {isRoot ? (
                    <View style={{gap: 8, marginTop: 4}}>
                        <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'}}>
                            <Text style={{fontSize: 12, fontWeight: '700', letterSpacing: 0.4, color: palette.textMuted}}>
                                PEOPLE & SYNC
                            </Text>
                            <Pressable onPress={() => router.push('/devices')}>
                                <Text style={{fontSize: 12, fontWeight: '600', color: palette.accent}}>
                                    Manage devices
                                </Text>
                            </Pressable>
                        </View>
                        {peersLoading && allConnectedPeople.length === 0 ? (
                            <ActivityIndicator color={palette.accent} />
                        ) : allConnectedPeople.length === 0 ? (
                            <Pressable
                                accessibilityRole="button"
                                onPress={() => router.push('/devices')}
                                style={{
                                    padding: 14,
                                    borderRadius: 14,
                                    borderWidth: 1,
                                    borderColor: palette.border,
                                    backgroundColor: palette.surface,
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 10
                                }}>
                                <Text style={{flex: 1, fontSize: 13, color: palette.textMuted, lineHeight: 19}}>
                                    Pair a device in Devices to sync health records, chats, contacts, and files.
                                </Text>
                                <ChevronRight size={18} color={palette.textMuted} />
                            </Pressable>
                        ) : (
                            allConnectedPeople.map(person => (
                                <Pressable
                                    key={person.id}
                                    accessibilityRole="button"
                                    onPress={() => router.push('/devices')}
                                    style={{
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 12,
                                        padding: 12,
                                        borderRadius: 14,
                                        borderWidth: 1,
                                        borderColor: palette.border,
                                        backgroundColor: palette.surface
                                    }}>
                                    <View style={{position: 'relative'}}>
                                        <View
                                            style={{
                                                width: 38,
                                                height: 38,
                                                borderRadius: 19,
                                                backgroundColor: palette.accentSoft,
                                                borderWidth: 1,
                                                borderColor: palette.accentBorder,
                                                alignItems: 'center',
                                                justifyContent: 'center'
                                            }}>
                                            <Text style={{fontSize: 14, fontWeight: '700', color: palette.accent}}>
                                                {getInitials(person.name)}
                                            </Text>
                                        </View>
                                        {person.isConnected ? (
                                            <View
                                                style={{
                                                    position: 'absolute',
                                                    right: -1,
                                                    bottom: -1,
                                                    width: 11,
                                                    height: 11,
                                                    borderRadius: 6,
                                                    backgroundColor: palette.success,
                                                    borderWidth: 2,
                                                    borderColor: palette.surface
                                                }}
                                            />
                                        ) : null}
                                    </View>
                                    <View style={{flex: 1, gap: 2}}>
                                        <View style={{flexDirection: 'row', alignItems: 'center', gap: 6}}>
                                            <Text style={{fontSize: 15, fontWeight: '600', color: palette.text}}>
                                                {person.name}
                                            </Text>
                                            {person.isOwn ? (
                                                <View
                                                    style={{
                                                        paddingHorizontal: 7,
                                                        paddingVertical: 1,
                                                        borderRadius: 999,
                                                        backgroundColor: palette.accentSoft
                                                    }}>
                                                    <Text style={{fontSize: 10, fontWeight: '700', color: palette.accent}}>
                                                        This person
                                                    </Text>
                                                </View>
                                            ) : null}
                                        </View>
                                        <Text numberOfLines={1} style={{fontSize: 12, color: palette.textMuted}}>
                                            {[
                                                person.email,
                                                person.isConnected
                                                    ? `${person.connectedCount} ${person.connectedCount === 1 ? 'device' : 'devices'} connected`
                                                    : `${person.endpoints} ${person.endpoints === 1 ? 'endpoint' : 'endpoints'}`
                                            ].filter(Boolean).join(' · ')}
                                        </Text>
                                    </View>
                                    <View
                                        style={{
                                            paddingHorizontal: 8,
                                            paddingVertical: 4,
                                            borderRadius: 999,
                                            backgroundColor: person.isConnected ? palette.successSoft : palette.surfaceMuted
                                        }}>
                                        <Text
                                            style={{
                                                fontSize: 11,
                                                fontWeight: '600',
                                                color: person.isConnected ? palette.success : palette.textMuted
                                            }}>
                                            {person.isConnected ? 'Live' : 'Paired'}
                                        </Text>
                                    </View>
                                </Pressable>
                            ))
                        )}
                    </View>
                ) : null}
            </ScrollView>

            {previewNode ? (
                <DatatypeFilePreviewModal
                    node={previewNode}
                    model={model}
                    onClose={() => setPreviewNode(null)}
                    onOpenInFiles={() => void openInFiles()}
                    onNavigateToPath={handleNavigateFromPreview}
                    onMutated={() => void refreshDir()}
                />
            ) : null}
        </View>
    );
}
