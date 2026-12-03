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
    /** 数据来源：旧 pending 文件或移动端场景识别记录 */
    source?: "pending" | "scene";
    /** 仅场景识别来源使用，指向 record-scene-records.json 中的记录 */
    sceneRecordId?: string;
    /** 正式账单中命中同一天/金额/收支/分类/子类的记录 ID */
    duplicateRecordId?: number;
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
