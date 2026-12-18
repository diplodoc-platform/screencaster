import {expect, it} from 'vitest';

import {recordingEnabled} from '../../../src/application/output-options.js';

it.each([
    [undefined, false, undefined],
    [false, false, false],
    [true, false, true],
    [undefined, true, true],
    [true, true, true],
] as const)(
    'resolves recording=%s with video export=%s to %s',
    (recording, exportVideo, expected) => {
        expect(recordingEnabled(recording, exportVideo ? {video: {}} : {})).toBe(expected);
    },
);

it('never enables a video export against an explicit recording refusal', () => {
    expect(() => recordingEnabled(false, {video: {}})).toThrow('requires recording');
});
