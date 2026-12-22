declare function hash(text: string): string;
declare function marker(thread: string, create?: boolean): string;
declare function read(file: string): string;
declare function write(file: string, text: string): void;
declare function clear(file: string): void;
declare function state(thread: string): {
    file: string;
    token: string;
    turn: string | undefined;
    opted: boolean;
    active: boolean;
    refused: boolean;
} | undefined;
export { hash, marker, read, write, clear, state };
