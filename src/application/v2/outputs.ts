import type {InstructionPlan} from '../../instruction/plan.js';
import type {Artifact, CaptureRun, RunManifest} from '../capture-run.js';
import type {V2Config} from './schema.js';

import fs from 'node:fs/promises';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';

import {validateCaptions, webVtt} from '../../media/audio/captions.js';
import {timelineSchema} from '../../media/export/export-input.js';
import {mediaJournalSchema} from '../../media/recording/journal.js';
import {scanFrames, sha256} from '../../media/recording/recording.js';
import {validateFrameMap} from '../../media/timeline/time-map.js';
import {MAX_RASTER_BYTES, MILLISECONDS_PER_SECOND} from '../../shared/config.js';
import {readJson} from '../../shared/private-files.js';
import {decodeRaster, rasterMetadata} from '../../shared/raster.js';

type Results = Pick<CaptureRun, 'manifest' | 'instructionPlan' | 'directory' | 'flush'>;
type Artifacts = Map<string, Artifact>;
type Completion = {taskComplete: boolean; outputsComplete: boolean; verified: boolean};

function taskComplete(manifest: RunManifest, plan: InstructionPlan) {
    return (
        plan.sourceSha256 === manifest.source?.sha256 &&
        manifest.unresolvedActions.length === 0 &&
        manifest.steps.length === plan.steps.length &&
        manifest.steps.some((step) => step.status === 'success') &&
        plan.steps.every((step, index) => {
            const result = manifest.steps[index];
            return (
                result.id === step.id &&
                Boolean(result.evidence?.trim()) &&
                (result.status === 'success' ||
                    (result.status === 'skipped' && Boolean(step.condition)))
            );
        })
    );
}

function hasExport(artifacts: Artifacts, name: string, data: string[]) {
    return (
        artifacts.get(path.join(name, 'video.webm'))?.kind === 'video' &&
        artifacts.get(path.join(name, 'raw.webm'))?.kind === 'video' &&
        ['timeline.json', ...data].every(
            (file) => artifacts.get(path.join(name, file))?.kind === 'media-data',
        )
    );
}

function hasProducts(
    manifest: RunManifest,
    plan: InstructionPlan,
    config: V2Config,
    artifacts: Artifacts,
) {
    const {screenshots, video, narration} = config.outputs;
    const steps = new Set(
        manifest.steps.filter((step) => step.status === 'success').map((step) => step.id),
    );
    const images = new Map(
        manifest.artifacts
            .filter((a) => a.kind === 'screenshot' && a.stepId !== undefined && steps.has(a.stepId))
            .map((a) => [a.path, a.stepId]),
    );
    if (screenshots?.required && !images.size) return false;
    for (const step of plan.steps) {
        if (step.screenshots?.some((name) => images.get(name + '.png') !== step.id)) return false;
    }
    if (video || config.capture?.video) {
        if (
            !manifest.artifacts.some((a) => a.kind === 'recording') ||
            artifacts.get('media-events.json')?.kind !== 'actions'
        )
            return false;
    }
    if (video && !hasExport(artifacts, video.name, ['metrics.json'])) return false;
    if (
        narration &&
        !hasExport(artifacts, narration.name, [
            'audio.wav',
            'narration.json',
            ...(narration.captions ? ['captions.vtt', 'captions.json'] : []),
        ])
    )
        return false;
    return Boolean(screenshots?.required || video || config.capture?.video);
}

const originalSchema = z.object({path: z.string(), sha256: z.string()});

async function validScreenshot(file: string, size: number, image: Artifact, artifacts: Artifacts) {
    if (size > MAX_RASTER_BYTES) return false;
    const bytes = await fs.readFile(file);
    if (rasterMetadata(bytes).format !== 'png') return false;
    const {width, height} = decodeRaster(bytes);
    if (width !== image.metadata?.pixelWidth || height !== image.metadata?.pixelHeight)
        return false;
    const original = originalSchema.parse(image.metadata.original);
    if (!image.derivedFrom) return original.path === image.path && original.sha256 === image.sha256;
    const clean = artifacts.get(original.path);
    return (
        clean?.kind === 'screenshot-original' &&
        clean.stepId === image.stepId &&
        clean.sha256 === original.sha256 &&
        isDeepStrictEqual(image.derivedFrom, original)
    );
}

async function validFiles(directory: string, artifacts: Artifacts, signal?: AbortSignal) {
    for (const artifact of artifacts.values()) {
        const file = path.resolve(directory, artifact.path);
        const relative = path.relative(directory, file);
        if (
            relative !== artifact.path ||
            relative.startsWith('..') ||
            path.isAbsolute(relative) ||
            (await fs.realpath(file)) !== file
        )
            return false;
        const stat = await fs.lstat(file);
        if (!stat.isFile() || !stat.size || (await sha256(file, signal)) !== artifact.sha256)
            return false;
        if (
            (artifact.kind === 'screenshot' || artifact.kind === 'screenshot-original') &&
            !(await validScreenshot(file, stat.size, artifact, artifacts))
        )
            return false;
    }
    return true;
}

