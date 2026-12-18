export const SHA256_DIGEST_PATTERN = /^[a-f0-9]{64}$/;
export const HTML_DOCUMENT_PATTERN = /^\s*(?:<!doctype\s+html|<html\b)/i;
export const HTTP_ERROR_STATUS = /^[45]\d{2}\b/;
export const DOCUMENT_ERROR_TITLE =
    /^(?:(?:sign|log)[ -]?in|access denied|unauthorized|forbidden|not found|page not found|internal server error|ошибка|войти|вход)(?:$|\s*[-–—:|])/i;
export const HTML_HEADING = /^h[1-6]$/;
export const SPACE_RUN = /\s+/g;
export const CODE_MARKS = /`+/g;
export const TABLE_PIPE = /\|/g;
export const MD_DESTINATION = /\]\(([^\s()]+)\)/g;
export const MD_FENCE = /^ {0,3}(`{3,}|~{3,})/;
export const ACCESS_QUERY =
    /(?:signature|credential|token|password|api[-_]?key|authorization|^sig$|^key$)/i;
