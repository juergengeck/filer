import {ScrollView, Text, View} from 'react-native';
import {SvgXml} from 'react-native-svg';
import {palette} from '../../src/theme';
import {formatSurfaceEyebrow, stripPersonHashBrackets} from '../utils/personDisplay';

export interface ParsedKpiCard {
    label: string;
    value: string;
    meta?: string;
}

export interface ParsedTableColumn {
    label: string;
    numeric?: boolean;
}

export type ParsedHtmlBlock =
    | {kind: 'kpis'; cards: ParsedKpiCard[]}
    | {kind: 'svg'; xml: string}
    | {kind: 'qaCard'; title: string; meta?: string; blocks: ParsedHtmlBlock[]}
    | {kind: 'heading'; level: number; text: string}
    | {kind: 'paragraph'; text: string}
    | {kind: 'kv'; entries: Array<{label: string; value: string}>}
    | {kind: 'table'; headers: ParsedTableColumn[]; rows: string[][]};

export interface ParsedHtmlDocument {
    title?: string;
    eyebrow?: string;
    subtitle?: string;
    blocks: ParsedHtmlBlock[];
}

export function decodeHtmlEntities(input: string): string {
    return input
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&#(\d+);/g, (_match, dec) => String.fromCharCode(Number(dec)))
        .replace(/&#x([0-9a-f]+);/gi, (_match, hex) => String.fromCharCode(parseInt(hex, 16)));
}

export function stripHtmlTags(html: string): string {
    return decodeHtmlEntities(
        html
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<[^>]+>/g, ' ')
    )
        .replace(/[ \t]+/g, ' ')
        .replace(/\s*\n\s*/g, '\n')
        .trim();
}

/**
 * Find balanced opening/closing elements (such as nested `<div>` blocks) so
 * multi-card KPI strips and wrapper containers never truncate on the first inner close tag.
 */
function replaceBalancedElements(
    html: string,
    tagName: string,
    openRegex: RegExp,
    replacer: (fullMatch: string, innerHtml: string) => string
): string {
    const tagLower = tagName.toLowerCase();
    const tokenRegex = new RegExp(`<(\\/)?${tagLower}\\b[^>]*>`, 'gi');
    let result = '';
    let cursor = 0;

    while (cursor < html.length) {
        openRegex.lastIndex = cursor;
        const openMatch = openRegex.exec(html);
        if (!openMatch) {
            result += html.slice(cursor);
            break;
        }

        const startIdx = openMatch.index;
        const openEndIdx = startIdx + openMatch[0].length;
        result += html.slice(cursor, startIdx);

        let depth = 1;
        let closeStart = -1;
        let closeEnd = -1;
        tokenRegex.lastIndex = openEndIdx;

        let tagMatch: RegExpExecArray | null;
        while ((tagMatch = tokenRegex.exec(html)) !== null) {
            const isClosing = Boolean(tagMatch[1]);
            const isSelfClosing = tagMatch[0].endsWith('/>');
            if (isClosing) {
                depth -= 1;
                if (depth === 0) {
                    closeStart = tagMatch.index;
                    closeEnd = closeStart + tagMatch[0].length;
                    break;
                }
            } else if (!isSelfClosing) {
                depth += 1;
            }
        }

        if (closeEnd === -1) {
            result += html.slice(startIdx);
            break;
        }

        const fullMatch = html.slice(startIdx, closeEnd);
        const innerHtml = html.slice(openEndIdx, closeStart);
        result += replacer(fullMatch, innerHtml);
        cursor = closeEnd;
    }

    return result;
}

function parseKpiStrip(rawStrip: string): ParsedKpiCard[] {
    const cards: ParsedKpiCard[] = [];
    const labelValueRegex = /<div\b[^>]*class="[^"]*\bfiler-kpi-label\b[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<div\b[^>]*class="[^"]*\bfiler-kpi-value\b[^"]*"[^>]*>([\s\S]*?)<\/div>(?:\s*<div\b[^>]*class="[^"]*\bfiler-kpi-meta\b[^"]*"[^>]*>([\s\S]*?)<\/div>)?/gi;
    let match: RegExpExecArray | null;
    while ((match = labelValueRegex.exec(rawStrip)) !== null) {
        const label = stripHtmlTags(match[1]);
        const value = stripPersonHashBrackets(stripHtmlTags(match[2]));
        const meta = match[3] ? stripPersonHashBrackets(stripHtmlTags(match[3])) : undefined;
        if (label || value) {
            cards.push({label, value, ...(meta ? {meta} : {})});
        }
    }
    return cards;
}

