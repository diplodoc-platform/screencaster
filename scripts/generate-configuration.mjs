import fs from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import prettier from 'prettier';
import {Ajv2020} from 'ajv/dist/2020.js';
import {z} from 'zod';

import {launchConfigJsonSchema, launchConfigSchema} from '../build/application/launch-schema.js';
import {v2Schema} from '../build/application/v2/schema.js';
import {parseV2Config} from '../build/application/v2/validation.js';

const root = new URL('../', import.meta.url);
const check = process.argv.includes('--check');
const config = await prettier.resolveConfig(fileURLToPath(new URL('README.md', root)));
const format = (text, parser) => prettier.format(text, {...config, parser});
const read = (name) => fs.readFile(new URL(name, root), 'utf8');
const sample = JSON.parse(await read('run.config.example.json'));
const {authentication, agent, tts} = sample.adapters ?? {};
if (
    sample.version !== 2 ||
    !['codex', 'claude'].includes(agent?.provider) ||
    !authentication?.module ||
    !authentication.options?.login?.env ||
    !authentication.options?.password?.env ||
    !tts?.options?.apiKey?.env ||
    'storageState' in sample
) {
    throw new Error(
        'Keep an explicit local agent, host login module and env references in the v2 sample',
    );
}

// The editor accepts both input versions. Defaulted values belong to the runtime.
const schema = {
    $schema: launchConfigJsonSchema.$schema,
    title: 'Diplodoc Screencaster launch configuration',
    oneOf: [launchConfigJsonSchema, z.toJSONSchema(v2Schema, {io: 'input'})],
};
const validate = new Ajv2020({strict: false, validateFormats: false}).compile(schema);

function checkExample(value) {
    // Normalize documented replacement fragments without touching any external files.
    if (value.provider === 'storage-state') {
        value = {...sample, adapters: {...sample.adapters, authentication: value}};
    } else if ('rules' in value) {
        value = {version: 1, policy: value};
    } else if (
        ['serviceAccount', 'apiKey', 'iamToken', 'serviceAccountKey'].some((key) => key in value)
    ) {
        value = {version: 1, tts: {provider: 'speechkit', options: value}};
    } else if (
        !('version' in value) &&
        ['authentication', 'storageState', 'policy', 'screenshotPolicy'].some((key) => key in value)
    ) {
        value = {version: 1, ...value};
    }
    if (!validate(value)) throw new Error('A launch example fails editor validation');
    if (value.version === 2) parseV2Config(value);
    else launchConfigSchema.parse(value);
}

const source = await read('docs/configuration.md');
const example = `<!-- config-example:start -->\n\n\`\`\`json\n${JSON.stringify(sample, null, 2)}\n\`\`\`\n\n<!-- config-example:end -->`;
const examplePattern = /<!-- config-example:start -->[\s\S]*?<!-- config-example:end -->/;
if (!examplePattern.test(source)) throw new Error('Missing configuration example markers');
const reference = await format(source.replace(examplePattern, example), 'markdown');
for (const [, json] of reference.matchAll(/```json\n([\s\S]*?)\n```/g)) {
    checkExample(JSON.parse(json));
}
const section = reference.replace(/^(#+) /gm, '#$1 ');
const readme = await read('README.md');
const sectionPattern =
    /<!-- launch-configuration:start -->[\s\S]*?<!-- launch-configuration:end -->/;
if (!sectionPattern.test(readme)) throw new Error('Missing README configuration markers');
const generatedNotice =
    '<!-- Generated from docs/configuration.md; run npm run docs:generate. -->\n\n';
const outputs = new Map([
    ['docs/configuration.md', reference],
    [
        'README.md',
        await format(
            readme.replace(
                sectionPattern,
                `<!-- launch-configuration:start -->\n\n${generatedNotice}${section}\n<!-- launch-configuration:end -->`,
            ),
            'markdown',
        ),
    ],
    [
        '.agents/skills/screencaster/references/configuration.md',
        await format(generatedNotice + reference, 'markdown'),
    ],
    ['run.config.schema.json', await format(JSON.stringify(schema), 'json')],
]);
const stale = [];
for (const [name, content] of outputs) {
    const existing = await read(name).catch((error) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
    });
    if (existing === content) continue;
    if (check) stale.push(name);
    else await fs.writeFile(new URL(name, root), content);
}
if (stale.length) {
    process.stderr.write(
        `Configuration artifacts are stale: ${stale.join(', ')}. Run npm run docs:generate.\n`,
    );
    process.exitCode = 1;
} else
    process.stdout.write(
        check ? 'Configuration artifacts are current.\n' : 'Configuration artifacts generated.\n',
    );
