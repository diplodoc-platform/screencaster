import type {RunManifest} from '../../../src/application/capture-run.js';

import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';

import {verifyRunOutputs} from '../../../src/application/v2/outputs.js';
import {v2Schema} from '../../../src/application/v2/schema.js';
import {validatePlan} from '../../../src/instruction/plan.js';
import {webVtt} from '../../../src/media/audio/captions.js';
import {encodePng} from '../../../src/shared/raster.js';

let directory: string;
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const text = 'Open the project and show its name';
const source = {markdown: text, sha256: digest(text)};
const step = {
    id: 1,
    sourceQuote: text,
    actionText: 'Open project',
    expectedResult: 'Visible name',
    screenshots: ['project'],
};
const input = {
    version: 2,
    task: {url: 'https://example.test', instruction: {text}},
    adapters: {agent: {provider: 'codex'}},
    outputs: {screenshots: {required: true}},
};
const config = v2Schema.parse(input);
const png = encodePng({width: 1, height: 1, data: Buffer.from([1, 2, 3, 255])});

beforeEach(async () => {
    directory = await realpath(await mkdtemp(path.join(tmpdir(), 'verified-v2-')));
});
afterEach(async () => {
    await rm(directory, {force: true, recursive: true});
});

async function runFixture() {
    const plan = validatePlan({sourceSha256: source.sha256, steps: [step]}, source);
    await writeFile(path.join(directory, 'instruction.md'), text);
    await writeFile(path.join(directory, 'plan.json'), JSON.stringify(plan));
    const original = {path: 'project.png', sha256: digest(png)};
    await writeFile(path.join(directory, original.path), png);
    const manifest: RunManifest = {
        id: 'run',
        source,
        status: 'completed',
        steps: [{id: 1, status: 'success', evidence: 'Project visible'}],
        unresolvedActions: [],
        artifacts: [
            {
                ...original,
                stepId: 1,
                kind: 'screenshot',
                metadata: {original, pixelWidth: 1, pixelHeight: 1},
            },
        ],
    };
    return {directory, manifest, instructionPlan: plan, flush: vi.fn(async () => {})};
}

it('links the required PNG to a completed step and checks bytes, plan and evidence', async () => {
    const run = await runFixture();
    expect(await verifyRunOutputs(run, config)).toEqual({
        taskComplete: true,
        outputsComplete: true,
        verified: true,
    });
    expect(run.flush).toHaveBeenCalledOnce();
    await writeFile(path.join(directory, 'project.png'), 'changed');
    expect((await verifyRunOutputs(run, config)).verified).toBe(false);
    await writeFile(path.join(directory, 'plan.json'), '{}');
    expect((await verifyRunOutputs(run, config)).taskComplete).toBe(false);
});

it.each(['wrong-step', 'wrong-name', 'missing'])(
    'refuses incomplete products even with a claimed successful task (%s)',
    async (mode) => {
        const run = await runFixture();
        if (mode === 'wrong-step') run.manifest.artifacts[0].stepId = 2;
        if (mode === 'wrong-name') run.manifest.artifacts[0].path = 'another.png';
        if (mode === 'missing') run.manifest.artifacts = [];
        expect(await verifyRunOutputs(run, config)).toEqual({
            taskComplete: true,
            outputsComplete: false,
            verified: false,
        });
    },
);

it('prevents unknown actions, hidden skips and missing evidence from succeeding', async () => {
    const run = await runFixture();
    run.manifest.unresolvedActions.push({id: 1, tool: 'click'});
    expect((await verifyRunOutputs(run, config)).taskComplete).toBe(false);
    run.manifest.unresolvedActions = [];
    run.manifest.steps[0].status = 'skipped';
    expect((await verifyRunOutputs(run, config)).taskComplete).toBe(false);
    run.manifest.steps[0].status = 'success';
    run.manifest.steps[0].evidence = ' ';
    expect((await verifyRunOutputs(run, config)).taskComplete).toBe(false);
});