function parseTableBlock(tableInner: string): ParsedHtmlBlock | null {
    const headers: ParsedTableColumn[] = [];
    const rows: string[][] = [];
    const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let rowMatch: RegExpExecArray | null;

    while ((rowMatch = rowRegex.exec(tableInner)) !== null) {
        const rowHtml = rowMatch[1];
        const cells: Array<{text: string; numeric: boolean; isHeader: boolean}> = [];
        const cellRegex = /<(th|td)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
        let cellMatch: RegExpExecArray | null;
        while ((cellMatch = cellRegex.exec(rowHtml)) !== null) {
            const tag = cellMatch[1].toLowerCase();
            const attrs = cellMatch[2] ?? '';
            const numeric = /\bclass="[^"]*\bnum\b[^"]*"/i.test(attrs);
            const rawText = stripHtmlTags(cellMatch[3]);
            cells.push({
                text: stripPersonHashBrackets(rawText),
                numeric,
                isHeader: tag === 'th'
            });
        }
        if (cells.length === 0) continue;
        if (cells.every(cell => cell.isHeader) && headers.length === 0) {
            headers.push(...cells.map(cell => ({label: cell.text, ...(cell.numeric ? {numeric: true} : {})})));
        } else {
            rows.push(cells.map(cell => cell.text));
        }
    }

    if (headers.length === 0 && rows.length === 0) return null;
    return {kind: 'table', headers, rows};
}

function parseFragmentBlocks(fragment: string): ParsedHtmlBlock[] {
    const blocks: ParsedHtmlBlock[] = [];
    const kpiMarker = '%%FILER_KPI_GRID_';
    const chartMarker = '%%FILER_CHART_SVG_';
    const qaMarker = '%%FILER_QA_CARD_';
    const kpiGroups: ParsedKpiCard[][] = [];
    const chartSvgs: string[] = [];
    const qaCards: Array<{title: string; meta?: string; blocks: ParsedHtmlBlock[]}> = [];

    let working = replaceBalancedElements(
        fragment,
        'div',
        /<div\b[^>]*class="[^"]*\bfiler-kpi-grid\b[^"]*"[^>]*>/gi,
        (_full, inner) => {
            const cards = parseKpiStrip(inner);
            if (cards.length === 0) return '';
            const idx = kpiGroups.length;
            kpiGroups.push(cards);
            return `<p>${kpiMarker}${idx}%%</p>`;
        }
    );

    working = replaceBalancedElements(
        working,
        'div',
        /<div\b[^>]*class="[^"]*\bfiler-chart\b[^"]*"[^>]*>/gi,
        (_full, inner) => {
            const svgMatch = /<svg\b[\s\S]*?<\/svg>/i.exec(inner);
            if (!svgMatch) return '';
            const idx = chartSvgs.length;
            chartSvgs.push(svgMatch[0]);
            return `<p>${chartMarker}${idx}%%</p>`;
        }
    );

    working = replaceBalancedElements(
        working,
        'article',
        /<article\b[^>]*class="[^"]*\bfiler-qa-card\b[^"]*"[^>]*>/gi,
        (_full, inner) => {
            const titleMatch = /<span\b[^>]*class="[^"]*\bfiler-qa-title\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i.exec(inner);
            const metaMatch = /<span\b[^>]*class="[^"]*\bfiler-qa-meta\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i.exec(inner);
            const bodyWithoutHead = replaceBalancedElements(
                inner,
                'div',
                /<div\b[^>]*class="[^"]*\bfiler-qa-head\b[^"]*"[^>]*>/gi,
                () => ''
            );
            const title = stripPersonHashBrackets(titleMatch ? stripHtmlTags(titleMatch[1]) : 'Response');
            const meta = metaMatch ? stripPersonHashBrackets(stripHtmlTags(metaMatch[1])) : undefined;
            const innerBlocks = parseFragmentBlocks(bodyWithoutHead);
            const idx = qaCards.length;
            qaCards.push({title, ...(meta ? {meta} : {}), blocks: innerBlocks});
            return `<p>${qaMarker}${idx}%%</p>`;
        }
    );

    const tokenRegex = /<(h[1-4]|p|dl|table|ul|ol)\b[^>]*>([\s\S]*?)<\/\1>/gi;
    let match: RegExpExecArray | null;
    while ((match = tokenRegex.exec(working)) !== null) {
        const tag = match[1].toLowerCase();
        const inner = match[2];
        if (tag === 'p') {
            const kpiMatch = new RegExp(`^\\s*${kpiMarker}(\\d+)%%\\s*$`).exec(inner);
            if (kpiMatch) {
                const cards = kpiGroups[Number(kpiMatch[1])];
                if (cards && cards.length > 0) blocks.push({kind: 'kpis', cards});
                continue;
            }
            const chartMatch = new RegExp(`^\\s*${chartMarker}(\\d+)%%\\s*$`).exec(inner);
            if (chartMatch) {
                const xml = chartSvgs[Number(chartMatch[1])];
                if (xml) blocks.push({kind: 'svg', xml});
                continue;
            }
            const qaMatch = new RegExp(`^\\s*${qaMarker}(\\d+)%%\\s*$`).exec(inner);
            if (qaMatch) {
                const qa = qaCards[Number(qaMatch[1])];
                if (qa) blocks.push({kind: 'qaCard', ...qa});
                continue;
            }
            const text = stripPersonHashBrackets(stripHtmlTags(inner));
            if (text) blocks.push({kind: 'paragraph', text});
            continue;
        }
        if (tag.startsWith('h')) {
            const text = stripPersonHashBrackets(stripHtmlTags(inner));
            if (text) blocks.push({kind: 'heading', level: Number(tag.slice(1)), text});
            continue;
        }
        if (tag === 'dl') {
            const entries: Array<{label: string; value: string}> = [];
            const pairRegex = /<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/gi;
            let pair: RegExpExecArray | null;
            while ((pair = pairRegex.exec(inner)) !== null) {
                const label = stripHtmlTags(pair[1]);
                const value = stripPersonHashBrackets(stripHtmlTags(pair[2]));
                if (label || value) entries.push({label, value});
            }
            if (entries.length > 0) blocks.push({kind: 'kv', entries});
            continue;
        }
        if (tag === 'ul' || tag === 'ol') {
            const items: string[] = [];
            const liRegex = /<li[^>]*>([\s\S]*?)<\/li>/gi;
            let li: RegExpExecArray | null;
            while ((li = liRegex.exec(inner)) !== null) {
                const text = stripPersonHashBrackets(stripHtmlTags(li[1]));
                if (text) items.push(`• ${text}`);
            }
            if (items.length > 0) blocks.push({kind: 'paragraph', text: items.join('\n')});
            continue;
        }
        if (tag === 'table') {
            const table = parseTableBlock(inner);
            if (table) blocks.push(table);
        }
    }

    return blocks;
}

