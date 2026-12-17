import {mkdir, mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {loadHarness} from '../../../src/agent/harness.js';
import {readHarness} from '../../../src/agent/read-harness.js';
import {digest} from '../../../src/shared/sources/reader.js';

let baseDirectory: string;
const skill = 'guides/SKILL.md';
const remote = 'https://guides.test/doc';
const options = () => ({baseDirectory, directory: path.join(baseDirectory, 'run')});
const manifest = () => readFile(path.join(options().directory, 'harness', 'manifest.json'), 'utf8');

beforeEach(async () => {
    baseDirectory = await mkdtemp(path.join(tmpdir(), 'screencaster-harness-'));
    await mkdir(path.join(baseDirectory, 'guides'));
});

afterEach(async () => {
    await rm(baseDirectory, {recursive: true, force: true});
});

describe('run-scoped agent guidance', () => {
    it('always supplies the packaged harness and only relevant references', async () => {
        const {instructions, readReference} = await loadHarness({}, options());
        expect(instructions).toContain(await readHarness());
        expect(instructions).toContain(await readHarness('decompose'));
        expect(instructions).not.toContain(await readHarness('media'));
        expect(instructions).not.toContain(await readHarness('configuration'));
        await expect(readReference(0, 'file.md')).rejects.toThrow('reference');
    });

    it('keeps skills in order, loads references lazily and freezes their bytes', async () => {
        const root = '# Local\n[Read](example.md)';
        await writeFile(path.join(baseDirectory, skill), root);
        const loader = vi.fn(async () => ({content: '# Remote'}));
        const {instructions, readReference} = await loadHarness(
            {skills: [{file: skill, sha256: digest(root)}, {url: remote}]},
            {...options(), media: true, loader},
        );
        expect(instructions).toContain(await readHarness('media'));
        expect(instructions.indexOf('# Local')).toBeLessThan(instructions.indexOf('# Remote'));
        expect(loader).toHaveBeenCalledOnce();
        const file = path.join(baseDirectory, 'guides', 'example.md');
        await writeFile(file, '# First');
        expect(await readReference(0, 'example.md')).toEqual('# First');
        await writeFile(file, '# Changed');
        expect(await readReference(0, 'example.md')).toEqual('# First');
        const entries = JSON.parse(await manifest()).entries;
        expect(entries.slice(-3)).toMatchObject([
            {type: 'skill', skill: 0, sha256: digest(root)},
            {type: 'skill', skill: 1},
            {type: 'reference', skill: 0, normalizedSha256: digest('# First')},
        ]);
        expect(await manifest()).not.toContain(baseDirectory);
    });

    it('resolves remote links against the final URL and checks absolute links and redirects', async () => {
        const loader = vi
            .fn()
            .mockResolvedValueOnce({location: '/version/SKILL.md?token=marker'})
            .mockResolvedValueOnce({
                content:
                    '[Reference](notes.md) and [extern](https://other.test/x.md) and [redirect](bad.md)',
            })
            .mockResolvedValueOnce({content: 'trusted'})
            .mockResolvedValueOnce({location: 'https://other.test/x.md'});
        const {readReference} = await loadHarness(
            {skills: [{url: remote}]},
            {...options(), loader},
        );
        expect(loader).toHaveBeenCalledTimes(2);
        expect(
            await Promise.all([readReference(0, 'notes.md'), readReference(0, 'notes.md')]),
        ).toEqual(['trusted', 'trusted']);
        expect(loader.mock.calls[2][0].url).toBe('https://guides.test/version/notes.md');
        await expect(readReference(0, 'https://other.test/x.md')).rejects.toThrow('policy');
        await expect(readReference(0, 'bad.md')).rejects.toThrow('policy');
        expect(loader).toHaveBeenCalledTimes(4);
        expect(await manifest()).not.toContain('marker');
    });

    it('denies local file escapes, out-of-scope symlinks, and undeclared links', async () => {
        await writeFile(
            path.join(baseDirectory, skill),
            '[A](../private.md) [B](alias.md) [C](file.txt)',
        );
        await writeFile(path.join(baseDirectory, 'private.md'), 'private');
        if (process.platform !== 'win32')
            await symlink('../private.md', path.join(baseDirectory, 'guides', 'alias.md'));
        await writeFile(path.join(baseDirectory, 'guides', 'other.md'), 'other');
        const {readReference} = await loadHarness({skills: [{file: skill}]}, options());
        for (const target of ['../private.md', 'alias.md', 'file.txt', 'other.md']) {
            await expect(readReference(0, target)).rejects.toThrow('reference');
        }
    });
    it('rejects missing roots, mismatched hashes, HTML and cancelled requests', async () => {
        const loader = vi.fn(async () => ({content: '<html>login</html>'}));
        await expect(loadHarness({skills: [{file: skill}]}, options())).rejects.toThrow('Source');
        const opts = {...options(), directory: path.join(baseDirectory, 'wrong'), loader};
        await expect(
            loadHarness({skills: [{url: remote, sha256: digest('expected')}]}, opts),
        ).rejects.toThrow('SHA-256');
        await expect(
            loadHarness(
                {skills: [{url: remote}]},
                {...opts, directory: path.join(baseDirectory, 'html')},
            ),
        ).rejects.toThrow('format');
        await expect(
            loadHarness({skills: [{url: remote}]}, {...opts, signal: AbortSignal.abort()}),
        ).rejects.toThrow('cancelled');
        expect(loader).toHaveBeenCalledTimes(2);
    });
});
