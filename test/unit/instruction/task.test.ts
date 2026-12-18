import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {MAX_SOURCE_BYTES} from '../../../src/instruction/config.js';
import {loadTask, taskSchema} from '../../../src/instruction/task.js';
import {MAX_SOURCE_URL_CHARS} from '../../../src/shared/sources/config.js';
import {sourcePolicySchema, sourceUrlSchema} from '../../../src/shared/sources/reader.js';

let baseDirectory: string;
const url = 'https://app.example.org/#settings';
const instruction = {url: 'https://guide.test/intro.md'};
const digest = (input: string) => createHash('sha256').update(input).digest('hex');
const options = (id = 'run') => ({baseDirectory, directory: path.join(baseDirectory, id)});

beforeEach(async () => {
    baseDirectory = await mkdtemp(path.join(tmpdir(), 'screencaster-task-'));
});

afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(baseDirectory, {recursive: true, force: true});
});

describe('v2 task contract', () => {
    it('limits the original URL length before trimming whitespace', () => {
        const padded = url.padEnd(MAX_SOURCE_URL_CHARS);
        expect(sourceUrlSchema.parse(padded)).toBe(url);
        expect(sourceUrlSchema.safeParse(padded + ' ').success).toBe(false);
    });

    it('requires an HTTP(S) entry and one bounded instruction without embedded credentials', () => {
        for (const target of ['invalid', 'file:///public', 'https://user:pass@app.test']) {
            expect(taskSchema.safeParse({url: target, instruction}).success).toBe(false);
        }
        for (const input of [
            {},
            {file: 'job', ...instruction},
            {text: '  '},
            {text: 'Open', format: 'html'},
            {url: 'http://u:p@docs.test'},
            {file: 'x', sha256: 'bad'},
        ]) {
            expect(taskSchema.safeParse({url, instruction: input}).success).toBe(false);
        }
        expect(
            taskSchema.safeParse({url, instruction, parameters: {value: 'x'.repeat(66000)}})
                .success,
        ).toBe(false);
        expect(sourcePolicySchema.safeParse({allowedOrigins: ['bad']}).success).toBe(false);
        expect(
            sourcePolicySchema.safeParse({allowedOrigins: ['https://app.test/path']}).success,
        ).toBe(false);
    });

    it('loads one exact version from text, file and URL, preserving fragments and parameters', async () => {
        const text = '# Create ${name}';
        const parameters = {name: 'test'};
        const task = {url, instruction: {text}, parameters};
        const fromText = await loadTask(task, options('text'));
        expect(fromText).toEqual({source: {markdown: text, sha256: digest(text)}, parameters, url});
        await writeFile(path.join(baseDirectory, 'guide.md'), text);
        expect(await loadTask({...task, instruction: {file: 'guide.md'}}, options('file'))).toEqual(
            fromText,
        );
        const loader = vi.fn(async () => ({content: text}));
        expect(await loadTask({...task, instruction}, {...options('url'), loader})).toEqual(
            fromText,
        );
        expect(loader).toHaveBeenCalledOnce();
    });

    it('extracts static HTML and verifies source bytes before conversion', async () => {
        const html =
            '<h1>Steps</h1><ol start="2"><li>Open <a href="./item">a page</a></li><li>Save</li></ol><script>do not run</script><div hidden>private</div><table><tr><th>Title</th></tr><tr><td>Value</td></tr></table><pre><code>one\n  two</code></pre>';
        const loader = vi
            .fn()
            .mockResolvedValueOnce({location: '/guides/run.html?token=marker'})
            .mockResolvedValueOnce({content: html, contentType: 'text/html; charset=UTF-8'});
        const input = {url, instruction: {...instruction, sha256: digest(html)}};
        const {source} = await loadTask(input, {...options(), loader});
        expect(loader).toHaveBeenCalledTimes(2);
        expect(source.markdown).toContain('# Steps');
        expect(source.markdown).toContain(
            '2. Open [a page](https://guide.test/guides/item)\n3. Save',
        );
        expect(source.markdown).toContain('| Title |\n| --- |\n| Value |');
        expect(source.markdown).toContain('one\n  two');
        expect(source.markdown).not.toMatch(/do not run|private|marker/);
        const dir = path.join(options().directory, 'task');
        const manifest = await readFile(path.join(dir, 'manifest.json'), 'utf8');
        expect(manifest).not.toContain('marker');
        const [entry] = JSON.parse(manifest).entries;
        expect(entry).toMatchObject({
            kind: 'url',
            sha256: digest(html),
            normalizedSha256: digest(source.markdown),
        });
        expect(await readFile(path.join(dir, entry.raw), 'utf8')).toBe(html);
        expect(await readFile(path.join(dir, entry.normalized), 'utf8')).toBe(source.markdown);
        if (process.platform !== 'win32') {
            for (const file of ['manifest.json', entry.raw, entry.normalized])
                expect((await stat(path.join(dir, file))).mode % 0o1000).toBe(0o600);
        }
        await expect(
            loadTask(input, {...options('other'), loader: async () => ({content: 'wrong'})}),
        ).rejects.toThrow('SHA-256');
    });

    it('resolves file links against the source rather than cwd, leaving fenced code untouched', async () => {
        await mkdir(path.join(baseDirectory, 'docs'));
        const block = '~~~\n[x](literal)\n~~~';
        await writeFile(path.join(baseDirectory, 'docs', 'guide.md'), '[next](page.md)\n' + block);
        const {source} = await loadTask({url, instruction: {file: 'docs/guide.md'}}, options());
        expect(source.markdown).toBe('[next](docs/page.md)\n' + block);
    });

    it('recognizes HTML boundaries and preserves list numbering and escaped table cells', async () => {
        const load = async (id: string, content: string) => {
            const {source} = await loadTask(
                {url, instruction},
                {...options(id), loader: async () => ({content})},
            );
            return source.markdown;
        };
        expect(await load('plain', '<preview>text</preview>')).toBe('<preview>text</preview>');
        expect(await load('heading', '  <H1>Sign in settings</H1>')).toBe('# Sign in settings');
        const html =
            '<!DOCTYPE html><ol start="invalid"><li>One</li><li hidden>Skip</li><li>Two</li></ol>' +
            '<table><tr><td>A|B</td></tr></table>';
        const markdown = await load('document', html);
        expect(markdown).toContain('1. One\n2. Two');
        expect(markdown).toContain(String.raw`| A\|B |`);
    });

    it('checks each requested origin before following a redirect and omits cookies', async () => {
        const fetch = vi.fn(
            async () =>
                new Response(null, {status: 302, headers: {location: 'https://other.test/source'}}),
        );
        vi.stubGlobal('fetch', fetch);
        await expect(loadTask({url, instruction}, options())).rejects.toThrow('policy');
        expect(fetch).toHaveBeenCalledExactlyOnceWith(
            instruction.url,
            expect.objectContaining({credentials: 'omit', redirect: 'manual'}),
        );
        fetch
            .mockResolvedValueOnce(
                new Response(null, {
                    status: 302,
                    headers: {location: 'https://other.test/dir/source'},
                }),
            )
            .mockResolvedValueOnce(new Response('[go](index.md)'));
        const resolved = await loadTask(
            {url, instruction},
            {...options(), policy: {allowedOrigins: ['https://guide.test', 'https://other.test']}},
        );
        expect(resolved.source.markdown).toBe('[go](https://other.test/dir/index.md)');
        await expect(
            loadTask({url, instruction}, {...options('other'), policy: {allowedOrigins: []}}),
        ).rejects.toThrow('policy');
        expect(fetch).toHaveBeenCalledTimes(3);
    });

    it.each([
        '<title>Sign In</title><p>Enter your name</p>',
        '<h1>403 Forbidden</h1>',
        '<h1>500</h1>',
        '<title>Page Not Found | Help</title><p>Help</p>',
        '<h1>Вход — Сервис</h1>',
        '<input type=password><p>Welcome</p>',
        '<html><script>test</script></html>',
        '',
    ])('rejects unusable HTML', async (content) => {
        await expect(
            loadTask(
                {url, instruction},
                {...options(), loader: async () => ({content, contentType: 'text/html'})},
            ),
        ).rejects.toThrow();
    });

    it('rejects mismatched format, oversize sources and redirect loops', async () => {
        const text = 'a'.repeat(MAX_SOURCE_BYTES + 1);
        await writeFile(path.join(baseDirectory, 'guide.md'), text);
        await expect(loadTask({url, instruction: {file: 'guide.md'}}, options())).rejects.toThrow(
            'limit',
        );
        await expect(
            loadTask(
                {url, instruction: {...instruction, format: 'markdown'}},
                {...options(), loader: async () => ({content: '<html>Hi</html>'})},
            ),
        ).rejects.toThrow('format');
        await expect(
            loadTask(
                {url, instruction: {...instruction, format: 'html'}},
                {...options(), loader: async () => ({content: 'Hello'})},
            ),
        ).rejects.toThrow('format');
        vi.stubGlobal('fetch', async () => new Response(text));
        await expect(loadTask({url, instruction}, options())).rejects.toThrow('limit');
        await expect(
            loadTask(
                {url, instruction},
                {...options(), loader: async () => ({location: '/repeat'})},
            ),
        ).rejects.toThrow('limit');
    });

    it('cancels a pending custom loader and masks failure details', async () => {
        const controller = new AbortController();
        const loader = vi.fn(async () => new Promise<{content: string}>(() => {}));
        const pending = loadTask(
            {url, instruction},
            {...options(), loader, signal: controller.signal},
        );
        controller.abort('private-marker');
        await expect(pending).rejects.toThrow('cancelled');
        expect(loader).toHaveBeenCalledOnce();
        await expect(
            loadTask(
                {url, instruction},
                {
                    ...options(),
                    loader: async () => {
                        throw new Error('marker');
                    },
                },
            ),
        ).rejects.toThrow(/^Source could not be loaded$/);
    });
});