/** Parse offline surface HTML (headers, KPI grids, embedded SVG charts, Q&A cards, and tables) into native blocks. */
export function parseRenderedHtmlDocument(raw: string): ParsedHtmlDocument {
    const cleaned = raw
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<style[\s\S]*?<\/style>/gi, '');

    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(cleaned);
    let title = titleMatch ? stripPersonHashBrackets(stripHtmlTags(titleMatch[1])) : undefined;
    let eyebrow: string | undefined;
    let subtitle: string | undefined;

    const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(cleaned);
    let body = bodyMatch ? bodyMatch[1] : cleaned;

    // Extract structured Filer document header so the host surface renders it cleanly without duplicate titles.
    body = replaceBalancedElements(
        body,
        'header',
        /<header\b[^>]*class="[^"]*\bfiler-header\b[^"]*"[^>]*>/gi,
        (_full, headerInner) => {
            const eyebrowMatch = /<p\b[^>]*class="[^"]*\bfiler-eyebrow\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(headerInner);
            const h1Match = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(headerInner);
            const subMatch = /<p\b[^>]*class="[^"]*\bfiler-subtitle\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(headerInner);
            if (eyebrowMatch) {
                const rawEyebrow = stripHtmlTags(eyebrowMatch[1]);
                eyebrow = formatSurfaceEyebrow(rawEyebrow) ?? (rawEyebrow || undefined);
            }
            if (h1Match) {
                const h1 = stripPersonHashBrackets(stripHtmlTags(h1Match[1]));
                if (h1) title = h1;
            }
            if (subMatch) {
                const sub = stripPersonHashBrackets(stripHtmlTags(subMatch[1]));
                if (sub) subtitle = sub;
            }
            return '';
        }
    );

    const blocks = parseFragmentBlocks(body);
    if (blocks.length === 0) {
        const fallback = stripPersonHashBrackets(stripHtmlTags(body));
        if (fallback) blocks.push({kind: 'paragraph', text: fallback});
    }

    return {
        ...(title ? {title} : {}),
        ...(eyebrow ? {eyebrow} : {}),
        ...(subtitle ? {subtitle} : {}),
        blocks
    };
}

