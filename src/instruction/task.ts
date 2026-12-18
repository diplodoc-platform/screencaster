import type {InstructionSource} from './source.js';
import type {DocumentSource, SourceOptions} from '../shared/sources/reader.js';

import path from 'node:path';
import {z} from 'zod';

import {MAX_SOURCE_BYTES, MAX_SOURCE_URL_CHARS} from '../shared/sources/config.js';
import {SOURCE_CANCELLED, SOURCE_FORMAT, SOURCE_LIMIT} from '../shared/sources/messages.js';
import {
    checkedText,
    isHtml,
    localSourceSchema,
    readSource,
    remoteSourceSchema,
    sourceUrlSchema,
} from '../shared/sources/reader.js';
import {saveSource, saveSourceManifest} from '../shared/sources/snapshot.js';

import {MAX_TASK_PARAMETERS_BYTES} from './config.js';
import {extractHtml} from './html.js';
import {INVALID_TASK_INPUT} from './messages.js';
import {ACCESS_QUERY, HTML_DOCUMENT_PATTERN, MD_DESTINATION, MD_FENCE} from './patterns.js';
import {loadInstruction} from './source.js';

const format = z.enum(['markdown', 'html']).optional();
export const taskSchema = z.strictObject({
    url: sourceUrlSchema,
    instruction: z.union([
        z.strictObject({
            text: z
                .string()
                .min(1)
                .refine(
                    (t) =>
                        Boolean(t.trim()) &&
                        !t.includes('\0') &&
                        Buffer.byteLength(t) <= MAX_SOURCE_BYTES,
                ),
        }),
        localSourceSchema.extend({format}),
        remoteSourceSchema.extend({format}),
    ]),
    parameters: z
        .record(z.string(), z.unknown())
        .refine((value) => {
            try {
                return Buffer.byteLength(JSON.stringify(value)) <= MAX_TASK_PARAMETERS_BYTES;
            } catch {
                return false;
            }
        })
        .optional(),
});

export type Task = z.input<typeof taskSchema>;
export type LoadedTask = {
    url: string;
    source: InstructionSource;
    parameters: Record<string, unknown>;
};

function resolveTarget(target: string, source: DocumentSource, base: string) {
    if (target.length > MAX_SOURCE_URL_CHARS) return undefined;
    if (target.startsWith('#')) return target;
    if (source.kind === 'file' && !URL.canParse(target)) {
        if (!source.location || path.isAbsolute(target)) return undefined;
        const resolved = path.resolve(path.dirname(source.location), target);
        return path.relative(base, resolved).split(path.sep).join('/');
    }
    if (!URL.canParse(target, source.location)) return undefined;
    const url = new URL(target, source.location);
    if (!sourceUrlSchema.safeParse(url.href).success) return undefined;
    if (Array.from(url.searchParams.keys()).some((key) => ACCESS_QUERY.test(key))) url.search = '';
    return url.href;
}

function resolveMarkdown(text: string, link: (target: string) => string | undefined) {
    let fence: string | undefined;
    return text
        .split('\n')
        .map((line) => {
            const delimiter = MD_FENCE.exec(line)?.[1];
            if (delimiter) {
                if (!fence) fence = delimiter;
                else if (delimiter.startsWith(fence)) fence = undefined;
                return line;
            }
            if (fence || line.includes('`')) return line;
            return line.replace(MD_DESTINATION, (_, target: string) => {
                const url = link(target);
                return url ? '](' + url + ')' : ']';
            });
        })
        .join('\n');
}

export async function loadTask(task: Task, options: SourceOptions): Promise<LoadedTask> {
    const parsed = taskSchema.safeParse(task);
    if (!parsed.success) throw new Error(INVALID_TASK_INPUT);
    const {instruction, url, parameters = {}} = parsed.data;
    const document = await readSource(instruction, options);
    // A short relative link may expand to a long absolute URL many times.
    let linkBytes = 0;
    const link = (target: string) => {
        const resolved = resolveTarget(target, document, options.baseDirectory);
        if (resolved) linkBytes += Buffer.byteLength(resolved);
        if (linkBytes > MAX_SOURCE_BYTES) throw new Error(SOURCE_LIMIT);
        return resolved;
    };
    let text = document.text;
    if (!('text' in instruction)) {
        const html = isHtml(document);
        if ((instruction.format === 'markdown' && html) || (instruction.format === 'html' && !html))
            throw new Error(SOURCE_FORMAT);
        text = html ? extractHtml(text, link) : resolveMarkdown(text, link);
    } else if (HTML_DOCUMENT_PATTERN.test(text)) throw new Error(SOURCE_FORMAT);
    const source = await loadInstruction({text: checkedText(text)});
    if (options.signal?.aborted) throw new Error(SOURCE_CANCELLED);
    const directory = path.join(options.directory, 'task');
    const entry = await saveSource(directory, 'instruction', document, source.markdown);
    saveSourceManifest(directory, [entry]);
    if (options.signal?.aborted) throw new Error(SOURCE_CANCELLED);
    return {source, url, parameters};
}