function exportTimeline(directory: string, name: string, raw: Artifact, artifacts: Artifacts) {
    const timeline = timelineSchema.parse(readJson(path.join(directory, name, 'timeline.json')));
    validateFrameMap(timeline.segments);
    const last = timeline.segments.at(-1);
    if (
        timeline.sourceSha256 !== raw.sha256 ||
        artifacts.get(path.join(name, 'raw.webm'))?.sha256 !== raw.sha256 ||
        artifacts.get(path.join(name, 'video.webm'))?.sha256 !== timeline.videoSha256 ||
        !last ||
        last.sourceEnd > timeline.sourceFrames ||
        last.outputEnd !== timeline.outputFrames
    )
        return undefined;
    return timeline;
}

function validNarration(directory: string, journal: z.output<typeof mediaJournalSchema>) {
    const expected = journal.steps.flatMap((step) => {
        if (step.status !== 'success' || step.skipped || !step.text.trim()) return [];
        const anchor = journal.actions.find(
            (action) =>
                action.step === step.id &&
                action.kind === 'interaction' &&
                action.outcome === 'returned',
        );
        return anchor?.id ? [{id: step.id, text: step.text, actionId: anchor.id}] : [];
    });
    return (
        expected.length > 0 &&
        isDeepStrictEqual(readJson(path.join(directory, 'narration.json')), expected)
    );
}

async function validMedia(
    directory: string,
    config: V2Config,
    artifacts: Artifacts,
    signal?: AbortSignal,
) {
    const {video, narration} = config.outputs;
    const raw = Array.from(artifacts.values()).find((a) => a.kind === 'recording');
    if (!raw) return !video && !config.capture?.video;
    const journal = mediaJournalSchema.parse(readJson(path.join(directory, 'media-events.json')));
    if (
        journal.selectedRecording !== path.basename(raw.path) ||
        journal.sourceSha256 !== raw.sha256
    )
        return false;
    if (!video) {
        // A raw-only run has no export step to decode and validate the captured frames.
        await scanFrames(path.join(directory, raw.path), undefined, {signal});
        return !narration;
    }
    const silent = exportTimeline(directory, video.name, raw, artifacts);
    if (!silent?.retainedFramesVerified) return false;
    if (!narration) return true;
    const timeline = exportTimeline(directory, narration.name, raw, artifacts);
    if (
        !timeline ||
        timeline.fps !== silent.fps ||
        timeline.sourceFrames !== silent.sourceFrames ||
        timeline.audioSha256 !== artifacts.get(path.join(narration.name, 'audio.wav'))?.sha256
    )
        return false;
    const dir = path.join(directory, narration.name);
    if (!validNarration(dir, journal)) return false;
    if (!narration.captions) return true;
    const captions = validateCaptions(readJson(path.join(dir, 'captions.json')));
    return (
        captions.length > 0 &&
        isDeepStrictEqual(timeline.captions, captions) &&
        captions.every(
            (cue) => cue.endMs <= (timeline.outputFrames / timeline.fps) * MILLISECONDS_PER_SECOND,
        ) &&
        (await fs.readFile(path.join(dir, 'captions.vtt'), 'utf8')) === webVtt(captions)
    );
}

// The export pipeline verifies frame order and source identity before registration.
// Recheck the registered bytes and links without regenerating or modifying artifacts.
export async function verifyRunOutputs(
    run: Results,
    config: V2Config,
    signal?: AbortSignal,
): Promise<Completion> {
    const result = {taskComplete: false, outputsComplete: false, verified: false};
    try {
        await run.flush();
        const {instructionPlan: plan, directory, manifest} = run;
        if (!plan) return result;
        result.taskComplete =
            taskComplete(manifest, plan) &&
            isDeepStrictEqual(readJson(path.join(directory, 'plan.json')), plan) &&
            (await sha256(path.join(directory, 'instruction.md'), signal)) === plan.sourceSha256;
        const artifacts = new Map(manifest.artifacts.map((a) => [a.path, a]));
        result.outputsComplete = hasProducts(manifest, plan, config, artifacts);
        result.verified =
            result.taskComplete &&
            result.outputsComplete &&
            manifest.status === 'completed' &&
            !manifest.error &&
            artifacts.size === manifest.artifacts.length &&
            (await validFiles(directory, artifacts, signal)) &&
            (await validMedia(directory, config, artifacts, signal));
    } catch {
        // Missing, unreadable or malformed artifacts cannot establish completion.
        result.verified = false;
    }
    return result;
}
