import type {MigrationOptions} from '../../../src/application/v2/migration.js';

import path from 'node:path';
import {expect, it} from 'vitest';

import {migrateLaunch} from '../../../src/application/v2/migration.js';
import {MIGRATION_ERRORS, V2_ERRORS} from '../../../src/application/v2/messages.js';

const url = 'https://app.example.com';
const legacy = {version: 1, directory: 'runs', browser: {url}};
const options: MigrationOptions = {
    cwd: path.resolve('host'),
    sourceDirectory: 'old',
    targetDirectory: 'new',
    agent: {provider: 'claude'},
    task: {instruction: {file: 'guide.md'}},
};
const fromOld = (file: string) => path.join('..', 'old', file);

it('relocates the public v1 fixture in memory with explicit task and agent selection', () => {
    const input = {
        ...legacy,
        $schema: './run.config.schema.json',
        browser: {url, video: true, headless: true, viewport: {width: 1440, height: 1000}},
        envFile: '.env',
        authentication: {module: './host/authentication.js', options: {login: {env: 'LOGIN'}}},
        tts: {provider: 'speechkit', options: {apiKey: {file: './private-key'}}},
        policy: {rules: [{origin: url, pathPrefix: '/', actions: ['read', 'act']}]},
        screenshotPolicy: {requireRedaction: false},
        outputs: {
            video: {highlights: true},
            screenshots: {highlight: true},
            narration: {captions: true},
        },
    };
    const previous = structuredClone(input);
    const result = migrateLaunch(input, {...options, ffmpegPath: './new/ffmpeg'});
    expect(input).toEqual(previous);
    expect(result).toMatchObject({
        complete: true,
        issues: [],
        config: {
            version: 2,
            $schema: fromOld('run.config.schema.json'),
            task: {url, ...options.task},
            runtime: {
                directory: fromOld('runs'),
                envFile: fromOld('.env'),
                executables: {ffmpeg: '.' + path.sep + 'ffmpeg'},
            },
            browser: {headless: true, viewport: input.browser.viewport},
            capture: {video: true, screenshots: input.screenshotPolicy},
            policy: {browser: {inline: input.policy}},
            adapters: {
                agent: options.agent,
                authentication: {
                    module: fromOld('host/authentication.js'),
                    options: input.authentication.options,
                },
                tts: {provider: 'speechkit', options: {apiKey: {file: fromOld('private-key')}}},
            },
            outputs: {
                video: {name: 'walkthrough', highlights: true},
                narration: {name: 'narrated', captions: true},
                screenshots: {highlight: true, required: false},
            },
        },
    });
});

it('returns a non-runnable draft for missing legacy and autonomous selections', () => {
    const result = migrateLaunch(
        {version: 1, outputs: {screenshots: {highlight: true}}},
        {...options, agent: undefined, task: undefined},
    );
    expect(result).toMatchObject({
        complete: false,
        draft: {outputs: {screenshots: {highlight: true}}},
        issues: expect.arrayContaining([
            MIGRATION_ERRORS.url,
            MIGRATION_ERRORS.instruction,
            MIGRATION_ERRORS.directory,
            MIGRATION_ERRORS.agent,
            V2_ERRORS.product,
        ]),
    });
    if (!result.complete) expect(result.draft).not.toHaveProperty('version');
});

it.each([{}, {video: false}, {video: true}])(
    'preserves explicit and omitted recording flags %#',
    (browser) => {
        const result = migrateLaunch(
            {...legacy, browser: {url, ...browser}},
            {...options, requireScreenshots: true},
        );
        if (!result.complete) throw new Error('Expected complete migration');
        expect(result.config.outputs).toEqual({screenshots: {required: true}});
        if ('video' in browser) expect(result.config.capture?.video).toBe(browser.video);
        else expect(result.config.capture).toBeUndefined();
    },
);

it('retains the original recording veto and reports incompatible outputs', () => {
    const result = migrateLaunch(
        {...legacy, browser: {url, video: false}, outputs: {video: {}}},
        options,
    );
    expect(result).toMatchObject({
        complete: false,
        draft: {capture: {video: false}},
        issues: [V2_ERRORS.recording],
    });
});

it('preserves custom options and state references without importing code or reading the environment', () => {
    const input = {
        ...legacy,
        policy: 'rules.json',
        storageState: {env: 'STATE_PATH'},
        tts: {module: 'voice.mjs', options: {file: 'opaque'}},
        outputs: {video: {}},
    };
    const result = migrateLaunch(input, {...options, ffmpegPath: 'encoder'});
    expect(result).toMatchObject({
        complete: true,
        config: {
            adapters: {
                authentication: {provider: 'storage-state', options: {path: {env: 'STATE_PATH'}}},
                tts: {module: fromOld('voice.mjs'), options: {file: 'opaque'}},
            },
            policy: {browser: {file: fromOld('rules.json')}},
            runtime: {executables: {ffmpeg: 'encoder'}},
        },
    });
    const relocated = migrateLaunch({...input, storageState: 'state.json'}, options);
    expect(relocated).toMatchObject({
        config: {adapters: {authentication: {options: {path: fromOld('state.json')}}}},
    });
    const overridden = migrateLaunch(input, {
        ...options,
        flags: {directory: 'runs', policy: 'override.json', storageState: 'session.json'},
    });
    expect(overridden).toMatchObject({
        config: {
            runtime: {directory: path.join('..', 'runs')},
            policy: {browser: {file: path.join('..', 'override.json')}},
            adapters: {authentication: {options: {path: path.join('..', 'session.json')}}},
        },
    });
});

it('keeps ignored network rules and combined providers pending explicit review', () => {
    const policy = {
        rules: [{origin: url, actions: ['read']}],
        capture: {networkAllowedOrigins: [url]},
    };
    const input = {...legacy, providers: 'absent.mjs', policy};
    expect(migrateLaunch(input, {...options, requireScreenshots: true})).toMatchObject({
        complete: false,
        providerModule: fromOld('absent.mjs'),
        draft: {policy: {browser: {inline: policy}}},
        issues: [MIGRATION_ERRORS.nested, MIGRATION_ERRORS.providers],
    });
    expect(migrateLaunch(input, {...options, flags: {providers: 'combined.mjs'}})).toMatchObject({
        providerModule: path.join('..', 'combined.mjs'),
    });
});

it('does not silently replace authentication or serialize arbitrary callbacks', () => {
    const input = {...legacy, authentication: {module: 'absent.mjs', options: {}}};
    expect(
        migrateLaunch(input, {
            ...options,
            requireScreenshots: true,
            flags: {storageState: 'state.json'},
        }),
    ).toMatchObject({
        complete: false,
        issues: [expect.stringContaining('conflicting sources')],
    });
    expect(migrateLaunch({...input, callback: () => true}, options)).toMatchObject({
        complete: false,
        issues: [MIGRATION_ERRORS.invalid],
    });
    const invalid = migrateLaunch({...input, 'private-marker': 'private-marker'}, options);
    expect(invalid.complete).toBe(false);
    expect(invalid.issues.join()).not.toContain('private-marker');
});
