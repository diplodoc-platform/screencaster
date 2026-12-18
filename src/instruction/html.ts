import type {DefaultTreeAdapterTypes} from 'parse5';

import {parse} from 'parse5';

import {BLOCK_TAGS, IGNORED_TAGS, MAX_HTML_DEPTH} from './config.js';
import {UNUSABLE_HTML} from './messages.js';
import {
    CODE_MARKS,
    DOCUMENT_ERROR_TITLE,
    HTML_HEADING,
    HTTP_ERROR_STATUS,
    SPACE_RUN,
    TABLE_PIPE,
} from './patterns.js';

type Node = DefaultTreeAdapterTypes.ChildNode;
type Element = DefaultTreeAdapterTypes.Element;

function attribute(node: Element, name: string) {
    return node.attrs.find((a) => a.name === name)?.value;
}

function checkDocumentTitle(tag: string, title: string) {
    if (tag !== 'title' && tag !== 'h1') return;
    if (HTTP_ERROR_STATUS.test(title) || DOCUMENT_ERROR_TITLE.test(title))
        throw new Error(UNUSABLE_HTML);
}

function code(content: string, block: boolean) {
    let count = block ? 3 : 1;
    for (const run of content.matchAll(CODE_MARKS)) count = Math.max(count, run[0].length + 1);
    const fence = '`'.repeat(count);
    return block
        ? '\n\n' + fence + '\n' + content + '\n' + fence + '\n\n'
        : fence + content + fence;
}

// parse5 builds a tree without executing scripts or loading any linked resources.
export function extractHtml(html: string, resolveLink: (target: string) => string | undefined) {
    function render(node: Node, depth: number, pre = false): string {
        if (depth > MAX_HTML_DEPTH) throw new Error(UNUSABLE_HTML);
        if ('value' in node) return pre ? node.value : node.value.replace(SPACE_RUN, ' ');
        if (!('tagName' in node)) return '';
        const tag = node.tagName;
        if (
            IGNORED_TAGS.has(tag) ||
            attribute(node, 'hidden') !== undefined ||
            attribute(node, 'aria-hidden') === 'true'
        )
            return '';
        if (tag === 'input' && attribute(node, 'type')?.toLowerCase() === 'password')
            throw new Error(UNUSABLE_HTML);
        if (tag === 'br') return '\n';
        if (tag === 'img') return attribute(node, 'alt') ?? '';
        const content = node.childNodes.map((child) =>
            render(child, depth + 1, pre || tag === 'pre'),
        );
        return format(node, content, pre);
    }
    function format(node: Element, content: string[], pre: boolean) {
        const tag = node.tagName;
        const value = content.join('');
        const trimmed = value.trim();
        checkDocumentTitle(tag, trimmed);
        if (tag === 'head' || tag === 'title') return '';
        if (tag === 'pre') return code(value, true);
        if (pre) return value;
        if (tag === 'code') return code(value, false);
        if (!trimmed) return '';
        if (HTML_HEADING.test(tag))
            return '\n\n' + '#'.repeat(Number(tag[1])) + ' ' + trimmed + '\n\n';
        if (tag === 'a') {
            const href = attribute(node, 'href');
            const target = href && resolveLink(href);
            return target ? '[' + trimmed + '](' + target + ')' : value;
        }
        if (tag === 'ol' || tag === 'ul') return formatList(node, content);
        if (tag === 'tr') return tableRow(node, content);
        if (BLOCK_TAGS.has(tag)) return '\n\n' + trimmed + '\n\n';
        return value;
    }
    const result = parse(html)
        .childNodes.map((node) => render(node, 0))
        .join('')
        .trim();
    if (!result) throw new Error(UNUSABLE_HTML);
    return result;
}

function formatList(node: Element, content: string[]) {
    const start = Number(attribute(node, 'start') ?? 1);
    let number = Number.isSafeInteger(start) ? start : 1;
    const items = content.map((item, index) => {
        const child = node.childNodes[index];
        const text = item.trim();
        if (!('tagName' in child) || child.tagName !== 'li' || !text) return '';
        const prefix = node.tagName === 'ol' ? String(number++) + '. ' : '- ';
        return prefix + text + '\n';
    });
    return '\n\n' + items.join('') + '\n';
}

function tableRow(node: Element, content: string[]) {
    const cells = content
        .filter((_, index) => {
            const child = node.childNodes[index];
            return 'tagName' in child && (child.tagName === 'td' || child.tagName === 'th');
        })
        .map((cell) =>
            cell
                .trim()
                .replace(SPACE_RUN, ' ')
                .replace(TABLE_PIPE, String.raw`\|`),
        );
    const heading = node.childNodes.some((child) => 'tagName' in child && child.tagName === 'th');
    return (
        '| ' +
        cells.join(' | ') +
        ' |\n' +
        (heading ? '| ' + '--- | '.repeat(cells.length).trim() + '\n' : '')
    );
}
