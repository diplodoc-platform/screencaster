import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const preload = new URL('../test/fixtures/v2-browser.mjs', import.meta.url);
const fixture = new URL('../test/fixtures/v2-agent.mjs', import.meta.url);
const scenarios = [
    ['codex', 'success'],
    ['claude', 'success'],
    ['codex', 'missing'],
    ['claude', 'refusal'],
    ['codex', 'retry'],
];

async function testScenario(cli, root, provider, scenario, cwd = tmpdir()) {
    const file = path.join(root, 'launch.json');
    const input = {
        version: 2,
        task: {
            url: 'https://fixture.invalid/',
            instruction: {text: 'Capture the visible heading.'},
            parameters: {scenario},
        },
        adapters: {agent: {provider, options: {executable: './' + provider + '.mjs'}}},
        outputs: {screenshots: {required: true}},
        agent: {timeoutMs: 30000},
    };
    await fs.writeFile(file, JSON.stringify(input), {mode: 0o600});
    const run = await promisify(execFile)(
        process.execPath,
        ['--import', preload.href, cli, '--config', file],
        {
            cwd,
            timeout: 45000,
            env: {
                PATH: path.dirname(process.execPath),
                HOME: root,
                TMPDIR: tmpdir(),
                SystemRoot: process.env.SystemRoot,
            },
        },
    ).catch((error) => {
        if (error.code !== 1 || !error.stdout) throw error;
        return error;
    });
    const {directory, result} = JSON.parse(run.stdout);
    const missing = scenario === 'missing';
    const refusal = scenario === 'refusal';
    const failed = missing || refusal;
    assert.equal(
        result.status,
        failed ? 'failed' : 'completed',
        JSON.stringify({provider, scenario, phase: result.phase, error: result.error}),
    );
    assert.equal(run.code ?? 0, failed ? 1 : 0);
    assert.equal(result.agent, provider);
    assert.deepEqual(result.browser, {
        headless: true,
        viewport: {width: 1280, height: 720},
        deviceScaleFactor: 1,
    });
    if (refusal) assert.equal(result.phase, 'execution');
    assert.equal(result.taskComplete, !refusal);
    assert.equal(result.outputsComplete, !failed);
    assert.equal(result.verified, !failed);
    assert.equal(result.visual, 'pending');
    assert.equal(result.publication, 'draft');
    assert.equal(result.cleanup, 'complete');
    assert.equal(result.tools.calls, 5 - Number(missing) + Number(scenario === 'retry'));
    assert.deepEqual(result.usage, {inputTokens: 1, outputTokens: 2});
    if (missing) assert.match(result.error, /incomplete/);
    if (refusal) assert.match(result.error, /Agent did not complete/);
    assert.equal(path.dirname(directory), path.join(root, 'runs'));
    assert.deepEqual(
        result,
        JSON.parse(await fs.readFile(path.join(directory, 'result.json'), 'utf8')),
    );
    const images = result.artifacts.filter((a) => a.kind === 'screenshot');
    assert.equal(images.length, missing ? 0 : 1);
    if (!missing) {
        const [image] = images;
        assert.equal(image.path, path.join('capture', 'heading.png'));
        const bytes = await fs.readFile(path.join(directory, image.path));
        assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
        assert.equal(createHash('sha256').update(bytes).digest('hex'), image.sha256);
    }
    process.stdout.write('Passed synthetic ' + provider + ' ' + scenario + '\n');
    return {directory, result};
}

export async function testV2(cli, workspace) {
    const root = await fs.realpath(
        await fs.mkdtemp(path.join(tmpdir(), 'screencaster-batch-test-')),
    );
    try {
        for (const provider of ['codex', 'claude']) {
            const agent = path.join(root, provider + '.mjs');
            await fs.copyFile(fixture, agent);
            await fs.chmod(agent, 0o700);
        }
        for (const [provider, scenario] of scenarios) {
            const first = await testScenario(cli, root, provider, scenario);
            if (workspace && provider === 'codex' && scenario === 'success') {
                const second = await testScenario(cli, root, provider, scenario, workspace);
                assert.notEqual(first.directory, second.directory);
                assert.deepEqual(first.result.tools, second.result.tools);
                assert.deepEqual(first.result.artifacts, second.result.artifacts);
            }
        }
        assert.equal(
            (await fs.readdir(path.join(root, 'runs'))).length,
            scenarios.length + Number(Boolean(workspace)),
        );
    } finally {
        await fs.rm(root, {force: true, recursive: true});
    }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    await testV2(fileURLToPath(new URL('../build/cli.js', import.meta.url)));
}
