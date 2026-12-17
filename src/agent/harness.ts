import type {DocumentSource, SourceOptions} from '../shared/sources/reader.js';
import type {HarnessTopic} from './read-harness.js';

import {realpath} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';

import {sanitizeForModel} from '../shared/sanitize-for-model.js';
import {MAX_SOURCE_PATH_CHARS} from '../shared/sources/config.js';
import {SOURCE_CANCELLED, SOURCE_FORMAT} from '../shared/sources/messages.js';
import {
    isHtml,
    localSourceSchema,
    readSource,
    remoteSourceSchema,
} from '../shared/sources/reader.js';
import {saveSource, saveSourceManifest} from '../shared/sources/snapshot.js';

import {
    AUTONOMOUS_GUIDANCE,
    MAX_HARNESS_BYTES,
    MAX_PROJECT_SKILLS,
    MAX_SKILL_REFERENCES,
} from './config.js';
import {
    HARNESS_LIMIT,
    INVALID_HARNESS,
    INVALID_REFERENCE,
    PACKAGED_HARNESS_FAILED,
} from './messages.js';
import {MARKDOWN_FILE, REFERENCE_LINK, UNSAFE_REFERENCE} from './patterns.js';
import {readHarness} from './read-harness.js';

export const harnessSchema = z.strictObject({
    skills: z
        .array(z.union([localSourceSchema, remoteSourceSchema]))
        .max(MAX_PROJECT_SKILLS)
        .optional(),
});

type Skill = {kind: 'file' | 'url'; location: string; links: Set<string>};
type HarnessOptions = SourceOptions & {media?: boolean; illustrations?: boolean};
type Entry = Awaited<ReturnType<typeof saveSource>> & {
    type: 'packaged' | 'skill' | 'reference';
    skill?: number;
};

function links(markdown: string) {
    const paths = new Set<string>();
    for (const match of markdown.matchAll(REFERENCE_LINK)) {
        const link = match[1] ?? match[2];
        if (link.length <= MAX_SOURCE_PATH_CHARS) paths.add(link);
    }
    return paths;
}

function checkActive(signal?: AbortSignal) {
    if (signal?.aborted) throw new Error(SOURCE_CANCELLED);
}

async function referenceSource(skill: Skill, target: string, options: SourceOptions) {
    if (!skill || !skill.links.has(target) || UNSAFE_REFERENCE.test(target))
        throw new Error(INVALID_REFERENCE);
    if (skill.kind === 'url') {
        if (!URL.canParse(target, skill.location)) throw new Error(INVALID_REFERENCE);
        const url = new URL(target, skill.location);
        // Keep the original root's origin as the default boundary, even for absolute links.
        const policy = {
            allowedOrigins: options.policy?.allowedOrigins ?? [new URL(skill.location).origin],
        };
        return readSource({url: url.href}, {...options, policy});
    }
    if (path.isAbsolute(target) || URL.canParse(target)) throw new Error(INVALID_REFERENCE);
    let file: string;
    try {
        const root = await realpath(path.dirname(skill.location));
        const candidate = decodeURIComponent(target.split('#')[0]);
        if (!MARKDOWN_FILE.test(candidate)) throw new Error(INVALID_REFERENCE);
        file = await realpath(path.resolve(root, candidate));
        const relative = path.relative(root, file);
        if (
            relative.startsWith('..' + path.sep) ||
            relative === '..' ||
            path.isAbsolute(relative) ||
            !MARKDOWN_FILE.test(file)
        )
            throw new Error(INVALID_REFERENCE);
    } catch {
        throw new Error(INVALID_REFERENCE);
    }
    return readSource({file}, options);
}

async function packaged(topic: HarnessTopic, options: SourceOptions) {
    let text: string;
    try {
        text = await readHarness(topic);
    } catch {
        throw new Error(PACKAGED_HARNESS_FAILED);
    }
    return readSource({text}, options);
}

export async function loadHarness(config: z.input<typeof harnessSchema>, options: HarnessOptions) {
    const parsed = harnessSchema.safeParse(config);
    if (!parsed.success) throw new Error(INVALID_HARNESS);
    const directory = path.join(options.directory, 'harness');
    const entries: Entry[] = [];
    const skills: Skill[] = [];
    let bytes = 0;
    async function record(
        source: DocumentSource,
        name: string,
        type: Entry['type'],
        skill?: number,
    ) {
        checkActive(options.signal);
        if (source.kind !== 'text' && isHtml(source)) throw new Error(SOURCE_FORMAT);
        bytes += source.raw.length;
        if (bytes > MAX_HARNESS_BYTES) throw new Error(HARNESS_LIMIT);
        const markdown = sanitizeForModel(source.text);
        entries.push({type, skill, ...(await saveSource(directory, name, source, markdown))});
        return markdown;
    }

    const topics: HarnessTopic[] = ['overview', 'decompose', 'execute'];
    if (options.media) topics.push('media');
    if (options.illustrations) topics.push('illustrations');
    const sections = [AUTONOMOUS_GUIDANCE];
    for (const topic of topics) {
        checkActive(options.signal);
        sections.push(await record(await packaged(topic, options), topic, 'packaged'));
    }
    for (const [index, input] of (parsed.data.skills ?? []).entries()) {
        const source = await readSource(input, options);
        if (!source.location || source.kind === 'text') throw new Error(INVALID_HARNESS);
        const markdown = await record(source, 'skill-' + index, 'skill', index);
        sections.push('## Project skill ' + index + '\n\n' + markdown);
        skills.push({kind: source.kind, location: source.location, links: links(markdown)});
    }
    checkActive(options.signal);
    saveSourceManifest(directory, entries);

    const references = new Map<string, Promise<string>>();
    async function readReference(index: number, target: string, signal?: AbortSignal) {
        const active =
            signal && options.signal
                ? AbortSignal.any([signal, options.signal])
                : (signal ?? options.signal);
        checkActive(active);
        if (
            !Number.isSafeInteger(index) ||
            index < 0 ||
            index >= skills.length ||
            typeof target !== 'string' ||
            target.length > MAX_SOURCE_PATH_CHARS
        )
            throw new Error(INVALID_REFERENCE);
        const key = JSON.stringify([index, target]);
        const cached = references.get(key);
        if (cached) return cached;
        const id = references.size;
        if (id >= MAX_SKILL_REFERENCES) throw new Error(HARNESS_LIMIT);
        const pending = referenceSource(skills[index], target, {...options, signal: active}).then(
            async (source) => {
                checkActive(active);
                const markdown = await record(source, 'reference-' + id, 'reference', index);
                saveSourceManifest(directory, entries);
                checkActive(active);
                return markdown;
            },
        );
        references.set(key, pending);
        return pending;
    }
    return {instructions: sections.join('\n\n'), readReference};
}
