export async function readJson(c: any): Promise<Record<string, any> | null> {
  try { const value = await c.req.json(); return value && typeof value === "object" && !Array.isArray(value) ? value : null; }
  catch { return null; }
}
export function optionalString(value: unknown, max: number) { return value === null || (typeof value === "string" && value.trim().length <= max); }
export function safeLabel(value: unknown, max: number): value is string { return typeof value === "string" && value.trim().length > 0 && value.length <= max; }
export function isUuid(value: unknown): value is string { return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
export function isNonNegativeInt(value: unknown): value is number { return Number.isSafeInteger(value) && Number(value) >= 0; }
export function isPositiveInt(value: unknown): value is number { return isNonNegativeInt(value) && Number(value) > 0; }
export function numberField(value: unknown) { return value === undefined || value === null || isNonNegativeInt(value); }

