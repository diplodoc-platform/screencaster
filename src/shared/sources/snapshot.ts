import fs from 'node:fs/promises';
import path from 'node:path';

import {PRIVATE_DIRECTORY_MODE, PRIVATE_FILE_MODE} from '../config.js';
import {writePrivateJson} from '../private-files.js';

import {SOURCE_PERSIST} from './messages.js';
import {type DocumentSource, digest} from './reader.js';

export async function saveSource(
    directory: string,
    name: string,
    source: DocumentSource,
    markdown: string,
) {
    const raw = name + '.raw';
    const normalized = name + '.md';
    try {
        await fs.mkdir(directory, {recursive: true, mode: PRIVATE_DIRECTORY_MODE});
        const options = {mode: PRIVATE_FILE_MODE, flag: 'wx'};
        await fs.writeFile(path.join(directory, raw), source.raw, options);
        await fs.writeFile(path.join(directory, normalized), markdown, options);
        return {
            kind: source.kind,
            ...(source.requested ? {requestedId: digest(source.requested)} : {}),
            ...(source.location ? {sourceId: digest(source.location)} : {}),
            raw,
            sha256: source.sha256,
            normalized,
            normalizedSha256: digest(markdown),
        };
    } catch {
        throw new Error(SOURCE_PERSIST);
    }
}

export function saveSourceManifest(directory: string, entries: unknown[]) {
    try {
        writePrivateJson(path.join(directory, 'manifest.json'), {version: 1, entries});
    } catch {
        throw new Error(SOURCE_PERSIST);
    }
}
