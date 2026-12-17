import type {CaptureRun} from '../capture-run.js';

import fs from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';

import {MAX_COMPLETION_EVIDENCE_CHARS} from '../config.js';
import {ARTIFACT_NAME_PATTERN} from '../patterns.js';
import {instructionPlanSchema} from '../../instruction/plan.js';
import {editProposalSchema} from '../../media/timeline/editing.js';
import {readHarness} from '../../agent/read-harness.js';
import {screenshotOptionsSchema} from '../../browser/capture/screenshot.js';
import {imagePreview} from '../../media/preview/image-preview.js';
import {summarizeReceipt} from '../../shared/receipt/index.js';

import {TOOL_DESCRIPTIONS} from './descriptions.js';
import {SPECIFY_AN_ID_TO_BEGIN_OR_STATUS_AND} from './messages.js';
import {ToolError, defineTool} from './registry.js';

const artifactName = z.string().regex(ARTIFACT_NAME_PATTERN);

export function captureTools(current: () => CaptureRun) {
    return [
        defineTool(
            'screencaster_help',
            TOOL_DESCRIPTIONS.screencaster_help,
            z
                .object({
                    topic: z
                        .enum([
                            'overview',
                            'decompose',
                            'execute',
                            'configuration',
                            'media',
                            'illustrations',
                        ])
                        .optional(),
                })
                .strict(),
            (input) => readHarness(input.topic),
        ),
        defineTool(
            'screencaster_plan',
            TOOL_DESCRIPTIONS.screencaster_plan,
            z.object({plan: instructionPlanSchema}).strict(),
            async (input) => {
                const result = current().registerPlan(input.plan);
                await current().flush();
                return result;
            },
        ),
        defineTool(
            'screencaster_step',
            TOOL_DESCRIPTIONS.screencaster_step,
            z
                .object({
                    id: z.number().int().positive().optional(),
                    status: z.enum(['success', 'fail', 'skipped']).optional(),
                    evidence: z.string().optional(),
                })
                .strict(),
            async (input) => {
                if (
                    input.id !== undefined &&
                    input.status === undefined &&
                    input.evidence === undefined
                ) {
                    current().beginStep(input.id);
                } else if (input.id === undefined && input.status && input.evidence) {
                    current().completeStep(input.status, input.evidence);
                } else {
                    throw new ToolError(SPECIFY_AN_ID_TO_BEGIN_OR_STATUS_AND);
                }
                await current().flush();
                return current().manifest.steps;
            },
        ),
        defineTool(
            'browser_snapshot',
            TOOL_DESCRIPTIONS.browser_snapshot,
            z
                .object({
                    query: z.string().optional(),
                    offset: z.number().int().nonnegative().optional(),
                    maxChars: z.number().int().positive().optional(),
                })
                .strict(),
            (input) => current().snapshot(input),
        ),
        defineTool('browser_tools', TOOL_DESCRIPTIONS.browser_tools, z.object({}).strict(), () =>
            current().browser.availableTools(),
        ),
        defineTool(
            'browser_action',
            TOOL_DESCRIPTIONS.browser_action,
            z.object({name: z.string(), arguments: z.record(z.string(), z.unknown())}).strict(),
            async (input, signal) => {
                const action = await current().action(input.name, input.arguments, signal);
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({
                                actionId: action.actionId,
                                receipt: summarizeReceipt(
                                    (action.result.content ?? [])
                                        .filter((part) => part.type === 'text')
                                        .map((part) => part.text ?? '')
                                        .join('\n'),
                                ),
                                snapshot: action.snapshot,
                            }),
                        },
                        ...(action.result.content ?? []).filter((part) => part.type === 'image'),
                    ],
                };
            },
        ),
        defineTool(
            'screencaster_screenshot',
            TOOL_DESCRIPTIONS.screencaster_screenshot,
            screenshotOptionsSchema.extend({name: artifactName.optional()}),
            async (input) => {
                const selected = current();
                const artifact = await selected.screenshot(input);
                const png = await fs.readFile(path.join(selected.directory, artifact.path));
                const preview = await imagePreview(png);
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({...artifact, preview: preview.dimensions}),
                        },
                        preview.image,
                    ],
                };
            },
        ),
        defineTool(
            'screencaster_resolve',
            TOOL_DESCRIPTIONS.screencaster_resolve,
            z
                .object({
                    id: z.number().int().positive(),
                    outcome: z.enum(['applied', 'not-applied']),
                    evidence: z.string().trim().min(1).max(MAX_COMPLETION_EVIDENCE_CHARS),
                })
                .strict(),
            (input) => current().resolveAction(input.id, input.outcome, input.evidence),
        ),
        defineTool(
            'screencaster_edit_proposal',
            TOOL_DESCRIPTIONS.screencaster_edit_proposal,
            z.object({stepId: z.number().int().positive(), proposal: editProposalSchema}).strict(),
            async (input) => {
                const result = current().proposeEdit(input.stepId, input.proposal);
                await current().flush();
                return result;
            },
        ),
        defineTool(
            'screencaster_state',
            TOOL_DESCRIPTIONS.screencaster_state,
            z.object({}).strict(),
            () => ({directory: current().directory, ...current().manifest}),
        ),
    ];
}
