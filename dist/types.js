export const FONT_STYLE_ITALIC = 1;
export const FONT_STYLE_BOLD = 2;
export const FONT_STYLE_UNDERLINE = 4;
export const FONT_STYLE_STRIKETHROUGH = 8;
function errorReason(status) {
    if (status === 1)
        return 'unsupported';
    if (status === 2)
        return 'budget';
    if (status === 4)
        return 'no-memory';
    return 'invalid';
}
export class ScopeCompatError extends Error {
    status;
    detail;
    value;
    reason;
    constructor(message, status, detail, value = 0) {
        super(message);
        this.name = 'ScopeCompatError';
        this.status = status;
        this.detail = detail;
        this.value = value;
        this.reason = errorReason(status);
    }
}