function estimateColumnWidth(header: string, columnValues: string[]): number {
    const maxLen = Math.max(header.length, ...columnValues.map(v => Math.min(v.length, 32)));
    return Math.max(88, Math.min(220, maxLen * 7.5 + 24));
}

function RenderedBlocks({
    blocks,
    hideCharts
}: {
    blocks: ParsedHtmlBlock[];
    hideCharts?: boolean;
}) {
    return (
        <View style={{gap: 12}}>
            {blocks.map((block, index) => {
                if (block.kind === 'svg') {
                    if (hideCharts) return null;
                    return (
                        <View
                            key={`svg-${index}`}
                            style={{
                                borderRadius: 14,
                                overflow: 'hidden',
                                borderWidth: 1,
                                borderColor: palette.border,
                                backgroundColor: palette.surface,
                                aspectRatio: 16 / 9,
                                width: '100%'
                            }}>
                            <SvgXml xml={block.xml} width="100%" height="100%" />
                        </View>
                    );
                }
                if (block.kind === 'kpis') {
                    return (
                        <View
                            key={`kpi-${index}`}
                            style={{flexDirection: 'row', flexWrap: 'wrap', gap: 8}}>
                            {block.cards.map((card, cardIdx) => (
                                <View
                                    key={`kpi-${index}-${cardIdx}`}
                                    style={{
                                        flexGrow: 1,
                                        flexBasis: '45%',
                                        minWidth: 118,
                                        borderRadius: 12,
                                        padding: 12,
                                        gap: 3,
                                        backgroundColor: palette.surface,
                                        borderWidth: 1,
                                        borderColor: palette.border
                                    }}>
                                    <Text
                                        numberOfLines={1}
                                        style={{
                                            fontSize: 11,
                                            fontWeight: '700',
                                            letterSpacing: 0.4,
                                            color: palette.textMuted
                                        }}>
                                        {card.label.toUpperCase()}
                                    </Text>
                                    <Text
                                        numberOfLines={2}
                                        style={{
                                            fontSize: 18,
                                            fontWeight: '700',
                                            color: palette.text,
                                            fontVariant: ['tabular-nums']
                                        }}>
                                        {card.value}
                                    </Text>
                                    {card.meta ? (
                                        <Text numberOfLines={2} style={{fontSize: 11, color: palette.textMuted}}>
                                            {card.meta}
                                        </Text>
                                    ) : null}
                                </View>
                            ))}
                        </View>
                    );
                }
                if (block.kind === 'qaCard') {
                    return (
                        <View
                            key={`qa-${index}`}
                            style={{
                                borderRadius: 14,
                                borderWidth: 1,
                                borderColor: palette.border,
                                backgroundColor: palette.surface,
                                padding: 12,
                                gap: 10
                            }}>
                            <View style={{gap: 2}}>
                                <Text style={{fontSize: 15, fontWeight: '700', color: palette.text}}>
                                    {block.title}
                                </Text>
                                {block.meta ? (
                                    <Text style={{fontSize: 12, color: palette.textMuted}}>
                                        {block.meta}
                                    </Text>
                                ) : null}
                            </View>
                            <RenderedBlocks blocks={block.blocks} hideCharts={hideCharts} />
                        </View>
                    );
                }
                if (block.kind === 'heading') {
                    return (
                        <Text
                            key={`h-${index}`}
                            style={{
                                fontSize: block.level <= 1 ? 18 : block.level === 2 ? 15 : 14,
                                fontWeight: '700',
                                color: palette.text,
                                marginTop: block.level <= 1 ? 0 : 4
                            }}>
                            {block.text}
                        </Text>
                    );
                }
                if (block.kind === 'paragraph') {
                    return (
                        <Text
                            key={`p-${index}`}
                            selectable
                            style={{fontSize: 14, lineHeight: 20, color: palette.text}}>
                            {block.text}
                        </Text>
                    );
                }
                if (block.kind === 'kv') {
                    return (
                        <View
                            key={`kv-${index}`}
                            style={{
                                borderRadius: 12,
                                padding: 12,
                                gap: 10,
                                backgroundColor: palette.surface,
                                borderWidth: 1,
                                borderColor: palette.border
                            }}>
                            {block.entries.map((entry, entryIdx) => (
                                <View key={`kv-${index}-${entryIdx}`} style={{gap: 2}}>
                                    <Text style={{fontSize: 11, fontWeight: '700', letterSpacing: 0.4, color: palette.textMuted}}>
                                        {entry.label.toUpperCase()}
                                    </Text>
                                    <Text selectable style={{fontSize: 14, color: palette.text}}>
                                        {entry.value}
                                    </Text>
                                </View>
                            ))}
                        </View>
                    );
                }

                const colCount = Math.max(
                    block.headers.length,
                    ...block.rows.map(row => row.length)
                );
                const colWidths = Array.from({length: colCount}, (_, colIdx) =>
                    estimateColumnWidth(
                        block.headers[colIdx]?.label ?? '',
                        block.rows.map(row => row[colIdx] ?? '')
                    )
                );

                return (
                    <ScrollView
                        key={`tbl-${index}`}
                        horizontal
                        showsHorizontalScrollIndicator
                        style={{
                            borderRadius: 12,
                            borderWidth: 1,
                            borderColor: palette.border,
                            backgroundColor: palette.surface
                        }}>
                        <View>
                            {block.headers.length > 0 ? (
                                <View
                                    style={{
                                        flexDirection: 'row',
                                        backgroundColor: palette.surfaceSubtle,
                                        borderBottomWidth: 1,
                                        borderBottomColor: palette.border,
                                        paddingVertical: 8,
                                        paddingHorizontal: 6
                                    }}>
                                    {block.headers.map((header, cellIdx) => (
                                        <Text
                                            key={`th-${cellIdx}`}
                                            style={{
                                                width: colWidths[cellIdx] ?? 120,
                                                paddingHorizontal: 6,
                                                fontSize: 11,
                                                fontWeight: '700',
                                                letterSpacing: 0.3,
                                                textAlign: header.numeric ? 'right' : 'left',
                                                color: palette.textMuted
                                            }}>
                                            {header.label.toUpperCase()}
                                        </Text>
                                    ))}
                                </View>
                            ) : null}
                            {block.rows.map((row, rowIdx) => (
                                <View
                                    key={`tr-${rowIdx}`}
                                    style={{
                                        flexDirection: 'row',
                                        paddingVertical: 8,
                                        paddingHorizontal: 6,
                                        backgroundColor: rowIdx % 2 === 1 ? palette.surfaceSubtle : palette.surface,
                                        borderBottomWidth: rowIdx < block.rows.length - 1 ? 1 : 0,
                                        borderBottomColor: palette.border
                                    }}>
                                    {row.map((cell, cellIdx) => (
                                        <Text
                                            key={`td-${rowIdx}-${cellIdx}`}
                                            selectable
                                            style={{
                                                width: colWidths[cellIdx] ?? 120,
                                                paddingHorizontal: 6,
                                                fontSize: 13,
                                                lineHeight: 18,
                                                textAlign: block.headers[cellIdx]?.numeric ? 'right' : 'left',
                                                fontVariant: block.headers[cellIdx]?.numeric ? ['tabular-nums'] : undefined,
                                                color: palette.text
                                            }}>
                                            {cell}
                                        </Text>
                                    ))}
                                </View>
                            ))}
                        </View>
                    </ScrollView>
                );
            })}
        </View>
    );
}

export function RenderedHtmlView({
    document,
    showHeader = false,
    hideCharts = false
}: {
    document: ParsedHtmlDocument;
    showHeader?: boolean;
    hideCharts?: boolean;
}) {
    return (
        <View style={{gap: 12}}>
            {showHeader && (document.eyebrow || document.title || document.subtitle) ? (
                <View style={{gap: 3}}>
                    {document.eyebrow ? (
                        <Text style={{fontSize: 11, fontWeight: '700', letterSpacing: 0.6, color: palette.accent}}>
                            {document.eyebrow.toUpperCase()}
                        </Text>
                    ) : null}
                    {document.title ? (
                        <Text style={{fontSize: 20, fontWeight: '700', color: palette.text}}>
                            {document.title}
                        </Text>
                    ) : null}
                    {document.subtitle ? (
                        <Text style={{fontSize: 13, color: palette.textMuted}}>
                            {document.subtitle}
                        </Text>
                    ) : null}
                </View>
            ) : null}
            <RenderedBlocks blocks={document.blocks} hideCharts={hideCharts} />
        </View>
    );
}
