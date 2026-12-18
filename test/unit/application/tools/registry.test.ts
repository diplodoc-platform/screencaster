import type {CaptureRun} from '../../../../src/application/capture-run.js';
import type {ProviderContext, ToolAdapter} from '../../../../src/application/tools/contracts.js';

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {stringify} from 'yaml';

import {collectExtensions} from '../../../../src/application/tools/extensions.js';
import {ToolRegistry} from '../../../../src/application/tools/registry.js';
import {CommandSession, hash} from '../../../../src/application/tools/command-session.js';
import {httpSchema} from '../../../../src/application/tools/command-transport.js';

const schema = {
    type: 'object',
    properties: {word: {type: 'string'}},
    required: ['word'],
    additionalProperties: false,
};
const metadata = {
    name: 'product_status',
    description: 'Read the product state',
    phase: 'capture',
    effect: 'read',
    inputSchema: schema,
};
const command = {
    ...metadata,
    resultFields: ['text'],
    exec: {
        executable: process.execPath,
        args: [
            '-e',
            'console.log(JSON.stringify({text:process.argv[1],secret:process.env.MARKER}))',
            '--',
            {arg: 'word'},
        ],
        env: {MARKER: {env: 'TEST_MARKER'}},
    },
};
const adapter = (tool: unknown): ToolAdapter => ({
    provider: 'commands',
    options: {inline: {version: 1, tools: [tool]}},
});
let root: string;
let context: ProviderContext;
const snapshot = vi.fn(async () => ({text: 'page'}));
const action = vi.fn(async () => ({result: 'applied'}));
beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'screencaster-tool-test-'));
    const run = {
        manifest: {status: 'running', steps: [{id: 1, status: 'running'}], unresolvedActions: []},
        flush: async () => {},
        snapshot,
        action,
    };
    context = {
        current: () => run as unknown as CaptureRun,
        baseDirectory: root,
        directory: root,
        env: {TEST_MARKER: 'synthetic-value'},
        signal: new AbortController().signal,
    };
});
afterEach(async () => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    await fs.rm(root, {recursive: true, force: true});
});

it('applies the same bounded argv contract to inline, JSON and YAML providers without shell expansion', async () => {
    const manifest = {version: 1, tools: [command]};
    await fs.writeFile(path.join(root, 'tools.yaml'), stringify(manifest));
    await fs.writeFile(path.join(root, 'tools.json'), JSON.stringify(manifest));
    const sources: ToolAdapter[] = [
        adapter(command),
        {provider: 'commands', options: {file: 'tools.yaml'}},
        {provider: 'commands', options: {file: 'tools.json'}},
    ];
    for (const source of sources) {
        const provider = await collectExtensions([source], context);
        const registry = new ToolRegistry(provider.tools, context);
        const word = '$(echo should-not-run) & example';
        const result = await registry.callTool(command.name, {word});
        expect(result.content).toEqual([{type: 'text', text: JSON.stringify({text: word})}]);
        expect((await registry.callTool(command.name, {word: 123})).isError).toBe(true);
        await provider.close();
    }
});

it('allows option-like arguments only after a literal end-of-options marker', async () => {
    const script = 'console.log(JSON.stringify({text:process.argv[2]}))';
    const exec = {executable: process.execPath, args: ['-e', script, 'fixed', {arg: 'word'}]};
    const provider = await collectExtensions(
        [
            adapter({...command, exec}),
            adapter({...command, name: 'literal_value'}),
            adapter({
                ...command,
                name: 'via_stdin',
                exec: {
                    executable: process.execPath,
                    args: [
                        '-e',
                        "console.log(JSON.stringify({text:require('node:fs').readFileSync(0,'utf8')}))",
                    ],
                    stdin: {arg: 'word'},
                },
            }),
        ],
        context,
    );
    const registry = new ToolRegistry(provider.tools, context);
    for (const word of ['--option', '--', '-x', '-']) {
        const result = await registry.callTool(command.name, {word});
        expect(result.isError).toBe(true);
        expect(result.content[0]).toMatchObject({text: expect.stringContaining('start with -')});
    }
    const valid = await registry.callTool(command.name, {word: 'non-flag'});
    expect(valid.content[0]).toMatchObject({text: '{"text":"non-flag"}'});
    for (const name of ['literal_value', 'via_stdin']) {
        const literal = await registry.callTool(name, {word: '--option'});
        expect(literal.content[0]).toMatchObject({text: '{"text":"--option"}'});
    }
    await provider.close();
});

it('rejects a flag before recording a mutation even when a separator follows it', async () => {
    const exec = {executable: process.execPath, args: ['-e', 'console.log("{}")']};
    const tool = adapter({
        ...command,
        effect: 'mutation',
        exec: {...exec, args: [...exec.args, 'fixed', {arg: 'word'}, '--']},
        check: exec,
        cleanup: exec,
    });
    const provider = await collectExtensions([tool], {...context, allowMutations: true});
    const registry = new ToolRegistry(provider.tools, context);
    const result = await registry.callTool(command.name, {word: '--option'});
    expect(result.isError).toBe(true);
    expect(await fs.readdir(root)).toEqual([]);
    await provider.close();
});

