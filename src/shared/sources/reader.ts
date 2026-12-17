import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';

import {HTML_DOCTYPE, HTML_EXTENSION, HTML_OPENING_TAG, SHA256_PATTERN} from './patterns.js';
import {
    HTML_MEDIA_TYPES,
    MAX_REDIRECTS,
    MAX_SOURCE_BYTES,
    MAX_SOURCE_ORIGINS,
    MAX_SOURCE_PATH_CHARS,
    MAX_SOURCE_URL_CHARS,
    PLAINTEXT_MEDIA_TYPES,
    REDIRECT_STATUSES,
    SOURCE_ACCEPT,
    SOURCE_TIMEOUT_MS,
} from './config.js';
import {
    SOURCE_CANCELLED,
    SOURCE_FAILED,
    SOURCE_FORBIDDEN,
    SOURCE_FORMAT,
    SOURCE_HASH,
    SOURCE_INVALID,
    SOURCE_LIMIT,
    SOURCE_TIMEOUT,
} from './messages.js';

// A trusted adapter handles one request. Redirect decisions stay with this reader.
type SourceResponse = {content: string | Uint8Array; contentType?: string} | {location: string};
export type SourceLoader = (input: {url: string; signal: AbortSignal}) => Promise<SourceResponse>;
export type SourceOptions = {
    baseDirectory: string;
    directory: string;
    policy?: {allowedOrigins?: string[]};
    loader?: SourceLoader;
    signal?: AbortSignal;
};

export const sourceUrlSchema = z
    .string()
    .max(MAX_SOURCE_URL_CHARS)
    .check(z.url())
    .refine((value) => {
        try {
            const url = new URL(value);
            return (
                (url.protocol === 'https:' || url.protocol === 'http:') &&
                !url.username &&
                !url.password
            );
        } catch {
            return false;
        }
    });
export const sourcePolicySchema = z
    .object({
        allowedOrigins: z
            .array(
                sourceUrlSchema.refine(
                    (value) => URL.canParse(value) && new URL(value).origin === value,
                ),
            )
            .max(MAX_SOURCE_ORIGINS)
            .optional(),
    })
    .strict();
const sha256 = z.string().regex(SHA256_PATTERN).optional();
export const localSourceSchema = z
    .object({
        file: z
            .string()
            .min(1)
            .max(MAX_SOURCE_PATH_CHARS)
            .refine((value) => Boolean(value.trim()) && !value.includes('\0')),
        sha256,
    })
    .strict();
export const remoteSourceSchema = z.object({url: sourceUrlSchema, sha256}).strict();

type Source =
    {text: string} | z.infer<typeof localSourceSchema> | z.infer<typeof remoteSourceSchema>;
export type DocumentSource = {
    raw: Buffer;
    text: string;
    sha256: string;
    kind: 'text' | 'file' | 'url';
    // Private in-memory resolution base. Never serialize a URL or filesystem path.
    location?: string;
    requested?: string;
    contentType?: string;
};

class SourceError extends Error {}

export function digest(data: string | Uint8Array) {
    return createHash('sha256').update(data).digest('hex');
}

export function checkedText(text: string) {
    if (!text.trim() || text.includes('\0')) throw new SourceError(SOURCE_INVALID);
    if (Buffer.byteLength(text) > MAX_SOURCE_BYTES) throw new SourceError(SOURCE_LIMIT);
    return text;
}

export function isHtml(source: DocumentSource): boolean {
    if (source.contentType !== undefined && typeof source.contentType !== 'string')
        throw new SourceError(SOURCE_FORMAT);
    const type = source.contentType?.split(';')[0].trim().toLowerCase();
    if (type && HTML_MEDIA_TYPES.has(type)) return true;
    if (type && !PLAINTEXT_MEDIA_TYPES.has(type)) throw new SourceError(SOURCE_FORMAT);
    return (
        HTML_DOCTYPE.test(source.text) ||
        HTML_OPENING_TAG.test(source.text) ||
        (source.kind === 'file' && HTML_EXTENSION.test(source.location ?? ''))
    );
}

