export interface CategoryMetaEntry {
    parentName: string;
    name: string;
    icon?: string;
    colorHex?: string;
    order?: number;
    isArchived?: boolean;
    isSystem?: boolean;
}

export function categoryMetaKey(parentName: string | null | undefined, name: string): string {
    return `${parentName || ""}\u0001${String(name || "").trim()}`;
}
