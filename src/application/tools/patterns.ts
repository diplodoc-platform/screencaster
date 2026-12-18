export const TOOL_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
export const EXECUTABLE_PATH_PATTERN = /[/\\]/;
export const COMMAND_HEADER_PATTERN = /^[a-zA-Z0-9-]+$/;
export const PROHIBITED_HEADER_PATTERN =
    /^(?:host|content-length|transfer-encoding|connection|upgrade|proxy-.*)$/i;
export const HASH_PATTERN = /^[a-f0-9]{64}$/;