async function fromFile(file: string, signal: AbortSignal) {
    const handle = await open(
        file,
        // File flags must be combined atomically to prevent following a swapped symlink.
        // eslint-disable-next-line no-bitwise
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
        const stat = await handle.stat();
        if (!stat.isFile()) throw new SourceError(SOURCE_FORBIDDEN);
        if (stat.size > MAX_SOURCE_BYTES) throw new SourceError(SOURCE_LIMIT);
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of handle.createReadStream({
            signal,
            autoClose: false,
            end: MAX_SOURCE_BYTES,
        })) {
            size += chunk.length;
            if (size > MAX_SOURCE_BYTES) throw new SourceError(SOURCE_LIMIT);
            chunks.push(chunk);
        }
        return Buffer.concat(chunks);
    } finally {
        await handle.close();
    }
}

const fetchOne: SourceLoader = async ({url, signal}) => {
    const response = await fetch(url, {
        signal,
        redirect: 'manual',
        headers: {Accept: SOURCE_ACCEPT},
        credentials: 'omit',
    });
    try {
        const redirect = response.headers.get('location');
        if (REDIRECT_STATUSES.has(response.status) && redirect) return {location: redirect};
        if (!response.ok || !response.body) throw new SourceError(SOURCE_FAILED);
        if (Number(response.headers.get('content-length')) > MAX_SOURCE_BYTES)
            throw new SourceError(SOURCE_LIMIT);
        const chunks: Uint8Array[] = [];
        let size = 0;
        for await (const chunk of response.body) {
            size += chunk.byteLength;
            if (size > MAX_SOURCE_BYTES) throw new SourceError(SOURCE_LIMIT);
            chunks.push(chunk);
        }
        return {
            content: Buffer.concat(chunks),
            contentType: response.headers.get('content-type') ?? undefined,
        };
    } finally {
        await response.body?.cancel().catch(() => {});
    }
};

async function loadHop(loader: SourceLoader, url: string, signal: AbortSignal) {
    signal.throwIfAborted();
    let fail: (error: Error) => void;
    const promise = new Promise<never>((_, reject) => {
        fail = reject;
    });
    const abort = () => fail(new SourceError(SOURCE_CANCELLED));
    signal.addEventListener('abort', abort, {once: true});
    try {
        return await Promise.race([loader({url, signal}), promise]);
    } finally {
        signal.removeEventListener('abort', abort);
    }
}

async function fromUrl(requested: string, options: SourceOptions, signal: AbortSignal) {
    let url = new URL(requested);
    const allowed = options.policy?.allowedOrigins ?? [url.origin];
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
        if (!sourceUrlSchema.safeParse(url.href).success || !allowed.includes(url.origin)) {
            throw new SourceError(SOURCE_FORBIDDEN);
        }
        const response = await loadHop(options.loader ?? fetchOne, url.href, signal);
        if ('location' in response) {
            if (!response.location || typeof response.location !== 'string')
                throw new SourceError(SOURCE_FAILED);
            url = new URL(response.location, url);
            continue;
        }
        if (typeof response.content !== 'string' && !(response.content instanceof Uint8Array))
            throw new SourceError(SOURCE_FAILED);
        if (Buffer.byteLength(response.content) > MAX_SOURCE_BYTES)
            throw new SourceError(SOURCE_LIMIT);
        return {
            raw: Buffer.from(response.content),
            contentType: response.contentType,
            location: url.href,
            requested,
        };
    }
    throw new SourceError(SOURCE_LIMIT);
}

export async function readSource(source: Source, options: SourceOptions): Promise<DocumentSource> {
    const timeout = AbortSignal.timeout(SOURCE_TIMEOUT_MS);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    try {
        signal.throwIfAborted();
        let data: Omit<DocumentSource, 'sha256' | 'text'>;
        if ('text' in source) {
            data = {kind: 'text', raw: Buffer.from(checkedText(source.text))};
        } else if ('file' in source) {
            const location = path.resolve(options.baseDirectory, source.file);
            data = {kind: 'file', location, raw: await fromFile(location, signal)};
        } else {
            data = {kind: 'url', ...(await fromUrl(source.url, options, signal))};
        }
        signal.throwIfAborted();
        const hash = digest(data.raw);
        if ('sha256' in source && source.sha256 && hash !== source.sha256)
            throw new SourceError(SOURCE_HASH);
        const text = checkedText(new TextDecoder('utf-8', {fatal: true}).decode(data.raw));
        return {...data, text, sha256: hash};
    } catch (error) {
        if (options.signal?.aborted) throw new SourceError(SOURCE_CANCELLED);
        if (timeout.aborted) throw new SourceError(SOURCE_TIMEOUT);
        throw error instanceof SourceError ? error : new SourceError(SOURCE_FAILED);
    }
}