it('rejects duplicate names and ambiguous or invalid command declarations at registration', async () => {
    for (const sources of [
        [adapter(command), adapter(command)],
        [adapter({...command, name: 'screencaster_open'})],
        [adapter({...command, effect: undefined})],
        [adapter({...command, effect: 'mutation'})],
        [adapter({...command, exec: {...command.exec, shell: true}})],
        [adapter({...command, exec: {...command.exec, args: [{arg: 'missing'}]}})],
        [adapter({...command, inputSchema: {type: 'string'}})],
        [{provider: 'commands', options: {file: 'unused.json', inline: {}}}],
        [{provider: 'commands', options: {}}],
    ]) {
        await expect(collectExtensions(sources as ToolAdapter[], context)).rejects.toThrow();
    }
});

it('limits child output, hides secrets, and stops on timeout', async () => {
    for (const code of [
        'console.log(JSON.stringify({text:process.env.MARKER}))',
        'console.log(JSON.stringify({text:"x".repeat(90000)}))',
        'console.error(process.env.MARKER);process.exit(1)',
        'setInterval(()=>{},1000)',
    ]) {
        const spec = {
            ...command,
            timeoutMs: code.startsWith('setInterval') ? 100 : 5000,
            exec: {...command.exec, args: ['-e', code]},
        };
        const {tools} = await collectExtensions([adapter(spec)], context);
        const result = await new ToolRegistry(tools, context).callTool(command.name, {
            word: 'hello',
        });
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result)).not.toContain('synthetic-value');
    }
});

it('rejects malformed command URLs and non-origin grants without throwing during validation', () => {
    const url = 'https://example.test/state';
    const valid = {method: 'POST', url, postReadUrl: url, allowedOrigins: ['https://example.test']};
    expect(httpSchema.safeParse(valid).success).toBe(true);
    for (const invalid of [
        {url: 'https:example.test'},
        {url: 'file:///local'},
        {postReadUrl: 'not a URL'},
        {allowedOrigins: ['https://[']},
        {allowedOrigins: ['https://example.test/path']},
        {allowedOrigins: ['ftp://example.test']},
    ]) {
        expect(httpSchema.safeParse({...valid, ...invalid}).success).toBe(false);
    }
});

it('requires a fixed allowed origin and prevents redirects and credential echoes', async () => {
    const fetch = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response(JSON.stringify({text: 'synthetic-value'})));
    const http = {
        method: 'GET',
        url: 'https://example.test/state',
        allowedOrigins: ['https://example.test'],
        headers: {authorization: {env: 'TEST_MARKER'}},
        query: {q: {arg: 'word'}},
    };
    const tool = {...metadata, resultFields: ['text'], http};
    await expect(
        collectExtensions(
            [adapter({...tool, http: {...http, url: 'https://other.test/'}})],
            context,
        ),
    ).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    const {tools} = await collectExtensions([adapter(tool)], context);
    const result = await new ToolRegistry(tools, context).callTool(tool.name, {word: '--&foo'});
    expect(fetch).toHaveBeenCalledWith(
        new URL('https://example.test/state?q=--%26foo'),
        expect.objectContaining({redirect: 'error'}),
    );
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain('synthetic-value');
});

it('gives custom tools guarded capabilities and cleans up factories on failure', async () => {
    const file = path.join(root, 'product.mjs');
    await fs.writeFile(
        file,
        `
      import fs from 'node:fs/promises';
      export function createTools(options,{baseDirectory}){
        return {version:1,close(){return fs.writeFile(baseDirectory+'/closed','ok')},tools:[
            {...${JSON.stringify(metadata)},async handler({word},context){
                if(word==='fail')throw new Error('private-error');
                return {snapshot:await context.snapshot(),canAct:Boolean(context.action)};
            }},
            {...${JSON.stringify(metadata)},name:'product_select',effect:'interact',handler({word},context){
                return context.action('browser_click',{ref:word});
            }}
        ]};
      }`,
    );
    const source = {module: './product.mjs'};
    const {tools, close} = await collectExtensions([source], context);
    const registry = new ToolRegistry(tools, context);
    const answer = await registry.callTool(metadata.name, {word: 'inspect'});
    expect(answer.content[0]).toMatchObject({
        text: JSON.stringify({snapshot: {text: 'page'}, canAct: false}),
    });
    expect(JSON.stringify(await registry.callTool(metadata.name, {word: 'fail'}))).not.toContain(
        'private-error',
    );
    await registry.callTool('product_select', {word: 'e1'});
    expect(action).toHaveBeenCalledWith('browser_click', {ref: 'e1'}, context.signal);
    await close();
    await fs.unlink(path.join(root, 'closed'));
    await expect(collectExtensions([source, {module: './missing.mjs'}], context)).rejects.toThrow();
    expect(await fs.readFile(path.join(root, 'closed'), 'utf8')).toBe('ok');
});

