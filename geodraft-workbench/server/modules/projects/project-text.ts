export const NAME_LIMIT = 120;

/** The text without spaces around it, or null when it is something else or too long. */
export const readText = (value: unknown, limit: number) => typeof value === 'string' && value.trim().length <= limit ? value.trim() : null;
