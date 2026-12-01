export interface PendingBillItem {
    id: string;
    date: string;
    amount: number;
    typeRaw: "expense" | "income";
    category: string;
    subCategory: string;
    remark: string;
    createdAt: string;
    updatedAt: string;
}

export interface PendingBillTombstone {
    id: string;
    deletedAt: string;
}

export interface PendingBillsPayload {
    version: number;
    items: PendingBillItem[];
    tombstones: PendingBillTombstone[];
}
