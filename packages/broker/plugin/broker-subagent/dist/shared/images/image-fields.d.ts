interface ImageField {
    object: Record<string, unknown>;
    key: string;
    prefix: string;
    base64: string;
}
export declare function imageFields(body: unknown): ImageField[];
export {};