it('preserves UTF-16 key ordering for persisted operation IDs', async () => {
    const manifest = hash('key-order');
    const session = new CommandSession(root, manifest);
    const keys = {'\uE000': 5, '\u{10000}': 4, ä: 3, a: 2, Z: 1};
    const apply = vi.fn(async () => 'confirmed');
    await session.execute('test', 1, {nested: keys}, apply);
    const journal = JSON.parse(
        await fs.readFile(path.join(root, 'commands-' + manifest + '.json'), 'utf8'),
    );
    // The surrogate pair for U+10000 sorts before U+E000 by its first code unit.
    const canonical = '["test",1,{"nested":{"Z":1,"a":2,"ä":3,"\u{10000}":4,"\uE000":5}}]';
    expect(journal.operations[0].id).toBe(hash(canonical));
    const recovered = new CommandSession(root, manifest);
    const reversed = Object.fromEntries(Object.entries(keys).reverse());
    await recovered.execute('test', 1, {nested: reversed}, apply);
    expect(apply).toHaveBeenCalledTimes(1);
});

it('persists intent before dispatch, reuses confirmed results and refuses uncertain retries', async () => {
    const identity = hash('test-session');
    const session = new CommandSession(root, identity);
    const apply = vi.fn(async () => {
        const record = await fs.readFile(path.join(root, 'commands-' + identity + '.json'), 'utf8');
        expect(record).toContain('"pending"');
        expect(record).not.toContain('synthetic-argument');
        return '{"created":true}';
    });
    const args = {target: 'synthetic-argument'};
    await session.execute('test', 1, args, apply);
    const recovered = new CommandSession(root, identity);
    expect(await recovered.execute('test', 1, args, apply)).toEqual('{"created":true}');
    expect(apply).toHaveBeenCalledTimes(1);
    await expect(
        recovered.execute('test', 2, args, async () => {
            throw new Error('lost receipt');
        }),
    ).rejects.toThrow('unconfirmed');
    await expect(
        new CommandSession(root, identity).execute('test', 2, args, apply),
    ).rejects.toThrow('unconfirmed');
    expect(apply).toHaveBeenCalledTimes(1);
});

it('verifies ownership before cleanup, and does not replay an uncertain cleanup after restart', async () => {
    const manifest = hash('test-manifest');
    const session = new CommandSession(root, manifest);
    await session.execute('owned', 1, {}, async () => '{}');
    const cleanup = vi.fn(async () => {
        throw new Error('interrupted');
    });
    session.register('owned', {
        check: async () => ({owner: 'somebody-else', state: 'owned'}),
        cleanup,
        timeoutMs: 200,
    });
    await expect(session.close()).rejects.toThrow('unconfirmed');
    expect(cleanup).not.toHaveBeenCalled();
    session.register('owned', {
        check: async (_s, owner) => ({owner, state: 'owned'}),
        cleanup,
        timeoutMs: 200,
    });
    await expect(session.close()).rejects.toThrow('unconfirmed');
    const recovered = new CommandSession(root, manifest);
    recovered.register('owned', {
        check: async (_s, owner) => ({owner, state: 'absent'}),
        cleanup,
        timeoutMs: 200,
    });
    await recovered.close();
    expect(cleanup).toHaveBeenCalledTimes(1);
});

it('requires host opt-in and explicit lifecycle commands for owned writes', async () => {
    const exec = (script: string) => ({
        executable: process.execPath,
        args: [
            '-e',
            `const fs=require('node:fs');const owner=process.env.SCREENCASTER_OPERATION_ID;${script}`,
        ],
    });
    const tool = adapter({
        ...metadata,
        effect: 'mutation',
        resultFields: ['ok'],
        exec: exec(
            "fs.writeFileSync('owned',owner,{flag:'wx'});console.log(JSON.stringify({ok:true,owner}))",
        ),
        check: exec(
            "const state=!fs.existsSync('owned')?'absent':fs.readFileSync('owned','utf8')===owner?'owned':'other';console.log(JSON.stringify({owner,state}))",
        ),
        cleanup: exec("fs.unlinkSync('owned'); console.log('{}')"),
    });
    await expect(collectExtensions([tool], context)).rejects.toThrow();
    const provider = await collectExtensions([tool], {...context, allowMutations: true});
    const registry = new ToolRegistry(provider.tools, context);
    for (let i = 0; i < 2; i++) {
        const result = await registry.callTool(metadata.name, {word: 'hello'});
        expect(result.content).toEqual([{type: 'text', text: '{"ok":true}'}]);
    }
    await provider.close();
    await expect(fs.stat(path.join(root, 'owned'))).rejects.toMatchObject({code: 'ENOENT'});
});