it('refuses altered derivation links and requires the actual clean original', async () => {
    const run = await runFixture();
    const image = run.manifest.artifacts[0];
    const clean = {path: 'clean.png', sha256: digest(png)};
    image.derivedFrom = clean;
    image.metadata = {...image.metadata, original: clean};
    expect((await verifyRunOutputs(run, config)).verified).toBe(false);
    run.manifest.artifacts.push({
        ...clean,
        kind: 'screenshot-original',
        metadata: image.metadata,
        stepId: 1,
    });
    await writeFile(path.join(directory, clean.path), png);
    expect((await verifyRunOutputs(run, config)).verified).toBe(true);
    await writeFile(path.join(directory, clean.path), 'wrong');
    expect((await verifyRunOutputs(run, config)).verified).toBe(false);
});

it('rejects duplicate or unsafe planned screenshot names without breaking old plans', () => {
    const check = (screenshots?: string[]) =>
        validatePlan(
            {sourceSha256: source.sha256, steps: [step, {...step, id: 2, screenshots}]},
            source,
        );
    expect(check().steps).toHaveLength(2);
    for (const names of [['../p'], ['empty.png'], ['Project'], ['same', 'same']])
        expect(() => check(names)).toThrow();
});

it('requires the complete video, narration and caption registration chain', async () => {
    const run = await runFixture();
    const media = v2Schema.parse({...input, outputs: {video: {}, narration: {captions: true}}});
    const add = async (file: string, kind: string, bytes: string) => {
        const local = path.join(directory, file);
        await mkdir(path.dirname(local), {recursive: true});
        await writeFile(local, bytes);
        run.manifest.artifacts.push({path: file, kind, sha256: digest(bytes)});
    };
    await add('recording.webm', 'recording', 'raw');
    await add(
        'media-events.json',
        'actions',
        JSON.stringify({
            selectedRecording: 'recording.webm',
            sourceSha256: digest('raw'),
            clockErrors: 0,
            writeErrors: 0,
            steps: [{id: 1, text: step.actionText, status: 'success'}],
            actions: [
                {
                    id: 1,
                    step: 1,
                    tool: 'browser_click',
                    kind: 'interaction',
                    outcome: 'returned',
                    startMs: 1,
                    endMs: 2,
                },
            ],
            clocks: [],
        }),
    );
    const timeline = {
        sourceSha256: digest('raw'),
        videoSha256: digest('video'),
        retainedFramesVerified: true,
        sourceFrames: 1,
        outputFrames: 1,
        fps: 1,
        segments: [{sourceStart: 0, sourceEnd: 1, outputStart: 0, outputEnd: 1}],
    };
    for (const name of ['walkthrough', 'narrated']) {
        await add(path.join(name, 'video.webm'), 'video', 'video');
        await add(path.join(name, 'raw.webm'), 'video', 'raw');
    }
    await add(path.join('walkthrough', 'metrics.json'), 'media-data', '{}');
    await add(path.join('walkthrough', 'timeline.json'), 'media-data', JSON.stringify(timeline));
    expect((await verifyRunOutputs(run, media)).outputsComplete).toBe(false);
    const captions = [{startMs: 0, endMs: 1000, text: 'Caption'}];
    await add(path.join('narrated', 'audio.wav'), 'media-data', 'audio');
    const phrases = (actionId: number) =>
        JSON.stringify([{id: 1, text: step.actionText, actionId}]);
    const phrasePath = path.join('narrated', 'narration.json');
    await add(phrasePath, 'media-data', phrases(2));
    await add(
        path.join('narrated', 'timeline.json'),
        'media-data',
        JSON.stringify({...timeline, audioSha256: digest('audio'), captions}),
    );
    await add(path.join('narrated', 'captions.json'), 'media-data', JSON.stringify(captions));
    expect((await verifyRunOutputs(run, media)).outputsComplete).toBe(false);
    await add(path.join('narrated', 'captions.vtt'), 'media-data', webVtt(captions));
    expect((await verifyRunOutputs(run, media)).verified).toBe(false);
    await writeFile(path.join(directory, phrasePath), phrases(1));
    const phraseArtifact = run.manifest.artifacts.find((entry) => entry.path === phrasePath);
    if (!phraseArtifact) throw new Error('Missing narration fixture');
    phraseArtifact.sha256 = digest(phrases(1));
    expect((await verifyRunOutputs(run, media)).verified).toBe(true);
    await writeFile(path.join(directory, 'narrated', 'audio.wav'), 'changed');
    expect((await verifyRunOutputs(run, media)).verified).toBe(false);
});
