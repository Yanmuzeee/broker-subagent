const ROOTS = new Set(["input", "messages", "contents"]);
const CHILDREN = new Set(["content", "output", "parts"]);
const IMAGE_MIME = /^image\/[a-z0-9!#$&^_.+-]+$/i;
const IMAGE_PREFIX = /^data:image\/[a-zA-Z0-9!#$&^_.+-]+;base64,/;
function record(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function imageMime(value) {
    return typeof value === "string" && IMAGE_MIME.test(value);
}
// Scan the alphabet once, excluding at most two trailing padding characters.
// Buffer.from(..., "base64") also accepts whitespace and the URL-safe alphabet.
function add(fields, object, key) {
    const value = object[key];
    if (typeof value !== "string")
        return;
    const prefix = key === "data" ? "" : IMAGE_PREFIX.exec(value)?.[0];
    if (prefix === undefined)
        return;
    const base64 = value.slice(prefix.length);
    if (!base64.length || base64.length % 4 !== 0)
        return;
    const end = base64.length - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);
    if (!/[^A-Za-z0-9+/]/.test(base64.slice(0, end)))
        fields.push({ object, key, prefix, base64 });
}
// Only descend into standard content arrays, never arbitrary tool arguments.
export function imageFields(body) {
    const found = [];
    if (!record(body))
        return found;
    const seen = new WeakSet();
    function walk(value, depth) {
        if (typeof value !== "object" || value === null || depth > 32 || seen.has(value))
            return;
        seen.add(value);
        if (Array.isArray(value)) {
            for (const item of value)
                walk(item, depth + 1);
            return;
        }
        if (!record(value))
            return;
        for (const [key, child] of Object.entries(value)) {
            if (CHILDREN.has(key) && Array.isArray(child)) {
                walk(child, depth + 1);
            }
            else if (key === "image_url" && (value.type === "input_image" || value.type === "image_url")) {
                if (value.type === "image_url" && record(child))
                    add(found, child, "url");
                else
                    add(found, value, key);
            }
            else if (key === "source" && value.type === "image" && record(child) && child.type === "base64") {
                const mime = child.media_type ?? child.mediaType;
                if (mime === undefined || imageMime(mime))
                    add(found, child, "data");
            }
            else if ((key === "inlineData" || key === "inline_data") && record(child)) {
                const mime = key === "inline_data" ? child.mime_type ?? child.mimeType : child.mimeType ?? child.mime_type;
                if (imageMime(mime))
                    add(found, child, "data");
            }
        }
    }
    for (const [key, value] of Object.entries(body)) {
        if (ROOTS.has(key) && Array.isArray(value))
            walk(value, 0);
    }
    return found;
}
