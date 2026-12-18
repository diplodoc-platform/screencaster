export const REFERENCE_LINK = /\]\((?:<([^>\n]+)>|([^\s()]+))(?:\s+"[^"\n]*")?\)/g;
export const MARKDOWN_FILE = /\.(?:md|mdown|markdown)$/i;
export const UNSAFE_REFERENCE = /[\\\0\r\n]/;
